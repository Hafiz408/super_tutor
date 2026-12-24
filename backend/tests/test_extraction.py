"""URL extraction: failure kinds, linked PDFs, and the SSRF guard."""
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

import pytest

from app.extraction import safe_fetch as sf
from app.extraction.chain import ExtractionError, extract_content

ARTICLE = b"<html><body><article><p>" + b"Plants turn light into sugar. " * 30 + b"</p></article></body></html>"


async def _kind(url):
    with pytest.raises(ExtractionError) as e:
        await extract_content(url)
    return e.value.kind


@pytest.mark.asyncio
async def test_article_text_is_returned():
    with patch("app.extraction.chain.safe_fetch", return_value=(ARTICLE, "text/html")):
        text, truncated = await extract_content("https://example.com")
    assert "Plants turn light into sugar" in text and truncated is False


@pytest.mark.asyncio
async def test_linked_pdf_uses_document_extractor():
    with (
        patch("app.extraction.chain.safe_fetch", return_value=(b"%PDF-1.7", "application/pdf")),
        patch("app.extraction.chain.extract_document", return_value=("paper", True)),
    ):
        assert await extract_content("https://example.com/a.pdf") == ("paper", True)


@pytest.mark.asyncio
async def test_failure_kinds():
    assert await _kind("not-a-url") == "invalid_url"
    with patch("app.extraction.chain.safe_fetch", return_value=(b"<html></html>", "text/html")):
        assert await _kind("https://example.com") == "empty"
        assert await _kind("https://www.nytimes.com/x") == "paywall"
        assert await _kind("https://microsoft.com/x") == "empty"  # contains "ft.com"
    with patch("app.extraction.chain.safe_fetch", side_effect=sf.FetchError("unreachable")):
        assert await _kind("https://example.com") == "unreachable"


@pytest.mark.parametrize("url", [
    "http://127.0.0.1/", "http://localhost/", "http://2130706433/", "http://[::1]/",
    "http://[::ffff:127.0.0.1]/", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0/", "file:///etc/passwd",
])
def test_private_addresses_are_blocked(url):
    with pytest.raises(sf.FetchError) as e:
        sf.safe_fetch(url)
    assert e.value.kind == "invalid_url"


def test_redirect_to_private_address_is_blocked(monkeypatch):
    """The first hop is allowed; the redirect target must still be checked."""
    hits = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{server.server_port}/secret")
            self.end_headers()

        def log_message(self, *a): ...

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    real = sf._public_ip
    monkeypatch.setattr(sf, "_public_ip", lambda h, p: "127.0.0.1" if h == "public.test" else real(h, p))
    try:
        with pytest.raises(sf.FetchError) as e:
            sf.safe_fetch(f"http://public.test:{server.server_port}/start")
    finally:
        server.shutdown()
    assert e.value.kind == "invalid_url"
    assert hits == ["/start"]


def test_mixed_dns_answer_is_blocked(monkeypatch):
    answer = [(socket.AF_INET, 1, 6, "", (ip, 80)) for ip in ("93.184.216.34", "10.0.0.5")]
    monkeypatch.setattr(sf.socket, "getaddrinfo", lambda *a, **k: answer)
    with pytest.raises(sf.BlockedAddressError):
        sf._public_ip("rebind.test", 80)


def test_dripping_server_hits_the_total_deadline(monkeypatch):
    """One header a second keeps every single read fast; the whole exchange must still end."""
    import time

    class Drip(BaseHTTPRequestHandler):
        def do_GET(self):
            try:
                self.wfile.write(b"HTTP/1.1 200 OK\r\n")
                for i in range(40):
                    self.wfile.write(f"X-{i}: a\r\n".encode())
                    time.sleep(0.1)
            except OSError:
                pass

        def log_message(self, *a): ...

    server = HTTPServer(("127.0.0.1", 0), Drip)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(sf, "_public_ip", lambda h, p: "127.0.0.1")
    monkeypatch.setattr(sf, "TOTAL_TIMEOUT_S", 0.5)
    start = time.monotonic()
    with pytest.raises(sf.FetchError):
        sf.safe_fetch(f"http://slow.test:{server.server_port}/")
    assert time.monotonic() - start < 2
