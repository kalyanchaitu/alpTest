"""Browser tests: start the dashboard on a local port with a stand-in AI (no key, no cost) and drive it with Playwright.

Run:  pytest tests/e2e        (needs: pip install pytest-playwright  &&  playwright install chromium)
Set CHROME_PATH to use an installed Chrome instead of Playwright's Chromium.
"""
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
playwright = pytest.importorskip("playwright.sync_api", reason="Playwright is not installed")

@pytest.fixture(scope="session")
def base_url():
    """The dashboard with a stand-in AI, in its own process so nothing is patched inside the test run."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "OPENROUTER_API_KEY")}
    proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("mock_server.py")), str(port)], env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    url = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            urllib.request.urlopen(url + "/api/health", timeout=1).read(); break
        except Exception:
            if proc.poll() is not None:
                raise RuntimeError("Test server failed: " + proc.stderr.read().decode()[-2000:])
            time.sleep(0.1)
    yield url
    proc.terminate(); proc.wait(timeout=5)


@pytest.fixture(scope="session")
def browser():
    with playwright.sync_playwright() as p:
        exe = os.environ.get("CHROME_PATH")
        b = p.chromium.launch(executable_path=exe, args=["--no-sandbox"]) if exe else p.chromium.launch()
        yield b
        b.close()


@pytest.fixture
def page(browser, base_url):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    pg = ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    pg.on("console", lambda m: ("Content Security Policy" in m.text or "Refused" in m.text) and pg.errors.append(m.text))
    pg.route("**/fonts.g*/**", lambda r: r.abort())          # no network in tests
    pg.route("**/_vercel/insights/**", lambda r: r.fulfill(status=200, body="", content_type="text/javascript"))
    pg.goto(base_url)
    yield pg
    ctx.close()


def load_sample(pg):
    pg.click("#use-sample")
    pg.wait_for_function("() => state.loaded && !state.loading")
    pg.evaluate("document.querySelectorAll('.toast').forEach(e => e.remove())")


def generate_report(pg):
    pg.evaluate("draftReport()")
    pg.wait_for_function("() => !state.busy", timeout=30000)
