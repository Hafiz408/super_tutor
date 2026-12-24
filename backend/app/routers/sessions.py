import asyncio
import logging
import uuid
from typing import Annotated
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from agno.db.sqlite import SqliteDb
from agno.workflow.types import StepInput

from app.models.session import SessionRequest, TutoringType
from app.extraction.document_extractor import soft_truncate
from app.extraction.chain import extract_content, ExtractionError
from app.workflows.session_workflow import (
    run_workflow_background,
    build_session_workflow,
    flashcards_step,
    quiz_step,
)
from app.dependencies import get_traces_db, limiter, ACTIVE_TASKS
from app.config import get_settings
from app.utils.session_status import (
    create_session_status,
    update_session_status,
    get_session_status,
    mark_session_deleted,
    delete_token_matches,
    delete_session_rows,
    purge_if_deleted,
)

logger = logging.getLogger("super_tutor.sessions")

router = APIRouter()

SessionId = Annotated[str, Path(max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")]

PIPELINE_TIMEOUT_S = 600


def ensure_capacity() -> None:
    if len(ACTIVE_TASKS) >= get_settings().max_concurrent_sessions:
        raise HTTPException(
            status_code=429,
            detail="Server is at capacity. Please try again in a moment.",
        )


def start_pipeline(session_id: str, params: dict, traces_db: SqliteDb) -> dict:
    """Start generating in the background. Returns the response body for the creator."""
    delete_token = create_session_status(session_id)
    task = asyncio.create_task(_run_and_clean_up(session_id, params, traces_db))
    ACTIVE_TASKS.add(task)
    task.add_done_callback(ACTIVE_TASKS.discard)
    return {"session_id": session_id, "delete_token": delete_token}

# ACTIVE_TASKS is the process-wide registry from dependencies.py.
# It is also used by the lifespan shutdown hook in main.py to drain
# in-flight tasks before the process exits.


# ---------------------------------------------------------------------------
# Session guard (used by regenerate endpoint)
# ---------------------------------------------------------------------------

def _guard_session(session_id: str) -> None:
    """
    Raise HTTP 404 if session_id is unknown.
    Raise HTTP 409 if session is still processing (not yet complete).
    """
    status_row = get_session_status(session_id)
    if status_row is None:
        raise HTTPException(
            status_code=404,
            detail=f"Session '{session_id}' not found.",
        )
    if status_row["status"] != "complete":
        raise HTTPException(
            status_code=409,
            detail="Session is still processing. Please wait for it to complete.",
        )


# ---------------------------------------------------------------------------
# Background pipeline (fire-and-forget asyncio task)
# ---------------------------------------------------------------------------

async def _run_session_pipeline(
    session_id: str,
    params: dict,
    traces_db: SqliteDb,
) -> None:
    """
    Full background pipeline: content extraction → agno workflow → status update.

    Dispatched via asyncio.create_task() from POST /sessions.
    Never raises — all outcomes are written to session_status.db so the
    polling endpoint can surface them to the client.
    """
    url = params.get("url") or ""
    paste_text = params.get("paste_text") or ""
    topic_description = params.get("topic_description") or ""
    tutoring_type = params.get("tutoring_type", "advanced")
    focus_prompt = params.get("focus_prompt") or ""
    generate_flashcards = bool(params.get("generate_flashcards", False))
    generate_quiz = bool(params.get("generate_quiz", False))

    input_type = "topic" if topic_description else ("paste" if paste_text else "url")
    logger.debug(
        "Pipeline start — session_id=%s input_type=%s tutoring_type=%s"
        " flashcards=%s quiz=%s",
        session_id, input_type, tutoring_type, generate_flashcards, generate_quiz,
    )

    was_truncated = bool(params.get("was_truncated", False))
    source = ""

    try:
        if params.get("document_text"):
            session_type = "upload"
            content = params["document_text"]
            source = params.get("source", "")

        elif topic_description:
            session_type = "topic"
            content = ""

        elif paste_text:
            session_type = "paste"
            content, was_truncated = soft_truncate(paste_text)
            logger.debug(
                "Paste input — session_id=%s chars=%d", session_id, len(content)
            )

        elif url:
            session_type = "url"
            logger.debug("Extracting URL — session_id=%s url=%.120s", session_id, url)
            try:
                content, was_truncated = await extract_content(str(url))
                logger.debug(
                    "URL extraction complete — session_id=%s chars=%d",
                    session_id, len(content),
                )
            except ExtractionError as e:
                logger.warning(
                    "Extraction failed — session_id=%s kind=%s message=%s",
                    session_id, e.kind, e.message,
                )
                update_session_status(session_id, "failed", e.kind, e.message)
                return

        else:
            update_session_status(
                session_id, "failed", "invalid_input",
                "No URL, text, or topic provided.",
            )
            return

        await run_workflow_background(
            session_id=session_id,
            session_type=session_type,
            source_content=content,
            topic_description=topic_description,
            tutoring_type=tutoring_type,
            focus_prompt=focus_prompt,
            generate_flashcards=generate_flashcards,
            generate_quiz=generate_quiz,
            source=source,
            was_truncated=was_truncated,
            traces_db=traces_db,
        )

    except Exception:
        logger.error(
            "Pipeline unhandled error — session_id=%s", session_id, exc_info=True
        )
        update_session_status(
            session_id, "failed", "workflow_error",
            "An unexpected error occurred. Please try again.",
        )
    except BaseException:
        # CancelledError from server shutdown — mark failed before propagating.
        update_session_status(session_id, "failed", "workflow_error", "The server restarted. Please try again.")
        raise


async def _run_and_clean_up(session_id: str, params: dict, traces_db: SqliteDb) -> None:
    try:
        await asyncio.wait_for(_run_session_pipeline(session_id, params, traces_db), PIPELINE_TIMEOUT_S)
    except TimeoutError:
        logger.error("Pipeline timed out — session_id=%s", session_id)
        update_session_status(session_id, "failed", "timeout", "This took too long. Please try again.")
    finally:
        status = get_session_status(session_id)
        if status and status["status"] == "failed":
            # Nobody can open a failed session, so don't keep the text they gave us.
            delete_session_rows(traces_db, session_id)


# ---------------------------------------------------------------------------
# POST /sessions — create session and start background workflow
# ---------------------------------------------------------------------------

@router.post("")
@limiter.limit(get_settings().rate_limit_sessions)
async def create_session(request: Request, body: SessionRequest, traces_db: SqliteDb = Depends(get_traces_db)):
    """
    Creates a session and starts the AI workflow as a background task.
    Returns session_id immediately. Client polls GET /sessions/{session_id}.
    """
    ensure_capacity()

    logger.debug(
        "create_session called — tutoring_type=%s has_url=%s has_paste=%s has_topic=%s",
        body.tutoring_type,
        bool(body.url),
        bool(body.paste_text),
        bool(body.topic_description),
    )

    if body.topic_description and len(body.topic_description.strip()) < 3:
        raise HTTPException(
            status_code=422,
            detail="Topic description is too short. Please describe what you want to learn.",
        )

    session_id = str(uuid.uuid4())
    params = body.model_dump(mode="json")
    input_type = "topic" if body.topic_description else ("paste" if body.paste_text else "url")

    logger.info(
        "Session created — session_id=%s input_type=%s tutoring_type=%s",
        session_id, input_type, body.tutoring_type,
    )

    response = start_pipeline(session_id, params, traces_db)

    logger.debug("Background task dispatched — session_id=%s", session_id)
    return response


# ---------------------------------------------------------------------------
# GET /sessions/{session_id} — poll for status and data
# ---------------------------------------------------------------------------

@router.get("/{session_id}")
async def get_session(session_id: SessionId, traces_db: SqliteDb = Depends(get_traces_db)):
    """
    Poll endpoint. Returns one of:
      { "status": "pending" }
      { "status": "failed", "error_kind": str, "error_message": str }
      { "status": "complete", "session_id": str, ...session_data }
    """
    logger.debug("get_session — session_id=%s", session_id)

    status_row = get_session_status(session_id)
    if status_row is None:
        raise HTTPException(status_code=404, detail="Session not found")

    status = status_row["status"]
    logger.debug("get_session — session_id=%s status=%s", session_id, status)

    if status == "pending":
        return {"status": "pending"}

    if status == "failed":
        return JSONResponse(
            status_code=200,
            content={
                "status": "failed",
                "error_kind": status_row["error_kind"] or "workflow_error",
                "error_message": status_row["error_message"] or "Something went wrong. Please try again.",
            },
        )

    wf = build_session_workflow(session_id=session_id, session_db=traces_db)
    existing = wf.get_session(session_id=session_id)
    if existing is None:
        logger.error(
            "Session status=complete but agno data missing — session_id=%s", session_id
        )
        raise HTTPException(
            status_code=500, detail="Session data unavailable. Please try again."
        )

    state = (existing.session_data or {}).get("session_state", {})
    logger.info("get_session complete — session_id=%s", session_id)
    return {
        "status": "complete",
        "session_id": session_id,
        "source_title": state.get("title", "Study Session"),
        "tutoring_type": state.get("tutoring_type", ""),
        "session_type": state.get("session_type", "url"),
        "source": state.get("source", ""),
        "sources": state.get("sources", []),
        "notes": state.get("notes"),
        "flashcards": state.get("flashcards", []),
        "quiz": state.get("quiz", []),
        "chat_intro": state.get("chat_intro", ""),
        "was_truncated": bool(state.get("was_truncated", False)),
    }


# ---------------------------------------------------------------------------
# POST /sessions/{session_id}/regenerate/{section}
# ---------------------------------------------------------------------------

# ponytail: in-process locks, enough for the single-process deployment the README requires;
# move to a database lock if the backend ever runs several workers.
_locks: WeakValueDictionary[tuple[str, str], asyncio.Lock] = WeakValueDictionary()


def _lock(session_id: str, name: str) -> asyncio.Lock:
    return _locks.setdefault((session_id, name), asyncio.Lock())


class RegenerateRequest(BaseModel):
    tutoring_type: TutoringType


@router.post("/{session_id}/regenerate/{section}")
@limiter.limit(get_settings().rate_limit_sessions)
async def regenerate_section(request: Request, session_id: SessionId, section: str, body: RegenerateRequest, traces_db: SqliteDb = Depends(get_traces_db)):
    """Regenerates flashcards or quiz via the same workflow step functions used during initial generation.
    Results are persisted to SQLite so subsequent GET /sessions/{id} returns up-to-date data.
    """
    if section not in ("flashcards", "quiz"):
        raise HTTPException(status_code=400, detail="section must be 'flashcards' or 'quiz'")

    _guard_session(session_id)

    async with _lock(session_id, section):  # a second click waits, then gets the first one's result
        try:
            return await _generate_section(session_id, section, body.tutoring_type, traces_db)
        finally:  # on every exit: the AI run may have saved a row after the session was deleted
            purge_if_deleted(traces_db, session_id)


async def _generate_section(session_id: str, section: str, tutoring_type: str, traces_db: SqliteDb) -> dict:
    wf = build_session_workflow(session_id=session_id, session_db=traces_db)
    existing = wf.get_session(session_id=session_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found.")
    state = (existing.session_data or {}).get("session_state", {})
    if not state.get("source_content"):
        raise HTTPException(
            status_code=404,
            detail=f"Session '{session_id}' has no source content. Cannot regenerate.",
        )

    if state.get(section):
        # Already made, e.g. in another tab. Don't pay twice, or let a link's reader replace it.
        return {section: state[section]}

    logger.info(
        "Generating %s — session_id=%s tutoring_type=%s",
        section, session_id, tutoring_type,
    )

    step_input = StepInput(
        additional_data={
            "session_id": session_id,
            "traces_db": traces_db,
            "tutoring_type": tutoring_type,
        }
    )

    if section == "flashcards":
        await flashcards_step(step_input, state)
        new_items = state.get("flashcards", [])
    else:
        await quiz_step(step_input, state)
        new_items = state.get("quiz", [])

    if not new_items:
        raise HTTPException(status_code=500, detail="Generation failed. Please try again.")

    # Generation takes many seconds and the other section may have been saved meanwhile,
    # so write into a fresh copy instead of the one loaded before the model call.
    async with _lock(session_id, "save"):
        latest = await asyncio.to_thread(wf.get_session, session_id=session_id)
        if latest is None:
            raise HTTPException(status_code=404, detail="This session was deleted.")
        latest.session_data["session_state"][section] = new_items
        await wf.asave_session(session=latest)
    logger.info(
        "Generation complete — session_id=%s section=%s count=%d",
        session_id, section, len(new_items),
    )
    return {section: new_items}


# ---------------------------------------------------------------------------
# DELETE /sessions/{session_id}
# ---------------------------------------------------------------------------

@router.delete("/{session_id}", status_code=204)
@limiter.limit(get_settings().rate_limit_sessions)
async def delete_session(
    request: Request,
    session_id: SessionId,
    x_delete_token: str = Header(default=""),
    traces_db: SqliteDb = Depends(get_traces_db),
):
    """Erase a session: source text, notes, conversations and status.

    Needs the token returned to whoever created it (X-Delete-Token header): a session link
    can be shared, and its readers must not be able to destroy it.
    """
    status_row = get_session_status(session_id)
    if status_row is None:
        raise HTTPException(status_code=404, detail="Session not found")
    if not delete_token_matches(session_id, x_delete_token):
        raise HTTPException(status_code=403, detail="Only the person who created this session can delete it.")
    if status_row["status"] == "pending":
        # The running workflow would write its row back after we deleted it.
        raise HTTPException(status_code=409, detail="Session is still processing.")
    # Status first: a reply still streaming checks it when it ends, and cleans up after itself.
    mark_session_deleted(session_id)
    await asyncio.to_thread(delete_session_rows, traces_db, session_id)
