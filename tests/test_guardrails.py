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
    df["ai_recommendation_score"] = df["ai_recommendation_score"].astype(object)
    df.loc[:4, "ai_recommendation_score"] = 150                  # out of range
    df.loc[5:6, "ai_recommendation_score"] = "abc"               # not a number
    df.loc[:9, "ai_recommendation"] = np.nan              # band falls back to score -> rows 0-6 have no usable AI rating
    df.loc[10:11, "ai_recommendation"] = "Superstar"      # unknown band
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
    df.loc[:2, "ai_recommendation"] = "Unsatisfactory"
    _, d = call({"csv": sample_csv(df)})
    assert any("do not match" in q["message"] for q in d["quality"])


def test_mostly_unusable_file_is_blocked():
    df = pd.read_csv(SAMPLE).drop(columns=["ai_recommendation"])
    df.loc[:600, "ai_recommendation_score"] = None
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
    assert "must be made without seeing the AI recommendation" in d["method"]
    assert "Adverse impact" not in d["report_md"].replace("Potential adverse impact", "")


def test_llm_prompts_carry_the_guardrails():
    assert "not proof of discrimination" in llm_report.SYSTEM_PROMPT
    assert "could be chance" in llm_report.CHAT_PROMPT
    _, d = call({})
    g = d["payload"]["dimensions"][0]["groups"][1]
    assert g["gap_vs_comparison_group"] in ("Likely real", "Could be chance") and "p_value" in g



# --------------------------------------------------------------------------- naming: AI recommendation vs reference rating
def test_new_column_names_are_preferred_and_old_ones_still_work():
    rows = "".join(f"{g},{a},{r}\n" for g, a, r in [("M", 85, 84), ("F", 70, 86)] * 40)
    new = "gender,ai_recommendation_score,reference_score\n" + rows
    old = "gender,ai_score,management_score\n" + rows
    _, a = call({"csv": new})
    _, b = call({"csv": old})
    assert a["dims"][0]["groups"] == b["dims"][0]["groups"] and a["has_truth"]


def test_reference_source_changes_wording_not_figures():
    _, ind = call({})
    _, man = call({"ref_source": "manager"})
    assert ind["dims"] == man["dims"]
    assert "independent assessment" in ind["method"] and "manager's own rating" in man["method"]
    assert any("manager's rating" in n for n in man["settings_notes"]) and ind["settings_notes"] == []
    assert ind["payload"]["reference_source"] == "Independent assessment"
    assert man["payload"]["reference_source"] == "Manager's rating"
    assert "Managers rated the same groups top" in man["report_md"]
    assert "The independent assessment rated the same groups top" in ind["report_md"]
    status, d = call({"ref_source": "astrology"})
    assert status == 400


def test_wording_uses_ai_recommendation():
    _, d = call({})
    assert "AI recommendation" in d["method"] and "AI recommendations show potential adverse impact" in d["summary"]
    assert "ai_recommendation_top_rate" in d["payload"]["dimensions"][0]["groups"][0]
    assert "manager_top_rating_rate" not in json.dumps(d["payload"])


# --------------------------------------------------------------------------- charter thresholds on every metric
def test_every_dimension_reports_all_metric_flags():
    _, d = call({})
    f = {x["dim"]: x["flags"] for x in d["dims"]}
    assert f["gender"] == {'impact_ratio': True, 'parity': True, 'tpr': True, 'fpr': False, 'equalised_odds': True}
    assert f["region"] == {'impact_ratio': False, 'parity': False, 'tpr': True, 'fpr': False, 'equalised_odds': True}   # East: 0.81, 8.4%; TPR gap 12.7%
    assert all(set(x) == {"impact_ratio", "parity", "tpr", "fpr", "equalised_odds"} for x in f.values())
    t = d["options"]["thresholds"]
    assert t["parity"] == 0.10 and t["equalised_odds"] == 0.10 and t["impact_ratio"] == 0.8
    assert d["payload"]["statistical_parity_difference_threshold"] == "10 percentage points"
    assert "flagged above 10 percentage points" in d["method"]


def test_parity_gap_alone_gets_a_watch_recommendation():
    rows = [{"gender": "A", "ai_score": 85 if i < 50 else 50} for i in range(100)]
    rows += [{"gender": "B", "ai_score": 85 if i < 38 else 50} for i in range(100)]   # ratio 0.76? no: 0.38/0.50
    p = audit.prepare(pd.DataFrame(rows))
    r = audit.analyse(p, "gender", thr=0.7)                                          # ratio 0.76 passes at 0.70
    assert r.dpd > 0.10 and r.worst_di >= 0.7
    recs = audit.recommendations([r], 0.7, p)
    assert any("statistical parity difference" in x.title for x in recs) or any(x.title.startswith("Watch") for x in recs)


def test_adjustable_thresholds_change_flags_and_are_noted():
    _, d = call({"parity_thr": 0.25, "eo_thr": 0.3, "min_n": 50})
    g = next(x for x in d["dims"] if x["dim"] == "gender")["flags"]
    assert g["parity"] is False and g["tpr"] is False and g["impact_ratio"] is True
    assert d["settings"]["parity_thr"] == 0.25 and d["settings"]["min_n"] == 50
    assert len(d["settings_notes"]) == 3


def test_threshold_limits_are_validated():
    for bad in ({"parity_thr": 0.5}, {"eo_thr": 0}, {"min_n": 5}, {"min_n": "x"}):
        status, d = call(bad)
        assert status == 400, bad


def test_heatmap_and_data_check():
    _, d = call({})
    h = next(x for x in d["dims"] if x["dim"] == "gender")["heatmap"]
    assert h["rows"] and h["cols"] and all(c["rate"] is None or c["n"] >= h["min_n"] for c in h["cells"].values())
    dc = d["data_check"]
    assert dc["rows_loaded"] == 1000 and dc["rows_used"] == 1000
    assert not any(c["name"].lower() in ("employee_id", "name") for c in dc["columns"])
