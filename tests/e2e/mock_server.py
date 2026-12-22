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

REPORT = ("## Summary\nWomen get top AI recommendations **0.58** times as often as men, and employees aged 45+ **0.60** times as often "
          "as those aged 30–44 [FAIR-1]. Hold a calibration panel before ratings are final [POL-4].\n\n"
          "## Observations\n### O1. Women get far fewer top ratings\n- **What we see:** ratio 0.58.\n"
          "- **Where it comes from:** partly the input scores, led by Behaviours (manager judgement), and partly added by the AI.\n"
          "- **Why it matters:** top ratings drive pay and promotion; the gap is likely real.\n"
          "### O2. Employees aged 45+ get fewer top ratings\n- **What we see:** ratio 0.60.\n"
          "- **Where it comes from:** mostly added by the AI; the AI may weight tenure (a hypothesis to check) [PLAY-3].\n\n"
          "## Proposed actions\n| # | Action | Addresses | Owner | By when | How we will know it worked |\n|---|---|---|---|---|---|\n"
          "| A1 | Hold a calibration panel before ratings are released [POL-4] | O1, O2 | HR Business Partner | Before ratings are final | Ratio at least 0.80 |\n\n"
          "## Watch list\n- Re-run the audit every cycle [PLAY-8].\n\n## Follow-up\n- Re-run in 90 days.\n\n"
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
