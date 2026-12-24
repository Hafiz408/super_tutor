"use client";
import { Suspense, useEffect, useState, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { buildProgressSteps, SessionPollResponse, SessionType } from "@/types/session";
import { errorLabel } from "@/app/errors";
import { clearDraft, readJson, writeJson } from "@/app/storage";
import { useRecentSessions } from "@/app/hooks/useRecentSessions";

const POLL_INTERVAL_MS = 3000;   // check backend every 3 seconds
const STEP_ADVANCE_MS = 15000;   // advance fake progress message every 15 seconds
const TIMEOUT_MS = 5 * 60 * 1000; // give up after 5 minutes

function LoadingContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const sessionId = searchParams.get("session_id");
  const inputMode = (searchParams.get("input_mode") ?? "url") as SessionType;
  const generateFlashcards = searchParams.get("generate_flashcards") === "true";
  const generateQuiz = searchParams.get("generate_quiz") === "true";

  const steps = buildProgressSteps(inputMode, generateFlashcards, generateQuiz);

  const [stepIndex, setStepIndex] = useState(0);
  const [error, setError] = useState<{ kind: string; title: string; body: string; details?: string } | null>(null);

  const stepTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [attempt, setAttempt] = useState(0); // bumped by "Keep waiting" to restart polling
  const { forgetSession } = useRecentSessions();

  useEffect(() => {
    if (!sessionId) {
      router.replace("/create");
      return;
    }

    // Fast path: session already completed in a previous tab/visit
    if (readJson(`session:${sessionId}`, null)) {
      router.replace(`/study/${sessionId}`);
      return;
    }

    const startTime = Date.now();
    const controller = new AbortController();
    const { signal } = controller;
    const apiUrl = process.env.NEXT_PUBLIC_API_URL;

    // Cycle through progress steps every STEP_ADVANCE_MS.
    // Stops advancing at the last step so the message stays stable once reached.
    stepTimerRef.current = setInterval(() => {
      setStepIndex((i) => (i + 1 < steps.length ? i + 1 : i));
    }, STEP_ADVANCE_MS);

    async function poll() {
      if (signal.aborted) return;

      if (Date.now() - startTime > TIMEOUT_MS) {
        clearInterval(stepTimerRef.current!);
        setError({
          kind: "still_working",
          title: "This is taking longer than expected",
          body: "Your session is still being prepared. You can keep waiting, or come back later from “Recent sessions” on the home page.",
        });
        return;
      }

      try {
        const res = await fetch(`${apiUrl}/sessions/${sessionId}`, { signal });

        if (res.status === 404) {
          clearInterval(stepTimerRef.current!);
          forgetSession(sessionId!);
          setError({
            kind: "not_found",
            title: "Session not found",
            body: "It may have been deleted or expired. Please create a new one.",
          });
          return;
        }
        // 5xx / 429 are usually temporary — the catch below keeps polling until the timeout
        if (!res.ok) throw new Error(`Poll failed: ${res.status}`);

        const data: SessionPollResponse = await res.json();

        if (data.status === "complete") {
          clearInterval(stepTimerRef.current!);
          // Strip the lifecycle `status` field before caching as SessionResult
          const { status: _status, ...sessionData } = data;
          writeJson(`session:${sessionId}`, sessionData);
          clearDraft();
          setStepIndex(steps.length - 1);
          setTimeout(() => router.push(`/study/${sessionId}`), 400);
          return;
        }

        if (data.status === "failed") {
          clearInterval(stepTimerRef.current!);
          forgetSession(sessionId!); // nothing to come back to
          const label = errorLabel(data.error_kind);
          setError({
            kind: data.error_kind,
            ...label,
            details: data.error_message || undefined,
          });
          return;
        }

        // status === "pending" — schedule next poll
        if (!signal.aborted) setTimeout(poll, POLL_INTERVAL_MS);
      } catch (err) {
        // AbortError means the effect cleaned up (unmount/StrictMode) — stop silently
        if ((err as Error).name === "AbortError") return;
        // Network error — keep retrying; the backend may be briefly unavailable
        if (!signal.aborted) setTimeout(poll, POLL_INTERVAL_MS);
      }
    }

    poll();

    return () => {
      controller.abort();
      clearInterval(stepTimerRef.current!);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, attempt]);

  const progressPercent =
    steps.length > 1
      ? Math.round(10 + (stepIndex / (steps.length - 1)) * 85)
      : 50;

  // Error state — inline, with retry options
  if (error) {
    return (
      <main className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] p-8">
        <div role="alert" className="flex flex-col items-center text-center gap-5 max-w-sm">
          <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center shrink-0">
            <svg
              className="w-6 h-6 text-red-500"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
            >
              <circle cx="12" cy="12" r="10" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4m0 4h.01" />
            </svg>
          </div>

          <div>
            <p className="font-semibold text-zinc-900 text-base">{error.title}</p>
            <p className="text-sm text-zinc-500 mt-1.5">{error.body}</p>
            {error.details && (
              <p className="text-xs text-zinc-500 mt-2 break-words line-clamp-3">
                {error.details}
              </p>
            )}
          </div>

          <div className="flex gap-3 flex-wrap justify-center">
            {error.kind === "still_working" ? (
              <button
                onClick={() => { setError(null); setAttempt((n) => n + 1); }}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                Keep waiting
              </button>
            ) : error.kind !== "not_found" && (
              <button
                onClick={() => router.push(`/create?error=${error.kind}`)}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                Try again
              </button>
            )}
            <button
              onClick={() => router.push("/create")}
              className="px-4 py-2 text-sm font-medium text-zinc-600 bg-zinc-100 hover:bg-zinc-200 rounded-lg transition-colors"
            >
              {error.kind === "not_found" ? "New session" : "Start over"}
            </button>
            {error.kind === "still_working" && (
              <Link href="/" className="px-4 py-2 text-sm font-medium text-zinc-600 hover:text-zinc-900">
                Home
              </Link>
            )}
          </div>
        </div>
      </main>
    );
  }

  // Progress state
  return (
    <main className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] p-8">
      {/* Thin progress bar at top */}
      <div className="fixed top-14 left-0 right-0 h-0.5 bg-zinc-100">
        <div
          className="h-full bg-blue-600 transition-all duration-1000 ease-in-out"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      <div role="status" className="flex flex-col items-center text-center gap-4">
        <span className="spinner" aria-hidden="true" />
        <p className="text-base font-medium text-zinc-900">{steps[stepIndex]}</p>
        <p className="text-sm text-zinc-500">This usually takes 30–60 seconds</p>
      </div>
    </main>
  );
}

export default function LoadingPage() {
  return (
    <Suspense>
      <LoadingContent />
    </Suspense>
  );
}
