"""
Text cleaning utility for extracted content.

Shared by the URL extraction path (trafilatura) and the document extraction
path (pypdf / python-docx). Apply immediately after extraction, before the
text is passed into any workflow or stored in session state.
"""
import re
import unicodedata

# Only real HTML tag names, on one line, bounded: "a < b ... c > d", vector<int> and code
# samples are study material. The bound also keeps the scan linear on hostile input.
_HTML_TAG = re.compile(
    r"</?(?:a|abbr|article|aside|b|blockquote|body|br|button|center|code|div|em|figcaption|figure|font|footer"
    r"|form|h[1-6]|head|header|hr|html|i|iframe|img|input|label|li|link|main|meta|nav|ol|option|p|pre|script"
    r"|section|select|small|span|strong|style|sub|sup|table|\w+:\w+|tbody|td|tfoot|th|thead|title|tr|u|ul|video)"
    r"(?:\s[^<>\n]{0,500})?/?>",
    re.IGNORECASE,
)
_LIGATURES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st", "\u00a0": " "})


def clean_extracted_content(text: str, source_type: str = "document") -> str:
    """
    Normalise extracted text for use as LLM grounding material.

    Args:
        text: Raw extracted text.
        source_type: "document" (pypdf/.docx — strip residual HTML tags) or
                     "url" (trafilatura markdown output — preserve markup).

    Returns:
        Cleaned, stripped text.
    """
    # 1. NFC plus explicit ligatures. NFKC would also flatten superscripts: 10⁵ → 105.
    text = unicodedata.normalize("NFC", text).translate(_LIGATURES)

    # 2. Strip trailing whitespace from each line (preserve leading indentation)
    text = "\n".join(line.rstrip() for line in text.splitlines())

    # 3. Collapse runs of 3+ blank lines down to a single blank line (two newlines)
    text = re.sub(r"\n{3,}", "\n\n", text)

    # 4. Strip residual HTML/XML tags for document source type only
    #    (trafilatura already produces clean markdown — don't alter its structure)
    if source_type == "document":
        text = _HTML_TAG.sub("", text)

    # 5. Strip leading/trailing whitespace from the whole text
    return text.strip()
