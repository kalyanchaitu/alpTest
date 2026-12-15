"""Vercel entry point: every /api/* request is rewritten here (see vercel.json) and handled by webapi.handle."""
import sys
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import webapi  # noqa: E402

MAX_BODY = 4_500_000
SLOW_ROUTES = {"report", "chat", "wait"}   # AI calls: keep the connection alive while the model works
KEEPALIVE_S = 5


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
        route, headers, body = self._route(), dict(self.headers), self.rfile.read(length)
        if route in SLOW_ROUTES:
            self._send_with_keepalive(route, headers, body)
        else:
            self._send(*webapi.handle("POST", route, headers, body))

    def _send_with_keepalive(self, route: str, headers: dict, body: bytes):
        """AI calls can take a minute or more. Some networks silently drop a connection that carries no data for
        about a minute, leaving the browser waiting forever. So send the headers at once, then a space every few
        seconds while the model works (whitespace before JSON is still valid JSON), then the answer. Errors are
        reported in the JSON's "error" field, which the page already checks."""
        result: dict = {}
        worker = threading.Thread(target=lambda: result.update(r=webapi.handle("POST", route, headers, body)), daemon=True)
        worker.start()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        try:
            self.wfile.flush()
            while worker.is_alive():
                worker.join(KEEPALIVE_S)
                if worker.is_alive():
                    self.wfile.write(b" ")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return   # the browser went away; the model call stops at its own deadline
        status, _ctype, out = result.get("r", (500, "", b'{"error": "The server stopped unexpectedly. Try again."}'))
        self.wfile.write(out)
