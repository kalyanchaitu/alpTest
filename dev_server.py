"""Run the web dashboard locally:  python dev_server.py   then open http://localhost:8000

Serves public/ and the same /api/* routes as the Vercel deployment. Needs only pandas and numpy.
For AI features, set ANTHROPIC_API_KEY (or OPENROUTER_API_KEY) first.
"""
import json
import os
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import webapi  # noqa: E402


# The same security headers as the live site (vercel.json), so local runs and tests catch policy problems.
_HEADERS = [(h["key"], h["value"]) for rule in json.loads((ROOT / "vercel.json").read_text()).get("headers", [])
            for h in rule["headers"]]


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        for k, v in _HEADERS:
            self.send_header(k, v)
        super().end_headers()

    def _api(self, method: str, body: bytes = b""):
        status, ctype, out = webapi.handle(method, self.path.split("?")[0][len("/api/"):], dict(self.headers), body)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(out)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._api("GET")
        return super().do_GET()

    def do_POST(self):
        if not self.path.startswith("/api/"):
            self.send_error(404)
            return
        self._api("POST", self.rfile.read(int(self.headers.get("Content-Length") or 0)))

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    server = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(ROOT / "public")))
    print(f"Fairness Auditor on http://localhost:{port}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
