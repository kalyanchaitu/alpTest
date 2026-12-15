"""Vercel entry point: every /api/* request is rewritten here (see vercel.json) and handled by webapi.handle."""
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import webapi  # noqa: E402

MAX_BODY = 4_500_000


class handler(BaseHTTPRequestHandler):
    def _route(self) -> str:
        url = urlparse(self.path)
        route = parse_qs(url.query).get("route", [""])[0]
        if not route and url.path.startswith("/api/"):
            route = url.path[len("/api/"):]
        return route

    def _send(self, status: int, ctype: str, body: bytes):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(*webapi.handle("GET", self._route(), dict(self.headers), b""))

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            self._send(413, "application/json", b'{"error": "The request is too large (over 4.5 MB)."}')
            return
        self._send(*webapi.handle("POST", self._route(), dict(self.headers), self.rfile.read(length)))
