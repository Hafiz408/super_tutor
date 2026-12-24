"""
Router tests for the POST /sessions/upload endpoint.

Tests exercise the HTTP layer without hitting real AI agents, databases,
or file extraction. All external side-effects are patched out.

Pattern mirrors test_sessions_router.py: sync TestClient, per-test patches,
no asyncio marks.
"""
from unittest.mock import MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import upload as upload_router
from app.extraction.document_extractor import DocumentExtractionError
from app.dependencies import get_traces_db


# ---------------------------------------------------------------------------
# Test app fixture
# ---------------------------------------------------------------------------


@pytest.fixture()
def client():
    app = FastAPI()
    app.include_router(upload_router.router, prefix="/sessions")
    app.dependency_overrides[get_traces_db] = lambda: MagicMock()
    return TestClient(app)


# ---------------------------------------------------------------------------
# Happy path: responds with a session id and hands the text to the shared pipeline
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["notes.pdf", "lecture.docx"])
def test_valid_file_starts_pipeline(client, name):
    with (
        patch("app.routers.upload.extract_document", return_value=("Study text", True)),
        patch("app.routers.upload.start_pipeline", return_value={"session_id": "x"}) as start,
    ):
        r = client.post(
            "/sessions/upload",
            files={"file": (name, b"x")},
            data={"tutoring_type": "advanced", "focus_prompt": "dates"},
        )
    assert r.status_code == 200
    _, params, _ = start.call_args.args
    assert r.json() == {"session_id": "x"}
    assert params["document_text"] == "Study text"
    assert (params["source"], params["was_truncated"], params["focus_prompt"]) == (name, True, "dates")


def test_unknown_tutoring_type_is_rejected(client):
    r = client.post("/sessions/upload", files={"file": ("a.pdf", b"x")}, data={"tutoring_type": "bogus"})
    assert r.status_code == 422


def test_corrupt_file_returns_422_not_500(client):
    r = client.post("/sessions/upload", files={"file": ("a.docx", b"junk")}, data={"tutoring_type": "advanced"})
    assert r.status_code == 422
    assert r.json()["detail"]["error_kind"] == "unreadable_file"


# ---------------------------------------------------------------------------
# TEST 3 — Unsupported file format returns HTTP 400 before SSE opens
# ---------------------------------------------------------------------------


def test_unsupported_format_returns_400(client):
    """POST /sessions/upload with a .txt file returns HTTP 400 with error_kind='unsupported_format'."""
    response = client.post(
        "/sessions/upload",
        files={"file": ("notes.txt", b"plain text content", "text/plain")},
        data={"tutoring_type": "advanced"},
    )
    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["error_kind"] == "unsupported_format"


# ---------------------------------------------------------------------------
# TEST 4 — Scanned PDF returns HTTP 422 with error_kind="scanned_pdf"
# ---------------------------------------------------------------------------


@patch(
    "app.routers.upload.extract_document",
    side_effect=DocumentExtractionError(
        error_kind="scanned_pdf",
        message="This PDF appears to be scanned or image-based.",
    ),
)
def test_scanned_pdf_returns_422(mock_extract, client):
    """POST /sessions/upload with a scanned PDF returns HTTP 422 with error_kind='scanned_pdf'."""
    pdf_bytes = b"%PDF scanned"
    response = client.post(
        "/sessions/upload",
        files={"file": ("scan.pdf", pdf_bytes, "application/pdf")},
        data={"tutoring_type": "advanced"},
    )
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["error_kind"] == "scanned_pdf"


# ---------------------------------------------------------------------------
# TEST 5 — Oversized file returns HTTP 413
# ---------------------------------------------------------------------------


def test_oversized_file_returns_413(client):
    """POST /sessions/upload with a >20 MB file returns HTTP 413 with error_kind='file_too_large'."""
    # 21 MB — just above the 20 MB limit
    large_bytes = b"%PDF " + b"A" * (21 * 1024 * 1024)
    response = client.post(
        "/sessions/upload",
        files={"file": ("big.pdf", large_bytes, "application/pdf")},
        data={"tutoring_type": "advanced"},
    )
    assert response.status_code == 413
    detail = response.json()["detail"]
    assert detail["error_kind"] == "file_too_large"


# ---------------------------------------------------------------------------
# SC4 — Verify POST /sessions (existing endpoint) is unaffected
# ---------------------------------------------------------------------------


def test_existing_sessions_route_unaffected_by_upload_router():
    """The upload router must NOT shadow or break the POST /sessions endpoint.

    SC4: mounting upload_router at /sessions adds /sessions/upload but does not
    affect /sessions itself, which is served by sessions_router.
    """
    from app.routers import sessions as sessions_router

    app = FastAPI()
    app.include_router(sessions_router.router, prefix="/sessions")
    app.include_router(upload_router.router, prefix="/sessions")
    app.dependency_overrides[get_traces_db] = lambda: MagicMock()
    c = TestClient(app)

    with (
        patch("app.routers.sessions.create_session_status"),
        patch("app.routers.sessions.asyncio.create_task"),
    ):
        response = c.post(
            "/sessions",
            json={
                "topic_description": "Introduction to machine learning algorithms",
                "tutoring_type": "advanced",
            },
        )
    assert response.status_code == 200
    body = response.json()
    assert "session_id" in body
