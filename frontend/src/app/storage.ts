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

const SESSION_KEYS = ["session", "chat", "chat_reset_id", "tutor_history", "tutor_intro_seen", "tutor_reset_id"];

/** Remove everything this browser stores about one session. */
export function clearSessionStorage(sessionId: string): void {
  try {
    SESSION_KEYS.forEach((k) => localStorage.removeItem(`${k}:${sessionId}`));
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
