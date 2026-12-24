import asyncio
import logging
from urllib.parse import urlsplit

from app.extraction.cleaner import clean_extracted_content
from app.extraction.document_extractor import DocumentExtractionError, extract_document, soft_truncate
from app.extraction.safe_fetch import FetchError, safe_fetch
from app.extraction.trafilatura_extractor import extract_markdown

logger = logging.getLogger("super_tutor.extraction")


class ExtractionError(Exception):
    def __init__(self, kind: str, message: str = ""):
        self.kind = kind
        self.message = message
        super().__init__(message or kind)


PAYWALL_DOMAINS = ("nytimes.com", "wsj.com", "ft.com", "bloomberg.com", "economist.com")

_MESSAGES = {
    "invalid_url": "That address isn't a public web page.",
    "paywall": "That site doesn't let us read the page. Try pasting the text instead.",
    "unreachable": "We couldn't load that page. Try again, or paste the text instead.",
    "empty": "Could not extract readable content from this URL",
}


def _is_paywall_domain(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    return any(host == d or host.endswith("." + d) for d in PAYWALL_DOMAINS)


def _extract(url: str) -> tuple[str, bool]:
    if not url.startswith(("http://", "https://")):
        raise ExtractionError("invalid_url", _MESSAGES["invalid_url"])
    try:
        body, content_type = safe_fetch(url)
        if "application/pdf" in content_type or body[:5] == b"%PDF-":
            return extract_document(body, "download.pdf")
        text = extract_markdown(body)
    except FetchError as e:
        kind = "paywall" if _is_paywall_domain(url) and e.kind != "invalid_url" else e.kind
        raise ExtractionError(kind, _MESSAGES[kind]) from e
    except DocumentExtractionError as e:
        raise ExtractionError("empty", e.message) from e
    if not text:
        kind = "paywall" if _is_paywall_domain(url) else "empty"
        raise ExtractionError(kind, _MESSAGES[kind])
    return soft_truncate(clean_extracted_content(text, source_type="url"))


async def extract_content(url: str) -> tuple[str, bool]:
    """Return (text, was_truncated) for a web page or a linked PDF."""
    # Fetching and parsing both block — keep them off the event loop.
    try:
        text, was_truncated = await asyncio.to_thread(_extract, url)
    except ExtractionError as e:
        logger.warning("Extraction failed — url=%.200s kind=%s", url, e.kind)
        raise
    logger.info("Extraction success — url=%.200s chars=%d", url, len(text))
    return text, was_truncated
