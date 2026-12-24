"use client";
import { useCallback, useEffect, useState, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { SessionResult, TutoringType } from "@/types/session";
import { useRecentSessions } from "@/app/hooks/useRecentSessions";
import { ApiError, describeFailure, messageOf } from "@/app/errors";
import { conversationId, newConversationId, readJson, writeJson } from "@/app/storage";

const MODE_LABELS: Record<TutoringType, string> = {
  micro_learning: "Micro Learning",
  teaching_a_kid: "Plain & Simple",
  advanced: "Advanced",
};

type ChatMessage = { role: "user" | "assistant"; content: string };

/** Inline-only markdown (bold, italics, code) — safe inside buttons and headings. */
// Markdown joins single line breaks, which runs a tutor question's A) B) C) D) into one paragraph.
const splitOptions = (text: string) => text.replace(/\n(?=\**[A-D][).])/g, "  \n");

// Tell "$5 and $10" from maths by Pandoc's rule: a formula has no space just inside its dollar signs,
// and no digit right after the closing one. Other dollar signs are escaped; code is left alone.
const escapeMoney = (text: string) =>
  text.replace(
    /`[^`]*`|\\\$|\$\$[\s\S]*?\$\$|\$(?!\s)[^$\n]*?[^\s$]\$(?!\d)|\$/g,
    (match) => (match === "$" ? "\\$" : match),
  );

// Inside a card or option, "1) ..." is text, not the start of a list.
const keepNumbers = (text: string) => text.replace(/^(\s*\d+)([.)])(?=\s)/gm, "$1\\$2");

/**
 * AI output. Images are dropped: text hidden in a study source could make the model emit an
 * image URL that carries session content to someone else's server as soon as it renders.
 */
function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      disallowedElements={["img"]}
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
        ),
        table: ({ children }) => (
          <div className="overflow-x-auto"><table>{children}</table></div>
        ),
      }}
    >
      {escapeMoney(children)}
    </ReactMarkdown>
  );
}

function InlineMd({ children }: { children: string }) {
  return (
    <span className="whitespace-pre-line">
      <ReactMarkdown
        remarkPlugins={[remarkMath]}
        rehypePlugins={[rehypeKatex]}
        disallowedElements={["img", "a"]} // cards and options are buttons: no links inside
        unwrapDisallowed
        components={{ p: "span" }}
      >
        {keepNumbers(escapeMoney(children))}
      </ReactMarkdown>
    </span>
  );
}

interface QuizProgress {
  answers: (number | null)[];
  currentQ: number;
  phase: "answering" | "reviewing";
  firstTry?: (number | null)[] | null;
}

function showLatestQuestion(log: HTMLDivElement | null) {
  const questions = log?.querySelectorAll<HTMLElement>('[data-role="user"]');
  if (!log || !questions?.length) return;
  // Runs on every streamed token: once the student scrolls, leave them be until the next question.
  if (log.dataset.question !== String(questions.length)) {
    log.dataset.question = String(questions.length);
    delete log.dataset.scrolled;
  }
  if (!log.dataset.scrolled) log.scrollTop = questions[questions.length - 1].offsetTop - 12;
}

const markScrolled = (e: React.SyntheticEvent<HTMLElement>) => {
  e.currentTarget.dataset.scrolled = "true";
};
const scrollWatchers = { onWheel: markScrolled, onTouchMove: markScrolled, onPointerDown: markScrolled, onKeyDown: markScrolled };

type Tab = "notes" | "flashcards" | "quiz" | "tutor";

const TAB_ICONS: Record<Tab, React.ReactNode> = {
  notes: (
    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5.586a1 1 0 0 1 .707.293l5.414 5.414a1 1 0 0 1 .293.707V19a2 2 0 0 1-2 2z" />
    </svg>
  ),
  flashcards: (
    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <rect x="2" y="7" width="20" height="14" rx="2" strokeLinecap="round" strokeLinejoin="round" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M16 3H8a2 2 0 0 0-2 2v2h12V5a2 2 0 0 0-2-2z" />
    </svg>
  ),
  quiz: (
    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <circle cx="12" cy="12" r="10" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 17h.01" />
    </svg>
  ),
  tutor: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5 shrink-0">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l9-5-9-5-9 5 9 5z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-6.824-2.998 12.078 12.078 0 01.665-6.479L12 14z" />
    </svg>
  ),
};

const TAB_LABELS: Record<Tab, string> = {
  notes: "Notes",
  flashcards: "Flashcards",
  quiz: "Quiz",
  tutor: "Tutor",
};

export default function StudyPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const router = useRouter();

  const [session, setSession] = useState<SessionResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("notes");

  const [currentQ, setCurrentQ] = useState(0);
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  // Answers from the first full run. Practising fixes mistakes, but they still happened.
  const [firstTry, setFirstTry] = useState<(number | null)[] | null>(null);
  const [quizPhase, setQuizPhase] = useState<"answering" | "reviewing">("answering");
  const [flippedCards, setFlippedCards] = useState<Set<number>>(new Set());

  const [generatingFlashcards, setGeneratingFlashcards] = useState(false);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [flashcardError, setFlashcardError] = useState<string | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);

  const { saveSession, evictionToast } = useRecentSessions();

  const MAX_MESSAGES = 20; // 10 user + 10 assistant exchanges
  const TUTOR_MAX_MESSAGES = 50; // 25 user + 25 assistant exchanges

  const [linkCopied, setLinkCopied] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>(() => readJson(`chat:${sessionId}`, []));
  const [chatResetId, setChatResetId] = useState<string>(() => conversationId(`chat_reset_id:${sessionId}`));
  const [chatInput, setChatInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);

  const chatLogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bubbleRef = useRef<HTMLButtonElement>(null);
  const questionRef = useRef<HTMLParagraphElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const scoreRef = useRef<HTMLHeadingElement>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);

  // Tutor tab state — independent of existing floating chat panel
  const [tutorHistory, setTutorHistory] = useState<ChatMessage[]>(() => readJson(`tutor_history:${sessionId}`, []));

  const [isTutorStreaming, setIsTutorStreaming] = useState(false);
  const [tutorInput, setTutorInput] = useState("");
  const [tutorResetId, setTutorResetId] = useState<string>(() => conversationId(`tutor_reset_id:${sessionId}`));
  const tutorReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const tutorLogRef = useRef<HTMLDivElement>(null);
  const tutorTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Cancel any in-flight streams on unmount to release network connections.
  useEffect(() => {
    return () => {
      readerRef.current?.cancel();
      tutorReaderRef.current?.cancel();
    };
  }, []);

  function selectTab(tab: Tab) {
    setActiveTab(tab);
    window.scrollTo(0, 0);
    if (tab === "tutor") setChatOpen(false); // the tutor tab is its own chat
  }

  /** Resume where the student left off, or start fresh. */
  const openQuiz = useCallback((length: number) => {
    const saved = readJson<QuizProgress | null>(`quiz_progress:${sessionId}`, null);
    const usable = saved?.answers?.length === length && saved.currentQ < length ? saved : null;
    setAnswers(usable?.answers ?? new Array(length).fill(null));
    setCurrentQ(usable?.currentQ ?? 0);
    setQuizPhase(usable?.phase ?? "answering");
    setFirstTry(usable?.firstTry ?? null);
  }, [sessionId]);

  useEffect(() => {
    if (answers.length) writeJson(`quiz_progress:${sessionId}`, { answers, currentQ, phase: quizPhase, firstTry });
  }, [answers, currentQ, quizPhase, firstTry, sessionId]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      window.prompt("Copy this link:", window.location.href); // clipboard blocked
    }
  }

  function closeChat() {
    setChatOpen(false);
    setTimeout(() => bubbleRef.current?.focus(), 50); // after the bubble re-mounts
  }

  function toggleFlip(index: number) {
    setFlippedCards((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  // Persist chat history and reset ID to localStorage whenever they change
  useEffect(() => {
    if (chatHistory.length > 0) writeJson(`chat:${sessionId}`, chatHistory);
  }, [chatHistory, sessionId]);

  // Persist tutor history to localStorage whenever it changes (skip during streaming)
  useEffect(() => {
    if (isTutorStreaming) return; // wait until turn is complete
    if (tutorHistory.length > 0) writeJson(`tutor_history:${sessionId}`, tutorHistory);
  }, [tutorHistory, sessionId, isTutorStreaming]);

  useEffect(() => {
    try {
      localStorage.setItem(`chat_reset_id:${sessionId}`, chatResetId);
    } catch {
      // ignore
    }
  }, [chatResetId, sessionId]);

  // Keep the student's latest question at the top so a long answer is read from its start.
  // Scrolls only the message list: scrollIntoView also moves the page, which opened notes at the end.
  useEffect(() => showLatestQuestion(chatLogRef.current), [chatHistory]);
  useEffect(() => showLatestQuestion(tutorLogRef.current), [tutorHistory, activeTab]);

  // Auto-focus textarea when chat panel opens
  useEffect(() => {
    if (chatOpen) {
      // Small timeout to allow panel transition to start before focusing
      const t = setTimeout(() => textareaRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [chatOpen]);

  // Persist a partial update back to localStorage and state
  const updateSession = useCallback((patch: Partial<SessionResult>) => {
    setSession((prev) => {
      if (!prev) return prev;
      return { ...prev, ...patch };
    });
    // Persist outside state setter — side effects must not live inside React updaters.
    // Use the current persisted value from localStorage to merge, since setSession is async.
    const current = readJson<SessionResult | null>(`session:${sessionId}`, null);
    if (current) writeJson(`session:${sessionId}`, { ...current, ...patch });
  }, [sessionId]);

  // Load session from localStorage, falling back to the backend when not cached.
  useEffect(() => {
    async function loadSession() {
      const data = readJson<SessionResult | null>(`session:${sessionId}`, null);
      if (data?.notes && Array.isArray(data.quiz) && Array.isArray(data.flashcards)) {
        setSession(data);
        openQuiz(data.quiz.length);
        saveSession({
          session_id: data.session_id,
          source_title: data.source_title,
          tutoring_type: data.tutoring_type,
          session_type: data.session_type ?? "url",
        });
        setLoading(false);
        // Pick up anything made since this copy was cached, e.g. a quiz that finished after a reload.
        try {
          const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/sessions/${sessionId}`);
          const fresh = res.ok ? await res.json() : null;
          if (fresh?.status === "complete") {
            if (!data.flashcards.length && fresh.flashcards.length) updateSession({ flashcards: fresh.flashcards });
            if (!data.quiz.length && fresh.quiz.length) {
              updateSession({ quiz: fresh.quiz });
              openQuiz(fresh.quiz.length);
            }
          }
        } catch {
          // Offline: the cached copy still works
        }
        return;
      }
      // Not in localStorage — check the backend poll endpoint.
      // { status: "pending" }  → redirect to loading page
      // { status: "complete" } → use data directly
      // { status: "failed" }   → show error
      // 404                    → session not found
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/sessions/${sessionId}`);
        if (!res.ok) {
          setError(
            res.status === 404
              ? "Session not found. It may have expired or been deleted."
              : "We couldn't load this session right now. Please refresh to try again."
          );
          setLoading(false);
          return;
        }
        const payload = await res.json();
        if (payload.status === "pending") {
          // Workflow still running — redirect to loading page to continue polling
          router.replace(`/loading?session_id=${sessionId}`);
          return;
        }
        if (payload.status === "failed") {
          setError(payload.error_message || "Session generation failed. Please create a new session.");
          setLoading(false);
          return;
        }
        if (payload.status === "complete") {
          const data: SessionResult = payload;
          writeJson(`session:${sessionId}`, data);
          setSession(data);
          openQuiz(data.quiz.length);
          saveSession({
            session_id: data.session_id,
            source_title: data.source_title,
            tutoring_type: data.tutoring_type,
            session_type: data.session_type ?? "url",
          });
        } else {
          setError("Session not found. It may have expired or been deleted.");
        }
      } catch (err) {
        setError(messageOf(err));
      }
      setLoading(false);
    }
    loadSession();
  }, [sessionId, router, saveSession, openQuiz, updateSession]);

  // CLEAN-02 audit: localStorage session data (session:${sessionId}) retains the `notes` field.
  // This is intentional — notes are rendered client-side in the Notes tab without a backend round-trip.
  // Notes travel backend-to-backend for regenerate/chat (sourced from SQLite); the client keeps its
  // own copy solely for display. No notes field is sent in any API request payload (see API-03).

  async function generateFlashcards() {
    if (!session || generatingFlashcards) return;
    setFlashcardError(null);
    setGeneratingFlashcards(true);
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/sessions/${sessionId}/regenerate/flashcards`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tutoring_type: session.tutoring_type }),
        }
      );
      if (!res.ok) throw new ApiError((await describeFailure(res)).body);
      const data = await res.json();
      updateSession({ flashcards: data.flashcards });
    } catch (err) {
      setFlashcardError(messageOf(err));
    } finally {
      setGeneratingFlashcards(false);
    }
  }

  async function generateQuiz() {
    if (!session || generatingQuiz) return;
    setQuizError(null);
    setGeneratingQuiz(true);
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/sessions/${sessionId}/regenerate/quiz`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tutoring_type: session.tutoring_type }),
        }
      );
      if (!res.ok) throw new ApiError((await describeFailure(res)).body);
      const data = await res.json();
      updateSession({ quiz: data.quiz });
      openQuiz(data.quiz.length);
    } catch (err) {
      setQuizError(messageOf(err));
    } finally {
      setGeneratingQuiz(false);
    }
  }

  /** After the control that had focus is replaced, so keyboard users never lose their place. */
  function focusSoon(ref: React.RefObject<HTMLElement | null>) {
    setTimeout(() => ref.current?.focus(), 0);
  }

  function selectAnswer(optionIndex: number) {
    if (answers[currentQ] !== null) return;
    const next = [...answers];
    next[currentQ] = optionIndex;
    setAnswers(next);
    focusSoon(nextRef);
  }

  // Next unanswered question. When practising mistakes, the ones already right are skipped.
  const nextOpen = answers.findIndex((a, i) => i > currentQ && a === null);

  function practiseMissed() {
    const kept = answers.map((a, i) => (a === session!.quiz[i].answer_index ? a : null));
    setAnswers(kept);
    setCurrentQ(kept.indexOf(null));
    setQuizPhase("answering");
    focusSoon(questionRef);
  }

  function shareResults() {
    const tried = firstTry ?? answers;
    const missed = session!.quiz
      .flatMap((q, i) => (tried[i] !== q.answer_index ? [`${q.question} (I said: ${q.options[tried[i] ?? 0]})`] : []));
    const list = missed.map((line, n) => `${n + 1}. ${line}`).join("\n");
    const stillWrong = session!.quiz.length - correctCount;
    const message = [
      `I just completed the quiz and scored ${tried.length - missed.length} out of ${tried.length}.`,
      missed.length ? `Questions I got wrong the first time:\n${list}` : "",
      missed.length && firstTry && stillWrong < missed.length
        ? `I then practised those and still get ${stillWrong} wrong.`
        : "",
    ].filter(Boolean).join("\n").slice(0, 5000); // the API's message limit
    selectTab("tutor");
    focusSoon(tutorTextareaRef);
    if (isTutorStreaming) setTutorInput(message);
    else sendTutorMessage(message);
  }

  function nextQuestion() {
    if (nextOpen !== -1) {
      setCurrentQ(nextOpen);
      focusSoon(questionRef);
    } else {
      setQuizPhase("reviewing");
      setFirstTry((first) => first ?? answers);
      focusSoon(scoreRef);
    }
  }

  function resetChat() {
    const newResetId = newConversationId();
    setChatResetId(newResetId);
    setChatHistory([]);
    try {
      localStorage.removeItem(`chat:${sessionId}`);
      localStorage.setItem(`chat_reset_id:${sessionId}`, newResetId);
    } catch {
      // ignore
    }
  }

  function resetTutorChat() {
    tutorReaderRef.current?.cancel();
    tutorReaderRef.current = null;
    setIsTutorStreaming(false);
    const newResetId = newConversationId();
    setTutorResetId(newResetId);
    setTutorHistory([]);
    try {
      localStorage.setItem(`tutor_reset_id:${sessionId}`, newResetId);
      localStorage.removeItem(`tutor_history:${sessionId}`);
    } catch {
      // ignore
    }
  }

  async function sendMessage() {
    if (!session || !chatInput.trim() || isStreaming) return;
    const userMessage = chatInput.trim();
    setChatInput("");
    
    // If a previous stream left a dangling empty assistant bubble, replace it with an error
    setChatHistory((prev) => {
      const resolved = prev.map((msg) =>
        msg.role === "assistant" && msg.content === ""
          ? { ...msg, content: "Sorry, something went wrong. Please try again." }
          : msg
      );
      return [...resolved, { role: "user" as const, content: userMessage }];
    });
    
    setIsStreaming(true);

    // Add empty assistant placeholder for typing bubble
    setChatHistory((prev) => [...prev, { role: "assistant" as const, content: "" }]);

    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage,
          session_id: sessionId,
          tutoring_type: session.tutoring_type,
          chat_reset_id: chatResetId,
        }),
      });

      if (!res.ok || !res.body) throw new ApiError((await describeFailure(res)).body);

      const reader = res.body.getReader();
      readerRef.current = reader;
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? ""; // keep incomplete last line in buffer

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const raw = line.slice(6).trim();
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw);
            if (typeof parsed.token === "string") {
              setChatHistory((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === "assistant") {
                  next[next.length - 1] = { ...last, content: last.content + parsed.token };
                }
                return next;
              });
            } else if (typeof parsed.error === "string") {
              setChatHistory((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === "assistant") {
                  next[next.length - 1] = { ...last, content: parsed.error };
                }
                return next;
              });
              setIsStreaming(false);
              return;
            }
          } catch {
            // Ignore non-JSON data lines (e.g. event: done line)
          }
        }
      }
      
      // Remove empty assistant message if stream completed without content
      setChatHistory((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === "assistant" && last.content === "") {
          return prev.slice(0, -1);
        }
        return prev;
      });
    } catch (err) {
      // Replace empty assistant placeholder with error message
      setChatHistory((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === "assistant" && last.content === "") {
          next[next.length - 1] = { ...last, content: messageOf(err) };
        }
        return next;
      });
    } finally {
      readerRef.current = null;
      setIsStreaming(false);
    }
  }

  async function sendTutorMessage(userMessage: string) {
    if (!session || isTutorStreaming) return;
    setTutorHistory((prev) => {
      const next = userMessage.trim()
        ? [...prev, { role: "user" as const, content: userMessage.trim() }]
        : [...prev];
      return [...next, { role: "assistant" as const, content: "" }];
    });
    setIsTutorStreaming(true);

    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/tutor/${sessionId}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage.trim() || "Hello! Please introduce yourself and your capabilities.",
          tutoring_type: session.tutoring_type,
          session_id: sessionId,
          tutor_reset_id: tutorResetId,
        }),
      });

      if (!res.ok || !res.body) throw new ApiError((await describeFailure(res)).body);

      const reader = res.body.getReader();
      tutorReaderRef.current = reader;
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const raw = line.slice(6).trim();
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw);
            if (typeof parsed.token === "string") {
              setTutorHistory((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === "assistant") {
                  next[next.length - 1] = { ...last, content: last.content + parsed.token };
                }
                return next;
              });
            } else if (typeof parsed.error === "string") {
              setTutorHistory((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === "assistant") {
                  next[next.length - 1] = { ...last, content: parsed.error };
                }
                return next;
              });
              setIsTutorStreaming(false);
              return;
            } else if (typeof parsed.reason === "string") {
              // GUARD-01 rejection — friendly redirect from TopicRelevanceGuardrail
              setTutorHistory((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === "assistant") {
                  next[next.length - 1] = { ...last, content: parsed.reason };
                }
                return next;
              });
              setIsTutorStreaming(false);
              return;
            }
          } catch { /* non-JSON line — ignore */ }
        }
      }
      // Remove empty assistant bubble if stream completed without content
      setTutorHistory((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant" && last.content.trim() === "") return prev.slice(0, -1);
        return prev;
      });
    } catch (err) {
      console.error("Tutor stream error:", err);
      setTutorHistory((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last?.role === "assistant") {
          if (last.content === "") {
            next[next.length - 1] = { ...last, content: messageOf(err) };
          } else {
            // Partial content received before cancel/error — mark as truncated
            next[next.length - 1] = { ...last, content: last.content + "\n\n*(Response interrupted)*" };
          }
        }
        return next;
      });
    } finally {
      tutorReaderRef.current = null;
      setIsTutorStreaming(false);
    }
  }

  if (loading) {
    return (
      <main className="flex items-center justify-center min-h-[80vh]">
        <title>Super Tutor</title>
        <span className="spinner" />
      </main>
    );
  }

  if (error || !session) {
    return (
      <main className="flex items-center justify-center min-h-[80vh]">
        <title>Super Tutor</title>
        <p className="text-zinc-500 text-sm">
          {error ?? "Session not found."}{" "}
          <Link href="/create" className="text-blue-600 hover:underline">
            Start a new session
          </Link>
        </p>
      </main>
    );
  }

  const firstTryCorrect = (firstTry ?? []).filter((a, i) => a === session!.quiz[i]?.answer_index).length;
  const correctCount = answers.filter((a, i) => a === session!.quiz[i]?.answer_index).length;

  return (
    <div className={`flex ${activeTab === "tutor" ? "h-[calc(100dvh-56px)]" : "min-h-[calc(100dvh-56px)]"}`}>
      <title>{`${session.source_title} · Super Tutor`}</title>
      {evictionToast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-zinc-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg toast-slide-up">
          Your oldest session was removed to make space
        </div>
      )}

      {/* Desktop sidebar — hidden on mobile */}
      <aside className="hidden lg:flex w-52 shrink-0 flex-col border-r border-zinc-100 px-3 py-5 sticky top-14 self-start h-[calc(100dvh-56px)] overflow-y-auto">
        <div className="mb-5 px-2">
          <p className="font-semibold text-zinc-900 text-sm leading-snug mb-2">
            {session.source_title}
          </p>
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-zinc-100 text-zinc-600">
            {MODE_LABELS[session.tutoring_type]}
          </span>
        </div>

        <nav aria-label="Study sections" className="flex flex-col gap-0.5">
          {(["notes", "flashcards", "quiz", "tutor"] as Tab[]).map((tab) => (
            <button
              key={tab}
              onClick={() => selectTab(tab)}
              aria-current={activeTab === tab ? "page" : undefined}
              className={`flex items-center gap-2.5 w-full text-left px-2 py-2 rounded-lg text-sm transition-colors ${
                activeTab === tab
                  ? "bg-zinc-100 text-zinc-900 font-medium"
                  : "text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900"
              }`}
            >
              {TAB_ICONS[tab]}
              {tab === "tutor" ? "Personal Tutor" : tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </nav>

        <div className="mt-auto">
          <Link
            href="/create"
            className="flex items-center gap-2 px-2 py-2 rounded-lg text-xs text-zinc-500 hover:text-zinc-600 hover:bg-zinc-50 transition-colors"
          >
            + New session
          </Link>
        </div>
      </aside>

      {/* Right column */}
      <div className={`flex flex-col flex-1 min-w-0 ${activeTab === "tutor" ? "pb-[calc(57px+env(safe-area-inset-bottom,0px))] lg:pb-0" : ""}`}>

        {/* Mobile meta-header — hidden on desktop */}
        {/* On short screens (or 200% zoom) the tutor needs the room */}
        <div className={`lg:hidden flex flex-col gap-1.5 px-5 py-3 border-b border-zinc-100 ${activeTab === "tutor" ? "[@media(max-height:600px)]:hidden" : ""}`}>
          <p className="font-semibold text-zinc-900 text-sm leading-snug truncate">
            {session.source_title}
          </p>
          <span className="self-start inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-zinc-100 text-zinc-600">
            {MODE_LABELS[session.tutoring_type]}
          </span>
        </div>

        {/* Main content */}
        <main className={`flex-1 transition-[margin] duration-300 ${activeTab === "tutor" ? "flex flex-col min-h-0 overflow-hidden" : "px-6 py-8 pb-24 lg:pb-8"} ${chatOpen ? "lg:mr-[360px]" : ""}`}>

          {(activeTab === "notes" || activeTab === "flashcards") && (
            <div className="mb-6 flex flex-wrap gap-2 print:hidden">
              <button onClick={copyLink} className="text-sm text-zinc-700 border border-zinc-300 rounded-lg px-3 py-1.5 hover:bg-zinc-50">
                <span aria-live="polite">{linkCopied ? "Link copied" : "Copy link to share"}</span>
              </button>
              <button onClick={() => window.print()} className="text-sm text-zinc-700 border border-zinc-300 rounded-lg px-3 py-1.5 hover:bg-zinc-50">
                Print or save as PDF
              </button>
            </div>
          )}

          {session.was_truncated && activeTab === "notes" && (
            <p role="note" className="mb-6 max-w-[72ch] p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-900">
              <strong>Only the first part was used.</strong> This material is longer than we can read in one go.
              To cover the rest, start another session with just that part.
            </p>
          )}

          {/* AI-researched disclaimer — topic sessions only */}
          {session.session_type === "topic" && activeTab === "notes" && (
            <details className="mb-6 max-w-[72ch] px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-900">
              <summary className="cursor-pointer">AI wrote this from web pages and it can be wrong. See where it came from.</summary>
              <ul className="mt-2 flex flex-col gap-1">
                {(session.sources ?? []).filter((src) => /^https?:\/\//i.test(src)).map((src) => (
                  <li key={src}>
                    <a href={src} target="_blank" rel="noopener noreferrer" className="underline break-all">{src}</a>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* Notes */}
          {activeTab === "notes" && (
            <article className="prose max-w-[72ch]">
              <Markdown>{session.notes}</Markdown>
            </article>
          )}

          {/* Flashcards — 4 states: content / generating / error / empty */}
          {activeTab === "flashcards" && (
            <div>
              <h2 className="text-xl font-semibold text-zinc-900 mb-6">Flashcards</h2>

              {session.flashcards.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {session.flashcards.map((card, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-expanded={flippedCards.has(i)}
                      className={`flashcard-scene block w-full text-left cursor-pointer${flippedCards.has(i) ? " is-flipped" : ""}`}
                      onClick={() => toggleFlip(i)}
                    >
                      <span className="flashcard-inner">
                        <span className="flashcard-front" aria-hidden={flippedCards.has(i)}>
                          <span className="font-medium text-zinc-900 text-sm leading-relaxed">
                            <InlineMd>{card.front}</InlineMd>
                          </span>
                          <span className="text-sm font-medium text-blue-700 mb-auto pt-3">Show answer</span>
                        </span>
                        <span className="flashcard-back" aria-hidden={!flippedCards.has(i)}>
                          <span className="font-medium text-zinc-900 text-sm leading-relaxed">
                            <InlineMd>{card.front}</InlineMd>
                          </span>
                          <span className="text-sm text-zinc-700 mt-3 leading-relaxed border-t border-zinc-100 pt-3">
                            <InlineMd>{card.back}</InlineMd>
                          </span>
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : generatingFlashcards ? (
                <div className="flex items-center gap-3 p-4 rounded-xl border border-zinc-200 bg-zinc-50">
                  <span className="spinner" style={{ width: 20, height: 20 }} />
                  <p className="text-sm text-zinc-500">Generating flashcards...</p>
                </div>
              ) : flashcardError ? (
                <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex flex-col gap-3">
                  <p className="text-sm font-medium text-red-700">Generation failed</p>
                  <p role="alert" className="text-xs text-red-700">{flashcardError}</p>
                  <button
                    onClick={generateFlashcards}
                    className="self-start text-xs font-medium text-white bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    Try again
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-4 py-16 text-center">
                  <p className="text-sm text-zinc-500">Flashcards haven&apos;t been generated yet.</p>
                  <button
                    onClick={generateFlashcards}
                    className="text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg transition-colors"
                  >
                    Generate Flashcards
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Quiz — 4 states: content / generating / error / empty */}
          {activeTab === "quiz" && (
            <div>
              <h2 className="text-xl font-semibold text-zinc-900 mb-6">Quiz</h2>

              {session.quiz.length > 0 ? (
                <>
                  {quizPhase === "answering" && session.quiz[currentQ] && (
                    <div className="flex flex-col gap-4">
                      <p className="text-xs text-zinc-500">
                        {firstTry ? `Practising: ${answers.filter((a) => a === null).length} left to answer` : `Question ${currentQ + 1} of ${session.quiz.length}`}
                      </p>
                      <p ref={questionRef} tabIndex={-1} className="text-base font-semibold text-zinc-900">
                        <InlineMd>{session.quiz[currentQ].question}</InlineMd>
                      </p>

                      <div className="flex flex-col gap-2">
                        {session.quiz[currentQ].options.map((option, i) => {
                          const answered = answers[currentQ] !== null;
                          const isSelected = answers[currentQ] === i;
                          const isCorrect = i === session.quiz[currentQ].answer_index;

                          let stateClass = `border-zinc-300 bg-white ${answered ? "" : "hover:border-zinc-500 hover:bg-zinc-50"}`;
                          if (answered && isCorrect) stateClass = "border-green-500 bg-green-50";
                          else if (answered && isSelected) stateClass = "border-red-400 bg-red-50";

                          return (
                            <button
                              key={i}
                              onClick={() => selectAnswer(i)}
                              aria-disabled={answered}
                              tabIndex={answered ? -1 : 0} // straight on to Next
                              className={`block w-full text-left px-4 py-3 border rounded-xl text-sm text-zinc-900 transition-colors ${answered ? "cursor-default" : ""} ${stateClass}`}
                            >
                              <InlineMd>{option}</InlineMd>
                              {answered && isCorrect && (
                                <span className="ml-2 text-green-700">✓<span className="sr-only"> correct answer</span></span>
                              )}
                              {answered && isSelected && !isCorrect && (
                                <span className="ml-2 text-red-700">✗<span className="sr-only"> your answer</span></span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <div aria-live="polite">
                        {answers[currentQ] !== null && (
                          <div className="text-sm text-zinc-700 leading-relaxed">
                            <p className="font-semibold text-zinc-900">
                              {answers[currentQ] === session.quiz[currentQ].answer_index ? "Correct!" : "Not quite."}
                            </p>
                            {session.quiz[currentQ].explanation && (
                              <p className="mt-1"><InlineMd>{session.quiz[currentQ].explanation}</InlineMd></p>
                            )}
                          </div>
                        )}
                      </div>

                      {answers[currentQ] !== null && (
                        <button
                          ref={nextRef}
                          onClick={nextQuestion}
                          className="self-start text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg transition-colors"
                        >
                          {nextOpen !== -1 ? "Next question →" : "See results →"}
                        </button>
                      )}
                    </div>
                  )}

                  {quizPhase === "reviewing" && (
                    <div className="flex flex-col gap-6">
                      <div>
                        <h3 ref={scoreRef} tabIndex={-1} className="text-2xl font-bold text-zinc-900">
                          You scored {correctCount} / {session.quiz.length}{firstTry && correctCount !== firstTryCorrect ? ` (${firstTryCorrect} the first time)` : ""}
                        </h3>
                        <p className="text-sm text-zinc-500 mt-1">Review your answers below.</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {correctCount < session.quiz.length && (
                            <button
                              onClick={practiseMissed}
                              className="text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg transition-colors"
                            >
                              Practise the {session.quiz.length - correctCount} I missed
                            </button>
                          )}
                          <button
                            onClick={shareResults}
                            className="text-sm font-medium text-blue-700 border border-zinc-300 hover:bg-zinc-50 px-4 py-2 rounded-lg transition-colors"
                          >
                            Go over it with the tutor
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-3">
                        {session.quiz.map((q, i) => {
                          const userAnswer = answers[i];
                          const correct = userAnswer === q.answer_index;
                          return (
                            <article
                              key={i}
                              className="border border-zinc-200 rounded-xl p-4"
                              style={{ borderLeft: `4px solid ${correct ? "#4ade80" : "#f87171"}` }}
                            >
                              <p className="font-semibold text-zinc-900 text-sm mb-2">
                                {i + 1}. <InlineMd>{q.question}</InlineMd>
                              </p>
                              <p className="text-xs text-green-700">
                                ✓ <InlineMd>{q.options[q.answer_index]}</InlineMd>
                              </p>
                              {!correct && userAnswer !== null && (
                                <p className="text-xs text-red-700 mt-0.5">
                                  ✗ Your answer: <InlineMd>{q.options[userAnswer]}</InlineMd>
                                </p>
                              )}
                              {q.explanation && (
                                <p className="text-xs text-zinc-600 mt-2 leading-relaxed"><InlineMd>{q.explanation}</InlineMd></p>
                              )}
                            </article>
                          );
                        })}
                      </div>

                      <button
                        className="self-start text-sm text-zinc-500 hover:text-zinc-900 px-3 py-1.5 rounded-lg hover:bg-zinc-100 transition-colors"
                        onClick={() => {
                          setCurrentQ(0);
                          setAnswers(new Array(session!.quiz.length).fill(null));
                          setFirstTry(null);
                          setQuizPhase("answering");
                        }}
                      >
                        Retake quiz
                      </button>
                    </div>
                  )}
                </>
              ) : generatingQuiz ? (
                <div className="flex items-center gap-3 p-4 rounded-xl border border-zinc-200 bg-zinc-50">
                  <span className="spinner" style={{ width: 20, height: 20 }} />
                  <p className="text-sm text-zinc-500">Generating quiz...</p>
                </div>
              ) : quizError ? (
                <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex flex-col gap-3">
                  <p className="text-sm font-medium text-red-700">Generation failed</p>
                  <p role="alert" className="text-xs text-red-700">{quizError}</p>
                  <button
                    onClick={generateQuiz}
                    className="self-start text-xs font-medium text-white bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    Try again
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-4 py-16 text-center">
                  <p className="text-sm text-zinc-500">Quiz hasn&apos;t been generated yet.</p>
                  <button
                    onClick={generateQuiz}
                    className="text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded-lg transition-colors"
                  >
                    Generate Quiz
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tutor */}
          {activeTab === "tutor" && (
            <div data-testid="tutor-chat" className="flex flex-col flex-1 min-h-0">
              {/* Tutor header */}
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-zinc-100 shrink-0">
                <span className="text-xs text-zinc-500">
                  {tutorHistory.filter(m => m.content.trim() !== "").length} / {TUTOR_MAX_MESSAGES} messages
                </span>
                <button
                  onClick={resetTutorChat}
                  disabled={isTutorStreaming || tutorHistory.length === 0}
                  title="Reset tutor conversation"
                  aria-label="Reset tutor conversation"
                  className="text-zinc-500 hover:text-zinc-600 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                </button>
              </div>
              {/* Message list */}
              <div ref={tutorLogRef} {...scrollWatchers} role="log" tabIndex={0} aria-label="Conversation" className="relative flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3">
                {/* Persona-adapted intro — always shown as first tutor bubble, survives reset */}
                {session?.chat_intro && (
                  <div className="flex justify-start">
                    <div className="w-full max-w-[90%] rounded-2xl rounded-bl-sm px-3 py-2 text-sm leading-relaxed bg-zinc-100 text-zinc-900">
                      {session.chat_intro}
                    </div>
                  </div>
                )}
                {tutorHistory.map((msg, i) => {
                  // Don't render empty assistant placeholders — the typing indicator handles that state
                  if (msg.role === "assistant" && msg.content === "") return null;
                  return (
                    <div
                      key={i}
                      data-role={msg.role}
                      className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                    >
                      {msg.role === "user" ? (
                        <div className="max-w-[80%] rounded-2xl rounded-br-sm px-3 py-2 text-sm leading-relaxed bg-blue-600 text-white">
                          {msg.content}
                        </div>
                      ) : (
                        <div className="w-full max-w-[90%] rounded-2xl rounded-bl-sm px-3 py-2 text-sm leading-relaxed bg-zinc-100 text-zinc-900">
                          <div className="prose prose-sm max-w-none">
                            <Markdown>{splitOptions(msg.content)}</Markdown>
                          </div>
                          {/* Streaming cursor — shows while this is the active streaming message */}
                          {isTutorStreaming && i === tutorHistory.length - 1 && (
                            <div className="flex items-center gap-1 mt-1.5">
                              <span className="w-1 h-1 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "0ms" }} />
                              <span className="w-1 h-1 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "75ms" }} />
                              <span className="w-1 h-1 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "150ms" }} />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {/* Typing indicator — shown before first token arrives */}
                {isTutorStreaming && tutorHistory[tutorHistory.length - 1]?.content.trim() === "" && (
                  <div className="flex justify-start">
                    <div className="rounded-2xl rounded-bl-sm px-3 py-2 bg-zinc-100">
                      <div className="flex gap-1 items-center h-5">
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "0ms" }} />
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "150ms" }} />
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "300ms" }} />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Input area */}
              <div className="border-t border-zinc-200 px-4 py-3 flex flex-col gap-2 bg-white">
                {tutorHistory.filter(m => m.content.trim() !== "").length >= TUTOR_MAX_MESSAGES ? (
                  <div className="flex items-center justify-between py-1">
                    <p className="text-xs text-zinc-500">Conversation limit reached.</p>
                    <button
                      onClick={resetTutorChat}
                      className="text-xs font-medium text-blue-600 hover:text-blue-700"
                    >
                      Start new conversation
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2 items-end">
                    <textarea
                      ref={tutorTextareaRef}
                      rows={1}
                      value={tutorInput}
                      onChange={(e) => {
                        setTutorInput(e.target.value);
                        e.target.style.height = "auto";
                        e.target.style.height = `${e.target.scrollHeight}px`;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (tutorInput.trim() && !isTutorStreaming) {
                            const msg = tutorInput;
                            setTutorInput("");
                            if (tutorTextareaRef.current) tutorTextareaRef.current.style.height = "auto";
                            sendTutorMessage(msg);
                          }
                        }
                      }}
                      readOnly={isTutorStreaming}
                      aria-label="Message your tutor"
                      placeholder="Ask your tutor anything..."
                      className="flex-1 resize-none rounded-xl border border-zinc-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 max-h-32 overflow-y-auto"
                    />
                    <button
                      onClick={() => {
                        if (tutorInput.trim() && !isTutorStreaming) {
                          const msg = tutorInput;
                          setTutorInput("");
                          if (tutorTextareaRef.current) tutorTextareaRef.current.style.height = "auto";
                          sendTutorMessage(msg);
                        }
                      }}
                      disabled={!tutorInput.trim() || isTutorStreaming || !session}
                      className="rounded-xl bg-blue-600 text-white px-3 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
                    >
                      Send
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>

        {/* Mobile bottom tab bar — hidden on desktop */}
        <nav
          aria-label="Study sections"
          className="lg:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-zinc-100 flex z-50"
          style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
        >
          {(["notes", "flashcards", "quiz", "tutor"] as Tab[]).map((tab) => (
            <button
              key={tab}
              onClick={() => selectTab(tab)}
              aria-current={activeTab === tab ? "page" : undefined}
              className={`flex-1 flex flex-col items-center justify-center py-2 gap-1 text-[0.6875rem] transition-colors min-h-[56px] ${
                activeTab === tab
                  ? "text-blue-600 font-semibold"
                  : "text-zinc-500"
              }`}
            >
              {TAB_ICONS[tab]}
              {TAB_LABELS[tab]}
            </button>
          ))}
        </nav>

      </div>

      {session && session.notes && (
        <>
          {/* Floating chat bubble — desktop only: on small screens it covers the text, and the Tutor tab is one tap away */}
          {!chatOpen && activeTab !== "tutor" && <button
            ref={bubbleRef}
            onClick={() => setChatOpen(true)}
            aria-label="Open chat"
            className="hidden lg:flex fixed bottom-6 right-6 z-[60] w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-700 text-white shadow-lg items-center justify-center transition-colors"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10z" />
            </svg>
          </button>}

          {/* Sliding chat panel */}
          <div
            role="dialog"
            aria-label="Ask about this session"
            inert={!chatOpen}
            onKeyDown={(e) => { if (e.key === "Escape") closeChat(); }}
            className={`fixed top-0 right-0 h-[calc(100dvh-56px)] w-full lg:w-[360px] bg-white border-l border-zinc-200 z-[55] flex flex-col transition-transform duration-300 ${
              chatOpen ? "translate-x-0 shadow-xl" : "translate-x-full"
            }`}
            style={{ top: "56px" }}
          >
            {/* Panel header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-100 shrink-0">
              <span className="text-sm font-semibold text-zinc-900">Ask about this session</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={resetChat}
                  disabled={isStreaming}
                  aria-label="Reset chat"
                  title="Start a new conversation"
                  className="text-zinc-500 hover:text-zinc-600 transition-colors"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                </button>
                <button
                  onClick={closeChat}
                  aria-label="Close chat"
                  className="text-zinc-500 hover:text-zinc-600 transition-colors"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Message list */}
            <div ref={chatLogRef} {...scrollWatchers} role="log" tabIndex={0} aria-label="Conversation" className="relative flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3">
              {/* Persona-adapted intro — always shown as first assistant bubble */}
              {session.chat_intro && (
                <div className="flex justify-start">
                  <div className="max-w-[80%] rounded-2xl rounded-bl-sm px-3 py-2 text-sm leading-relaxed bg-zinc-100 text-zinc-900">
                    {session.chat_intro}
                  </div>
                </div>
              )}
              {chatHistory.length === 0 && !session.chat_intro && (
                <p className="text-xs text-zinc-500 text-center mt-8">
                  Ask anything about the session content.
                </p>
              )}
              {/* The typing indicator below stands in for an empty reply */}
              {chatHistory.map((msg, i) => msg.content === "" ? null : (
                <div
                  key={i}
                  data-role={msg.role}
                      className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                      msg.role === "user"
                        ? "bg-blue-600 text-white rounded-br-sm"
                        : "bg-zinc-100 text-zinc-900 rounded-bl-sm"
                    }`}
                  >
                    {msg.role === "assistant" ? (
                      <div className="prose max-w-none [&_p:last-child]:mb-0">
                        <Markdown>{splitOptions(msg.content)}</Markdown>
                      </div>
                    ) : msg.content}
                  </div>
                </div>
              ))}
              {/* Only show typing indicator if the last message is an empty assistant message and we're streaming */}
              {isStreaming && chatHistory.length > 0 && chatHistory[chatHistory.length - 1]?.role === "assistant" && chatHistory[chatHistory.length - 1]?.content === "" && (
                <div className="flex justify-start">
                  <div className="max-w-[80%] rounded-2xl rounded-bl-sm px-3 py-2 text-sm leading-relaxed bg-zinc-100 text-zinc-900">
                    <span className="inline-flex gap-0.5 items-center h-4">
                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "0ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "150ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" style={{ animationDelay: "300ms" }} />
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Input area */}
            {chatHistory.length >= MAX_MESSAGES ? (
              <div className="shrink-0 px-4 py-4 border-t border-zinc-100 text-center">
                <p className="text-xs text-zinc-500 mb-2">Conversation limit reached.</p>
                <button
                  onClick={resetChat}
                  className="text-xs text-blue-600 hover:text-blue-700 font-medium underline underline-offset-2"
                >
                  Reset to start a new conversation
                </button>
              </div>
            ) : (
              <div className="shrink-0 px-3 py-3 border-t border-zinc-100 flex gap-2 items-end">
                <textarea
                  ref={textareaRef}
                  value={chatInput}
                  onChange={(e) => {
                    setChatInput(e.target.value);
                    const el = e.target;
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  readOnly={isStreaming}
                  aria-label="Ask a question about this session"
                  placeholder="Ask a question..."
                  rows={1}
                  className="flex-1 resize-none rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-500 focus:outline-none focus:border-blue-400 focus:bg-white transition-colors disabled:opacity-50"
                  style={{ maxHeight: "120px" }}
                />
                <button
                  onClick={sendMessage}
                  disabled={isStreaming || !chatInput.trim()}
                  aria-label="Send message"
                  className="shrink-0 w-9 h-9 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center justify-center transition-colors"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M22 2L11 13" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M22 2L15 22 11 13 2 9l20-7z" />
                  </svg>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
