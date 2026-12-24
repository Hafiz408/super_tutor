"""
Session lifecycle status tracking for background workflow tasks.

Lightweight SQLite store separate from agno's session data.
Tracks the full lifecycle: pending → complete | failed

Deliberately simple — no ORM, no abstraction layers.
Can be swapped for Redis/Postgres without changing the interface.
"""
import hashlib
import hmac
import logging
import os
import secrets
import sqlite3
from datetime import datetime, timezone

from agno.db.sqlite import SqliteDb
from sqlalchemy import text

from app.config import get_settings

logger = logging.getLogger("super_tutor.session_status")


def _db_path() -> str:
    return get_settings().status_db_path


def _get_conn(path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path, timeout=10, check_same_thread=False)
    # WAL mode: readers and writers can proceed concurrently without blocking each other.
    conn.execute("PRAGMA journal_mode=WAL")
    # busy_timeout: retry for up to 5 s before raising OperationalError on lock contention.
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS session_status (
            session_id   TEXT PRIMARY KEY,
            status       TEXT NOT NULL DEFAULT 'pending',
            error_kind   TEXT,
            error_message TEXT,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            delete_token_hash TEXT
        )
    """)
    if "delete_token_hash" not in {r[1] for r in conn.execute("PRAGMA table_info(session_status)")}:
        conn.execute("ALTER TABLE session_status ADD COLUMN delete_token_hash TEXT")
    return conn


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session_status(session_id: str) -> str:
    """Insert a new session with status=pending. Returns the delete token, which is shown once.

    A session link can be shared, so knowing the id lets you read but must not let you delete.
    """
    token = secrets.token_urlsafe(24)
    path = _db_path()
    ts = _now()
    with _get_conn(path) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO session_status"
            " (session_id, status, created_at, updated_at, delete_token_hash) VALUES (?, 'pending', ?, ?, ?)",
            (session_id, ts, ts, _hash(token)),
        )
    logger.debug("Status created — session_id=%s status=pending", session_id)
    return token


def update_session_status(
    session_id: str,
    status: str,
    error_kind: str = "",
    error_message: str = "",
) -> None:
    """Update status to 'complete' or 'failed' with optional error details."""
    path = _db_path()
    with _get_conn(path) as conn:
        conn.execute(
            "UPDATE session_status"
            " SET status=?, error_kind=?, error_message=?, updated_at=?"
            " WHERE session_id=?",
            (status, error_kind or None, error_message or None, _now(), session_id),
        )
    logger.debug(
        "Status updated — session_id=%s status=%s error_kind=%s",
        session_id, status, error_kind or "-",
    )


def pending_session_ids() -> list[str]:
    with _get_conn(_db_path()) as conn:
        return [r[0] for r in conn.execute("SELECT session_id FROM session_status WHERE status='pending'")]


def mark_stale_sessions_failed(stale_after_seconds: int = 3700) -> int:
    """
    Mark any session that has been 'pending' for longer than stale_after_seconds as 'failed'.
    Called at app startup to clean up sessions orphaned by a previous crash.
    Returns the number of sessions updated.
    """
    path = _db_path()
    if not os.path.exists(path):
        return 0
    cutoff = datetime.now(timezone.utc).timestamp() - stale_after_seconds
    with _get_conn(path) as conn:
        cursor = conn.execute(
            "UPDATE session_status SET status='failed', error_kind='timeout',"
            " error_message='Session timed out — server may have restarted.', updated_at=?"
            " WHERE status='pending' AND created_at < ?",
            (_now(), datetime.fromtimestamp(cutoff, tz=timezone.utc).isoformat()),
        )
        count = cursor.rowcount
    if count:
        logger.warning("Startup cleanup: marked %d stale pending session(s) as failed", count)
    return count


def get_session_status(session_id: str) -> dict | None:
    """
    Return status dict for session_id, or None if not found.
    Shape: { "status": str, "error_kind": str, "error_message": str }
    """
    path = _db_path()
    if not os.path.exists(path):
        return None
    with _get_conn(path) as conn:
        row = conn.execute(
            "SELECT status, error_kind, error_message"
            " FROM session_status WHERE session_id=?",
            (session_id,),
        ).fetchone()
    if row is None or row[0] == "deleted":
        return None
    return {
        "status": row[0],
        "error_kind": row[1] or "",
        "error_message": row[2] or "",
    }


def delete_token_matches(session_id: str, token: str) -> bool:
    with _get_conn(_db_path()) as conn:
        row = conn.execute(
            "SELECT delete_token_hash FROM session_status WHERE session_id=?", (session_id,)
        ).fetchone()
    return bool(row and row[0]) and hmac.compare_digest(row[0], _hash(token))


def mark_session_deleted(session_id: str) -> None:
    """Keep a contentless marker, so "deleted" is never confused with "status database lost"."""
    with _get_conn(_db_path()) as conn:
        conn.execute(
            "UPDATE session_status SET status='deleted', error_kind=NULL, error_message=NULL,"
            " delete_token_hash=NULL, updated_at=? WHERE session_id=?",
            (_now(), session_id),
        )


def is_deleted(session_id: str) -> bool:
    with _get_conn(_db_path()) as conn:
        row = conn.execute("SELECT status FROM session_status WHERE session_id=?", (session_id,)).fetchone()
    return bool(row) and row[0] == "deleted"


def delete_session_rows(traces_db: SqliteDb, session_id: str) -> None:
    """Delete a session's content, conversations and agent runs."""
    # Child rows are named "<kind>:<session_id>" or "<kind>:<session_id>:<reset_id>".
    # instr() rather than LIKE: "_" is legal in an id and is a LIKE wildcard.
    if traces_db._get_table("sessions") is None:
        return
    with traces_db.db_engine.begin() as conn:
        conn.execute(
            text(
                f"DELETE FROM {traces_db.session_table_name} WHERE session_id = :id"
                " OR instr(session_id || ':', ':' || :id || ':') > 0"
            ),
            {"id": session_id},
        )


def purge_if_deleted(traces_db: SqliteDb, session_id: str) -> None:
    """Call after an AI run: it saves its row at the end, even if the session was deleted meanwhile."""
    if is_deleted(session_id):
        delete_session_rows(traces_db, session_id)
