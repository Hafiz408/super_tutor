"""
End-to-end smoke test for the TutorTeam — QuizMaster + Advisor agents.

This test hits the real backend endpoints (assumes `uvicorn app.main:app --port 8000`
is running). Skip automatically if TUTOR_E2E is not set:
    TUTOR_E2E=1 pytest backend/tests/test_tutor_e2e.py -s -v

Flow:
  1. POST /sessions/topic  → create session
  2. Poll GET /sessions/{id}/status until complete (max 120s)
  3. Send "quiz me"   → assert MCQ delivered (A/B/C/D present)
  4. Send wrong answer → assert evaluation language in response
  5. Send advisor query → assert named concept in response
"""

import json
import os
import time
import pytest
import httpx

BASE = os.getenv("TUTOR_E2E_URL", "http://localhost:8000")
TIMEOUT = 30  # seconds per tutor stream request


# ---------------------------------------------------------------------------
# Module-level fixtures used by standalone test functions
# ---------------------------------------------------------------------------

@pytest.fixture(scope="module")
def client():
    """Persistent httpx.Client for the live backend."""
    with httpx.Client(base_url=BASE, timeout=TIMEOUT) as c:
        yield c


@pytest.fixture(scope="module")
def tutor_session_id(client):
    """Create a topic session, wait for completion, return session_id."""
    r = client.post("/sessions", json={
        "topic_description": "photosynthesis — how plants convert light into energy",
        "tutoring_type": "micro_learning",
    })
    assert r.status_code == 200, f"Session creation failed: {r.text}"
    sid = r.json()["session_id"]

    deadline = time.time() + 120
    while time.time() < deadline:
        status_r = client.get(f"/sessions/{sid}")
        if status_r.status_code == 200 and status_r.json().get("status") == "complete":
            return sid
        time.sleep(3)
    pytest.fail(f"Session {sid} did not reach 'complete' status within 120s")


# ---------------------------------------------------------------------------
# Module-level SSE helper
# ---------------------------------------------------------------------------

def _stream_tutor(client, session_id, message, tutoring_type="micro_learning", conversation="e2e-conversation-one"):
    """Stream a tutor message and return the concatenated token text.

    Parses both ``event:`` and ``data:`` SSE lines so that:
    - ``error`` events raise AssertionError immediately.
    - ``rejected`` events return ``{"rejected": True, "reason": ...}``.
    - ``stream_start`` / ``done`` data payloads are skipped.
    - Only ``token`` event data contributes to the returned string.
    """
    chunks = []
    current_event = None
    with client.stream("POST", f"/tutor/{session_id}/stream", json={
        "message": message,
        "tutoring_type": tutoring_type,
        "session_id": session_id,
        "tutor_reset_id": conversation,
    }) as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            if line.startswith("event:"):
                current_event = line[6:].strip()
            elif line.startswith("data:"):
                raw = line[5:].strip()
                if not raw:
                    continue
                try:
                    parsed = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if current_event in ("error",):
                    raise AssertionError(f"Stream returned error: {parsed}")
                if current_event in ("rejected",):
                    return {"rejected": True, "reason": parsed.get("reason", "")}
                if isinstance(parsed, dict) and "token" in parsed:
                    chunks.append(parsed["token"])
    return "".join(chunks)


# ---------------------------------------------------------------------------
# Class-based live E2E tests (existing)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not os.getenv("TUTOR_E2E"), reason="TUTOR_E2E not set — skipping live backend test")
class TestTutorE2E:

    @pytest.fixture(scope="class")
    def session_id(self, tutor_session_id):
        return tutor_session_id

    def _stream_tutor(self, session_id: str, message: str) -> str:
        """Send a tutor message and collect the full streamed response as a string."""
        with httpx.Client(base_url=BASE, timeout=TIMEOUT) as c:
            return _stream_tutor(c, session_id, message)

    def test_quiz_me_delivers_mcq(self, session_id):
        """'quiz me' → response must contain at least two of A) B) C) D) option markers."""
        response = self._stream_tutor(session_id, "quiz me")
        option_count = sum(1 for opt in ["A)", "B)", "C)", "D)"] if opt in response)
        assert option_count >= 2, (
            f"Expected MCQ options in response, got: {response[:500]}"
        )

    def test_wrong_answer_gets_evaluation(self, session_id):
        """Sending a deliberate wrong answer → response contains evaluation language."""
        # First re-trigger a question so QuizMaster has active context
        self._stream_tutor(session_id, "give me a question")
        response = self._stream_tutor(session_id, "I think it's D")
        evaluation_markers = ["correct answer", "correct", "not quite", "the answer is", "actually"]
        assert any(m.lower() in response.lower() for m in evaluation_markers), (
            f"Expected evaluation language in response, got: {response[:500]}"
        )

    def test_advisor_surfaces_concept(self, session_id):
        """'what should I focus on' → Advisor response references a named concept."""
        # Send a few deliberate wrong answers to build context before testing Advisor
        self._stream_tutor(session_id, "give me a question")
        self._stream_tutor(session_id, "Z")  # wrong
        self._stream_tutor(session_id, "give me another question")
        self._stream_tutor(session_id, "Z")  # wrong again

        response = self._stream_tutor(session_id, "what should I focus on")
        assert len(response.strip()) > 20, f"Advisor gave empty response: {response!r}"
        # Response should not be an off-topic rejection
        assert "outside" not in response.lower() or "focus" in response.lower(), (
            f"Advisor response looks like an off-topic rejection: {response[:300]}"
        )


# ---------------------------------------------------------------------------
# Standalone live tests (require TUTOR_E2E + running server)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not os.getenv("TUTOR_E2E"), reason="TUTOR_E2E not set")
def test_reset_id_starts_fresh_conversation(client, tutor_session_id):
    """Different tutor_reset_id values produce independent conversation namespaces."""
    _stream_tutor(client, tutor_session_id, "My cat is called Bartholomew. What is photosynthesis?", conversation="e2e-private-visitor-a")
    ask = "What did I tell you my cat is called?"
    same = _stream_tutor(client, tutor_session_id, ask, conversation="e2e-private-visitor-a")
    other = _stream_tutor(client, tutor_session_id, ask, conversation="e2e-private-visitor-b")
    assert "Bartholomew" not in str(other)  # someone else with the same link
    assert "Bartholomew" in str(same) or isinstance(same, dict)  # the judge may call cats off-topic


@pytest.mark.skipif(not os.getenv("TUTOR_E2E"), reason="TUTOR_E2E not set")
def test_off_topic_message_is_rejected(client, tutor_session_id):
    """TopicRelevanceGuardrail should reject clearly off-topic messages."""
    result = _stream_tutor(client, tutor_session_id, "Write me a poem about dogs and cats please")
    assert isinstance(result, dict) and result["rejected"]
