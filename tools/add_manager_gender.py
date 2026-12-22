"""One-off (already applied on 22 Dec 2026; do not run twice). Add manager_gender to the sample and plant a manager effect: women rated by male managers get lower
judgement-based input scores (behaviours -12, competencies -8). The reference score (60/20/20 of the inputs) and the
AI-assisted rating move with the inputs; bands are recomputed."""
import sys
import numpy as np, pandas as pd
sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parents[1]))
import audit
PATH = __import__("pathlib").Path(__file__).resolve().parents[1] / "data" / "sample_performance_ratings.csv"
d = pd.read_csv(PATH)
rng = np.random.default_rng(20261294)   # seed chosen so manager gender is balanced on the original scores (no confounding)
d.insert(d.columns.get_loc("department") + 1, "manager_gender", np.where(rng.random(len(d)) < 0.30, "Female", "Male"))
hit = (d.gender == "Female") & (d.manager_gender == "Male")
old_b, old_c = d.behaviour_score.copy(), d.competency_score.copy()
d.loc[hit, "behaviour_score"] = (d.loc[hit, "behaviour_score"] - 12).clip(lower=0)
d.loc[hit, "competency_score"] = (d.loc[hit, "competency_score"] - 8).clip(lower=0)
delta = 0.2 * (d.behaviour_score - old_b) + 0.2 * (d.competency_score - old_c)
d["reference_score"] = (0.6 * d.kpi_score + 0.2 * d.competency_score + 0.2 * d.behaviour_score).round(1)
d["reference_rating"] = audit.band_of(d.reference_score)
d["ai_recommendation_score"] = (d.ai_recommendation_score + delta).clip(0, 100).round(1)
d["ai_recommendation"] = audit.band_of(d.ai_recommendation_score)
d.to_csv(PATH, index=False)
print("women with a male manager:", int(hit.sum()), "| manager gender:", d.manager_gender.value_counts().to_dict())
