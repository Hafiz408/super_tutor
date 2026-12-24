"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { SessionType, TutoringType, SessionRequest } from "@/types/session";
import { useRecentSessions } from "@/app/hooks/useRecentSessions";
import { UserError, NETWORK_ERROR, describeFailure, errorLabel } from "@/app/errors";
import { readDraft, writeDeleteToken, writeDraft } from "@/app/storage";

const INPUT_MODES: { id: SessionType; label: string }[] = [
  { id: "url", label: "Web link" },
  { id: "topic", label: "Topic" },
  { id: "paste", label: "Paste text" },
  { id: "upload", label: "Upload file" },
];

const TUTORING_MODES: { id: TutoringType; label: string; description: string }[] = [
  { id: "micro_learning", label: "Micro Learning", description: "Short points with only the most important facts." },
  { id: "teaching_a_kid", label: "Plain & Simple", description: "Everyday words and comparisons. Good for kids, beginners and non-experts." },
  { id: "advanced", label: "Advanced", description: "All the detail, in technical language. For university level." },
];

const inputClass =
  "w-full px-3 py-2.5 border border-zinc-300 rounded-lg bg-white text-zinc-900 text-sm placeholder:text-zinc-500 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 transition-colors font-[inherit]";

const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
const MIN_TOPIC_CHARS = 3; // matches the backend minimum
const MIN_PASTE_CHARS = 50; // matches the backend minimum
const MAX_PASTE_CHARS = 200_000; // matches the backend limit

interface Draft {
  tutoringType: TutoringType | null;
  inputMode: SessionType;
  url: string;
  topic: string;
  pasteText: string;
  focusPrompt: string;
  generateFlashcards: boolean;
  generateQuiz: boolean;
}

// A File can't go in sessionStorage; module scope survives client-side navigation to /loading and back.
let draftFile: File | null = null;

function CreateForm() {
  const router = useRouter();
  const params = useSearchParams();
  const errorKind = params.get("error");
  const styleParam = TUTORING_MODES.find((m) => m.id === params.get("style"))?.id ?? null; // from the home page cards

  // Only restore after a failure — a fresh visit starts with an empty form.
  const [draft] = useState<Partial<Draft>>(() => (errorKind ? readDraft<Draft>() : {}));

  const [selectedMode, setSelectedMode] = useState<TutoringType | null>(draft.tutoringType ?? styleParam);
  const [inputMode, setInputMode] = useState<SessionType>(draft.inputMode ?? "url");
  const [url, setUrl] = useState(draft.url ?? "");
  const [topic, setTopic] = useState(draft.topic ?? "");
  const [pasteText, setPasteText] = useState(draft.pasteText ?? "");
  const [focusPrompt, setFocusPrompt] = useState(draft.focusPrompt ?? "");
  const [generateFlashcards, setGenerateFlashcards] = useState(draft.generateFlashcards ?? false);
  const [generateQuiz, setGenerateQuiz] = useState(draft.generateQuiz ?? false);
  const [selectedFile, setSelectedFile] = useState<File | null>(errorKind ? draftFile : null);
  const [error, setError] = useState<UserError | null>(errorKind ? errorLabel(errorKind) : null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { saveSession } = useRecentSessions();

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setError(null);
    const problem =
      file && !/\.(pdf|docx)$/i.test(file.name) ? "unsupported_format"
      : file && file.size > MAX_FILE_BYTES ? "file_too_large"
      : null;
    if (problem) {
      setError(errorLabel(problem));
      e.target.value = ""; // reset so the same file can be re-selected after correction
    }
    setSelectedFile(problem ? null : file);
  }

  // What's still needed before submitting — shown next to the disabled button.
  const missing = [
    !selectedMode && "choose how you want to learn",
    inputMode === "url" && !url.trim() && "add a link",
    inputMode === "topic" && topic.trim().length < MIN_TOPIC_CHARS &&
      `describe your topic (at least ${MIN_TOPIC_CHARS} characters)`,
    inputMode === "paste" && pasteText.trim().length < MIN_PASTE_CHARS &&
      `paste some text (at least ${MIN_PASTE_CHARS} characters)`,
    inputMode === "upload" && !selectedFile && "choose a file",
  ].filter(Boolean);

  function submitRequest(mode: TutoringType): Promise<Response> {
    const base = process.env.NEXT_PUBLIC_API_URL;

    if (inputMode === "upload") {
      const formData = new FormData();
      formData.append("file", selectedFile!);
      formData.append("tutoring_type", mode);
      if (focusPrompt) formData.append("focus_prompt", focusPrompt);
      formData.append("generate_flashcards", String(generateFlashcards));
      formData.append("generate_quiz", String(generateQuiz));
      // Don't set Content-Type — the browser adds the multipart boundary
      return fetch(`${base}/sessions/upload`, { method: "POST", body: formData });
    }

    const link = url.trim();
    const payload: SessionRequest = {
      tutoring_type: mode,
      focus_prompt: focusPrompt || undefined,
      generate_flashcards: generateFlashcards || undefined,
      generate_quiz: generateQuiz || undefined,
      ...(inputMode === "topic"
        ? { topic_description: topic }
        : inputMode === "paste"
        ? { paste_text: pasteText }
        : { url: /^[a-z]+:\/\//i.test(link) ? link : `https://${link}` }),
    };
    return fetch(`${base}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMode || missing.length > 0 || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const res = await submitRequest(selectedMode);
      if (!res.ok) {
        setError(await describeFailure(res));
        setIsSubmitting(false);
        return;
      }
      const { session_id, delete_token } = await res.json();
      if (delete_token) writeDeleteToken(session_id, delete_token);

      const draftToKeep: Draft = {
        tutoringType: selectedMode, inputMode, url, topic, pasteText, focusPrompt, generateFlashcards, generateQuiz,
      };
      writeDraft(draftToKeep);
      draftFile = selectedFile;

      // Add to recent sessions now so the user can find it even if they navigate away
      const title = {
        url: url.trim(),
        topic: topic.trim().slice(0, 60),
        paste: "Pasted text",
        upload: selectedFile?.name ?? "Uploaded file",
      }[inputMode];
      saveSession({ session_id, source_title: title, tutoring_type: selectedMode, session_type: inputMode });
      router.push(
        `/loading?session_id=${session_id}&input_mode=${inputMode}&generate_flashcards=${generateFlashcards}&generate_quiz=${generateQuiz}`
      );
    } catch {
      setError(NETWORK_ERROR);
      setIsSubmitting(false);
    }
  }

  return (
    <main className="max-w-xl mx-auto px-5 pt-12 pb-12">
      <h1 className="text-2xl font-bold text-zinc-900 mb-8">
        Create a study session
      </h1>

      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-6">

        {/* Tutoring mode cards */}
        <fieldset className="border-none p-0 m-0">
          <legend className="text-sm font-medium text-zinc-500 mb-3">
            How do you want to learn?
          </legend>
          <div className="flex flex-col gap-2">
            {TUTORING_MODES.map((mode) => (
              <label key={mode.id} className="relative cursor-pointer">
                <input
                  type="radio"
                  name="tutoring_mode"
                  value={mode.id}
                  checked={selectedMode === mode.id}
                  onChange={() => setSelectedMode(mode.id)}
                  className="peer sr-only"
                />
                <div
                  className={`border-2 rounded-xl p-4 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 peer-focus-visible:ring-offset-2 ${
                    selectedMode === mode.id
                      ? "border-blue-600 bg-blue-50"
                      : "border-zinc-200 hover:border-zinc-300"
                  }`}
                >
                  <p className="font-semibold text-zinc-900 text-sm mb-0.5">
                    {mode.label}
                  </p>
                  <p className="text-xs text-zinc-500">{mode.description}</p>
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        {/* Input mode toggle */}
        <div role="group" aria-label="What do you want to study from?" className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-lg border border-zinc-300 bg-zinc-300 overflow-hidden">
          {INPUT_MODES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={inputMode === id}
              onClick={() => { setInputMode(id); setError(null); }}
              className={`px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-blue-500 ${
                inputMode === id ? "bg-zinc-900 text-white" : "bg-white text-zinc-600 hover:bg-zinc-50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {inputMode === "url" && (
          <div className="flex flex-col gap-2">
            <label htmlFor="url" className="text-sm font-medium text-zinc-900">
              Article or web page link
            </label>
            <input
              id="url"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className={inputClass}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              maxLength={2048}
            />
          </div>
        )}

        {inputMode === "topic" && (
          <div className="flex flex-col gap-2">
            <label htmlFor="topic_description" className="text-sm font-medium text-zinc-900">
              What do you want to learn about?
            </label>
            <textarea
              id="topic_description"
              className={inputClass}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. How volcanoes form, causes of World War I, how to rent a flat in Canada"
              rows={3}
              maxLength={1000}
              style={{ resize: "vertical" }}
            />
            {topic.trim().length >= MIN_TOPIC_CHARS && topic.trim().split(/\s+/).length < 3 && (
              <p className="text-xs text-amber-700">
                Your topic is quite broad — consider adding more detail for better results.
              </p>
            )}
          </div>
        )}

        {inputMode === "paste" && (
          <div className="flex flex-col gap-2">
            <label htmlFor="paste_text" className="text-sm font-medium text-zinc-900">
              Paste your text
            </label>
            <textarea
              id="paste_text"
              className={inputClass}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste an article, class notes, or a chapter here..."
              rows={8}
              maxLength={MAX_PASTE_CHARS}
              style={{ resize: "vertical" }}
            />
            {pasteText.length >= MAX_PASTE_CHARS && (
              <p className="text-xs text-amber-700" role="status">
                That&apos;s the maximum length — anything beyond {MAX_PASTE_CHARS.toLocaleString()} characters was cut off.
              </p>
            )}
          </div>
        )}

        {inputMode === "upload" && (
          <div className="flex flex-col gap-2">
            <label htmlFor="file_upload" className="text-sm font-medium text-zinc-900">
              Upload a PDF or Word document <span className="text-zinc-500 font-normal">(up to 20 MB)</span>
            </label>
            <input
              id="file_upload"
              type="file"
              accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={handleFileChange}
              className="w-full text-sm text-zinc-700 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-zinc-100 file:text-zinc-700 hover:file:bg-zinc-200 transition-colors cursor-pointer"
            />
            {selectedFile && (
              <p className="text-xs text-zinc-500">
                Selected: {selectedFile.name} ({(selectedFile.size / (1024 * 1024)).toFixed(1)} MB)
              </p>
            )}
          </div>
        )}

        {error && (
          <div className="flex flex-col gap-1.5 p-4 rounded-xl border border-red-200 bg-red-50" role="alert">
            <p className="font-semibold text-sm text-red-700">{error.title}</p>
            <p className="text-sm text-red-700">{error.body}</p>
          </div>
        )}

        <details className="text-sm text-zinc-700">
          <summary className="cursor-pointer font-medium">What happens to what you type or upload?</summary>
          <ul className="mt-2 pl-5 list-disc flex flex-col gap-1">
            <li>We send it to an AI company, which writes your notes, cards and answers. If you choose a topic, or ask the tutor to look something up, the search words also go to a web search company.</li>
            <li>We keep your material, notes and chats so you can come back to them. Anyone you give the page link to can see the notes, but not your chats.</li>
            <li>To erase everything, choose Delete next to it on the home page. Use the same device you made it on.</li>
            <li>Nobody is alerted about what you write. If you are worried about your safety, tell someone you trust or call your local emergency number.</li>
            <li>Please leave out names, passwords and account numbers. Asking about a health or money topic is fine.</li>
          </ul>
        </details>

        {/* Focus prompt */}
        <div className="flex flex-col gap-2">
          <label htmlFor="focus_prompt" className="text-sm font-medium text-zinc-900">
            What do you want to focus on?{" "}
            <span className="text-zinc-500 font-normal">(optional)</span>
          </label>
          <input
            id="focus_prompt"
            type="text"
            className={inputClass}
            value={focusPrompt}
            onChange={(e) => setFocusPrompt(e.target.value)}
            maxLength={500}
            placeholder="e.g. 'key algorithms', 'historical causes', 'main arguments'"
          />
        </div>

        {/* Opt-in generation checkboxes */}
        <fieldset className="border-none p-0 m-0">
          <legend className="text-sm font-medium text-zinc-500 mb-3">
            Make these now <span className="text-zinc-500 font-normal">(optional — you can also generate later)</span>
          </legend>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={generateFlashcards}
                onChange={(e) => setGenerateFlashcards(e.target.checked)}
                className="w-4 h-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-zinc-700">Flashcards <span className="text-zinc-500">(about 10 cards)</span></span>
            </label>
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={generateQuiz}
                onChange={(e) => setGenerateQuiz(e.target.checked)}
                className="w-4 h-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-zinc-700">Quiz <span className="text-zinc-500">(about 9 questions)</span></span>
            </label>
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <button
            type="submit"
            className="w-full sm:w-auto sm:self-start px-5 py-2.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            disabled={missing.length > 0 || isSubmitting}
            aria-describedby="submit_hint"
          >
            {isSubmitting ? (inputMode === "upload" ? "Uploading..." : "Starting...") : "Generate my study session →"}
          </button>
          <p id="submit_hint" className="text-xs text-zinc-500">
            {missing.length > 0 && `To continue: ${missing.join(" and ")}.`}
          </p>
        </div>
      </form>

      <div className="mt-8">
        <Link
          href="/"
          className="text-sm text-zinc-500 hover:text-zinc-900 transition-colors"
        >
          ← Back
        </Link>
      </div>
    </main>
  );
}

export default function CreatePage() {
  return (
    <>
      <title>Create a study session · Super Tutor</title>
      <Suspense>
        <CreateForm />
      </Suspense>
    </>
  );
}
