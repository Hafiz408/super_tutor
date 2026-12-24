# Super Tutor

**AI-powered study companion** — turn any article URL, pasted text, uploaded document (PDF/DOCX), or topic description into structured study notes, interactive flashcards, a quiz, and a personal AI tutor — all tailored to your learning style.

Super Tutor is a full-stack agentic application built on [Agno](https://app.agno.com). You feed it any source of knowledge and it spins up a complete study session: persona-adapted notes, on-demand flashcards and quizzes, and a dedicated **Personal Tutor** tab backed by a 5-specialist Agno Team — no hallucinated outside knowledge. Conversation history is persisted to SQLite so the tutor remembers earlier questions across browser refreshes.

#### Links :
- Frontend : https://super-tutor.vercel.app/
- Backend : https://super-tutor.onrender.com

---

## What It Does

1. You provide a **URL**, **pasted text**, **PDF/DOCX file**, or a **topic to research**
2. The backend extracts content (fetches the URL, reads the document, or researches the topic via Tavily web search)
3. A **Notes Agent** produces comprehensive, persona-adapted study notes
4. On demand, a **Flashcard Agent** and **Quiz Agent** generate interactive study materials
5. A **Personal Tutor** tab provides a persistent multi-turn AI tutor backed by a 5-specialist Agno Team:
   - **Explainer** — answers questions grounded in the session material
   - **QuizMaster** — delivers one MCQ at a time, evaluates answers, tracks progress
   - **ContentWriter** — generates inline flashcards, notes, and quiz questions in chat
   - **Advisor** — gives personalised progress summaries and focus suggestions
   - **Researcher** — extends topics with live Tavily web search when you want to go deeper

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                     Browser (Next.js)                    │
│  /create → POST /sessions (or /sessions/upload)          │
│         → /loading (polls) → /study/id                   │
└───────────────────────────┬─────────────────────────────┘
                            │ HTTP / SSE
┌───────────────────────────▼─────────────────────────────┐
│              FastAPI Backend (Agno)                       │
│                                                          │
│  ┌──────────┐  ┌──────────┐  ┌───────────┐  ┌─────────┐  │
│  │ /sessions│  │ /sessions│  │/chat      │  │ /tutor  │  │
│  │ router   │  │ /upload  │  │/stream    │  │/{id}/   │  │
│  └────┬─────┘  └────┬─────┘  └─────┬─────┘  │stream   │  │
│       │              │              │         └────┬────┘  │
│  ┌────▼──────────────▼──────────────▼──────────────▼────┐  │
│  │              Agno Agents + Teams (per-request)        │  │
│  │  NotesAgent · ChatAgent · FlashcardAgent              │  │
│  │  QuizAgent  · ResearchAgent                           │  │
│  │  TutorTeam (Explainer · QuizMaster · ContentWriter    │  │
│  │             Advisor  · Researcher)                    │  │
│  └───────────────────────────────────────────────────────┘  │
│         │                                                │
│  ┌──────▼──────────────────────┐                        │
│  │  AI Provider (configurable) │                        │
│  │  OpenAI / Anthropic /        │                        │
│  │  Groq / OpenRouter           │                        │
│  └──────────────────────────────┘                        │
│                                                          │
│  ┌──────────────────────────────────────────────────┐    │
│  │  SQLite                                          │    │
│  │  Sessions · conversations · status               │    │
│  └──────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────┘
```

---

## Full Session Flow

```mermaid
sequenceDiagram
    participant Browser
    participant API as FastAPI /sessions
    participant WF as Session Workflow
    participant NoteA as NotesAgent
    participant ResA as ResearchAgent
    participant Extract as trafilatura / pypdf / python-docx

    Browser->>API: POST /sessions {url|topic|paste, tutoring_type}\nor POST /sessions/upload {file, tutoring_type}
    API-->>Browser: {session_id, delete_token}
    loop every 3 seconds
        Browser->>API: GET /sessions/{id}
        API-->>Browser: {status: pending}
    end

    alt URL input
        API->>Extract: fetch URL (public addresses only), parse HTML or PDF
        Extract-->>API: article text
    else Topic input
        API->>ResA: research topic (Tavily web search)
        ResA-->>API: {content, sources[]}
    else Paste input
        Note over API: content = paste_text directly
    else File upload (PDF / DOCX)
        API->>Extract: extract_document() in-memory
        Extract-->>API: document text
    end

    API->>WF: workflow.run(content, tutoring_type)
    WF->>NoteA: agent.run(input_text)
    NoteA-->>WF: markdown notes
    WF-->>API: notes + AI-generated title

    API-->>Browser: {status: complete, notes, ...}
    Browser->>Browser: localStorage.setItem(session)
    Browser->>Browser: navigate /study/{id}
```

---

## Tutoring Modes (Personas)

| Mode | Description | Best For |
|------|-------------|----------|
| **Micro Learning** | Short bullets, bold key terms, ultra-concise | Quick review, time-limited study |
| **Plain & Simple** (`teaching_a_kid`) | Everyday words, one clear comparison, short notes | Kids, beginners, non-experts |
| **Advanced** | Graduate-level depth, precise terminology, caveats | Deep technical study, expert review |

---

## On-Demand Content Generation

After a session is created, flashcards and quizzes are generated on demand:

```
POST /sessions/{id}/regenerate/flashcards
POST /sessions/{id}/regenerate/quiz
```

Both use the stored source content + tutoring type loaded from SQLite to produce persona-adapted content.

---

## In-Session Chat Agent

The **ChatAgent** is a lightweight single-agent Q&A assistant scoped to a single study session.

```
POST /chat/stream   → Server-Sent Events stream of the assistant reply
```

Key properties:

| Property | Behaviour |
|----------|-----------|
| **Grounded** | Answers only from the session's generated notes; refuses out-of-scope questions |
| **Persona-adapted** | Inherits the same tutoring mode (Micro / Kid / Advanced) as the rest of the session |
| **Server-side notes** | Notes are loaded from SQLite using `session_id` — the client does not re-send them |
| **Persistent memory** | Conversation history stored in SQLite via Agno and replayed by the agent on every request |
| **Resettable** | `chat_reset_id` is a random id per browser; a new one starts a fresh conversation |
| **Stateless construction** | A fresh agent object is built per request; the DB provides continuity, so no server-side session state is needed |
| **Guardrailed** | Prompt-injection pre-hook and substantive-output post-hook |

---

## Personal Tutor (Agno Team)

The **Personal Tutor** tab is backed by a 5-member Agno Team operating in `route` mode — the coordinator silently delegates each message to exactly one specialist.

```
POST /tutor/{session_id}/stream   → Server-Sent Events stream of the specialist's reply
```

| Specialist | Role |
|------------|------|
| **Explainer** | Answers questions grounded strictly in session material |
| **QuizMaster** | Delivers one MCQ at a time; evaluates typed answers; tracks session progress from conversation history |
| **ContentWriter** | Generates inline flashcards (markdown table), notes excerpts, and quiz questions from session material |
| **Advisor** | Reads conversation history to surface personalised progress summaries and focus suggestions |
| **Researcher** | Extends topics with live Tavily web search when the student wants external context |

Key properties:

| Property | Behaviour |
|----------|-----------|
| **Route mode** | Coordinator delegates to exactly one specialist per message — no synthesis step |
| **Topic guardrail** | `TopicRelevanceGuardrail` pre-hook rejects off-topic messages before LLM dispatch |
| **Server-side context** | `source_content` and `notes` loaded from SQLite — client sends only `{message, tutoring_type, session_id, tutor_reset_id}` |
| **Persistent history** | Team conversation stored in SQLite under namespace `tutor:{session_id}:{reset_id}` |
| **Private** | `tutor_reset_id` is a random id per browser, so people sharing a session link never share a conversation. A new id starts a fresh one |
| **Fallback model** | On provider rate-limit, switches to `AGENT_FALLBACK_MODEL` transparently |

---

## Security: Guardrails

| Guardrail | Scope | Hook Type | What It Does |
|-----------|-------|-----------|-------------|
| `PromptInjectionGuardrail` | Chat, tutor and research agents | pre-hook | Blocks common injection phrases in what a student types |
| `SOURCE_RULES` | Every agent that reads source material | instruction | Treats commands found in study material as text, not instructions; copies numbers and conditions exactly |
| `validate_substantive_output` | Notes, flashcard, quiz and research agents | post-hook | Rejects empty or suspiciously short responses |
| `TopicRelevanceGuardrail` | TutorTeam | pre-hook (Team) | Rejects off-topic messages before coordinator dispatch, using session content as judge context |
| `validate_nonempty_output` | Chat, TutorTeam | post-hook | Rejects empty replies |

Other protections: links can only reach public addresses (checked on every redirect), AI output cannot load remote images, request bodies are capped while they arrive, and only the browser that created a session can delete it.

---

## Observability

Session content is always stored in SQLite (`TRACE_DB_PATH`), and lifecycle state in `STATUS_DB_PATH`.

**AgentOS is off by default**, because its routes can read and delete every session. With `ENABLE_AGENTOS=true` and `OS_SECURITY_KEY` set:

- All five agents are registered for visibility in the [AgentOS playground UI](https://app.agno.com)
- Agent run traces are written to SQLite (`TRACE_DB_PATH`) via the `db=` parameter injected at call time

---

## Monorepo Structure

```
super_tutor/
├── backend/            # FastAPI + Agno Python backend
│   ├── app/
│   │   ├── agents/     # Agents + TutorTeam + guardrails + personas + model_factory
│   │   ├── workflows/  # Session workflow (notes pipeline)
│   │   ├── routers/    # /sessions, /sessions/upload, /chat, and /tutor endpoints
│   │   ├── extraction/ # URL extraction (trafilatura), document extraction (pypdf/docx), text cleaner
│   │   ├── models/     # Pydantic request/response models
│   │   ├── utils/      # Session status store + logging helpers
│   │   └── config.py   # Settings (env-driven)
│   ├── tests/
│   └── requirements.txt
│
├── frontend/           # Next.js 16 + TypeScript + Tailwind CSS
│   └── src/
│       ├── app/
│       │   ├── page.tsx                    # Landing page
│       │   ├── create/page.tsx             # Session creation form (URL / topic / paste / upload)
│       │   ├── loading/page.tsx            # Progress screen (polls the API)
│       │   └── study/[sessionId]/page.tsx  # Study session view
│       ├── types/session.ts                # Shared TypeScript types
│       └── hooks/useRecentSessions.ts      # Recent sessions hook
│
├── docker-compose.yml  # Local full-stack dev environment
└── README.md
```

---

## Quick Start

### Prerequisites
- Python 3.11+
- Node.js 20.9+
- API key for your chosen AI provider
- *(Optional)* Tavily API key for topic-based research sessions

### Option A — Docker Compose

```bash
# Create backend/.env first (see environment variables below), then:
docker compose up
```

Frontend at `http://localhost:3000`, backend at `http://localhost:8000`.

### Option B — Manual

#### Backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

cat > .env <<EOF
AGENT_PROVIDER=openai
AGENT_MODEL=gpt-4o
AGENT_API_KEY=sk-...
TAVILY_API_KEY=tvly-...
ALLOWED_ORIGINS=http://localhost:3000
EOF

uvicorn app.main:app --reload --port 8000
```

#### Frontend

```bash
cd frontend
npm install
echo "NEXT_PUBLIC_API_URL=http://localhost:8000" > .env.local
npm run dev
```

Open `http://localhost:3000`.

---

## Supported AI Providers

| Provider | `AGENT_PROVIDER` | Example `AGENT_MODEL` |
|----------|------------------|-----------------------|
| OpenAI | `openai` | `gpt-4o` |
| Anthropic | `anthropic` | `claude-sonnet-5-6` |
| Groq | `groq` | `llama-3.3-70b-versatile` |
| OpenRouter | `openrouter` | `openai/gpt-4o` |

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_PROVIDER` | `openai` | AI provider (`openai` / `anthropic` / `groq` / `openrouter`) |
| `AGENT_MODEL` | `gpt-4o` | Model ID for the chosen provider |
| `AGENT_API_KEY` | *(required)* | API key for the provider |
| `AGENT_FALLBACK_PROVIDER` | `""` | Optional fallback provider on rate-limit retry |
| `AGENT_FALLBACK_MODEL` | `""` | Optional fallback model ID on retry |
| `AGENT_FALLBACK_API_KEY` | `""` | API key for fallback provider (defaults to `AGENT_API_KEY`) |
| `AGENT_MAX_RETRIES` | `3` | Max retry attempts per agent call |
| `TRACE_DB_PATH` | `tmp/super_tutor_traces.db` | SQLite path for AgentOS traces + workflow session state |
| `STATUS_DB_PATH` | `tmp/session_status.db` | SQLite path for session lifecycle status and delete tokens |
| `AGENT_BASE_URL` | `""` | Endpoint for any other OpenAI-compatible provider (required for unknown providers) |
| `CLIENT_IP_HEADER` | `""` | **Set this behind a proxy**, or all visitors share one rate limit. Use a header your proxy overwrites, e.g. `CF-Connecting-IP` |
| `RATE_LIMIT_SESSIONS` / `RATE_LIMIT_UPLOAD` | `10/minute` | Per-IP limits for creating sessions |
| `RATE_LIMIT_CHAT` / `RATE_LIMIT_TUTOR` | `30/minute` | Per-IP limits for chat messages |
| `MAX_CONCURRENT_SESSIONS` | `20` | Sessions generating at once before new ones get HTTP 429 |
| `ENABLE_AGENTOS` | `false` | Mount Agno's admin routes. They can read and delete **every** session |
| `OS_SECURITY_KEY` | `""` | Bearer token for those routes; the app refuses to start with AgentOS on and no key |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | CORS origins (comma-separated or JSON array) |
| `TAVILY_API_KEY` | *(optional)* | Required for topic-mode research and Researcher specialist |
| `TUTOR_HISTORY_WINDOW` | `10` | Number of past Team runs included in tutor conversation context |
| `AGNO_TELEMETRY` | *(unset)* | Set to `false` to disable Agno telemetry |

---

## Before you deploy

1. **Keep `ENABLE_AGENTOS` off** unless you need the control plane, and set `OS_SECURITY_KEY` if you turn it on.
2. **Put both SQLite files on a persistent disk** (`TRACE_DB_PATH`, `STATUS_DB_PATH`). On hosts with a temporary filesystem, every redeploy or restart erases all sessions.
3. **Set `CLIENT_IP_HEADER`** to the header your host uses for the real visitor address.
4. **Set a monthly spending limit with your AI provider.** There are no accounts, so per-IP limits are the only cap on use.
5. **Deploy the backend and frontend together.** The upload response and the required conversation ids changed in the same release.
6. Run one backend process. Background jobs and rate limits live in memory.

---

## Further Reading

- [Backend README](./backend/README.md) — agents, workflows, API reference, observability
- [Frontend README](./frontend/README.md) — pages, data flow, localStorage, SSE handling
