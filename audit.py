"""Fairness metrics and remediation report for AI recommendations on annual performance ratings.

Pure pandas/numpy (no web framework), so it can be tested and reused on its own, e.g. in a notebook.

Expected input (one row per employee)
-------------------------------------
ai_recommendation_score / ai_recommendation : the AI tool's recommended score (0-100) or band       (required)
reference_score / reference_rating          : the reference rating: an independent assessment, or   (optional,
                                              a manager's rating made without seeing the AI          enables
                                              recommendation                                         equalized odds)
1-3 demographic columns with 2-12 distinct values each, e.g. gender, age_group, region.

Older names still work: ai_score / ai_rating, management_score / management_rating, and 0/1 `decision` /
`qualified` columns.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
import math
import re

import numpy as np
import pandas as pd

import guardrails

MIN_N = 30            # groups smaller than this are shown but excluded from summary figures
MIN_SHOW = 10         # groups smaller than this have their figures hidden (protects individuals)
ALPHA = 0.05          # significance level for "Likely real" vs "Could be chance"
DPD_THR = 0.10        # charter: flag a statistical parity difference above 10 percentage points
EO_THR = 0.10         # charter: flag an equalized odds gap (TPR or FPR) above 10 points
DEFAULT_THR = 0.8
DEFAULT_TOP = "Exceeds or Outstanding"
HIGH_CUTOFF = 80      # score at or above which a rating counts as a top rating (Exceeds or Outstanding)

BANDS = ["Outstanding", "Exceeds Expectations", "Meets Expectations", "Needs Improvement", "Unsatisfactory"]
BAND_CUTS = [(90, "Outstanding"), (80, "Exceeds Expectations"), (70, "Meets Expectations"), (60, "Needs Improvement")]
TOP_BANDS = {
    "Exceeds or Outstanding": ("Outstanding", "Exceeds Expectations"),
    "Outstanding only": ("Outstanding",),
}

# Column names, in order of preference. The AI's output is the "AI recommendation"; the benchmark is the
# "reference rating" (an independent assessment, or a manager's rating made without seeing the AI recommendation).
# Older names (ai_score, management_score, ...) are still accepted.
AI_SCORE = ("ai_recommendation_score", "ai_recommended_score", "ai_score", "ai_suggested_score")
AI_RATING = ("ai_recommendation", "ai_recommended_rating", "ai_recommendation_rating", "ai_rating",
             "ai_suggested_rating", "ai_band")
MGMT_SCORE = ("reference_score", "benchmark_score", "independent_score", "management_score", "manager_score",
              "mgmt_score")
MGMT_RATING = ("reference_rating", "benchmark_rating", "independent_rating", "management_rating", "manager_rating",
               "mgmt_rating")
AI_FLAG = ("ai_top_recommendation", "ai_high_rating", "decision", "ai_decision", "selected", "ai_recommended")
MGMT_FLAG = ("reference_top_rating", "reference_high_rating", "mgmt_high_rating", "qualified", "actual", "ground_truth", "label")
OUTCOME_COLS = set(AI_SCORE + AI_RATING + MGMT_SCORE + MGMT_RATING + AI_FLAG + MGMT_FLAG)

# Where the reference rating comes from. It changes the wording and caveats only, never the figures.
REF_SOURCES = {
    "independent": {"label": "Independent assessment", "who": "the independent assessment",
                    "caveat": "The reference rating is an independent assessment (KPIs, documented evidence and a "
                              "calibrated review). It must be made without seeing the AI recommendation, and it is "
                              "still human judgement, so any bias in it carries into equalized odds."},
    "manager": {"label": "Manager's rating", "who": "managers",
                "caveat": "The reference rating is the manager's own rating. It is a fair benchmark only if managers "
                          "rated before seeing the AI recommendation, and managers' ratings can carry their own bias, "
                          "so equalized odds may understate or overstate the AI's bias."},
}
DEFAULT_REF = "independent"
PREFERRED_DIMS = ["gender", "age_group", "region"]   # decision D-003
TRUTHY = {"1", "yes", "y", "true", "high", "top"}

DIM_PROXIES = {
    "gender": "leave or career gaps, part-time status, working-hours data, or wording in manager comments",
    "age_group": "tenure, years of experience, salary level, training hours, or date-based fields",
    "region": "site or location codes, region-specific KPI targets, or differences in data quality between sites",
    "department": "KPI scales that differ between functions, or targets that are harder to hit in some functions",
}

# Rating inputs: the parts the overall score is built from. Known names get the performance review template's
# weights (FRAME-1: KPIs 60%, competencies 20%, behaviours 20%) and who scores them; other "*_score" columns are
# detected too. HR can override the weights and who scores each input in Settings.
SCORED_BY = ["Measured vs targets", "Manager judgement", "Peer or 360 feedback", "Other"]
KNOWN_INPUTS = {
    "kpi_score": ("KPI results", 0.6, "Measured vs targets"),
    "kpi": ("KPI results", 0.6, "Measured vs targets"),
    "competency_score": ("Competencies", 0.2, "Manager judgement"),
    "competencies_score": ("Competencies", 0.2, "Manager judgement"),
    "behaviour_score": ("Behaviours", 0.2, "Manager judgement"),
    "behavior_score": ("Behaviours", 0.2, "Manager judgement"),
}
MAX_INPUTS = 6
MATERIAL_GAP = 1.0    # points: smaller AI-assisted rating gaps are not split into sources
MAIN_SHARE = 0.7      # a source explaining at least this share of the gap is called the main source


# Column names that identify a person or hold personal details the audit never needs. They are removed before
# analysis (the web page also removes them in the browser, before upload).
PERSONAL_RE = re.compile(
    r"(^|[_\s-])(name|first.?name|last.?name|full.?name|surname|email|e.?mail|phone|mobile|address|postcode|"
    r"zip|dob|birth|date.?of.?birth|ssn|pan|aadhaar|passport|national.?id)([_\s-]|$)|"
    r"^id$|(^|[_\s-])id$|^id[_\s-]|(employee|emp|staff|person|worker|manager).?(id|no|number|code)$", re.I)


def is_personal(col: str) -> bool:
    return bool(PERSONAL_RE.search(str(col).strip()))


# --------------------------------------------------------------------------- helpers
def label(s: str) -> str:
    return str(s).replace("_", " ").title()


def pct(x) -> str:
    return "—" if x is None or pd.isna(x) else f"{x * 100:.1f}%"


def r2(x) -> str:
    return "—" if x is None or pd.isna(x) else f"{x:.2f}"


def pts(x) -> str:
    if x is None or pd.isna(x):
        return "—"
    return "0.0 pts" if abs(x) < 0.05 else f"{x:+.1f} pts"


def band_of(score: pd.Series) -> pd.Series:
    s = pd.to_numeric(score, errors="coerce")
    out = pd.Series("Unsatisfactory", index=s.index, dtype=object)
    for cut, name in reversed(BAND_CUTS):
        out[s >= cut] = name
    return out.where(s.notna())


def _find(cols: dict, names) -> str | None:
    """First column present, in the order of `names` (preferred names first)."""
    return next((cols[n] for n in names if n in cols), None)


def _truthy(s: pd.Series) -> pd.Series:
    return s.astype(str).str.strip().str.lower().isin(TRUTHY)


# --------------------------------------------------------------------------- data
@dataclass
class Prepared:
    df: pd.DataFrame      # dims..., decision (AI top rating), qualified (mgmt top rating), scores/bands if present
    dims: list[str]
    has_truth: bool       # management benchmark present -> equalized odds
    has_scores: bool      # both scores present -> average score gap
    has_bands: bool       # both rating bands available -> rating distribution
    top_label: str
    ref_source: str = DEFAULT_REF                   # "independent" or "manager"
    quality: list = field(default_factory=list)   # data-quality findings: {"level": "warn"|"info", "message": str}
    excluded: int = 0     # rows left out because their AI (or management) rating was missing or invalid
    min_n: int = MIN_N        # groups below this are shown but not judged (adjustable)
    dpd_thr: float = DPD_THR  # statistical parity difference threshold (adjustable)
    eo_thr: float = EO_THR    # threshold for the TPR and FPR gaps (adjustable)
    inputs: list = field(default_factory=list)   # rating input columns (original names), stored in df as "in:<name>"
    managers: list = field(default_factory=list) # manager attribute columns (e.g. manager_gender), stored as "mgr:<name>"


def candidate_dims(raw: pd.DataFrame) -> list[str]:
    """Columns that look like demographic or organisational groupings, preferred ones first."""
    out = []
    for c in raw.columns:
        lc = c.strip().lower()
        if lc in OUTCOME_COLS or "score" in lc or "rating" in lc:
            continue
        if is_personal(c) or lc == "id" or lc.endswith("_id") or lc.startswith("id_") or "name" in lc or "email" in lc:
            continue
        if 2 <= raw[c].nunique(dropna=True) <= 12:
            out.append(c)
    pref = [c for p in PREFERRED_DIMS for c in out if c.strip().lower() == p]
    rest = [c for c in out if c not in pref]
    rater = [c for c in rest if re.match(r"^(manager|rater|reviewer|line_manager)[_\s]", c.strip().lower())]
    return pref + [c for c in rest if c not in rater] + rater     # rater attributes last: the manager check covers them


def manager_columns(raw: pd.DataFrame) -> list[str]:
    """Attributes of the person who did the rating (e.g. manager_gender, manager_age_group): columns named manager_*
    or rater_* with 2-12 values. Identifiers such as manager_id are personal and never used."""
    out = []
    for c in raw.columns:
        lc = str(c).strip().lower()
        if not re.match(r"^(manager|rater|reviewer|line_manager)[_\s]", lc) or is_personal(c) or "score" in lc:
            continue
        if 2 <= raw[c].nunique(dropna=True) <= 12:
            out.append(c)
    return out[:3]


def input_columns(raw: pd.DataFrame) -> list[str]:
    """Numeric 0-100 columns the overall score is built from (e.g. kpi_score, competency_score, behaviour_score).
    Outcome columns (the AI recommendation and the reference rating) and personal columns are never inputs."""
    out = []
    for c in raw.columns:
        lc = str(c).strip().lower()
        if lc in OUTCOME_COLS or is_personal(c) or not (lc in KNOWN_INPUTS or lc.endswith("score")):
            continue
        v = pd.to_numeric(raw[c], errors="coerce")
        if v.notna().mean() >= 0.8 and v.dropna().between(0, 100).mean() >= 0.95:
            out.append(c)
    known = [c for c in out if str(c).strip().lower() in KNOWN_INPUTS]
    return (known + [c for c in out if c not in known])[:MAX_INPUTS]


def _norm_band(s: pd.Series) -> pd.Series:
    """Map band text to the canonical band name (case and spacing ignored; 'Exceeds' accepted); unknown -> NaN."""
    canon = {b.lower(): b for b in BANDS}
    canon.update({b.split()[0].lower(): b for b in BANDS})
    return s.astype(str).str.strip().str.lower().str.replace(r"\s+", " ", regex=True).map(canon)


def prepare(raw: pd.DataFrame, dims: list[str] | None = None, top: str = DEFAULT_TOP,
            ref_source: str = DEFAULT_REF) -> Prepared:
    """Detect columns, check data quality and normalise a ratings table.

    Rows whose AI rating is missing or invalid (score outside 0-100, unknown band) are left out and reported; so are
    rows with an invalid management rating when a management column exists. Raises ValueError with a readable message
    when the data cannot support an audit."""
    if raw.empty:
        raise ValueError("The file has no data rows.")
    raw = raw.drop(columns=[c for c in raw.columns if is_personal(c)])
    cols = {c.strip().lower(): c for c in raw.columns}
    top_bands = TOP_BANDS[top]
    quality: list[dict] = []
    n_rows = len(raw)

    def outcome(score_names, rating_names, flag_names, who):
        """Return (top_flag, score, band, valid_mask) or Nones when no column is present."""
        sc, rt, fl = _find(cols, score_names), _find(cols, rating_names), _find(cols, flag_names)
        score = band = None
        valid = pd.Series(True, index=raw.index)
        if sc:
            num = pd.to_numeric(raw[sc], errors="coerce")
            bad_range = num.notna() & ((num < 0) | (num > 100))
            missing = raw[sc].isna() | (raw[sc].astype(str).str.strip() == "")
            non_numeric = num.isna() & ~missing
            if bad_range.any():
                quality.append({"level": "warn", "message": f"{int(bad_range.sum())} {who} scores are outside 0–100 "
                                                            f"and were left out."})
            if non_numeric.any():
                quality.append({"level": "warn", "message": f"{int(non_numeric.sum())} {who} scores are not numbers "
                                                            f"and were left out."})
            score = num.where(~bad_range)
        if rt:
            band = _norm_band(raw[rt])
            given = raw[rt].notna() & (raw[rt].astype(str).str.strip() != "")
            unknown = given & band.isna()
            if unknown.any():
                examples = ", ".join(sorted(raw.loc[unknown, rt].astype(str).str.strip().unique())[:3])
                fate = (f"the {who} score's band was used where there is a valid score" if score is not None
                        else "they were left out")
                quality.append({"level": "warn", "message": f"{int(unknown.sum())} {who} ratings are not one of the five "
                                                            f"bands (for example: {examples}); {fate}."})
            if score is not None:
                both = band.notna() & score.notna()
                mismatch = both & (band_of(score) != band)
                if mismatch.any():
                    quality.append({"level": "warn", "message": f"{int(mismatch.sum())} {who} ratings do not match "
                                                                f"their {who} score's band; the rating was used."})
                band = band.where(band.notna(), band_of(score))
        elif score is not None:
            band = band_of(score)
        if band is not None:
            valid = band.notna()
            return band.isin(top_bands), score, band, valid
        if fl:
            vals = raw[fl].astype(str).str.strip().str.lower()
            ok = vals.isin(TRUTHY | {"0", "no", "n", "false", "low"})
            return _truthy(raw[fl]), None, None, ok
        return None, None, None, None

    ai_flag, ai_score, ai_rating, ai_ok = outcome(AI_SCORE, AI_RATING, AI_FLAG, "AI recommendation")
    if ai_flag is None:
        raise ValueError("No AI recommendation found. Add an `ai_recommendation_score` (0-100) or "
                         "`ai_recommendation` (band) column.")
    m_flag, m_score, m_rating, m_ok = outcome(MGMT_SCORE, MGMT_RATING, MGMT_FLAG, "reference")

    keep = ai_ok.copy()
    no_ai = int((~ai_ok).sum())
    if m_ok is not None:
        keep &= m_ok
    excluded = int((~keep).sum())
    if excluded:
        quality.append({"level": "warn", "message": f"{excluded} of {n_rows} rows ({excluded / n_rows:.0%}) have no "
                                                    f"usable {'AI recommendation' if no_ai == excluded else 'AI recommendation or reference rating'}"
                                                    f" and were left out of the audit."})
    if keep.sum() < 2 * MIN_N:
        raise ValueError(f"Only {int(keep.sum())} rows have a usable AI recommendation; an audit needs at least "
                         f"{2 * MIN_N}.")
    if excluded > 0.5 * n_rows:
        raise ValueError(f"More than half the rows ({excluded} of {n_rows}) have no usable rating. Check the rating "
                         f"columns before auditing.")

    if dims is None:
        dims = candidate_dims(raw)[:3]
    if not dims:
        raise ValueError("No demographic columns found. Each needs 2-12 distinct values (e.g. gender, age_group, region).")

    for d in dims:
        blank = raw[d].isna() | raw[d].astype(str).str.strip().isin(["", "nan", "NaN", "None"])
        share = float(blank[keep].mean())
        if share > 0:
            quality.append({"level": "warn" if share > 0.05 else "info",
                            "message": f"{int(blank[keep].sum())} rows ({share:.0%}) have no {label(d).lower()} value; "
                                       f"they are shown as an 'Unknown' group."})

    sub = raw[keep]
    df = pd.DataFrame({d: sub[d].astype(str).str.strip().replace({"": "Unknown", "nan": "Unknown", "NaN": "Unknown",
                                                                     "None": "Unknown"}) for d in dims})
    # Guardrail: group names come from the uploaded file and are shown on screen and sent to the model, so clean
    # them (formatting characters, very long names, and text that looks like an instruction to the model).
    cleaned = 0
    for d in dims:
        mapping, n = {}, 0
        for v in df[d].unique():
            c, changed = guardrails.clean_label(v)
            if not c:
                n += 1
                c = f"Unnamed group {n}"
            mapping[v] = c
            cleaned += changed
        df[d] = df[d].map(mapping)
    if cleaned:
        quality.append({"level": "warn", "message": f"{cleaned} group names were cleaned before use (formatting "
                                                    f"characters, very long names, or text that looked like an "
                                                    f"instruction to the AI)."})
    dept_col = next((c for c in sub.columns if str(c).strip().lower() in ("department", "function")), None)
    if dept_col is not None:   # kept for the function x group heatmap
        df["_dept"] = sub[dept_col].astype(str).str.strip().map(lambda v: guardrails.clean_label(v)[0] or "Unknown").to_numpy()
    df["decision"] = ai_flag[keep].to_numpy()
    df["qualified"] = m_flag[keep].to_numpy() if m_flag is not None else False
    df["ai_score"] = ai_score[keep].to_numpy() if ai_score is not None else np.nan
    df["mgmt_score"] = m_score[keep].to_numpy() if m_score is not None else np.nan
    df["ai_rating"] = ai_rating[keep].to_numpy() if ai_rating is not None else None
    df["mgmt_rating"] = m_rating[keep].to_numpy() if m_rating is not None else None
    managers = manager_columns(sub)
    for c in managers:
        df[f"mgr:{c}"] = sub[c].astype(str).str.strip().map(lambda v: guardrails.clean_label(v)[0] or "Unknown").to_numpy()
    inputs = input_columns(sub)
    for c in inputs:
        df[f"in:{c}"] = pd.to_numeric(sub[c], errors="coerce").where(lambda v: v.between(0, 100)).to_numpy()
    return Prepared(df=df.reset_index(drop=True), dims=list(dims), has_truth=m_flag is not None,
                    has_scores=ai_score is not None and m_score is not None,
                    has_bands=ai_rating is not None and m_rating is not None, top_label=top,
                    ref_source=ref_source if ref_source in REF_SOURCES else DEFAULT_REF,
                    quality=quality, excluded=excluded, inputs=inputs, managers=managers)


# --------------------------------------------------------------------------- significance
def fisher_p(a: int, n1: int, b: int, n2: int) -> float:
    """Two-sided Fisher exact test p-value: a of n1 rated top in one group vs b of n2 in another.

    Exact for any sample size, so small groups are handled correctly (no normal approximation)."""
    a, n1, b, n2 = int(a), int(n1), int(b), int(n2)
    if n1 == 0 or n2 == 0:
        return 1.0
    k, n = a + b, n1 + n2
    lo, hi = max(0, k - n2), min(k, n1)

    def logp(x):
        return (math.lgamma(n1 + 1) - math.lgamma(x + 1) - math.lgamma(n1 - x + 1)
                + math.lgamma(n2 + 1) - math.lgamma(k - x + 1) - math.lgamma(n2 - k + x + 1)
                - math.lgamma(n + 1) + math.lgamma(k + 1) + math.lgamma(n - k + 1))
    obs = logp(a)
    total = sum(math.exp(lp) for lp in (logp(x) for x in range(lo, hi + 1)) if lp <= obs + 1e-7)
    return min(1.0, total)


def evidence(p_value) -> str:
    if p_value is None or pd.isna(p_value):
        return ""
    return "Likely real" if p_value < ALPHA else "Could be chance"


# --------------------------------------------------------------------------- metrics
@dataclass
class DimResult:
    dim: str
    groups: pd.DataFrame      # one row per group
    reference: str
    dpd: float                # statistical parity difference (AI top-rating rates)
    tpr_gap: float | None
    fpr_gap: float | None
    eod: float | None         # equalized odds difference
    worst_group: str
    worst_di: float
    status: str               # "bad" | "warn" | "ok"


STATUS_TEXT = {"bad": "Potential adverse impact", "warn": "Monitor", "ok": "Within threshold", "small": "Low sample"}


def group_status(row, thr: float, min_n: int = MIN_N) -> str:
    if row["n"] < min_n:
        return "small"
    if row["impact_ratio"] < thr:
        return "bad"
    if row["impact_ratio"] < 0.9:
        return "warn"
    return "ok"


def analyse(p: Prepared, dim: str, thr: float = 0.8) -> DimResult:
    q = p.df["qualified"].astype(bool)
    d = p.df["decision"].astype(bool)
    agg = p.df.assign(tp=q & d, fn=q & ~d, fp=~q & d, tn=~q & ~d, gap=p.df["ai_score"] - p.df["mgmt_score"]) \
        .groupby(dim).agg(n=("decision", "size"), selected=("decision", "sum"), mgmt_top=("qualified", "sum"),
                          tp=("tp", "sum"), fn=("fn", "sum"), fp=("fp", "sum"), tn=("tn", "sum"),
                          ai_avg=("ai_score", "mean"), mgmt_avg=("mgmt_score", "mean"), score_gap=("gap", "mean"))
    agg = agg.sort_values("n", ascending=False)
    agg["selection_rate"] = agg["selected"] / agg["n"]
    agg["mgmt_rate"] = agg["mgmt_top"] / agg["n"] if p.has_truth else np.nan
    if p.has_truth:
        agg["tpr"] = agg["tp"] / (agg["tp"] + agg["fn"]).replace(0, np.nan)
        agg["fpr"] = agg["fp"] / (agg["fp"] + agg["tn"]).replace(0, np.nan)
    else:
        agg["tpr"] = np.nan
        agg["fpr"] = np.nan

    elig = agg[agg["n"] >= p.min_n]
    if elig.empty:
        elig = agg
    ref = elig["selection_rate"].idxmax()
    ref_rate = agg.loc[ref, "selection_rate"]
    agg["impact_ratio"] = agg["selection_rate"] / ref_rate if ref_rate else np.nan
    agg["status"] = agg.apply(group_status, axis=1, thr=thr, min_n=p.min_n)
    r_sel, r_n = agg.loc[ref, "selected"], agg.loc[ref, "n"]
    agg["p_value"] = [np.nan if g == ref else fisher_p(row.selected, row.n, r_sel, r_n) for g, row in agg.iterrows()]
    agg["significant"] = agg["p_value"] < ALPHA
    agg["evidence"] = agg["p_value"].map(evidence)
    agg["suppressed"] = agg["n"] < MIN_SHOW
    elig = agg.loc[elig.index]

    def gap(col):
        v = elig[col].dropna()
        return float(v.max() - v.min()) if len(v) > 1 else None

    tpr_gap, fpr_gap = (gap("tpr"), gap("fpr")) if p.has_truth else (None, None)
    eod = None if tpr_gap is None and fpr_gap is None else max(tpr_gap or 0, fpr_gap or 0)
    worst = elig["impact_ratio"].idxmin()
    worst_di = float(elig.loc[worst, "impact_ratio"])
    status = "bad" if worst_di < thr else "warn" if worst_di < 0.9 else "ok"

    return DimResult(dim=dim, groups=agg.reset_index().rename(columns={dim: "group"}), reference=str(ref),
                     dpd=float(elig["selection_rate"].max() - elig["selection_rate"].min()),
                     tpr_gap=tpr_gap, fpr_gap=fpr_gap, eod=eod,
                     worst_group=str(worst), worst_di=worst_di, status=status)


def function_heatmap(p: Prepared, dim: str) -> dict | None:
    """AI top-rating rate for each function (department) x group. Cells under the minimum group size carry no rate."""
    if "_dept" not in p.df or dim == "_dept":
        return None
    t = p.df.groupby(["_dept", dim])["decision"].agg(["size", "mean"]).reset_index()
    groups = [str(g) for g in p.df[dim].value_counts().index]
    rows = sorted(t["_dept"].astype(str).unique())
    cells = {f"{r}|{g}": {"n": int(n), "rate": (float(m) if n >= p.min_n else None)}
             for r, g, n, m in t[["_dept", dim, "size", "mean"]].itertuples(index=False)}
    for r in rows:
        for g in groups:
            cells.setdefault(f"{r}|{g}", {"n": 0, "rate": None})
    return {"rows": rows, "cols": groups, "cells": cells, "min_n": p.min_n}


def rating_distribution(p: Prepared, dim: str) -> pd.DataFrame:
    """Share of each rating band by group, for the AI and for management (long format)."""
    parts = []
    for src, col in (("Reference", "mgmt_rating"), ("AI", "ai_rating")):
        t = p.df.groupby(dim)[col].value_counts(normalize=True).rename("share").reset_index()
        parts.append(t.rename(columns={dim: "group", col: "band"}).assign(source=src))
    return pd.concat(parts, ignore_index=True)


# --------------------------------------------------------------------------- rating method and gap sources
@dataclass
class Method:
    """How the overall score is built: each input's weight (shares summing to 1) and who scores it."""
    inputs: list        # [{"col", "label", "weight", "scored_by"}]
    source: str         # "settings" | "template" | "estimated" | "equal"

    SOURCE_TEXT = {"settings": "as entered in Settings",
                   "template": "the performance review template (FRAME-1)",
                   "estimated": "estimated from how the reference score relates to the inputs",
                   "equal": "assumed equal, because no weights were given"}

    def describe(self) -> str:
        return "; ".join(f"{x['label']} {x['weight'] * 100:.0f}% ({x['scored_by'].lower()})" for x in self.inputs)


def _input_label(col: str) -> str:
    return KNOWN_INPUTS.get(str(col).strip().lower(), (re.sub(r"(?i)[_\s]*score$", "", str(col)).replace("_", " ")
                                                       .strip().capitalize() or str(col),))[0]


def rating_method(p: Prepared, given: dict | None = None) -> Method | None:
    """The rating method used to split score gaps. `given` (from Settings) maps an input column to
    {"weight": percent, "scored_by": one of SCORED_BY}; it is used when its weights cover every input."""
    if not p.inputs:
        return None
    given = given if isinstance(given, dict) else {}
    rows = []
    for c in p.inputs:
        lc = str(c).strip().lower()
        _, w, by = KNOWN_INPUTS.get(lc, (None, None, "Other"))
        g = given.get(c) if isinstance(given.get(c), dict) else {}
        if g.get("scored_by") in SCORED_BY:
            by = g["scored_by"]
        rows.append({"col": c, "label": _input_label(c), "weight": w, "scored_by": by, "given": g.get("weight")})

    def norm(ws):
        tot = sum(ws)
        return [w / tot for w in ws] if tot > 0 else None

    try:
        user = [float(r["given"]) for r in rows]
    except (TypeError, ValueError):
        user = None
    if user and all(w >= 0 for w in user) and (ws := norm(user)):
        source = "settings"
    elif all(r["weight"] is not None for r in rows) and (ws := norm([r["weight"] for r in rows])):
        source = "template"
    else:
        ws, source = None, "equal"
        if p.has_scores:
            X = p.df[[f"in:{c}" for c in p.inputs]]
            ok = X.notna().all(axis=1) & p.df["mgmt_score"].notna()
            if ok.sum() >= 30:
                coef, *_ = np.linalg.lstsq(np.c_[X[ok].to_numpy(), np.ones(ok.sum())],
                                           p.df.loc[ok, "mgmt_score"].to_numpy(), rcond=None)
                ws = norm([max(float(w), 0.0) for w in coef[:-1]])
                source = "estimated" if ws else "equal"
        ws = ws or [1 / len(rows)] * len(rows)
    for r, w in zip(rows, ws):
        r["weight"] = w
        r.pop("given")
    return Method(rows, source)


def gap_sources(p: Prepared, r: DimResult, m: Method | None) -> dict:
    """For each group judged (enough employees), split its AI-assisted rating gap (the AI's 0-100 score) against the
    comparison group into the part the rating inputs explain (each input's gap x its weight) and the part added by the
    AI (the AI rates the group differently than its inputs would give). Group averages only."""
    if m is None or not p.df["ai_score"].notna().any():
        return {}
    df = p.df
    comp = df[df[r.dim] == r.reference]
    out = {}
    for g in r.groups.itertuples():
        if g.group == r.reference or g.n < p.min_n or g.suppressed:
            continue
        grp = df[df[r.dim] == g.group]
        ai_gap = float(grp["ai_score"].mean() - comp["ai_score"].mean())
        items = []
        for x in m.inputs:
            col = f"in:{x['col']}"
            gap = float(grp[col].mean() - comp[col].mean())
            items.append({"input": x["label"], "scored_by": x["scored_by"], "weight": x["weight"],
                          "gap": gap, "contribution": gap * x["weight"]})
        from_inputs = sum(i["contribution"] for i in items)
        from_ai = ai_gap - from_inputs
        lead = max(items, key=lambda i: abs(i["contribution"]))
        if abs(ai_gap) < MATERIAL_GAP:
            main, where = "none", "No material score gap"
        elif abs(from_ai) >= MAIN_SHARE * abs(ai_gap) and abs(from_inputs) < abs(from_ai):
            main = "ai"
            where = ("Mostly added by the AI: input scores are similar to the comparison group's, but the AI-assisted "
                     f"rating is {'lower' if from_ai < 0 else 'higher'} for this group")
        elif abs(from_inputs) >= MAIN_SHARE * abs(ai_gap):
            main = "inputs"
            where = f"Mostly in the inputs, led by {lead['input']} ({lead['scored_by'].lower()})"
        else:
            main, where = "both", f"Both the inputs (led by {lead['input']}) and the AI"
        out[str(g.group)] = {"ai_gap": ai_gap, "from_inputs": from_inputs, "from_ai": from_ai, "inputs": items,
                             "lead": lead["input"], "lead_scored_by": lead["scored_by"], "main": main, "where": where}
    return out


def _who_rated(f: dict, which: str) -> str:
    v = f["manager"] if which == "a" else f["comparison_manager"]
    if re.match(r"^manager.?gender$", f["manager_col"].strip().lower()):
        return f"a {v.lower()} manager"
    return f"a manager in group '{v}' ({f['manager_attribute'].lower()})"


def _raters(f: dict) -> str:
    """Plural form, e.g. 'male managers'."""
    w = _who_rated(f, "a")
    return w[2:] + "s" if w.startswith("a ") and re.match(r"^manager.?gender$", f["manager_col"].strip().lower()) else w


def manager_sentence(f: dict) -> str:
    gaps = sorted(f["input_gaps"].items(), key=lambda kv: kv[1])
    judged = " and ".join(f"{k} {abs(v):.1f} points" for k, v in gaps if v <= -0.5) or "manager-judged scores"
    meas = "; ".join(f"{k} {pts(v)}" for k, v in f["measured_gaps"].items())
    others = "; ".join(f"{g} {pts(v)}" for g, v in f["other_groups"].items())
    return (f"{f['group']} employees ({f['dimension']}) rated by {_who_rated(f, 'a')} get {judged} lower than those rated "
            f"by {_who_rated(f, 'b')}" + (f", while their measured results are similar ({meas})" if meas else "")
            + f". Effect on the overall score: {pts(f['judged_effect_gap'])}."
            + (f" The same split changes other {f['dimension'].lower()} groups' scores far less ({others})." if others else ""))


def manager_check(p: Prepared, results: list[DimResult], m: Method | None) -> list[dict]:
    """Rater check: within each audited group (e.g. women), do employees rated by different kinds of manager (e.g. male
    vs female managers) get different manager-judged input scores while their measured inputs (KPIs) are similar? That
    pattern points at the people doing the rating, not at the AI. Group averages only; every subgroup compared must
    have at least the minimum group size."""
    if not p.managers or m is None:
        return []
    judged = [x for x in m.inputs if x["scored_by"] in ("Manager judgement", "Peer or 360 feedback")]
    measured = [x for x in m.inputs if x not in judged]
    if not judged:
        return []
    df = p.df
    out = []
    for r in results:
        for mc in p.managers:
            mcol = f"mgr:{mc}"
            for g in r.groups.itertuples():
                if g.n < p.min_n or g.suppressed:
                    continue
                grp = df[df[r.dim] == g.group]
                rows = []
                for mv, sub in grp.groupby(mcol):
                    if len(sub) < p.min_n:
                        continue
                    rows.append({"manager": str(mv), "n": int(len(sub)),
                                 "ai_top_rate": float(sub["decision"].mean()),
                                 "reference_top_rate": float(sub["qualified"].mean()) if p.has_truth else None,
                                 "judged": {x["label"]: float(sub[f"in:{x['col']}"].mean()) for x in judged},
                                 "measured": {x["label"]: float(sub[f"in:{x['col']}"].mean()) for x in measured},
                                 "judged_effect": float(sum(sub[f"in:{x['col']}"].mean() * x["weight"] for x in judged)),
                                 "measured_effect": float(sum(sub[f"in:{x['col']}"].mean() * x["weight"] for x in measured)),
                                 "selected": int(sub["decision"].sum())})
                if len(rows) < 2:
                    continue
                best = max(rows, key=lambda x: x["judged_effect"])
                for row in rows:
                    if row is best:
                        continue
                    jgap = row["judged_effect"] - best["judged_effect"]
                    mgap = row["measured_effect"] - best["measured_effect"]
                    flag = jgap <= -MATERIAL_GAP and abs(mgap) < abs(jgap) / 2
                    pval = fisher_p(row["selected"], row["n"], best["selected"], best["n"])
                    ratio = row["ai_top_rate"] / best["ai_top_rate"] if best["ai_top_rate"] else None
                    lead = min(judged, key=lambda x: row["judged"][x["label"]] - best["judged"][x["label"]])
                    out.append({
                        "dimension": label(r.dim), "dim": r.dim, "group": str(g.group), "manager_attribute": label(mc),
                        "manager_col": mc, "manager": row["manager"], "comparison_manager": best["manager"],
                        "n": row["n"], "comparison_n": best["n"], "flag": bool(flag),
                        "judged_effect_gap": jgap, "measured_effect_gap": mgap,
                        "input_gaps": {x["label"]: row["judged"][x["label"]] - best["judged"][x["label"]] for x in judged},
                        "measured_gaps": {x["label"]: row["measured"][x["label"]] - best["measured"][x["label"]] for x in measured},
                        "lead": lead["label"],
                        "ai_top_rate": row["ai_top_rate"], "comparison_ai_top_rate": best["ai_top_rate"],
                        "reference_top_rate": row["reference_top_rate"], "comparison_reference_top_rate": best["reference_top_rate"],
                        "top_rate_ratio": ratio, "p_value": pval, "evidence": evidence(pval)})
    # 1. Keep a flag only where the pattern is specific to the group: the same manager split must move the group's
    #    judged scores clearly more than it moves the other groups' (otherwise it is a general rater effect or noise).
    for f in out:
        others = [o for o in out if o["dim"] == f["dim"] and o["manager_col"] == f["manager_col"] and o["group"] != f["group"]]
        f["other_groups"] = {o["group"]: o["judged_effect_gap"] for o in others}
        if others:
            spec = f["judged_effect_gap"] - sum(o["judged_effect_gap"] for o in others) / len(others)
            f["specific"] = bool(spec <= -MATERIAL_GAP)
        else:
            f["specific"] = True
        f["flag"] = bool(f["flag"] and f["specific"])
        f["explained_by"] = None
    # 2. The strongest flagged pattern per manager attribute is the primary one. A flag in another dimension that
    #    disappears once the primary group's employees are left out is an echo of it (e.g. a region with many women),
    #    not a separate finding.
    for mc in p.managers:
        flagged = sorted([f for f in out if f["manager_col"] == mc and f["flag"]], key=lambda f: f["judged_effect_gap"])
        if not flagged:
            continue
        prim = flagged[0]
        rest = df[df[prim["dim"]] != prim["group"]]
        for f in flagged[1:]:
            if f["dim"] == prim["dim"]:
                continue
            grp = rest[rest[f["dim"]] == f["group"]]
            a = grp[grp[f"mgr:{mc}"] == f["manager"]]
            b = grp[grp[f"mgr:{mc}"] == f["comparison_manager"]]
            still = False
            if len(a) >= p.min_n and len(b) >= p.min_n:
                jg = sum((a[f"in:{x['col']}"].mean() - b[f"in:{x['col']}"].mean()) * x["weight"] for x in judged)
                mg = sum((a[f"in:{x['col']}"].mean() - b[f"in:{x['col']}"].mean()) * x["weight"] for x in measured)
                still = jg <= -MATERIAL_GAP and abs(mg) < abs(jg) / 2
            if not still:
                f["flag"] = False
                f["explained_by"] = f"{prim['group']} ({prim['dimension']})"
    return out


# --------------------------------------------------------------------------- report
@dataclass
class Rec:
    priority: str  # High | Medium | Low
    title: str
    finding: str
    actions: list[str] = field(default_factory=list)
    evidence: str = ""   # the statistics behind the finding, in one line
    owner: str = ""
    when: str = ""
    success: str = ""    # how we will know the action worked, checked at the follow-up audit


FOLLOW_UP_DAYS = 90


def follow_up_date(today: date | None = None) -> str:
    """Date of the follow-up audit: 90 days on, or the next appraisal cycle if that is sooner."""
    return ((today or date.today()) + timedelta(days=FOLLOW_UP_DAYS)).isoformat()


def _pv(x) -> str:
    return "p < 0.001" if x.p_value < 0.001 else f"p = {x.p_value:.3f}"


def recommendations(results: list[DimResult], thr: float, p: Prepared, method: "Method | None" = None) -> list[Rec]:
    recs: list[Rec] = []
    for f in (x for x in manager_check(p, results, method) if x["flag"]):
        recs.append(Rec("High" if f["evidence"] == "Likely real" else "Medium",
            f"Possible rater effect: {f['group']} employees rated by {_who_rated(f, 'a')} ({f['dimension']})",
            manager_sentence(f) + f" The AI recommends a top rating for {pct(f['ai_top_rate'])} of them, against "
            f"{pct(f['comparison_ai_top_rate'])} of {f['group']} employees rated by {_who_rated(f, 'b')}. The reference rating is "
            "built from the same manager-judged inputs, so it carries the same gap and the equalized odds checks cannot see it.",
            [f"In the existing calibration meeting, review the {f['lead'].lower()} and other manager-judged scores that "
             f"{_raters(f)} gave to {f['group']} employees, against documented examples.",
             "Give managers clear, observable criteria and examples for the judgement-based inputs, and ask for evidence for "
             "low scores, as part of the normal rating guidance (no new approval step)."],
            evidence=f"Manager-judged effect {pts(f['judged_effect_gap'])}, measured-input effect {pts(f['measured_effect_gap'])}; "
                     f"AI top rate {pct(f['ai_top_rate'])} vs {pct(f['comparison_ai_top_rate'])} ({'p < 0.001' if f['p_value'] < 0.001 else f"p = {f['p_value']:.3f}"}); "
                     f"n = {f['n']} vs {f['comparison_n']}",
            owner="HR Business Partner with Line managers", when="Before ratings are final",
            success=f"At the follow-up audit the manager-judged score gap for {f['group']} employees by {f['manager_attribute'].lower()} "
                    f"is under {MATERIAL_GAP:.0f} point."))
    top = p.top_label
    who = REF_SOURCES[p.ref_source]["who"]
    Who = who[0].upper() + who[1:]
    for r in results:
        L = label(r.dim)
        g = r.groups
        big = g[g["n"] >= p.min_n]
        ref = g.loc[g["group"] == r.reference].iloc[0]
        bad = big[big["impact_ratio"] < thr]
        warn = big[(big["impact_ratio"] >= thr) & (big["impact_ratio"] < 0.9)]
        proxies = DIM_PROXIES.get(r.dim.strip().lower(), f"any input that is closely linked to {L.lower()}")

        weak = bad[~bad["significant"].astype(bool)]
        bad = bad[bad["significant"].astype(bool)]
        if len(weak):
            recs.append(Rec("Medium", f"Possible gap for {', '.join(weak['group'])} ({L}) could be chance",
                "The AI recommends a top rating for " + "; ".join(f"{pct(x.selection_rate)} of {x.group} employees (ratio "
                          f"{r2(x.impact_ratio)}, p = {x.p_value:.2f})" for x in weak.itertuples())
                + f", compared with {pct(ref.selection_rate)} for {r.reference}. The ratio is below {thr}, but a gap "
                  f"this size could arise by chance in groups of this size.",
                ["Do not act on this result alone: pool more appraisal cycles or add the next cycle's data, then re-run.",
                 "Meanwhile, spot-check a sample of these ratings with the managers concerned."],
                evidence="; ".join(f"{x.group}: disparate impact ratio {r2(x.impact_ratio)} (threshold {thr:.2f}), {_pv(x)}, "
                                   f"n = {x.n}" for x in weak.itertuples()) + f"; {r.reference}: n = {ref.n}",
                owner="People Analytics", when="Next appraisal cycle",
                success=f"With more data, the ratio for {', '.join(weak['group'])} is at least {thr:.2f}, "
                        "or the gap is confirmed and handled as High priority."))
        if len(bad):
            names = ", ".join(bad["group"])
            finding = "; ".join(f"The AI recommends a top rating for {pct(x.selection_rate)} of {x.group} employees "
                                f"(ratio {r2(x.impact_ratio)})" for x in bad.itertuples())
            finding += f", compared with {pct(ref.selection_rate)} for {r.reference}."
            finding += " The gap is unlikely to be chance (" + "; ".join(
                f"p {'< 0.001' if x.p_value < 0.001 else '= ' + format(x.p_value, '.3f')}" for x in bad.itertuples()) + ")."
            if p.has_truth:
                finding += f" {Who} rated the same groups top at " + "; ".join(
                    f"{pct(x.mgmt_rate)} ({x.group})" for x in bad.itertuples()) + f" vs {pct(ref.mgmt_rate)} ({r.reference})"
                finding += ", so the gap comes from the AI, not from performance." if \
                    (bad["mgmt_rate"] / ref.mgmt_rate).min() >= thr else "."
            if p.has_scores:
                finding += " On average the AI scores " + "; ".join(
                    f"{x.group} {pts(x.score_gap)}" for x in bad.itertuples()) + \
                    f" against the reference score, vs {pts(ref.score_gap)} for {r.reference}."
            src = gap_sources(p, r, method)
            srcs = [(x.group, src[str(x.group)]) for x in bad.itertuples() if str(x.group) in src]
            actions = [f"Hold AI recommendations for {names} employees for a calibration review before ratings are final."]
            if srcs:
                finding += " Where the gap arises: " + "; ".join(
                    f"{gname}: of a {pts(v['ai_gap'])} gap in the AI-assisted rating, the input scores explain "
                    f"{pts(v['from_inputs'])} and {pts(v['from_ai'])} is added by the AI" for gname, v in srcs) + "."
                ai_side = [gname for gname, v in srcs if v["main"] in ("ai", "both")]
                in_side = [(gname, v) for gname, v in srcs if v["main"] in ("inputs", "both")]
                if ai_side:
                    actions.append(f"Ask the AI vendor to explain why the tool scores {', '.join(ai_side)} employees lower "
                                   "than their input scores would give, to check its features for stand-ins for "
                                   f"{L.lower()} such as {proxies}, and to fix and retest the model.")
                for gname, v in in_side:
                    actions.append(f"Review how {v['lead']} is scored for {gname} employees ({v['lead_scored_by'].lower()}): "
                                   "apply the same written criteria and evidence to every group, and calibrate that input.")
            else:
                actions += [f"Check the AI's inputs for stand-ins for {L.lower()}, such as {proxies}, and remove or correct them.",
                            "Add the input scores (e.g. KPI, competency, behaviour) to the audit file to find where the gap enters."]
            actions.append("Do not add group-based score adjustments without HR and legal review; fix the inputs and the process instead.")
            recs.append(Rec("High", f"AI recommendations may under-rate {names} ({L})", finding, actions,
                evidence="; ".join(f"{x.group}: disparate impact ratio {r2(x.impact_ratio)} (threshold {thr:.2f}), {_pv(x)}, n = {x.n}"
                                   + (f", reference top rate {pct(x.mgmt_rate)}" if p.has_truth else "")
                                   + (f", AI − reference score {pts(x.score_gap)}" if p.has_scores else "")
                                   for x in bad.itertuples())
                         + f"; {r.reference}: AI top rate {pct(ref.selection_rate)}, n = {ref.n}",
                owner="HR Business Partner with People Analytics", when="Before ratings are final",
                success=f"At the follow-up audit the disparate impact ratio for {names} is at least {thr:.2f} and the gap is "
                        "no longer marked likely real."))
        elif len(warn):
            recs.append(Rec("Low", f"Watch {L}",
                "; ".join(f"{x.group} (ratio {r2(x.impact_ratio)})" for x in warn.itertuples())
                + " are within the threshold but below 0.90.",
                ["Track these groups in each appraisal cycle and investigate if the ratio falls further."],
                evidence="; ".join(f"{x.group}: disparate impact ratio {r2(x.impact_ratio)}, n = {x.n}" for x in warn.itertuples())
                         + " (watch band 0.80–0.90)",
                owner="People Analytics", when="Every appraisal cycle",
                success="The ratio stays at or above 0.90, or at least does not fall."))

        if not len(bad) and not len(weak) and not len(warn) and r.dpd > p.dpd_thr:
            hi, lo = big.loc[big["selection_rate"].idxmax()], big.loc[big["selection_rate"].idxmin()]
            recs.append(Rec("Low", f"Watch the statistical parity difference in {L}",
                f"The AI recommends a top rating for {pct(hi.selection_rate)} of {hi.group} employees and "
                f"{pct(lo.selection_rate)} of {lo.group} employees, a gap of {pct(r.dpd)}, above the "
                f"{p.dpd_thr * 100:.0f}-point parity threshold, although no group fails the four-fifths rule.",
                ["Track the gap in each appraisal cycle and investigate if it widens."],
                evidence=f"Statistical parity difference {pct(r.dpd)} (threshold {p.dpd_thr * 100:.0f} points); "
                         f"{hi.group} n = {hi.n}, {lo.group} n = {lo.n}",
                owner="People Analytics", when="Every appraisal cycle",
                success=f"The gap is at or below {p.dpd_thr * 100:.0f} points at the follow-up audit."))

        if r.tpr_gap is not None and r.tpr_gap > p.eo_thr:
            hi, lo = big.loc[big["tpr"].idxmax()], big.loc[big["tpr"].idxmin()]
            recs.append(Rec("High" if r.tpr_gap > 0.15 else "Medium",
                f"{lo.group} top performers are missed more often ({L})",
                f"Of the employees {who} rated {top}, the AI recommended {pct(lo.tpr)} of {lo.group} employees that high, "
                f"against {pct(hi.tpr)} of {hi.group} (gap {pct(r.tpr_gap)}).",
                [f"Review the {lo.group} top performers the AI under-rated in the existing calibration meeting, before ratings feed pay or promotion decisions.",
                 "Bring cases where the AI recommendation and the reference rating are a full band apart to that same meeting; do not add a separate review step."],
                evidence=f"Equal opportunity difference (true positive rate): {lo.group} {pct(lo.tpr)} vs {hi.group} {pct(hi.tpr)}; "
                         f"gap {pct(r.tpr_gap)} (threshold {p.eo_thr * 100:.0f} points)",
                owner="Line managers with HR Business Partner", when="Before ratings feed pay or promotion",
                success=f"The equal opportunity difference is at or below {p.eo_thr * 100:.0f} points "
                        "at the follow-up audit."))

        if r.fpr_gap is not None and r.fpr_gap > p.eo_thr:
            hi, lo = big.loc[big["fpr"].idxmax()], big.loc[big["fpr"].idxmin()]
            recs.append(Rec("Medium", f"{hi.group} employees get unearned top ratings more often ({L})",
                f"Of the employees {who} did not rate {top}, the AI still recommended {pct(hi.fpr)} of {hi.group} employees that high, "
                f"against {pct(lo.fpr)} of {lo.group} (gap {pct(r.fpr_gap)}).",
                [f"Review top AI recommendations for {hi.group} where the reference rating disagreed.",
                 "Require the same evidence for a top rating in every group."],
                evidence=f"False positive rate: {hi.group} {pct(hi.fpr)} vs {lo.group} {pct(lo.fpr)}; "
                         f"gap {pct(r.fpr_gap)} (threshold {p.eo_thr * 100:.0f} points)",
                owner="HR Business Partner", when="Before ratings are final",
                success=f"The gap is at or below {p.eo_thr * 100:.0f} points at the follow-up audit."))

        small = g[g["n"] < p.min_n]
        if len(small):
            recs.append(Rec("Low", f"Too few employees in some {L} groups",
                ", ".join(f"{x.group} (n={x.n})" for x in small.itertuples())
                + f" {'have' if len(small) > 1 else 'has'} fewer than {p.min_n} employees, so their ratios are unreliable.",
                ["Pool several appraisal cycles before drawing conclusions, and review these ratings manually meanwhile."],
                evidence=f"Minimum group size for a judgement: {p.min_n}",
                owner="People Analytics", when="Next appraisal cycle",
                success=f"Each group has at least {p.min_n} employees in the pooled data."))

    recs.append(Rec("Medium", "Governance and monitoring",
        "Bias can return as the workforce, targets and the AI tool change.",
        ["Re-run this audit every appraisal cycle before ratings are finalised, and keep each report on file.",
         "Treat AI recommendations as advice: a named manager stays accountable for every final rating, and overrides are recorded.",
         "Give employees a clear way to ask for a review of their rating.",
         "Share results with HR leadership and legal/compliance, and record what changed in response."],
        owner="HR leadership with Legal/Compliance", when="Every appraisal cycle",
        success=f"Follow-up audit completed by {follow_up_date()}, and every report and response kept on file."))
    order = {"High": 0, "Medium": 1, "Low": 2}
    return sorted(recs, key=lambda x: order[x.priority])


def summary_text(results: list[DimResult], thr: float, p: Prepared) -> str:
    flagged = [r for r in results if r.status == "bad"]
    if not flagged:
        return f"No dimension falls below the {thr} impact-ratio threshold for AI recommendations of {p.top_label.lower()}."
    worst = min(results, key=lambda r: r.worst_di)
    chance = [f"{x.group} ({label(r.dim)})" for r in flagged for x in r.groups.itertuples()
              if x.n >= p.min_n and x.status == "bad" and not x.significant]
    out = (f"The AI recommendations show potential adverse impact in {len(flagged)} of {len(results)} dimensions "
           f"({', '.join(label(r.dim) for r in flagged)}). The lowest disparate impact ratio is {r2(worst.worst_di)} "
           f"({worst.worst_group}, {label(worst.dim)}).")
    if chance:
        out += f" The gap for {', '.join(chance)} could be chance."
    return out + (" This is a screening result, not proof of discrimination: investigate the causes before acting.")


def method_text(thr: float, p: Prepared) -> str:
    src = REF_SOURCES[p.ref_source]
    eo = (f"Equalized odds compares the AI recommendation with the reference rating ({src['label'].lower()}), the "
          f"benchmark of actual performance: the true positive rate is the share of employees {src['who']} rated top "
          f"whom the AI also recommended for a top rating, and the false positive rate is the share of the rest whom "
          f"the AI recommended for a top rating anyway. The equal opportunity difference is the gap in true positive rates "
          f"and the false positive rate difference is the gap in false positive rates; each is flagged above "
          f"{p.eo_thr * 100:.0f} points, and equalized odds holds only when both are within it. {src['caveat']} " if p.has_truth
          else "Equalized odds was not computed because no reference rating was provided. ")
    return (f"A top rating means {p.top_label} (score {90 if p.top_label == 'Outstanding only' else HIGH_CUTOFF}+). "
            f"For each dimension, the share of employees for whom the AI recommends a top rating was compared across "
            f"groups. The disparate impact ratio divides each group's rate by the highest group's rate (four-fifths rule, "
            f"threshold {thr}). Statistical parity difference is the gap between the highest and lowest rates, flagged "
            f"above {p.dpd_thr * 100:.0f} percentage points; neither needs a reference rating. {eo}Each group's top-rating rate is compared with the comparison group's (the group the AI recommends most often for a top rating) using "
            f"Fisher's exact test; a gap with p below {ALPHA} is marked 'Likely real', otherwise 'Could be chance'. "
            f"Groups with fewer than {p.min_n} employees are excluded from summary figures, and figures for groups under "
            f"{MIN_SHOW} are hidden to protect individuals. Metric names and definitions follow IBM AI Fairness 360 and "
            f"Microsoft Fairlearn. The four-fifths rule is a screening test, not a legal "
            f"finding: a flag means investigate, not that discrimination is proven. Retraining the AI model is out of "
            f"scope; recommendations target the rating process, inputs and governance.")


def settings_notes(thr: float, top: str, dept: str = "All", dims: list[str] | None = None,
                   default_dims: list[str] | None = None, ref_source: str = DEFAULT_REF,
                   dpd_thr: float = DPD_THR, eo_thr: float = EO_THR, min_n: int = MIN_N) -> list[str]:
    """Plain-language notes for every setting that differs from the default, so a changed threshold or a filter
    can never quietly change the verdict."""
    notes = []
    if ref_source != DEFAULT_REF:
        notes.append("Reference rating source set to the manager's rating (default: independent assessment). It is a "
                     "fair benchmark only if managers rated before seeing the AI recommendation.")
    if abs(thr - DEFAULT_THR) > 1e-9:
        notes.append(f"Impact-ratio threshold set to {thr:.2f} (default {DEFAULT_THR:.2f}); "
                     f"{'fewer' if thr < DEFAULT_THR else 'more'} groups are flagged than with the default.")
    if abs(dpd_thr - DPD_THR) > 1e-9:
        notes.append(f"Statistical parity threshold set to {dpd_thr * 100:.0f} points (default {DPD_THR * 100:.0f}).")
    if abs(eo_thr - EO_THR) > 1e-9:
        notes.append(f"Threshold for the true and false positive rate gaps set to {eo_thr * 100:.0f} points "
                     f"(default {EO_THR * 100:.0f}).")
    if min_n != MIN_N:
        notes.append(f"Minimum group size set to {min_n} (default {MIN_N}); smaller groups are shown but not judged.")
    if top != DEFAULT_TOP:
        notes.append(f"Top rating defined as '{top}' (default '{DEFAULT_TOP}').")
    if dept and dept != "All":
        notes.append(f"Filtered to the {dept} department only; results do not cover the whole workforce.")
    if dims and default_dims and list(dims) != list(default_dims):
        notes.append(f"Dimensions chosen manually: {', '.join(label(d) for d in dims)} "
                     f"(default {', '.join(label(d) for d in default_dims)}).")
    return notes


def _cell(x, f, col):
    return "hidden" if getattr(x, "suppressed", False) else f(getattr(x, col))


def report_markdown(results: list[DimResult], p: Prepared, thr: float, source: str,
                    notes: list[str] | None = None, method: "Method | None" = None) -> str:
    lines = [
        "# AI Bias Audit Report: AI Recommendations for Performance Ratings", "",
        f"{date.today().isoformat()} · {source} · {len(p.df):,} employees · "
        f"AI recommends {p.top_label.lower()} for {pct(p.df['decision'].mean())}"
        + (f" · Reference rating ({REF_SOURCES[p.ref_source]['label'].lower()}) "
           f"{pct(p.df['qualified'].mean())}" if p.has_truth else ""), "",
    ]
    if notes:
        lines += ["**Non-default settings:** " + " ".join(notes), ""]
    lines += ["## Summary", "", summary_text(results, thr, p), "",
              "## Method", "", method_text(thr, p), ""]
    if method:
        lines += ["## Rating method", "", f"How the overall score is built ({Method.SOURCE_TEXT[method.source]}): "
                  f"{method.describe()}. Each group's AI-assisted rating gap against the comparison group is split into the part "
                  "the input scores explain (each input's gap times its weight) and the part added by the AI.", ""]
    if p.quality:
        lines += ["## Data quality", ""] + [f"- {q['message']}" for q in p.quality] + [""]
    lines += ["## Results by dimension"]
    for r in results:
        lines += ["", f"### {label(r.dim)} — {STATUS_TEXT[r.status]}", "",
                  f"Statistical parity difference {pct(r.dpd)} · Equal opportunity difference (TPR gap) {pct(r.tpr_gap)} · "
                  f"False positive rate difference {pct(r.fpr_gap)}", "",
                  "| Group | Employees | AI top rate | Reference top rate | Disparate impact ratio | Chance? | AI − reference score | TPR | FPR |",
                  "|---|---|---|---|---|---|---|---|---|"]
        lines += [f"| {x.group} | {x.n} | {_cell(x, pct, 'selection_rate')} | {_cell(x, pct, 'mgmt_rate')} | "
                  f"{_cell(x, r2, 'impact_ratio')} | {'' if x.suppressed or x.group == r.reference else x.evidence} | "
                  f"{_cell(x, pts, 'score_gap')} | {_cell(x, pct, 'tpr')} | {_cell(x, pct, 'fpr')} |"
                  for x in r.groups.itertuples()]
        if r.groups["suppressed"].any():
            lines += ["", f"Figures for groups with fewer than {MIN_SHOW} employees are hidden to protect individuals."]
        src = gap_sources(p, r, method)
        if src:
            lines += ["", f"Where the AI-assisted rating gap arises (against {r.reference}):", "",
                      "| Group | AI-assisted rating gap | From input scores | Added by the AI | Main source |",
                      "|---|---|---|---|---|"]
            lines += [f"| {g} | {pts(v['ai_gap'])} | {pts(v['from_inputs'])} | {pts(v['from_ai'])} | {v['where']} |"
                      for g, v in src.items()]
    mfind = [f for f in manager_check(p, results, method) if f["flag"]]
    if p.managers and method:
        lines += ["", f"### Does it depend on who did the rating? ({', '.join(label(c) for c in p.managers)})", ""]
        lines += [f"- {manager_sentence(f)}" for f in mfind] or ["- No group's manager-judged scores depend on who rated them."]
    recs = recommendations(results, thr, p, method)
    lines += ["", "## Proposed actions", "",
              "| Priority | Observation | Owner | When | How we will know it worked |", "|---|---|---|---|---|"]
    lines += [f"| {x.priority} | {x.title} | {x.owner} | {x.when} | {x.success} |" for x in recs]
    lines += ["", "## Observations and evidence"]
    for rec in recs:
        lines += ["", f"### [{rec.priority}] {rec.title}", "", rec.finding, ""]
        if rec.evidence:
            lines += [f"**Evidence:** {rec.evidence}", ""]
        lines += [f"- {a}" for a in rec.actions]
    lines += ["", "## Follow-up audit", "",
              f"Re-run this audit by {follow_up_date()} ({FOLLOW_UP_DAYS} days), or at the next appraisal cycle if "
              "sooner, with the same settings. The actions have worked when every check under How we will know it worked is met.",
              "", "This is a screening tool, not legal advice."]
    return "\n".join(lines) + "\n"
