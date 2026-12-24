"use client";
import { useState } from "react";
import Link from "next/link";
import { useRecentSessions } from "@/app/hooks/useRecentSessions";
import { readDeleteToken } from "@/app/storage";

const FEATURES = [
  {
    id: "micro_learning",
    title: "Micro Learning",
    body: "Short, punchy bullets. Just the essentials, fast.",
    icon: "⚡",
  },
  {
    id: "teaching_a_kid",
    title: "Plain & Simple",
    body: "Everyday words and comparisons. Good for kids, beginners and non-experts.",
    icon: "🎯",
  },
  {
    id: "advanced",
    title: "Advanced",
    body: "Full technical depth for graduate-level understanding.",
    icon: "🎓",
  },
];

export default function LandingPage() {
  const { sessions, removeSession } = useRecentSessions();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [confirmLabel, setConfirmLabel] = useState("Yes, delete");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Deleting is permanent, so it takes a second, visible step.
  // Sessions opened from someone else's link can only be removed from this device.
  function askToDelete(id: string) {
    setConfirmLabel(readDeleteToken(id) ? "Yes, delete" : "Remove from this device");
    setConfirmingId(id);
  }

  async function handleDelete(id: string) {
    setConfirmingId(null);
    setDeleteError(await removeSession(id));
  }

  return (
    <main className="max-w-3xl mx-auto px-5 flex flex-col" style={{ minHeight: "calc(100vh - 96px)" }}>
      <title>Super Tutor</title>
      {/* Recent sessions */}
      {sessions.length > 0 && (
        <section className="py-6 border-b border-zinc-100">
          <h2 className="text-sm font-semibold text-zinc-500 uppercase tracking-wide mb-3">
            Your sessions
          </h2>
          {deleteError && (
            <p role="alert" className="text-sm text-red-700 mb-3">
              {deleteError}
            </p>
          )}
          <div className="flex flex-col gap-2">
            {sessions.map((s) => (
              <div key={s.session_id} className="group relative flex items-center border border-zinc-200 rounded-xl bg-white hover:border-zinc-300 hover:bg-zinc-50 transition-colors">
                <Link
                  href={`/study/${s.session_id}`}
                  className="flex flex-1 items-center justify-between px-4 py-3 min-w-0"
                >
                  <span className="text-sm font-medium text-zinc-900 truncate max-w-[70%]">
                    {s.source_title}
                  </span>
                  <span className="text-xs text-zinc-500 shrink-0 ml-3">
                    {new Date(s.saved_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  </span>
                </Link>
                {confirmingId === s.session_id ? (
                  <span
                    className="shrink-0 mr-2 flex items-center gap-1 text-sm"
                    onKeyDown={(e) => e.key === "Escape" && setConfirmingId(null)}
                  >
                    <button
                      onClick={() => handleDelete(s.session_id)}
                      aria-label={`${confirmLabel}: ${s.source_title}`}
                      className="min-h-9 px-3 rounded-lg font-medium bg-red-700 text-white hover:bg-red-800"
                    >
                      {confirmLabel}
                    </button>
                    <button autoFocus onClick={() => setConfirmingId(null)} className="min-h-9 px-3 rounded-lg text-zinc-700 hover:bg-zinc-100">
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    onClick={() => askToDelete(s.session_id)}
                    aria-label={`Delete ${s.source_title}`}
                    className="shrink-0 mr-2 min-h-9 px-3 rounded-lg text-sm text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100"
                  >
                    Delete
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {/* Hero — flex-1 so it grows to fill available space and centers its content */}
      <section className="flex-1 flex flex-col items-center justify-center text-center py-10">
        <p className="text-xs font-semibold text-blue-600 uppercase tracking-widest mb-3">
          AI-powered study companion
        </p>
        <h1 className="text-4xl sm:text-5xl font-bold text-zinc-900 leading-tight tracking-tight max-w-xl">
          Turn anything you read into a complete study session
        </h1>
        <p className="text-base text-zinc-500 max-w-md mt-5 leading-relaxed">
          Give Super Tutor a web link, a topic, a PDF or Word file, or pasted text.
          Get structured notes, flashcards, a quiz and a personal tutor — tailored
          to how you like to learn.
        </p>
        <Link
          href="/create"
          className="mt-7 inline-flex items-center px-6 py-3 bg-blue-600 text-white font-medium rounded-xl hover:bg-blue-700 transition-colors"
        >
          Start studying →
        </Link>
      </section>

      {/* Feature cards */}
      <section className="py-6 border-t border-zinc-100">
        <h2 className="text-center text-xl font-semibold text-zinc-900 mb-5">
          Three ways to learn
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {FEATURES.map((card) => (
            <Link
              key={card.id}
              href={`/create?style=${card.id}`}
              className="border border-zinc-200 rounded-xl p-5 bg-white hover:border-blue-500 transition-colors"
            >
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl" aria-hidden="true">{card.icon}</span>
                <h3 className="font-semibold text-zinc-900 text-sm">{card.title}</h3>
              </div>
              <p className="text-sm text-zinc-500 leading-relaxed">{card.body}</p>
            </Link>
          ))}
        </div>
      </section>

    </main>
  );
}
