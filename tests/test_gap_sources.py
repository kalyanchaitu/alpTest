"""Where a group's AI-assisted rating gap arises: in the input scores, or added by the AI.

Run with:  pytest -q   (no network)."""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import audit  # noqa: E402
import llm_report  # noqa: E402
import webapi  # noqa: E402

SAMPLE = ROOT / "data" / "sample_performance_ratings.csv"


def synthetic(ai_penalty=0.0, behaviour_penalty=0.0, n=600, seed=1):
    """Two groups with the same KPI and competency scores. `behaviour_penalty` lowers group B's behaviour score
    (an input problem); `ai_penalty` lowers the AI's score for group B on the same inputs (an AI problem)."""
    rng = np.random.default_rng(seed)
    g = np.where(np.arange(n) % 2 == 0, "A", "B")
    kpi = rng.normal(80, 6, n).clip(0, 100)
    comp = rng.normal(75, 6, n).clip(0, 100)
    beh = (rng.normal(75, 6, n) - np.where(g == "B", behaviour_penalty, 0)).clip(0, 100)
    ref = 0.6 * kpi + 0.2 * comp + 0.2 * beh
    ai = (ref - np.where(g == "B", ai_penalty, 0) + rng.normal(0, 1, n)).clip(0, 100)
    return pd.DataFrame({"group": g, "kpi_score": kpi.round(1), "competency_score": comp.round(1),
                         "behaviour_score": beh.round(1), "reference_score": ref.round(1),
                         "ai_recommendation_score": ai.round(1)})


def sources(raw, given=None):
    p = audit.prepare(raw, ["group"])
    m = audit.rating_method(p, given)
    r = audit.analyse(p, "group")
    return p, m, r, audit.gap_sources(p, r, m)


def test_sample_inputs_and_template_weights():
    p = audit.prepare(pd.read_csv(SAMPLE))
    assert p.inputs == ["kpi_score", "competency_score", "behaviour_score"]
    m = audit.rating_method(p)
    assert m.source == "template"
    assert [round(x["weight"], 2) for x in m.inputs] == [0.6, 0.2, 0.2]
    assert [x["scored_by"] for x in m.inputs] == ["Measured vs targets", "Manager judgement", "Manager judgement"]


def test_sample_planted_bias_arises_in_ai_scoring():
    """Age and region bias is built into the AI: inputs are similar, so the gap must be added by the AI."""
    p = audit.prepare(pd.read_csv(SAMPLE))
    m = audit.rating_method(p)
    for dim, group in (("age_group", "45+"), ("region", "East")):
        v = audit.gap_sources(p, audit.analyse(p, dim), m)[group]
        assert v["main"] == "ai", (dim, v["where"])
        assert v["ai_gap"] < -1 and v["from_ai"] < -2
        assert abs(v["from_inputs"] + v["from_ai"] - v["ai_gap"]) < 1e-9


def test_sample_manager_effect_lands_in_judgement_inputs():
    """Answer key: women rated by male managers get lower behaviour (-12) and competency (-8) scores. So women's gap
    comes from both the inputs (led by Behaviours) and the AI, and the male-manager group's gap from the inputs."""
    raw = pd.read_csv(SAMPLE)
    assert set(raw["manager_gender"]) == {"Female", "Male"}
    p = audit.prepare(raw, ["gender", "manager_gender"])
    m = audit.rating_method(p)
    women = audit.gap_sources(p, audit.analyse(p, "gender"), m)["Female"]
    assert women["main"] == "both" and women["lead"] == "Behaviours" and women["from_inputs"] < -2
    mgr = audit.analyse(p, "manager_gender")
    assert mgr.reference == "Female"
    male_mgr = audit.gap_sources(p, mgr, m)["Male"]
    assert male_mgr["main"] == "inputs" and male_mgr["lead_scored_by"] == "Manager judgement"
    w = p.df[p.df["gender"] == "Female"].groupby("manager_gender")["decision"].mean()
    assert w["Male"] / w["Female"] < 0.8          # women with a male manager get far fewer top AI recommendations


def test_ai_penalty_is_attributed_to_ai():
    _, _, _, s = sources(synthetic(ai_penalty=4))
    assert s["B"]["main"] == "ai"
    assert s["B"]["from_ai"] < -3


def test_behaviour_penalty_is_attributed_to_the_input():
    _, _, _, s = sources(synthetic(behaviour_penalty=15))
    assert s["B"]["main"] == "inputs"
    assert s["B"]["lead"] == "Behaviours"
    assert s["B"]["lead_scored_by"] == "Manager judgement"


def test_no_material_gap():
    _, _, _, s = sources(synthetic())
    (v,) = s.values()          # whichever group is the comparison group, the other has no material gap
    assert v["main"] == "none"


def test_weights_from_settings_override_template():
    raw = synthetic(ai_penalty=4)
    given = {"kpi_score": {"weight": 50, "scored_by": "Measured vs targets"},
             "competency_score": {"weight": 25, "scored_by": "Peer or 360 feedback"},
             "behaviour_score": {"weight": 25, "scored_by": "Manager judgement"}}
    _, m, _, _ = sources(raw, given)
    assert m.source == "settings"
    assert [round(x["weight"], 2) for x in m.inputs] == [0.5, 0.25, 0.25]
    assert m.inputs[1]["scored_by"] == "Peer or 360 feedback"


def test_unknown_inputs_get_weights_estimated_from_reference():
    raw = synthetic().rename(columns={"kpi_score": "output_score", "competency_score": "skills_score",
                                      "behaviour_score": "conduct_score"})
    p, m, _, _ = sources(raw)
    assert p.inputs == ["output_score", "skills_score", "conduct_score"]
    assert m.source == "estimated"
    assert [round(x["weight"], 1) for x in m.inputs] == [0.6, 0.2, 0.2]


def test_no_inputs_means_no_method():
    raw = synthetic()[["group", "reference_score", "ai_recommendation_score"]]
    p, m, _, s = sources(raw)
    assert p.inputs == [] and m is None and s == {}
    payload = llm_report.build_payload([audit.analyse(p, "group")], p, 0.8, "test", [], m)
    assert isinstance(payload["rating_method"], str) and "cannot say where" in payload["rating_method"]


def test_payload_and_prompt_carry_the_evidence():
    out = webapi.run_audit({})
    pl = out["payload"]
    assert "60%" in pl["rating_method"]["how_the_overall_score_is_built"]
    female = next(g for d in pl["dimensions"] for g in d["groups"] if g["group"] == "Female")
    src = female["where_the_score_gap_comes_from"]
    assert src["main_source"].startswith("Both the inputs (led by Behaviours)")
    assert {"input", "scored_by", "weight", "average_gap", "contribution_to_score_gap"} <= set(src["inputs"][0])
    assert "where_the_score_gap_comes_from" in llm_report.SYSTEM_PROMPT
    # every figure in the new block passes the number check: a report quoting them is not flagged
    text = f"Women score {src['ai_assisted_rating_gap_vs_comparison_group']} on average; {src['added_by_the_ai']} is added by the AI and inputs explain {src['explained_by_input_scores']}."
    assert llm_report.unverified_numbers(text, pl) == []


def test_rule_based_actions_target_the_source():
    out = webapi.run_audit({})
    rec = next(r for r in out["recommendations"] if r["title"].startswith("AI recommendations may under-rate Female"))
    assert "is added by the AI" in rec["finding"]
    assert any("AI vendor" in a for a in rec["actions"])
    assert any("Behaviours is scored" in a for a in rec["actions"])
    assert "Where the AI-assisted rating gap arises" in out["report_md"]
    assert out["rating_method"]["source"] == "template"
    assert out["dims"][0]["gap_sources"]["Female"]["main"] == "both"


def test_settings_method_is_noted_and_used():
    m = {"kpi_score": {"weight": 40, "scored_by": "Measured vs targets"},
         "competency_score": {"weight": 30, "scored_by": "Manager judgement"},
         "behaviour_score": {"weight": 30, "scored_by": "Manager judgement"}}
    out = webapi.run_audit({"method": m})
    assert out["rating_method"]["source"] == "settings"
    assert any("Rating method entered in Settings" in n for n in out["settings_notes"])
    json.dumps(out)   # serialisable


def test_kb_retrieves_for_the_gap_source():
    import kb
    out = webapi.run_audit({})
    whys = [w for p in out["passages"] for w in p["why"]]
    assert "Gap is added by the AI" in whys


def test_guardrails_accept_the_new_section_and_evidence_backed_cause():
    import guardrails
    report = ("## Executive summary\nx\n## Key findings\nx\n## Where the gap arises and likely causes\n"
              "- Because the tool, not the inputs, drives most of the gap, the vendor should explain it.\n"
              "## Recommended actions\n| Priority | Action | Owner | When | Success criteria |\n|---|---|---|---|---|\n"
              "## Monitoring and governance\n- This is not legal advice.\n## Follow-up audit\nx\n")
    checks = {c["id"]: c for c in guardrails.check_output(report)}
    assert checks["structure"]["status"] == "pass", checks["structure"]
    assert checks["causes"]["status"] == "pass", checks["causes"]
    # a mechanism stated as fact, with no gap evidence, is still flagged
    bad = report.replace("Because the tool, not the inputs, drives most of the gap, the vendor should explain it.",
                         "The gap is caused by the vendor's training data.")
    assert {c["id"]: c for c in guardrails.check_output(bad)}["causes"]["status"] == "flagged"


def test_new_report_structure_passes_structure_check():
    import guardrails
    report = ("## Summary\nx\n## Observations\n### O1. Women get fewer top ratings\n- **What we see:** x\n"
              "## Proposed actions\n| # | Action | Addresses | Owner | By when | How we will know it worked |\n|---|---|---|---|---|---|\n"
              "## Watch list\nNothing to watch.\n## Follow-up\nRe-run. This is not legal advice.\n")
    assert {c["id"]: c for c in guardrails.check_output(report)}["structure"]["status"] == "pass"
    missing = {c["id"]: c for c in guardrails.check_output(report.replace("## Watch list", "## Other"))}["structure"]
    assert missing["status"] == "blocked" and "Watch list" in missing["detail"]
    assert "## Observations" in llm_report.SYSTEM_PROMPT and "How we will know it worked" in llm_report.SYSTEM_PROMPT


# --------------------------------------------------------------------------- rater (manager) check
def test_manager_check_finds_the_planted_rater_effect():
    p = audit.prepare(pd.read_csv(SAMPLE))
    assert p.managers == ["manager_gender"]
    assert "manager_gender" not in p.dims          # rater attributes are covered by the manager check, not a default dimension
    m = audit.rating_method(p)
    found = audit.manager_check(p, [audit.analyse(p, d) for d in p.dims], m)
    flagged = [f for f in found if f["flag"]]
    assert [(f["group"], f["manager"], f["comparison_manager"]) for f in flagged] == [("Female", "Male", "Female")]
    f = flagged[0]
    assert f["judged_effect_gap"] < -3 and abs(f["measured_effect_gap"]) < 0.5
    assert f["input_gaps"]["Behaviours"] < -10 and f["other_groups"]["Male"] > -0.5
    # a region with many women shows the same split, but it disappears once women are left out: an echo, not a finding
    west = next(x for x in found if x["group"] == "West")
    assert not west["flag"] and west["explained_by"] == "Female (Gender)"


def test_manager_check_needs_manager_columns_and_flows_to_report():
    raw = synthetic(behaviour_penalty=0)
    p = audit.prepare(raw, ["group"])
    assert p.managers == [] and audit.manager_check(p, [audit.analyse(p, "group")], audit.rating_method(p)) == []
    pl = llm_report.build_payload([audit.analyse(p, "group")], p, 0.8, "t", [], audit.rating_method(p))
    assert pl["manager_check"].startswith("not available")
    out = webapi.run_audit({})
    mc = out["payload"]["manager_check"]
    assert mc["findings"][0]["manager_judged_input_gaps"]["Behaviours"] == "-11.3 pts"
    assert out["recommendations"][0]["title"].startswith("Possible rater effect: Female employees rated by a male manager")
    assert "calibration meeting" in out["recommendations"][0]["actions"][0]
    assert "Does it depend on who did the rating?" in out["report_md"]
    assert "manager_check" in llm_report.SYSTEM_PROMPT
    whys = [w for p_ in out["passages"] for w in p_["why"]]
    assert "Possible rater effect" in whys
    text = "Women rated by male managers score -11.3 pts on Behaviours and -8.9 pts on Competencies (25.7% vs 35.3%)."
    assert llm_report.unverified_numbers(text, out["payload"]) == []


def test_manager_check_ignores_a_general_rater_effect_and_noise():
    """If one kind of manager scores everyone lower, that is not specific to a group; it is not flagged here."""
    rng = np.random.default_rng(3)
    raw = synthetic(n=800)
    raw["manager_gender"] = np.where(rng.random(len(raw)) < 0.5, "F", "M")
    raw.loc[raw.manager_gender == "M", "behaviour_score"] -= 10
    p = audit.prepare(raw, ["group"])
    found = audit.manager_check(p, [audit.analyse(p, "group")], audit.rating_method(p))
    assert found and not any(f["flag"] for f in found)
