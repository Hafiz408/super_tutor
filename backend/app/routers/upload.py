"""
POST /sessions/upload — create a session from a PDF or DOCX file.

The file is validated and read before responding, so a bad file is reported at once.
Generation then runs in the background exactly like POST /sessions, and the client
polls GET /sessions/{session_id}.
"""
import asyncio
import logging
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from agno.db.sqlite import SqliteDb

from app.config import get_settings
from app.dependencies import get_traces_db, limiter
from app.extraction.document_extractor import DocumentExtractionError, extract_document
from app.models.session import TutoringType
from app.routers.sessions import ensure_capacity, start_pipeline

logger = logging.getLogger("super_tutor.upload")

router = APIRouter()

ALLOWED_EXTENSIONS = (".pdf", ".docx")


@router.post("/upload")
@limiter.limit(get_settings().rate_limit_upload)
async def create_upload_session(
    request: Request,
    file: UploadFile = File(...),
    tutoring_type: TutoringType = Form(...),
    focus_prompt: Optional[str] = Form(default=None, max_length=500),
    generate_flashcards: bool = Form(default=False),
    generate_quiz: bool = Form(default=False),
    traces_db: SqliteDb = Depends(get_traces_db),
):
    """Returns {session_id}. Errors: 400 wrong type, 413 too large, 422 unreadable, 429 busy."""
    ensure_capacity()
    filename = (file.filename or "upload.pdf")[:200]

    if not filename.lower().endswith(ALLOWED_EXTENSIONS):
        raise HTTPException(
            status_code=400,
            detail={
                "error_kind": "unsupported_format",
                "message": "Only PDF and Word (.docx) files are supported.",
            },
        )

    max_bytes = get_settings().upload_max_bytes
    if (file.size or 0) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail={
                "error_kind": "file_too_large",
                "message": f"File exceeds the {max_bytes // (1024 * 1024)} MB limit. Please upload a smaller file.",
            },
        )

    file_bytes = await file.read()
    try:
        extracted, was_truncated = await asyncio.to_thread(extract_document, file_bytes, filename)
    except DocumentExtractionError as e:
        logger.warning("Document extraction failed — error_kind=%s message=%s", e.error_kind, e.message)
        raise HTTPException(
            status_code=422,
            detail={"error_kind": e.error_kind, "message": e.message},
        )

    session_id = str(uuid.uuid4())
    logger.info("Upload accepted — session_id=%s chars=%d", session_id, len(extracted))
    start_pipeline(
        session_id,
        {
            "document_text": extracted,
            "source": filename,
            "was_truncated": was_truncated,
            "tutoring_type": tutoring_type,
            "focus_prompt": focus_prompt,
            "generate_flashcards": generate_flashcards,
            "generate_quiz": generate_quiz,
        },
        traces_db,
    )
    return {"session_id": session_id}
