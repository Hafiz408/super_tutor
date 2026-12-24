"use client";
import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { clearSessionStorage, readDeleteToken, readJson, writeJson } from "@/app/storage";

const STORAGE_KEY = "super_tutor_recent_sessions";
const CHANGE_EVENT = "super_tutor_recent_sessions_changed";
const MAX_SESSIONS = 50;

export interface StoredSession {
  session_id: string;
  source_title: string;
  tutoring_type: string;
  session_type: string;
  saved_at: string;
}

function readFromStorage(): StoredSession[] {
  const stored = readJson<StoredSession[]>(STORAGE_KEY, []);
  return Array.isArray(stored) ? stored : [];
}

function writeToStorage(sessions: StoredSession[]): void {
  writeJson(STORAGE_KEY, sessions);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange); // other tabs
  window.addEventListener(CHANGE_EVENT, onChange); // this tab
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

// Snapshots must be referentially stable, so compare by JSON string.
const getSnapshot = () => JSON.stringify(readFromStorage());
const getServerSnapshot = () => "[]";

export function useRecentSessions() {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const sessions = useMemo<StoredSession[]>(() => JSON.parse(raw), [raw]);
  const [evictionToast, setEvictionToast] = useState(false);
  const evictionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (evictionTimerRef.current) clearTimeout(evictionTimerRef.current);
    };
  }, []);

  const saveSession = useCallback((entry: Omit<StoredSession, "saved_at">) => {
    // Remove duplicate (same session_id) if already saved
    const others = readFromStorage().filter((s) => s.session_id !== entry.session_id);
    const next = [{ ...entry, saved_at: new Date().toISOString() }, ...others];
    writeToStorage(next.slice(0, MAX_SESSIONS));

    const evicted = next.slice(MAX_SESSIONS);
    if (evicted.length > 0) {
      // Local data only — the session still exists on the server, so keep the token to delete it later
      evicted.forEach((s) => clearSessionStorage(s.session_id, { keepDeleteToken: true }));
      setEvictionToast(true);
      if (evictionTimerRef.current) clearTimeout(evictionTimerRef.current);
      evictionTimerRef.current = setTimeout(() => setEvictionToast(false), 3000);
    }
  }, []);

  /** Drop a session from this browser only. */
  const forgetSession = useCallback((session_id: string) => {
    writeToStorage(readFromStorage().filter((s) => s.session_id !== session_id));
    clearSessionStorage(session_id);
  }, []);

  /**
   * Delete a session everywhere if this browser created it, otherwise just remove it from this device.
   * Returns a message to show when nothing was removed, or null on success.
   */
  const removeSession = useCallback(async (session_id: string): Promise<string | null> => {
    const token = readDeleteToken(session_id);
    if (token) {
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/sessions/${session_id}`, {
          method: "DELETE",
          headers: { "X-Delete-Token": token },
        });
        if (res.status === 409) return "That session is still being created. Try deleting it again in a minute.";
        // 403 (not ours) and 404 (already gone): nothing left to do on the server
        if (!res.ok && res.status !== 403 && res.status !== 404) {
          return "That session couldn't be deleted. Please try again in a moment.";
        }
      } catch {
        return "That session couldn't be deleted. Check your connection and try again.";
      }
    }
    forgetSession(session_id);
    return null;
  }, [forgetSession]);

  return { sessions, saveSession, forgetSession, removeSession, evictionToast };
}
