// localStorage can be corrupt, full, or blocked (private mode) — never let it throw.

export function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage blocked — the app still works from memory/backend
  }
}

/** Unguessable, so people who open the same session link don't end up in one conversation. */
export function newConversationId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** This browser's conversation id for `key`, created on first use. */
export function conversationId(key: string): string {
  try {
    const stored = localStorage.getItem(key);
    if (stored && stored.length >= 16) return stored;
    const id = newConversationId();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return newConversationId();
  }
}

const SESSION_KEYS = ["session", "chat", "chat_reset_id", "tutor_history", "tutor_intro_seen", "tutor_reset_id", "quiz_progress"];

const deleteTokenKey = (sessionId: string) => `delete_token:${sessionId}`;

/** Proof that this browser created the session; the backend requires it to delete one. */
export const readDeleteToken = (sessionId: string) => readJson<string | null>(deleteTokenKey(sessionId), null);
export const writeDeleteToken = (sessionId: string, token: string) => writeJson(deleteTokenKey(sessionId), token);

/** Remove what this browser stores about one session, optionally keeping the right to delete it later. */
export function clearSessionStorage(sessionId: string, { keepDeleteToken = false } = {}): void {
  try {
    SESSION_KEYS.forEach((k) => localStorage.removeItem(`${k}:${sessionId}`));
    if (!keepDeleteToken) localStorage.removeItem(deleteTokenKey(sessionId));
  } catch {
    // Storage blocked — nothing to clear
  }
}

// ---------------------------------------------------------------------------
// Create-form draft — lets "Try again" restore what the user typed.
// Kept in sessionStorage (this tab only), never in the URL.
// ---------------------------------------------------------------------------

const DRAFT_KEY = "create_draft";

export function readDraft<T>(): Partial<T> {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function writeDraft(draft: object): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Losing the draft is acceptable
  }
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage blocked — nothing to clear
  }
}
