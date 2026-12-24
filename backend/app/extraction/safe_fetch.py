"""
Fetch a user-supplied URL without letting it reach private infrastructure (SSRF).

The address check lives in the connection backend, so it covers every redirect
hop, and the socket is opened to the exact IP that was checked — a second DNS
lookup can't swap in an internal address (DNS rebinding).
"""
import ipaddress
import socket
import time

import httpcore
import httpx
from trafilatura.downloads import USER_AGENT  # Wikipedia and others reject unidentified clients

MAX_BYTES = 20 * 1024 * 1024
TOTAL_TIMEOUT_S = 30


class FetchError(Exception):
    def __init__(self, kind: str):
        self.kind = kind
        super().__init__(kind)


class BlockedAddressError(Exception):
    """Host resolves to a non-public address."""


def _public_ip(host: str, port: int) -> str:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as e:
        raise httpcore.ConnectError(str(e)) from e
    ips = [ipaddress.ip_address(info[4][0].split("%")[0]) for info in infos]
    for ip in ips:
        # IPv4-mapped IPv6 (::ffff:127.0.0.1) must be judged by the inner address.
        inner = getattr(ip, "ipv4_mapped", None) or ip
        if not inner.is_global or inner.is_multicast:
            raise BlockedAddressError(host)
    # Prefer IPv4: many hosts have no working IPv6 egress.
    return str(min(ips, key=lambda ip: ip.version))


class _DeadlineStream(httpcore.NetworkStream):
    """Applies one deadline to the whole exchange; per-read timeouts let a server drip forever."""

    def __init__(self, stream, deadline: float):
        self._stream, self._deadline = stream, deadline

    def _left(self, timeout):
        left = self._deadline - time.monotonic()
        if left <= 0:
            raise httpcore.ReadTimeout("total deadline exceeded")
        return left if timeout is None else min(left, timeout)

    def read(self, max_bytes, timeout=None):
        return self._stream.read(max_bytes, self._left(timeout))

    def write(self, buffer, timeout=None):
        self._stream.write(buffer, self._left(timeout))

    def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        return _DeadlineStream(
            self._stream.start_tls(ssl_context, server_hostname, self._left(timeout)), self._deadline
        )

    def close(self):
        self._stream.close()

    def get_extra_info(self, info):
        return self._stream.get_extra_info(info)


class _PublicOnlyBackend(httpcore.SyncBackend):
    def __init__(self, deadline: float):
        self._deadline = deadline

    def connect_tcp(self, host, port, **kwargs):
        return _DeadlineStream(super().connect_tcp(_public_ip(host, port), port, **kwargs), self._deadline)


class _PublicOnlyTransport(httpx.HTTPTransport):
    def __init__(self, deadline: float):
        super().__init__(trust_env=False)
        self._pool = httpcore.ConnectionPool(
            ssl_context=httpx.create_ssl_context(trust_env=False),
            network_backend=_PublicOnlyBackend(deadline),
        )


def safe_fetch(url: str) -> tuple[bytes, str]:
    """Return (body, content_type). Raises FetchError with a user-facing kind."""
    deadline = time.monotonic() + TOTAL_TIMEOUT_S
    try:
        with httpx.Client(
            transport=_PublicOnlyTransport(deadline),
            trust_env=False,  # env proxies would bypass the address check
            follow_redirects=True,
            max_redirects=5,
            timeout=10,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5",
            },
        ) as client, client.stream("GET", url) as resp:
            if resp.status_code in (401, 402, 403):
                raise FetchError("paywall")
            if resp.status_code >= 400:
                raise FetchError("unreachable")
            body = bytearray()
            for chunk in resp.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise FetchError("unreachable")
            return bytes(body), resp.headers.get("content-type", "").lower()
    except (BlockedAddressError, httpx.InvalidURL, httpx.UnsupportedProtocol) as e:
        raise FetchError("invalid_url") from e
    except httpx.HTTPError as e:
        raise FetchError("unreachable") from e
