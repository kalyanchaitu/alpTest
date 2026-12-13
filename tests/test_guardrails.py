"""Tests for the dashboard's responsible-use guardrails. Run with:  pytest -q"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import audit  # noqa: E402
import llm_report  # noqa: E402
import webapi  # noqa: E402

SAMPLE = ROOT / "data" / "sample_performance_ratings.csv"


def call(body):
    status, ctype, out = webapi.handle("POST", "audit", {}, json.dumps(body).encode())
    return status, json.loads(out)


def sample_csv(df=None):
    return (pd.read_csv(SAMPLE) if df is None else df).to_csv(index=False)


# --------------------------------------------------------------------------- 1. significance
def test_fisher_matches_known_values():
    assert audit.fisher_p(1, 10, 9, 10) == pytest.approx(0.0011, abs=1e-4)
    assert audit.fisher_p(3, 8, 1, 9) == pytest.approx(0.2941, abs=1e-4)
    assert audit.fisher_p(5, 10, 5, 10) == pytest.approx(1.0)


def test_sample_flags_are_likely_real_and_borderline_is_chance():
    _, d = call({})
    g = {(x["dim"], y["group"]): y for x in d["dims"] for y in x["groups"]}
    assert g[("gender", "Female")]["evidence"] == "Likely real"
    assert g[("age_group", "45+")]["evidence"] == "Likely real"
    assert g[("region", "East")]["evidence"] == "Could be chance"       # ratio 0.81 on 143 people
    assert g[("gender", "Male")]["p_value"] is None                     # reference group has no test


def test_small_gap_below_threshold_is_reported_as_possible_chance():
    rows = [{"gender": "A", "ai_score": 85 if i < 20 else 50} for i in range(40)]
    rows += [{"gender": "B", "ai_score": 85 if i < 14 else 50} for i in range(40)]
    p = audit.prepare(pd.DataFrame(rows))
    r = audit.analyse(p, "gender")
    b = r.groups.set_index("group").loc["B"]
    assert b["impact_ratio"] < 0.8 and b["evidence"] == "Could be chance"
    recs = audit.recommendations([r], 0.8, p)
    assert any("could be chance" in x.title for x in recs)
    assert not any(x.priority == "High" and "B" in x.title for x in recs)
    assert "could be chance" in audit.summary_text([r], 0.8, p)


# --------------------------------------------------------------------------- 2. data quality
def test_invalid_scores_and_bands_are_excluded_and_reported():
    df = pd.read_csv(SAMPLE)
    df["ai_score"] = df["ai_score"].astype(object)
    df.loc[:4, "ai_score"] = 150                  # out of range
    df.loc[5:6, "ai_score"] = "abc"               # not a number
    df.loc[:9, "ai_rating"] = np.nan              # band falls back to score -> rows 0-6 have no usable AI rating
    df.loc[10:11, "ai_rating"] = "Superstar"      # unknown band
    df.loc[20:79, "gender"] = np.nan              # 6% missing
    status, d = call({"csv": sample_csv(df)})
    assert status == 200
    msgs = " ".join(q["message"] for q in d["quality"])
    assert "outside 0–100" in msgs and "not numbers" in msgs and "Superstar" in msgs
    assert "no gender value" in msgs
    assert d["excluded_rows"] == 7              # bad scores with no band; Superstar rows fall back to the score
    assert d["employees"] == 1000 - d["excluded_rows"]
    assert any(q["level"] == "warn" for q in d["quality"])


def test_band_score_mismatch_is_flagged():
    df = pd.read_csv(SAMPLE)
    df.loc[:2, "ai_rating"] = "Unsatisfactory"
    _, d = call({"csv": sample_csv(df)})
    assert any("do not match" in q["message"] for q in d["quality"])


def test_mostly_unusable_file_is_blocked():
    df = pd.read_csv(SAMPLE).drop(columns=["ai_rating"])
    df.loc[:600, "ai_score"] = None
    status, d = call({"csv": sample_csv(df)})
    assert status == 400 and "half the rows" in d["error"]


def test_clean_sample_has_no_quality_warnings():
    _, d = call({})
    assert d["quality"] == []


def test_duplicate_ids_from_browser_are_reported():
    _, d = call({"checks": {"duplicate_ids": 3, "removed_columns": ["employee_id"]}})
    assert any("3 employee IDs appear more than once" in q["message"] for q in d["quality"])


# --------------------------------------------------------------------------- 3. small groups hidden
def tiny_group_csv():
    df = pd.read_csv(SAMPLE)
    df.loc[:5, "region"] = "Island"               # 6 people
    return sample_csv(df)


def test_groups_under_ten_have_no_figures_anywhere():
    status, d = call({"csv": tiny_group_csv()})
    assert status == 200
    region = next(x for x in d["dims"] if x["dim"] == "region")
    island = next(g for g in region["groups"] if g["group"] == "Island")
    assert island["suppressed"] is True
    for k in ("selection_rate", "mgmt_rate", "impact_ratio", "tpr", "fpr", "score_gap", "p_value"):
        assert island[k] is None, k
    assert "Island" not in region["distribution"]
    pay = next(x for x in d["payload"]["dimensions"] if x["dimension"] == "Region")
    pi = next(g for g in pay["groups"] if g["group"] == "Island")
    assert set(pi) == {"group", "employees", "figures"}
    assert "Island,6,hidden" in d["metrics_csv"]
    assert "| Island | 6 | hidden | hidden |" in d["report_md"]


# --------------------------------------------------------------------------- 4. personal data
@pytest.mark.parametrize("col,personal", [
    ("employee_id", True), ("Name", True), ("email", True), ("Email Address", True), ("manager_name", True),
    ("phone", True), ("date_of_birth", True), ("ID", True), ("emp_no", True),
    ("gender", False), ("age_group", False), ("region", False), ("department", False), ("kpi_score", False),
    ("company", False)])
def test_personal_column_rule(col, personal):
    assert audit.is_personal(col) is personal


def test_server_drops_personal_columns_even_if_sent():
    df = pd.read_csv(SAMPLE)
    df.insert(1, "full_name", [f"Person {i}" for i in range(len(df))])
    df.insert(2, "email", [f"p{i}@example.com" for i in range(len(df))])
    _, d = call({"csv": sample_csv(df)})
    assert {"full_name", "email", "employee_id"} <= set(d["removed_columns"])
    blob = json.dumps(d)
    assert "Person 1" not in blob and "@example.com" not in blob
    assert "full_name" not in d["options"]["candidates"]


# --------------------------------------------------------------------------- 5. settings made visible
def test_defaults_produce_no_notes():
    _, d = call({})
    assert d["settings_notes"] == []
    assert "Non-default settings" not in d["report_md"]


def test_changed_threshold_and_filter_are_announced_everywhere():
    _, d = call({"thr": 0.6, "dept": "Sales"})
    notes = " ".join(d["settings_notes"])
    assert "0.60" in notes and "Sales" in notes
    assert "Non-default settings" in d["report_md"]
    assert d["payload"]["non_default_settings"] == d["settings_notes"]
    first = d["metrics_csv"].splitlines()[1]
    assert first.endswith(",0.6,Exceeds or Outstanding,Sales,Synthetic sample data · Sales only")


def test_manual_dimensions_are_announced():
    _, d = call({"dims": ["gender", "region"]})
    assert any("chosen manually" in n for n in d["settings_notes"])


# --------------------------------------------------------------------------- 6. wording
def test_verdicts_are_worded_as_signals():
    _, d = call({})
    assert "Potential adverse impact" in {x["status_text"] for x in d["dims"]}
    assert "not proof of discrimination" in d["summary"]
    assert "screening test, not a legal finding" in d["method"]
    assert "Management ratings can carry their own bias" in d["method"]
    assert "Adverse impact" not in d["report_md"].replace("Potential adverse impact", "")


def test_llm_prompts_carry_the_guardrails():
    assert "not proof of discrimination" in llm_report.SYSTEM_PROMPT
    assert "could be chance" in llm_report.CHAT_PROMPT
    _, d = call({})
    g = d["payload"]["dimensions"][0]["groups"][1]
    assert g["gap_vs_reference"] in ("Likely real", "Could be chance") and "p_value" in g
