export interface UserError {
  title: string;
  body: string;
}

const GENERIC: UserError = {
  title: "Something went wrong",
  body: "The session couldn't be generated. Please try again.",
};

/** Messages for `error_kind` values returned by the backend. */
const ERROR_LABELS: Record<string, UserError> = {
  paywall: {
    title: "We couldn't read that page",
    body: "This looks like a paywalled article. Copy the article text and use “Paste text” instead.",
  },
  invalid_url: {
    title: "We couldn't read that page",
    body: "That link doesn't look valid. Check it and try again, or use “Paste text” instead.",
  },
  unreachable: {
    title: "We couldn't reach that page",
    body: "The site may be down or blocking us. You can use “Paste text” instead.",
  },
  empty: {
    title: "Not enough text on that page",
    body: "The page loaded but didn't have enough readable text. You can use “Paste text” instead.",
  },
  content_too_short: {
    title: "Not enough to work with",
    body: "There wasn't enough text to build a study session. Add more content and try again.",
  },
  rate_limit: {
    title: "The AI service is busy",
    body: "We've hit a usage limit. Please wait a while and try again.",
  },
  service_unavailable: {
    title: "The AI service is unavailable",
    body: "This is a problem on our side, not with your content. Please try again later.",
  },
  invalid_input: {
    title: "Something's missing",
    body: "Please provide a link, a topic, some text, or a file.",
  },
  timeout: {
    title: "This took too long",
    body: "The session didn't finish in time. Please try again.",
  },
  unsupported_format: {
    title: "Unsupported file type",
    body: "Only PDF and Word (.docx) files are supported.",
  },
  file_too_large: {
    title: "File too large",
    body: "The maximum file size is 20 MB.",
  },
  scanned_pdf: {
    title: "This PDF can't be read",
    body: "It appears to be scanned or image-only, so there's no text to extract. Try a text-based PDF, or use “Paste text” or “Topic” instead.",
  },
  unreadable_file: {
    title: "This file can't be read",
    body: "It may be damaged or password-protected. Try saving a new copy, or use “Paste text” instead.",
  },
};

export function errorLabel(kind: string): UserError {
  return ERROR_LABELS[kind] ?? GENERIC;
}

export const NETWORK_ERROR: UserError = {
  title: "We couldn't reach the server",
  body: "Check your internet connection and try again.",
};

/** Explain a non-OK API response in terms the user can act on. */
export async function describeFailure(res: Response): Promise<UserError> {
  const detail = await res.json().then((b) => b?.detail, () => undefined);

  if (detail?.error_kind) {
    return ERROR_LABELS[detail.error_kind] ?? { title: GENERIC.title, body: detail.message ?? GENERIC.body };
  }
  if (res.status === 429) {
    return {
      title: "Too many requests right now",
      body: typeof detail === "string" ? detail : "Please wait a minute and try again.",
    };
  }
  if (res.status >= 500) {
    return { title: "Something went wrong on our side", body: "Please try again in a moment." };
  }
  if (Array.isArray(detail) && detail[0]?.msg) {
    // FastAPI validation error: [{ loc: ["body", "url"], msg: "..." }]
    const field = String(detail[0].loc?.at(-1) ?? "input").replace(/_/g, " ");
    return { title: "Please check your input", body: `${field}: ${detail[0].msg}` };
  }
  return { title: "Please check your input", body: typeof detail === "string" ? detail : GENERIC.body };
}

/** Error whose message is safe to show; anything else thrown by fetch is a connection problem. */
export class ApiError extends Error {}

export function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : `${NETWORK_ERROR.title}. ${NETWORK_ERROR.body}`;
}
