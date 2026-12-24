import logging
import trafilatura

logger = logging.getLogger("super_tutor.extraction")


def extract_markdown(html: bytes) -> str | None:
    """Returns the page's main content as markdown, or None if there isn't enough."""
    text = trafilatura.extract(
        html,
        include_tables=True,
        no_fallback=False,
        output_format="markdown",
    )
    if text and len(text) > 200:
        return text
    logger.debug("trafilatura content too short — chars=%d", len(text) if text else 0)
    return None
