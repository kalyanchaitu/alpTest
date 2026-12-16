"""Test server for the browser tests: the real dashboard and API, with a stand-in AI (no key, no network, no cost).

Usage: python tests/e2e/mock_server.py PORT
"""
import os
import sys
import time
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
os.environ["OPENROUTER_API_KEY"] = "test-key"
os.environ.pop("ANTHROPIC_API_KEY", None)
import dev_server  # noqa: E402
import llm_report  # noqa: E402
import webapi  # noqa: E402

REPORT = ("## Executive summary\nThe AI recommends top ratings for **employees aged 45+** 0.65 times as often as for those aged 30–44, "
          "and for women 0.75 times as often as for men [FAIR-1]. The reference rating rates these groups about the same, so the "
          "gap most likely comes from the AI [FAIR-4].\n\n## Key findings\n- Age 45+: ratio 0.65.\n- Women: ratio 0.75.\n\n"
          "## Likely causes\n- The AI may weight tenure (a hypothesis to check) [PLAY-3].\n\n"
          "## Recommended actions\n| Priority | Action | Owner | When | Success criteria |\n|---|---|---|---|---|\n"
          "| High | Hold a calibration panel before ratings are released [POL-4] | HR Business Partner | Before ratings are final | Ratio at least 0.80 |\n\n"
          "## Monitoring and governance\n- Re-run the audit every cycle [PLAY-8].\n\n## Follow-up audit\n- Re-run in 90 days.\n\n"
          "This is not legal advice.\n\n## Sources\n[FAIR-1] Metrics guide\n[POL-4] HR Policy: Calibration")


def fake(messages, key, model, timeout=60, fallbacks=None, cancel=None):
    time.sleep(0.2)
    if "Write the report" in messages[-1]["content"]:
        return REPORT, model
    return "The most affected group is employees aged 45+, with a ratio of **0.65** [FAIR-1].", model


llm_report.call_openrouter = fake
llm_report.call_anthropic = fake
webapi._fetch_free_models = lambda: (_ for _ in ()).throw(RuntimeError("offline in tests"))

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    ThreadingHTTPServer(("127.0.0.1", port), partial(dev_server.Handler, directory=str(ROOT / "public"))).serve_forever()
