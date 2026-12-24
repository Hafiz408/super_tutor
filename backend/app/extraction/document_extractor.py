"""
Memory-only document text extraction for PDF and DOCX files.

Never writes to the filesystem. Uses BytesIO throughout.
Raises DocumentExtractionError for unrecoverable conditions.

Phase 12 wraps calls to extract_document() with asyncio.to_thread()
since pypdf and python-docx are blocking synchronous libraries.
"""
from io import BytesIO
import logging
from zipfile import ZipFile

from pypdf import PdfReader
from docx import Document

from app.extraction.cleaner import clean_extracted_content
from app.config import get_settings

logger = logging.getLogger("super_tutor.extraction")

# Module-level constants expose the default values for introspection and testing.
# Runtime code reads the live config via get_settings() so these can be overridden
# without restarting by changing the env vars (honoured on next Settings instantiation).
_MAX_UNZIPPED_BYTES = 200 * 1024 * 1024
SCANNED_PDF_THRESHOLD: int = 200
TRUNCATION_LIMIT: int = 50_000
TRUNCATION_MARKER: str = (
    f"\n\n[Content truncated: document exceeds {TRUNCATION_LIMIT:,} characters. "
    "To cover the rest, start another session with just that part.]"
)


class DocumentExtractionError(Exception):
    """Raised for unrecoverable document extraction failures."""

    def __init__(self, error_kind: str, message: str = ""):
        self.error_kind = error_kind
        self.message = message
        super().__init__(message or error_kind)


def extract_document(data: bytes, filename: str) -> tuple[str, bool]:
    """
    Extract plain text from PDF or DOCX bytes.

    Args:
        data: Raw file bytes.
        filename: Original filename — used for extension-based dispatch.

    Returns:
        Tuple of (cleaned_text, was_truncated). was_truncated is True when the
        document exceeded the configured character limit and was cut short.

    Raises:
        DocumentExtractionError: For scanned PDFs, unsupported formats.
    """
    fname = filename.lower()
    if fname.endswith((".pdf", ".docx")):
        try:
            raw = _extract_pdf(data) if fname.endswith(".pdf") else _extract_docx(data)
        except DocumentExtractionError:
            raise
        except Exception as e:  # the parsers raise many types on corrupt or locked files
            logger.warning("Unreadable document — %s: %s", type(e).__name__, e)
            raise DocumentExtractionError(
                error_kind="unreadable_file",
                message="We couldn't open this file. It may be damaged or password-protected.",
            ) from e
        if not raw.strip():
            raise DocumentExtractionError(
                error_kind="unreadable_file", message="This document has no text in it."
            )
    else:
        raise DocumentExtractionError(
            error_kind="unsupported_format",
            message=f"Unsupported file type: {filename}. Supported: PDF, DOCX.",
        )

    # Soft truncation before cleaning (truncation marker must survive cleaning)
    truncated, was_truncated = soft_truncate(raw)

    return clean_extracted_content(truncated, source_type="document"), was_truncated


def _extract_pdf(pdf_bytes: bytes) -> str:
    """Extract text from PDF bytes using pypdf. Raises for scanned/image PDFs."""
    reader = PdfReader(BytesIO(pdf_bytes))
    limit = get_settings().document_truncation_limit
    parts: list[str] = []
    size = 0
    for page in reader.pages:
        text = page.extract_text() or ""
        parts.append(text)
        size += len(text)
        if size > limit:  # the rest would be truncated anyway; don't parse a 2,000-page book
            break
    raw = "\n\n".join(parts)

    if len(raw.strip()) < get_settings().scanned_pdf_threshold:
        raise DocumentExtractionError(
            error_kind="scanned_pdf",
            message=(
                "This PDF appears to be scanned or image-based. "
                "No readable text could be extracted."
            ),
        )
    return raw


def _extract_docx(docx_bytes: bytes) -> str:
    """Extract text from DOCX bytes using python-docx.

    Extracts non-empty paragraphs and table cells.
    Note: merged cells in complex tables may produce duplicate text;
    deduplicate by cell identity if this becomes an issue in production.
    """
    # A .docx is a zip: a tiny file can unpack to gigabytes.
    with ZipFile(BytesIO(docx_bytes)) as z:
        if sum(i.file_size for i in z.infolist()) > _MAX_UNZIPPED_BYTES:
            raise DocumentExtractionError(
                error_kind="file_too_large", message="This document is too large to process."
            )
    doc = Document(BytesIO(docx_bytes))
    parts: list[str] = []

    for para in doc.paragraphs:
        if para.text.strip():
            parts.append(para.text)

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                if cell.text.strip():
                    parts.append(cell.text)

    return "\n\n".join(parts)


def soft_truncate(text: str) -> tuple[str, bool]:
    """Truncate text at the nearest paragraph or sentence boundary below the configured limit.

    Returns:
        Tuple of (text, was_truncated). was_truncated is True only when the text
        exceeded the limit and was cut.
    """
    limit = get_settings().document_truncation_limit
    if len(text) <= limit:
        return text, False

    # Prefer paragraph boundary
    boundary = text.rfind("\n\n", limit // 2, limit)  # a lone early blank line must not cost the rest
    if boundary == -1:
        # Fall back to sentence boundary
        boundary = text.rfind(". ", limit // 2, limit)
    if boundary == -1:
        # Hard cut as last resort
        boundary = limit

    logger.warning(
        "Document truncated at char %d (original length: %d)",
        boundary,
        len(text),
    )
    marker = (
        f"\n\n[Content truncated: document exceeds {limit:,} characters. "
        "To cover the rest, start another session with just that part.]"
    )
    return text[:boundary] + marker, True
