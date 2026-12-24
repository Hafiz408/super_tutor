# Super Tutor — Frontend

Next.js 16 (App Router) frontend for Super Tutor. Provides the session creation form (URL, topic, paste, or file upload), a progress screen that polls the backend, and an interactive study view with notes, flashcards, quiz, a grounded chat panel, and a Personal Tutor tab backed by a 5-specialist Agno Team.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript |
| Styling | Tailwind CSS |
| Markdown rendering | react-markdown + remark-gfm |
| Session persistence | `localStorage` (client-side only) |
| Backend communication | `fetch` (JSON polling, and streamed SSE bodies for chat and tutor) |

---

## Directory Layout

```
frontend/src/
├── app/
│   ├── layout.tsx                    # Root layout (nav, global styles)
│   ├── page.tsx                      # Landing page — hero + feature cards + recent sessions
│   ├── errors.ts                     # User-facing error messages (error_kind and HTTP failures)
│   ├── storage.ts                    # Safe localStorage helpers + create-form draft
│   ├── hooks/
│   │   └── useRecentSessions.ts      # Recent sessions hook (localStorage-backed)
│   ├── create/
│   │   └── page.tsx                  # Session creation form (URL / topic / paste / upload tabs)
│   ├── loading/
│   │   └── page.tsx                  # Progress screen (polls GET /sessions/{id})
│   └── study/
│       └── [sessionId]/
│           └── page.tsx              # Study session view (notes / flashcards / quiz / chat)
└── types/
    └── session.ts                    # Shared TypeScript types for all session data
```

---

## Pages

### Landing Page — `/`

**File:** `src/app/page.tsx`

- Displays a hero section with a CTA to `/create`
- Shows three tutoring mode feature cards
- Lists up to 50 sessions from `localStorage` (via `useRecentSessions`)
- Removing a session asks for a second press. If this browser created it (it holds a `delete_token`), the session is also deleted from the server via `DELETE /sessions/{id}` with `X-Delete-Token`; otherwise it is only removed from this device

---

### Create Page — `/create`

**File:** `src/app/create/page.tsx`

The session creation form. Handles four input modes:

| Tab | Input | Endpoint |
|-----|-------|----------|
| **Web link** | URL (`https://` is added if missing) | `POST /sessions` |
| **Topic** | Description, 10–1,000 characters | `POST /sessions` |
| **Paste text** | 50–200,000 characters | `POST /sessions` |
| **Upload file** | PDF or DOCX, max 20 MB | `POST /sessions/upload` (multipart) |

All four return `{session_id, delete_token}`, store the token locally and then navigate to `/loading`.

**Error recovery:** If the request itself fails, the form keeps everything the user entered and shows the actual cause (offline, rate limited, invalid input, server error). If generation fails later, "Try again" on the loading page returns to `/create?error=<kind>` and the form is restored from a draft in `sessionStorage` (the selected file is held in memory, so it is lost on a full page reload).

---

### Loading Page — `/loading`

**File:** `src/app/loading/page.tsx`

Polls `GET /sessions/{id}` every 3 seconds.

| Response | Behaviour |
|----------|-----------|
| `pending` | Keep polling; progress messages advance on a timer |
| `complete` | Cache the session in `localStorage`, go to `/study/{id}` |
| `failed` | Show the message for `error_kind`, offer "Try again" |
| 404 | "Session not found" |
| 5xx, 429, network error | Treated as temporary; keep polling |
| Nothing after 5 minutes | Offer "Keep waiting"; the session stays in Recent sessions |

**Progress bar:** Steps come from `buildProgressSteps()`, based on the `input_mode`, `generate_flashcards` and `generate_quiz` query parameters. They are an estimate, not live backend progress.

---

### Study Page — `/study/[sessionId]`

**File:** `src/app/study/[sessionId]/page.tsx`

The main study view, loaded from `localStorage`, falling back to `GET /sessions/{id}`. Four tabs plus an optional chat panel.

Notes and flashcards can be shared (copy link) and printed; the print stylesheet shows each card with its answer. AI output renders maths with KaTeX and never loads images.

```mermaid
flowchart TD
    A[Load session from localStorage,\nthen backend] --> B{session found?}
    B -- No --> C[Show error + link to /create]
    B -- Yes --> D[Render study view]
    D --> E{Active tab}
    E -- Notes --> F[ReactMarkdown prose view]
    E -- Flashcards --> G{flashcards exist?}
    E -- Quiz --> H{quiz exists?}
    G -- Yes --> I[Flip-card grid]
    G -- No --> J[Generate Flashcards button\nPOST /sessions/id/regenerate/flashcards]
    H -- Yes --> K[Interactive quiz\nanswering → reviewing phases]
    H -- No --> L[Generate Quiz button\nPOST /sessions/id/regenerate/quiz]
    D --> M[Floating chat bubble]
    M --> N[Sliding chat panel\nPOST /chat/stream SSE]
```

#### Tabs

| Tab | Content | Generation |
|-----|---------|-----------|
| **Notes** | Markdown rendered with `react-markdown` | Generated during session creation |
| **Flashcards** | Flip-card grid (8–12 cards) | On-demand via `POST /sessions/{id}/regenerate/flashcards` |
| **Quiz** | Multiple-choice, question-by-question with explanations, then review | On-demand via `POST /sessions/{id}/regenerate/quiz` |
| **Tutor** | Persistent multi-turn chat with a 5-specialist Agno Team | Live via `POST /tutor/{id}/stream` |

#### Chat Panel (floating)

- Floating button (bottom-right) toggles a slide-in panel; hidden on the Tutor tab
- Opens with a persona-adapted greeting (`chat_intro` from `SessionResult`)
- Streams tokens from `POST /chat/stream` using `ReadableStream` + `TextDecoder`
- Sends only `{message, tutoring_type, session_id, chat_reset_id?}` — notes are loaded server-side from SQLite, not sent by the client
- "Reset chat" button generates a new `chat_reset_id` so the backend starts a fresh conversation history
- Chat history is persisted to `localStorage` as `chat:{sessionId}` and displayed client-side

#### Tutor Tab

- Dedicated full-panel chat interface (not the floating bubble)
- Streams tokens from `POST /tutor/{session_id}/stream` using `ReadableStream` + `TextDecoder`
- Sends only `{message, tutoring_type, session_id, tutor_reset_id}` — source content and notes are loaded server-side
- Shows the persona-adapted `chat_intro` as the first message (no backend call)
- `tutor_reset_id` is persisted in `localStorage` (`tutor_reset_id:{sessionId}`); changing it starts a fresh conversation in SQLite without losing old history rows
- "Go over it with the tutor" sends the first-try score and every missed question; "Practise the N I missed" replays only those
- Tutor history is persisted to `localStorage` as `tutor_history:{sessionId}`
- Handles SSE events: `stream_start`, `token`, `done`, `rejected` (off-topic guardrail), `error`

---

## Data Flow

```mermaid
flowchart LR
    Create["Create Page\n/create"] -- POST /sessions\nor POST /sessions/upload --> API
    API -- session_id --> Loading["Loading Page\n/loading"]
    Loading -- poll GET /sessions/id --> API
    API -- status: complete\nSessionResult --> Loading
    Loading -- localStorage.setItem --> LS[(localStorage)]
    Loading -- navigate --> Study["Study Page\n/study/id"]
    Study -- localStorage.getItem --> LS
    Study -- POST regenerate --> API
    Study -- POST chat/stream --> API
```

**Why `localStorage`?**
Session data is stored client-side so the study page loads instantly without a round-trip. If it is missing (another device, cleared storage), the page fetches it from the backend.

---

## State Management

There is no global state library. State lives in:

| Store | Contents | TTL |
|-------|----------|-----|
| `localStorage: session:{id}` | Full `SessionResult` | Until cleared by browser / user |
| `localStorage: chat:{id}` | Floating chat history array (display only) | Until cleared by browser / user |
| `localStorage: tutor_history:{id}` | Tutor tab conversation history | Until cleared by browser / user |
| `localStorage: tutor_reset_id:{id}` | Active `tutor_reset_id` for conversation namespacing | Until cleared by browser / user |
| `localStorage: quiz_progress:{id}` | Answers and position in the quiz | Until the session is removed |
| `localStorage: delete_token:{id}` | Token required to delete the session from the server | Until the session is removed; kept on eviction |
| `sessionStorage: create_draft` | Last submitted create form, for "Try again" | Until the session completes or the tab closes |
| `localStorage: super_tutor_recent_sessions` | Last 50 session stubs | Managed by `useRecentSessions` hook |
| React `useState` | UI-only state (active tab, quiz phase, chat open, tutor streaming) | Page lifetime |

### useRecentSessions Hook

**File:** `src/app/hooks/useRecentSessions.ts`

Maintains a list of up to 5 recent session stubs. On each `saveSession()` call:
1. Deduplicates by `session_id`
2. Prepends the new entry
3. Evicts the oldest if `> 5` entries, clearing its local data except `delete_token` (the server copy and its link keep working)
4. Shows a toast notification when eviction occurs

---

## TypeScript Types

**File:** `src/types/session.ts`

Key types shared across all pages:

```typescript
type TutoringType = "micro_learning" | "teaching_a_kid" | "advanced";
type SessionType = "url" | "topic" | "paste" | "upload";

interface SessionResult {
  session_id: string;
  source_title: string;
  tutoring_type: TutoringType;
  session_type: SessionType;
  sources?: string[];        // Research sources for topic sessions
  notes: string;             // Markdown
  flashcards: Flashcard[];
  quiz: QuizQuestion[];
  chat_intro: string;        // Persona-adapted greeting shown as first chat bubble
  errors?: Record<string, string>; // Per-section errors e.g. { flashcards: "..." }
}

interface Flashcard { front: string; back: string; }
interface QuizQuestion { question: string; options: string[]; answer_index: number; explanation?: string; }
```

#### buildProgressSteps

```typescript
function buildProgressSteps(
  inputMode: "url" | "topic" | "paste" | "upload",
  generateFlashcards: boolean,
  generateQuiz: boolean,
): string[]
```

Returns an ordered list of progress messages for the loading page, matching the server-side workflow step order.

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `NEXT_PUBLIC_API_URL` | Yes | Base URL of the backend API, e.g. `http://localhost:8000` |

---

## Running Locally

```bash
cd frontend
npm install
echo "NEXT_PUBLIC_API_URL=http://localhost:8000" > .env.local
npm run dev
```

Open `http://localhost:3000`.

---

## Building for Production

```bash
npm run build
npm start
```

---

## Testing

```bash
npx tsc --noEmit && npm run lint

# UI tests with a mocked API (no backend or AI key needed)
npx playwright install chromium
NEXT_PUBLIC_API_URL=http://localhost:8101 npm run build
npx next start -p 3101 &
PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test tests/ui.spec.ts
```

`tests/tutor-quiz.spec.ts` runs against a live backend and is skipped unless `PLAYWRIGHT_E2E=1`.
