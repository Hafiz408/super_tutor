# Super Tutor — Backend

FastAPI + [Agno](https://docs.agno.com) backend that powers the Super Tutor study session pipeline. Sessions are generated in the background and polled; chat and the Personal Tutor stream over SSE. It is backed by five AI agents, an Agno Team, a workflow engine, and SQLite-based tracing.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| API framework | FastAPI + uvicorn |
| AI agent framework | Agno >= 2.5.7 |
| Content extraction (URL) | trafilatura |
| Content extraction (files) | pypdf + python-docx |
| Web research | Tavily (via `agno.tools.tavily`) |
| Session + trace storage | SQLite (via `agno.db.sqlite.SqliteDb`) |
| Observability UI | AgentOS (Agno control plane, off by default) |
| Settings | pydantic-settings (`.env` file) |

---

## Directory Layout

```
backend/
├── app/
│   ├── main.py              # FastAPI app factory + optional AgentOS + rate limiter setup
│   ├── config.py            # Settings (env-driven via pydantic-settings)
│   ├── dependencies.py      # Shared DI: get_traces_db, limiter, ACTIVE_TASKS
│   ├── agents/
│   │   ├── notes_agent.py       # NotesAgent — comprehensive study notes
│   │   ├── chat_agent.py        # ChatAgent — grounded Q&A on session notes
│   │   ├── flashcard_agent.py   # FlashcardAgent — JSON flashcard generation
│   │   ├── quiz_agent.py        # QuizAgent — JSON multiple-choice quiz
│   │   ├── research_agent.py    # ResearchAgent — Tavily web search + synthesis
│   │   ├── tutor_team.py        # TutorTeam — 5-specialist Agno Team (route mode)
│   │   ├── guardrails.py        # Pre/post hooks: PromptInjection, TopicRelevance, validate_nonempty_output
│   │   ├── model_factory.py     # Provider-agnostic model resolver
│   │   └── personas.py          # Persona strings for tutoring modes
│   ├── workflows/
│   │   └── session_workflow.py  # Agno Workflow + Step (notes, flashcards, quiz, title)
│   ├── routers/
│   │   ├── sessions.py          # POST /sessions, GET + DELETE /sessions/{id}, POST /sessions/{id}/regenerate/{section}
│   │   ├── upload.py            # POST /sessions/upload (PDF/DOCX file upload)
│   │   ├── chat.py              # POST /chat/stream (single-agent floating chat)
│   │   └── tutor.py             # POST /tutor/{session_id}/stream (TutorTeam SSE)
│   ├── extraction/
│   │   ├── chain.py                  # extract_content() orchestrator + ExtractionError
│   │   ├── trafilatura_extractor.py  # HTML → markdown
│   │   ├── safe_fetch.py             # HTTP fetch limited to public addresses, size and time
│   │   ├── document_extractor.py     # PDF/DOCX in-memory text extraction
│   │   └── cleaner.py                # Text normalisation shared by all extractors
│   ├── models/
│   │   ├── session.py           # SessionRequest Pydantic model
│   │   ├── chat.py              # ChatStreamRequest Pydantic model
│   │   └── tutor.py             # TutorStreamRequest Pydantic model
│   └── utils/
│       ├── session_status.py    # Session status, delete tokens, data removal
│       └── logging.py           # Structured logging helpers
├── tests/
│   ├── test_sessions_router.py
│   ├── test_upload_router.py
│   ├── test_document_extractor.py
│   └── test_cleaner.py
└── requirements.txt
```

---

## Agents

### Architecture: All Agents

Every agent is built by a `build_*` factory function — a new instance is constructed per request, never reused. Agents that take a student's own words (chat, tutor, research) have a prompt-injection pre-hook. Notes, flashcard and quiz agents read documents instead, so they rely on `SOURCE_RULES`: treat the material as text, and copy numbers and conditions exactly.

```mermaid
flowchart LR
    Input --> PreHook["Pre-hook\nPromptInjectionGuardrail"]
    PreHook --> LLM["LLM\n(configured provider)"]
    LLM --> PostHook["Post-hook\nvalidate_substantive_output"]
    PostHook --> Output
```

---

### NotesAgent

**File:** `app/agents/notes_agent.py`

Produces comprehensive markdown study notes from provided content.

- Persona-adapted (micro_learning / teaching_a_kid / advanced)
- Coverage depends on the style (`NOTES_SCOPE`): short for `micro_learning` and `teaching_a_kid`, every section for `advanced`
- Format: markdown headings, bold key terms, prose + bullets

---

### ChatAgent

**File:** `app/agents/chat_agent.py`

Stateless Q&A agent grounded strictly in session notes.

- Session notes are injected into the system prompt at construction time
- Notes are loaded server-side from SQLite using `session_id` — the client does not supply notes
- Refuses to use outside knowledge — responds only from session material
- Supports `chat_reset_id`: appended to the Agno session key so a reset starts a fresh conversation history in SQLite
- Supports streaming via `agent.arun(stream=True)`

---

### FlashcardAgent

**File:** `app/agents/flashcard_agent.py`

Generates 8–12 flashcards as a JSON array.

Output format:
```json
[
  {"front": "Question or term", "back": "Answer or definition"}
]
```

---

### QuizAgent

**File:** `app/agents/quiz_agent.py`

Generates 8–10 multiple-choice questions as a JSON array.

Output format:
```json
[
  {
    "question": "Question text",
    "explanation": "Why the material settles it",
    "correct": "Right answer",
    "wrong": ["Wrong", "Wrong", "Wrong"]
  }
]
```

---

### ResearchAgent

**File:** `app/agents/research_agent.py`

Researches a topic using Tavily web search and synthesizes findings into educational prose.

- Runs 1–2 targeted searches with different query angles
- Returns `{"content": "<600+ word prose>", "sources": ["url1", ...]}`
- Used for topic-mode session creation and as the **Researcher** specialist inside TutorTeam

---

### TutorTeam

**File:** `app/agents/tutor_team.py`

A 5-member Agno Team operating in `TeamMode.route`. The coordinator silently delegates each message to exactly one specialist — no synthesis or coordinator commentary is added.

```mermaid
flowchart LR
    Message --> TopicRelevanceGuardrail
    TopicRelevanceGuardrail --> Coordinator
    Coordinator -- route --> Explainer
    Coordinator -- route --> QuizMaster
    Coordinator -- route --> ContentWriter
    Coordinator -- route --> Advisor
    Coordinator -- route --> Researcher
    Explainer & QuizMaster & ContentWriter & Advisor & Researcher --> validate_nonempty_output
    validate_nonempty_output --> SSE
```

| Specialist | When dispatched |
|------------|----------------|
| **Explainer** | Questions about session material, greetings, clarification requests |
| **QuizMaster** | "Quiz me", MCQ answers, quiz tab score sharing |
| **ContentWriter** | Flashcard/notes/quiz generation requests in chat |
| **Advisor** | Progress questions ("how am I doing?", "what should I focus on?") |
| **Researcher** | Only when the student asks to search ("look it up", "go deeper"). Queries go to Tavily and must not contain personal details |

**Key design decisions:**
- `session_state` seeded with `source_content` + `notes` at construction; `add_session_state_to_context=True` injects a `<session_state>` block into every specialist's system message
- Conversation history lives at the Team level only — member agents have no `db=`, and see it through `add_team_history_to_members`
- Team session namespace: `tutor:{session_id}:{tutor_reset_id}` — separate from workflow session rows

---

## Workflow: Session Workflow

**File:** `app/workflows/session_workflow.py`

```mermaid
flowchart LR
    A[research\ntopic sessions only] --> N[notes\nrequired]
    N --> P{{in parallel}}
    P --> F[flashcards\nif requested]
    P --> Q[quiz\nif requested]
    F & Q --> T[title]
```

**Quiz answers are checked twice.** The model writes the right answer as text (`QuizDraft`) and the server shuffles the options, because models asked for an answer position sometimes give the wrong one. `QuizChecker` then answers the quiz from the full source without seeing the key, and questions it disagrees on are dropped.

Cards and quizzes are made from the notes, except in the `advanced` style, which uses the full source.

Failures in research or notes fail the session; `_user_facing_error()` turns the reason into a message the student can act on, and the details go to the log only (or to the client when `DEBUG=true`). A failed session's text is deleted.

**Session state** is persisted to SQLite by Agno's `save_session()` in the finally block — this is automatic when `session_state` is mutated inside the step executor. Both `notes` and `source_content` are stored, so regenerate endpoints can reload them without requiring the client to re-send the original material.

---

## Routers

### Sessions Router — `app/routers/sessions.py`

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/sessions` | Creates a pending session, kicks off background pipeline, returns `{session_id, delete_token}` |
| `GET` | `/sessions/{id}` | Polls session status; returns full session data when complete |
| `POST` | `/sessions/{id}/regenerate/{section}` | Generates flashcards or quiz on demand; returns the existing ones if already made |
| `DELETE` | `/sessions/{id}` | Erases the session. Needs the `X-Delete-Token` header (403 without it, 409 while generating) |

`_guard_session()` checks that the session exists and is complete before proceeding. Returns HTTP 404 for unknown/expired session IDs and HTTP 409 if the session is still processing.

---

### Upload Router — `app/routers/upload.py`

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/sessions/upload` | Accepts a PDF or DOCX file via multipart/form-data; validates and extracts text, then returns `{session_id, delete_token}` and generates in the background |

**Validation errors:**

| Check | Error |
|-------|-------|
| Extension not `.pdf` or `.docx` | HTTP 400 |
| File size > 20 MB | HTTP 413 |
| Damaged or password-protected file | HTTP 422 with `error_kind: unreadable_file` |
| Scanned/image-only PDF (no extractable text) | HTTP 422 with `error_kind: scanned_pdf` |

---

### Chat Router — `app/routers/chat.py`

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/chat/stream` | SSE token stream for a single chat turn (floating panel) |

- Accepts `{message, tutoring_type, session_id, chat_reset_id}`
- **Notes are loaded server-side from SQLite** using `session_id` — the client does not send notes
- Builds a new `ChatAgent` per request with notes injected into the system prompt
- `chat_reset_id`: required random id (16+ characters) per browser. It keeps conversations private between people who share a session link; a new one starts fresh
- Streams tokens as `event: token` SSE events; terminates with `event: done`

---

### Tutor Router — `app/routers/tutor.py`

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/tutor/{session_id}/stream` | SSE token stream from the 5-specialist TutorTeam |

- Accepts `{message, tutoring_type, session_id, tutor_reset_id}`
- **`source_content` and `notes` are loaded from SQLite** using `session_id` (the same workflow session row written at session creation)
- Builds a `TutorTeam` per request; session namespace: `tutor:{session_id}:{tutor_reset_id}`
- Rate-limited at `RATE_LIMIT_TUTOR` (default 30/minute per IP) via `slowapi`
- Uses the fallback model, if set, when the main provider fails

#### SSE Events

| Event | Payload | Description |
|-------|---------|-------------|
| `stream_start` | `{}` | Stream opened |
| `token` | `{token: string}` | Content token from the active specialist |
| `done` | `{}` | Specialist response complete |
| `rejected` | `{reason: string}` | Off-topic message blocked by `TopicRelevanceGuardrail` |
| `error` | `{error: string}` | Unrecoverable error (both primary and fallback failed) |

---

## Content Extraction

### URL Extraction — `app/extraction/chain.py`

```mermaid
flowchart LR
    URL --> fetch["safe_fetch\npublic addresses only"]
    fetch -- PDF --> Doc["extract_document"]
    fetch -- HTML --> trafilatura["extract_markdown"]
    trafilatura -- text --> Clean["clean_extracted_content\nsource_type='url'"]
    Clean --> Return[return content]
    trafilatura -- empty --> Classify["paywall / invalid_url / unreachable / empty"]
    Classify --> ExtractionError
```

Paywall domains are classified specifically (`nytimes.com`, `wsj.com`, `ft.com`, `bloomberg.com`, `economist.com`) so the frontend can show targeted guidance.

### Document Extraction — `app/extraction/document_extractor.py`

In-memory extraction (never writes to disk) for PDF and DOCX files.

```mermaid
flowchart LR
    Bytes["file bytes (BytesIO)"] --> Detect{extension}
    Detect -- .pdf --> PdfReader
    Detect -- .docx --> DocxReader
    PdfReader -- text < 200 chars --> ScannedError["DocumentExtractionError\nscanned_pdf"]
    PdfReader -- text >= 200 chars --> Clean["clean_extracted_content\nsource_type='document'"]
    DocxReader --> Clean
    Clean -- > 50k chars --> Truncate["truncate + append marker"]
    Clean --> Return[return content]
```

### Text Cleaner — `app/extraction/cleaner.py`

Shared normalisation step applied after both URL and document extraction:

- Normalises Unicode (NFC, so 10⁵ stays 10⁵), splits ligatures, collapses whitespace
- `source_type='document'`: also strips known HTML tags. Other `<...>` text, such as `a < b` or `vector<int>`, is kept
- `source_type='url'`: preserves trafilatura markdown markup

---

## Guardrails

**File:** `app/agents/guardrails.py`

| Guardrail | Scope | Hook Type | Behaviour |
|-----------|-------|-----------|-----------|
| `PromptInjectionGuardrail` | Chat, tutor, research | pre-hook | Raises `InputCheckError` if injection patterns detected |
| `validate_substantive_output` | Notes, flashcards, quiz, research | post-hook | Raises `OutputCheckError` if response is < 20 characters |
| `TopicRelevanceGuardrail` | TutorTeam | pre-hook (Team) | Uses an LLM judge to reject messages unrelated to the session topic; emits `TeamRunError` which the router converts to a `rejected` SSE event |
| `validate_nonempty_output` | TutorTeam | post-hook (Team) | Raises `OutputCheckError` if the reply is empty (also used by the chat agent) |

---

## Model Factory

**File:** `app/agents/model_factory.py`

Resolves the configured provider to an Agno model object at runtime. Supports an optional fallback model (`AGENT_FALLBACK_MODEL`) for retry on provider errors.

---

## Personas

**File:** `app/agents/personas.py`

Three persona strings injected as the first line of every agent's system prompt:

| Key | Tone |
|-----|------|
| `micro_learning` | Concise, bullet-driven, under 2 sentences per point |
| `teaching_a_kid` | Shown as "Plain & Simple": everyday words for a child or an adult beginner |
| `advanced` | Graduate-level, precise terminology, nuance and caveats |

`NOTES_SCOPE` sets how much of the source each style keeps: short for the first two, everything for `advanced`.

---

## Configuration

All settings are read from `.env` via `pydantic-settings`:

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_PROVIDER` | `openai` | `openai` / `anthropic` / `groq` / `openrouter` |
| `AGENT_MODEL` | `gpt-4o` | Model ID for the chosen provider |
| `AGENT_API_KEY` | *(required)* | API key for the provider |
| `AGENT_FALLBACK_PROVIDER` | `""` | Optional fallback provider on rate-limit retry |
| `AGENT_FALLBACK_MODEL` | `""` | Optional fallback model ID on retry |
| `AGENT_FALLBACK_API_KEY` | `""` | API key for fallback provider (defaults to `AGENT_API_KEY`) |
| `AGENT_MAX_RETRIES` | `3` | Max retry attempts per agent call |
| `TRACE_DB_PATH` | `tmp/super_tutor_traces.db` | SQLite path for agent traces + workflow session state |
| `STATUS_DB_PATH` | `tmp/session_status.db` | SQLite path for session lifecycle status and delete tokens |
| `AGENT_BASE_URL` | `""` | Endpoint for any other OpenAI-compatible provider (required for unknown providers) |
| `CLIENT_IP_HEADER` | `""` | **Set this behind a proxy**, or all visitors share one rate limit. Use a header your proxy overwrites, e.g. `CF-Connecting-IP` |
| `RATE_LIMIT_SESSIONS` / `RATE_LIMIT_UPLOAD` | `10/minute` | Per-IP limits for creating sessions |
| `RATE_LIMIT_CHAT` / `RATE_LIMIT_TUTOR` | `30/minute` | Per-IP limits for chat messages |
| `MAX_CONCURRENT_SESSIONS` | `20` | Sessions generating at once before new ones get HTTP 429 |
| `ENABLE_AGENTOS` | `false` | Mount Agno's admin routes. They can read and delete **every** session |
| `OS_SECURITY_KEY` | `""` | Bearer token for those routes; the app refuses to start with AgentOS on and no key |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | CORS origins (comma-separated or JSON array) |
| `TAVILY_API_KEY` | *(optional)* | Required for topic-mode research and TutorTeam Researcher specialist |
| `TUTOR_HISTORY_WINDOW` | `10` | Past Team runs included in tutor conversation context |
| `AGNO_TELEMETRY` | *(unset)* | Set to `false` to disable Agno telemetry |

---

## Observability

Off by default. With `ENABLE_AGENTOS=true` and `OS_SECURITY_KEY` set, the app is wrapped with `AgentOS` (`_wrap_with_agentos` in `main.py`):

- All five agents are registered for visibility in the **AgentOS playground UI** at `https://app.agno.com`
- Agent run traces are written to SQLite (`TRACE_DB_PATH`) via the `db=` parameter injected at call time
- Session status is stored separately in `STATUS_DB_PATH`

---

## Running Locally

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# Minimum .env
cat > .env <<EOF
AGENT_PROVIDER=openai
AGENT_MODEL=gpt-4o
AGENT_API_KEY=sk-...
TAVILY_API_KEY=tvly-...
EOF

uvicorn app.main:app --reload --port 8000
```

API docs available at `http://localhost:8000/docs`.

---

## Running Tests

```bash
cd backend
pytest tests/
```
