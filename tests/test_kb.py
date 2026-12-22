"""Tests for the reference library and grounded (RAG) report generation. No network needed."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import kb  # noqa: E402
import llm_report  # noqa: E402
import webapi  # noqa: E402


@pytest.fixture(scope="module")
def payload():
    return webapi.run_audit({})["payload"]


def test_library_loads_with_unique_ids():
    lib = kb.library()
    assert len(lib) >= 25
    assert len({p.id for p in lib}) == len(lib)
    assert {d["doc"] for d in kb.documents()} == {"hr_policy", "rating_framework", "fairness_metrics_guide",
                                                  "remediation_playbook", "regulatory_context"}
    assert all(p.text and p.title for p in lib)


def test_bm25_ranks_the_obvious_section_first():
    top = kb.index().search("employee appeal human review of rating", 1)[0][0]
    assert top.id == "POL-8"
    top = kb.index().search("four-fifths rule disparate impact ratio", 1)[0][0]
    assert top.id == "FAIR-1"


def test_retrieval_covers_each_finding(payload):
    ids = [p["id"] for p in kb.retrieve(payload)]
    assert len(ids) <= 12 and len(ids) == len(set(ids))
    for must in ("POL-4", "PLAY-3", "PLAY-6", "POL-5"):   # calibration, proxies, no group adjustment, 2nd review
        assert must in ids, must
    assert all(p["why"] for p in kb.retrieve(payload))


def test_no_findings_still_gets_governance_passages():
    quiet = {"dimensions": [{"dimension": "Gender", "groups": [{"group": "A", "status": "Within threshold"}]}]}
    ids = [p["id"] for p in kb.retrieve(quiet)]
    assert "PLAY-3" not in ids and ids


def test_question_retrieval_is_selective():
    assert [p["id"] for p in kb.retrieve_for_question("Can employees appeal their rating?")][0] == "POL-8"
    assert kb.retrieve_for_question("hello there") == []


def test_prompt_contains_passages_and_rules(payload):
    ps = kb.retrieve(payload)
    msgs = llm_report.build_messages(payload, ps)
    assert "Cite ONLY the IDs given" in msgs[0]["content"]
    assert all(f"[{p['id']}]" in msgs[1]["content"] for p in ps)
    assert "Audit data (JSON)" in msgs[1]["content"]
    # without passages, the original prompt is unchanged
    assert "Reference passages" not in llm_report.build_messages(payload)[0]["content"]


def test_citation_check_and_number_check(payload):
    ps = kb.retrieve(payload)
    text = "Calibrate first [POL-4], appeals within 15 working days [POL-8], invent [ABC-7]. Ratio 0.65; fake 12.3%."
    c = kb.check_citations(text, ps)
    assert "POL-4" in c["used"] and c["unknown"] == ["ABC-7"]
    bad = llm_report.unverified_numbers(text, payload, ps)
    assert bad == ["12.3%"]        # citation IDs, passage numbers and audit figures are not flagged


def test_report_endpoint_returns_sources(monkeypatch, payload):
    monkeypatch.setenv("OPENROUTER_API_KEY", "k")
    seen = {}

    def fake(messages, key, model):
        seen["user"] = messages[1]["content"]
        return "## Recommended actions\nCalibrate [POL-4]. Made up [ZZZ-1].", model
    d = webapi.draft({"payload": payload, "model": "a/b:free"}, {}, caller=fake)
    assert "[POL-4]" in seen["user"]
    assert d["cited"] == ["POL-4"] and d["unknown_citations"] == ["ZZZ-1"]
    assert {p["id"] for p in d["sources"]} >= {"POL-4"}
    json.dumps(d)


def test_audit_and_kb_routes(payload):
    status, ctype, body = webapi.handle("POST", "audit", {}, b"{}")
    assert status == 200 and json.loads(body)["passages"]
    status, ctype, body = webapi.handle("GET", "kb", {}, b"")
    k = json.loads(body)
    assert status == 200 and len(k["documents"]) == 5 and len(k["passages"]) == len(kb.library())


def test_normalize_citations_handles_typographic_dashes_and_parentheses():
    text = "Gap is AI-driven (FAIR‑3) and [FAIR‑4]; see [POL–4]. Keep (2024) and [x] alone."
    out = kb.normalize_citations(text)
    assert "[FAIR-3]" in out and "[FAIR-4]" in out and "[POL-4]" in out
    assert "(2024)" in out and "[x]" in out
    assert kb.citations(out) == ["FAIR-3", "FAIR-4", "POL-4"]
