"""JSON API behind the web dashboard (public/index.html).

One request handler serves every route, so the same code runs on Vercel (api/index.py) and locally
(dev_server.py). All numbers come from audit.py; the LLM only writes text (llm_report.py).

Routes
------
GET  /api/models   free OpenRouter models for the model picker, plus whether AI features are switched on
GET  /api/sample   the sample / template CSV
GET  /api/kb       the reference library used to ground the remediation report (RAG)
POST /api/audit    {csv?, dims?, top?, thr?, dept?}          -> all metrics, charts data, rule-based report
POST /api/report   {payload, model}                          -> AI-drafted remediation report
POST /api/chat     {payload, messages:[{role, content}], model} -> answer about the audit results

Settings (environment variables, e.g. Vercel → Project → Settings → Environment Variables)
ANTHROPIC_API_KEY    enables Claude models (Claude Haiku 5.5 is then the default; fast, paid per use)
ANTHROPIC_MODEL      optional default Claude model id
OPENROUTER_API_KEY   enables the free OpenRouter models (also the backup if a Claude call fails)
OPENROUTER_MODEL     optional default model id when no Claude key is set
Only the server's key is used. Keys sent by the browser are ignored, so no user secret is ever handled.
"""
from __future__ import annotations

import concurrent.futures
import hashlib
import re
import io
import json
import threading
import math
import os
import time
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

import audit
import guardrails
import kb
import llm_report

ROOT = Path(__file__).resolve().parent
SAMPLE_PATH = ROOT / "data" / "sample_performance_ratings.csv"
SAMPLE_NAME = "Synthetic sample data"
MAX_CSV_BYTES = 4_000_000
MAX_PAYLOAD_BYTES = 80_000
MAX_TURNS = 12
MAX_MESSAGE_CHARS = 4_000
LLM_TIMEOUT_S = 85   # Vercel stops the function at 120 s (vercel.json); answer well before that

# Shown if OpenRouter's model list can't be fetched. Checked against OpenRouter's list on 7 Dec 2026.
FALLBACK_MODELS = [
    {"id": "nvidia/nemotron-3.5-lightning:free", "name": "NVIDIA: Nemotron 3.5 Lightning (free)", "context": 1000000},
    {"id": "google/gemma-4-26b-a4b-it:free", "name": "Google: Gemma 4 26B A4B (free)", "context": 262144},
    {"id": "nvidia/nemotron-3.5-super-vl:free", "name": "NVIDIA: Nemotron 3.5 Super VL (free)", "context": 1000000},
    {"id": "google/gemma-4-31b-it:free", "name": "Google: Gemma 4 31B (free)", "context": 262144},
]
AUTO_MODEL = {"id": "openrouter/free", "name": "Auto: any free model (varies each time)", "context": 200000}
# Chosen by the model comparison of 13 Dec 2026 (README, "Which model and why").
PREFERRED_DEFAULTS = ["nvidia/nemotron-3.5-lightning:free", "google/gemma-4-26b-a4b-it:free"]
_models_cache: dict = {"at": 0.0, "models": None}


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


# --------------------------------------------------------------------------- helpers
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def safe_cell(v):
    """Stop spreadsheet apps from running a text value as a formula (CSV injection): prefix it with an apostrophe."""
    if isinstance(v, str) and v.startswith(_FORMULA_START) and not re.fullmatch(r"[-+]?\d+(\.\d+)?", v):
        return "'" + v
    return v


def safe_csv_frame(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    for c in out.columns:
        if pd.api.types.is_object_dtype(out[c]) or pd.api.types.is_string_dtype(out[c]):
            out[c] = out[c].map(safe_cell)
    return out


def clean(v):
    """Make numpy/pandas values JSON-safe (NaN -> None)."""
    if isinstance(v, dict):
        return {str(k): clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, (np.bool_, bool)):
        return bool(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating, float)):
        return None if math.isnan(float(v)) else float(v)
    if v is None or (isinstance(v, str)):
        return v
    try:
        if pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    return v


def read_sample() -> pd.DataFrame:
    return pd.read_csv(SAMPLE_PATH)


def api_key_from(headers: dict) -> tuple[str | None, str]:
    """The server's own OpenRouter key only. Any key sent by the browser is ignored on purpose."""
    env = os.environ.get("OPENROUTER_API_KEY", "").strip()
    return (env or None), ("server" if env else "none")


def anthropic_key() -> str | None:
    """The server's own Claude API key (ANTHROPIC_API_KEY), if set."""
    return os.environ.get("ANTHROPIC_API_KEY", "").strip() or None


CLAUDE_MODELS = [
    {"id": "claude-haiku-5-5", "name": "Claude Haiku 5.5 (fast)", "context": 200000},
    {"id": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5 (most thorough)", "context": 200000},
]
CLAUDE_TIMEOUT_S = 60   # Claude normally answers in seconds; leaves time for the free-model backup


# --------------------------------------------------------------------------- audit
def run_audit(body: dict) -> dict:
    text = body.get("csv")
    if text:
        if len(text.encode()) > MAX_CSV_BYTES:
            raise ApiError("The file is larger than 4 MB. Upload a smaller extract.")
        try:
            raw = pd.read_csv(io.StringIO(text))
        except Exception as e:
            raise ApiError(f"Could not read the CSV: {e}")
        source = str(body.get("name") or "Uploaded file")
    else:
        raw = read_sample()
        source = SAMPLE_NAME

    ref_source = body.get("ref_source") or audit.DEFAULT_REF
    if ref_source not in audit.REF_SOURCES:
        raise ApiError(f"Unknown reference source: {ref_source}")
    top = body.get("top") or "Exceeds or Outstanding"
    if top not in audit.TOP_BANDS:
        raise ApiError(f"Unknown top-rating option: {top}")
    try:
        thr = float(body.get("thr", 0.8))
    except (TypeError, ValueError):
        raise ApiError("The threshold must be a number.")
    if not 0.5 <= thr <= 0.95:
        raise ApiError("The threshold must be between 0.50 and 0.95.")
    try:
        dpd_thr = float(body.get("parity_thr", audit.DPD_THR))
        eo_thr = float(body.get("eo_thr", audit.EO_THR))
        min_n = int(body.get("min_n", audit.MIN_N))
    except (TypeError, ValueError):
        raise ApiError("Thresholds must be numbers.")
    if not 0.0 < dpd_thr <= 0.30 or not 0.0 < eo_thr <= 0.30:
        raise ApiError("The parity and equalized odds gap limits must be between 1 and 30 points.")
    if not 10 <= min_n <= 100:
        raise ApiError("The minimum group size must be between 10 and 100.")

    candidates = audit.candidate_dims(raw)
    dept_col = next((c for c in raw.columns if c.strip().lower() in ("department", "function")), None)
    dept_values = sorted(raw[dept_col].dropna().astype(str).unique()) if dept_col else []
    dept = body.get("dept") or "All"
    if dept_col and dept != "All":
        if dept not in dept_values:
            raise ApiError(f"Department not found: {dept}")
        raw = raw[raw[dept_col].astype(str) == dept]
        source += f" · {dept} only"

    dims = body.get("dims")
    if dims:
        dims = [d for d in dims if d in candidates and d != (dept_col if dept != "All" else None)][:3]
    dims = dims or None
    if dims is None and dept_col and dept != "All":
        dims = [c for c in candidates if c != dept_col][:3] or None
    default_dims = [c for c in candidates if c != (dept_col if dept != "All" else None)][:3]
    try:
        p = audit.prepare(raw, dims, top, ref_source)
    except ValueError as e:
        raise ApiError(str(e))
    p.min_n, p.dpd_thr, p.eo_thr = min_n, dpd_thr, eo_thr

    # Checks the browser ran before it removed identifier columns (e.g. duplicate employee IDs).
    checks = body.get("checks") or {}
    try:
        dup = int(checks.get("duplicate_ids") or 0)
    except (TypeError, ValueError):
        dup = 0
    if dup > 0:
        p.quality.insert(0, {"level": "warn", "message": (f"{dup} employee ID appears" if dup == 1 else f"{dup} employee IDs appear")
                                                         + " more than once; duplicated rows can over-weight some "
                                                           "employees. Check the extract."})
    removed = [str(c)[:60] for c in (checks.get("removed_columns") or [])][:30]
    removed += [c for c in raw.columns if audit.is_personal(c) and c not in removed]   # e.g. the sample's IDs

    method = audit.rating_method(p, body.get("method"))
    notes = audit.settings_notes(thr, top, dept, p.dims, default_dims, ref_source, dpd_thr, eo_thr, min_n)
    if method and method.source == "settings":
        notes.append(f"Rating method entered in Settings: {method.describe()}.")
    results = [audit.analyse(p, d, thr) for d in p.dims]
    recs = audit.recommendations(results, thr, p, method)
    payload = llm_report.build_payload(results, p, thr, source, notes, method)
    worst = min(results, key=lambda r: r.worst_di)

    hidden_cols = ["selected", "mgmt_top", "selection_rate", "mgmt_rate", "impact_ratio", "ai_avg", "mgmt_avg",
                   "score_gap", "tpr", "fpr", "p_value", "significant", "evidence", "tp", "fn", "fp", "tn"]
    dims_out = []
    for r in results:
        groups = r.groups.copy()
        small = groups["suppressed"].astype(bool)
        for c in hidden_cols:
            if c in groups:
                groups[c] = groups[c].astype(object).where(~small, None)
        hidden = set(groups.loc[small, "group"].astype(str))
        dist = {}
        if p.has_bands:
            d = audit.rating_distribution(p, r.dim)
            for row in d.itertuples():
                if str(row.group) not in hidden:
                    dist.setdefault(str(row.group), {}).setdefault(row.source, {})[row.band] = float(row.share)
        dims_out.append({
            "dim": r.dim, "label": audit.label(r.dim), "status": r.status, "status_text": audit.STATUS_TEXT[r.status],
            "reference": r.reference, "dpd": r.dpd, "eod": r.eod, "tpr_gap": r.tpr_gap, "fpr_gap": r.fpr_gap,
            "worst_group": r.worst_group, "worst_di": r.worst_di,
            "flags": {"impact_ratio": r.worst_di < thr, "parity": r.dpd > dpd_thr,
                      "tpr": r.tpr_gap is not None and r.tpr_gap > eo_thr,
                      "fpr": r.fpr_gap is not None and r.fpr_gap > eo_thr,
                      "equalised_odds": r.eod is not None and r.eod > eo_thr},
            "groups": groups.to_dict(orient="records"), "distribution": dist,
            "gap_sources": audit.gap_sources(p, r, method),
            "heatmap": audit.function_heatmap(p, r.dim) if dept == "All" else None})

    visible_cols = [c for c in raw.columns if not audit.is_personal(c)]
    data_check = {
        "rows_loaded": int(len(raw)), "rows_used": int(len(p.df)), "rows_excluded": int(p.excluded),
        "columns": [{"name": str(c), "missing": int(raw[c].isna().sum() + (raw[c].astype(str).str.strip() == "").sum())}
                    for c in visible_cols][:40],
        "group_sizes": [{"dim": r.dim, "label": audit.label(r.dim),
                         "groups": [{"group": str(g.group), "n": int(g.n), "small": bool(g.n < min_n)}
                                    for g in r.groups.itertuples()]} for r in results],
    }

    mt = pd.concat([r.groups.assign(dimension=r.dim) for r in results])
    num_cols = ["selected", "selection_rate", "mgmt_rate", "impact_ratio", "p_value", "evidence", "ai_avg",
                "mgmt_avg", "score_gap", "tpr", "fpr"]
    mt[num_cols] = mt[num_cols].astype(object).where(~mt["suppressed"].astype(bool), "hidden (under 10)")
    mt = mt.assign(threshold=thr, top_rating=top, filter="All departments" if dept == "All" else dept,
                   dataset=source)
    metrics_csv = safe_csv_frame(mt)[["dimension", "group", "n", "selected", "selection_rate", "mgmt_rate", "impact_ratio", "p_value",
                      "evidence", "ai_avg", "mgmt_avg", "score_gap", "tpr", "fpr", "status", "threshold", "top_rating",
                      "filter", "dataset"]].rename(columns={
        "selection_rate": "ai_top_rate", "mgmt_rate": "reference_top_rate", "impact_ratio": "disparate_impact_ratio",
        "ai_avg": "ai_mean_score", "mgmt_avg": "reference_mean_score", "score_gap": "mean_score_difference",
        "tpr": "true_positive_rate", "fpr": "false_positive_rate"}).to_csv(index=False)

    return clean({
        "source": source,
        "employees": len(p.df),
        "averages": {"ai_avg": float(p.df["ai_score"].mean()) if p.has_scores else None,
                    "ref_avg": float(p.df["mgmt_score"].mean()) if p.has_scores else None,
                    "ai_top": float(p.df["decision"].mean()),
                    "ref_top": float(p.df["qualified"].mean()) if p.has_truth else None},
        "settings": {"dims": p.dims, "top": top, "thr": thr, "dept": dept, "ref_source": ref_source,
                     "parity_thr": dpd_thr, "eo_thr": eo_thr, "min_n": min_n},
        "defaults": {"dims": default_dims, "top": audit.DEFAULT_TOP, "thr": audit.DEFAULT_THR, "dept": "All",
                     "ref_source": audit.DEFAULT_REF, "parity_thr": audit.DPD_THR, "eo_thr": audit.EO_THR,
                     "min_n": audit.MIN_N},
        "data_check": data_check,
        "ref_sources": {k: v["label"] for k, v in audit.REF_SOURCES.items()},
        "settings_notes": notes,
        "quality": p.quality,
        "excluded_rows": p.excluded,
        "removed_columns": removed,
        "options": {"candidates": candidates, "dept_column": dept_col, "departments": dept_values,
                    "top_options": list(audit.TOP_BANDS), "bands": audit.BANDS, "min_n": min_n,
                    "min_show": audit.MIN_SHOW, "alpha": audit.ALPHA,
                    "thresholds": {"impact_ratio": thr, "monitor": 0.9, "parity": dpd_thr,
                                   "equalised_odds": eo_thr}},
        "has_truth": p.has_truth, "has_scores": p.has_scores, "has_bands": p.has_bands,
        "overall": {"ai_top_rate": float(p.df["decision"].mean()),
                    "mgmt_top_rate": float(p.df["qualified"].mean()) if p.has_truth else None,
                    "flagged": sum(r.status == "bad" for r in results), "dimensions": len(results),
                    "worst_di": worst.worst_di, "worst_group": worst.worst_group, "worst_dim": audit.label(worst.dim)},
        "dims": dims_out,
        "summary": audit.summary_text(results, thr, p),
        "method": audit.method_text(thr, p),
        "follow_up_date": audit.follow_up_date(),
        "recommendations": [{"priority": x.priority, "title": x.title, "finding": x.finding, "actions": x.actions,
                             "evidence": x.evidence, "owner": x.owner, "when": x.when, "success": x.success}
                            for x in recs],
        "report_md": audit.report_markdown(results, p, thr, source, notes, method),
        "manager_check": {"columns": [audit.label(c) for c in p.managers], "findings": [
            {**{k: v for k, v in f.items() if k not in ("manager_col",)}, "sentence": audit.manager_sentence(f)}
            for f in audit.manager_check(p, results, method)]},
        "rating_method": None if method is None else {
            "source": method.source, "source_text": audit.Method.SOURCE_TEXT[method.source],
            "inputs": method.inputs, "scored_by_options": audit.SCORED_BY},
        "metrics_csv": metrics_csv,
        "payload": payload,
        "passages": kb.retrieve(payload),
    })


# --------------------------------------------------------------------------- models
def _fetch_free_models() -> list[dict]:
    req = urllib.request.Request("https://openrouter.ai/api/v1/models",
                                 headers={"User-Agent": "ai-bias-audit-dashboard"})
    with urllib.request.urlopen(req, timeout=8) as resp:
        data = json.loads(resp.read().decode()).get("data", [])
    out = []
    for m in data:
        mid = m.get("id", "")
        arch = m.get("architecture") or {}
        outputs = arch.get("output_modalities") or ["text"]
        if mid.endswith(":free") and "text" in outputs:
            out.append({"id": mid, "name": m.get("name") or mid, "context": m.get("context_length")})
    return sorted(out, key=lambda m: (m["id"] not in PREFERRED_DEFAULTS, m["name"]))


def list_models(fetch=_fetch_free_models) -> dict:
    now = time.time()
    source = "live"
    if _models_cache["models"] is None or now - _models_cache["at"] > 3600:
        try:
            models = fetch() or []
            if not models:
                raise ValueError("empty list")
            _models_cache.update(at=now, models=models)
        except Exception:
            source = "fallback"
            models = _models_cache["models"] or FALLBACK_MODELS
    else:
        models = _models_cache["models"]
    ids = [m["id"] for m in models]
    env_default = os.environ.get("OPENROUTER_MODEL", "").strip()
    default = env_default or next((d for d in PREFERRED_DEFAULTS if d in ids), ids[0] if ids else AUTO_MODEL["id"])
    if env_default and env_default not in ids and env_default != AUTO_MODEL["id"]:
        models = [{"id": env_default, "name": env_default, "context": None}] + models
    has_or = bool(os.environ.get("OPENROUTER_API_KEY", "").strip())
    has_claude = bool(anthropic_key())
    out = (models + [AUTO_MODEL]) if has_or or not has_claude else []
    if has_claude:
        env_claude = os.environ.get("ANTHROPIC_MODEL", "").strip()
        default = env_claude if llm_report.is_claude(env_claude) else CLAUDE_MODELS[0]["id"]
        extra = [] if any(m["id"] == default for m in CLAUDE_MODELS) else [{"id": default, "name": default, "context": None}]
        out = extra + CLAUDE_MODELS + out
    return {"models": out, "default": default, "source": source,
            "server_key": has_or or has_claude, "claude": has_claude}


# --------------------------------------------------------------------------- LLM
def _check_payload(body: dict) -> dict:
    payload = body.get("payload")
    if not isinstance(payload, dict) or "dimensions" not in payload:
        raise ApiError("Run the audit first: no audit results were sent.")
    if len(json.dumps(payload)) > MAX_PAYLOAD_BYTES:
        raise ApiError("The audit summary is too large to send to the model.")
    return payload


def _require_key(key, model):
    if not key and not anthropic_key():
        raise ApiError("AI features are off: no API key is set on the server. "
                       "Add ANTHROPIC_API_KEY or OPENROUTER_API_KEY in the deployment settings.", 503)
    if llm_report.is_claude(model) and not anthropic_key():
        raise ApiError("Claude models need ANTHROPIC_API_KEY on the server. Pick another model in Settings.", 400)
    if not llm_report.is_claude(model) and not key:
        raise ApiError("This model needs OPENROUTER_API_KEY on the server. Pick a Claude model in Settings.", 400)


def _model(body: dict) -> str:
    model = str(body.get("model") or "").strip() or list_models()["default"]
    if len(model) > 120 or " " in model:
        raise ApiError("Invalid model id.")
    return model


FALLBACK_CHAIN = ["nvidia/nemotron-3.5-lightning:free", "google/gemma-4-26b-a4b-it:free",
                  "nvidia/nemotron-3.5-super-vl:free"]


HEDGE_AFTER_S = 25   # if the chosen model has not answered by then, also ask the next free model


def _call(messages, key, model, timeout=LLM_TIMEOUT_S):
    """Claude models go to the Claude API; if that fails and an OpenRouter key is set, the free models answer
    instead with the time that is left. Other models go to OpenRouter (_call_openrouter)."""
    if llm_report.is_claude(model):
        start = time.monotonic()
        try:
            return llm_report.call_anthropic(messages, anthropic_key() or "", model,
                                             timeout=min(timeout, CLAUDE_TIMEOUT_S))
        except llm_report.LLMError:
            left = int(timeout - (time.monotonic() - start))
            if not key or left < 20:
                raise
            return _call_openrouter(messages, key, FALLBACK_CHAIN[0], timeout=left)
    return _call_openrouter(messages, key, model, timeout)


def _call_openrouter(messages, key, model, timeout=LLM_TIMEOUT_S):
    """Ask the chosen model (OpenRouter falls back to other free models if it is busy).

    Hedged request: free models are sometimes very slow, and a request held open for 90+ seconds can be dropped by
    the browser's network. If the chosen model has not answered within HEDGE_AFTER_S, the next free model is asked
    as well, and the first good answer wins. The extra request is only made when the first one is slow."""
    fallbacks = [m for m in FALLBACK_CHAIN if m != model][:2]
    if not fallbacks or timeout < HEDGE_AFTER_S + 20:
        return llm_report.call_openrouter(messages, key, model, timeout=timeout, fallbacks=fallbacks)
    start = time.monotonic()
    cancel = threading.Event()   # set when we answer, so the other request stops at once
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=2)
    errors: list[Exception] = []
    try:
        pending = {pool.submit(llm_report.call_openrouter, messages, key, model, timeout, fallbacks, cancel)}
        hedged = False
        while pending:
            left = timeout - (time.monotonic() - start)
            if left <= 0:
                break
            wait_for = min(left, HEDGE_AFTER_S - (time.monotonic() - start)) if not hedged else left
            done, pending = concurrent.futures.wait(pending, timeout=max(0.05, wait_for),
                                                    return_when=concurrent.futures.FIRST_COMPLETED)
            for f in done:
                try:
                    return f.result()
                except llm_report.LLMError as e:
                    errors.append(e)
            if not hedged and (time.monotonic() - start >= HEDGE_AFTER_S or not pending):
                hedged = True
                left = int(timeout - (time.monotonic() - start))
                if left >= 15:
                    backup = fallbacks[0]
                    pending.add(pool.submit(llm_report.call_openrouter, messages, key, backup, left, fallbacks[1:], cancel))
        if errors and not pending:   # every model failed: show the last reason
            raise errors[-1]
        raise llm_report.LLMError(f"The model did not finish within {timeout} seconds (free models are sometimes "
                                  "slow). Try again in a minute, or pick another model in Settings.")
    finally:
        cancel.set()
        pool.shutdown(wait=False)


def _single(messages, key, model, timeout=LLM_TIMEOUT_S):
    """Ask only the chosen model, with no fallback. Used for model comparisons ("fallback": false)."""
    if llm_report.is_claude(model):
        return llm_report.call_anthropic(messages, anthropic_key() or "", model, timeout=timeout)
    return llm_report.call_openrouter(messages, key, model, timeout=timeout)


RETRY_IF_ELAPSED_UNDER_S = 50   # a retry needs time left inside the 120 s function limit
FUNCTION_BUDGET_S = 100


def _guarded(messages, key, model, caller, kind, payload, passages, input_checks):
    """Call the model, run the output guardrails, retry once if a hard rule failed, redact as a last resort."""
    start = time.monotonic()
    custom = caller is not None
    caller = caller or _call
    text, used = caller(messages, key, model)
    text = kb.normalize_citations(text)

    def run_checks(t):
        cites = kb.check_citations(t, passages)
        unv = llm_report.unverified_numbers(t, payload, passages)
        return guardrails.check_output(t, kind, unv, cites["unknown"]), cites, unv

    checks, cites, unv = run_checks(text)
    failed = guardrails.needs_retry(checks)
    retried = False
    elapsed = time.monotonic() - start
    if failed and (custom or elapsed < RETRY_IF_ELAPSED_UNDER_S):
        retried = True
        retry_msgs = messages + [{"role": "assistant", "content": text},
                                 {"role": "user", "content": guardrails.retry_instruction(failed)}]
        try:
            if custom:
                text2, used2 = caller(retry_msgs, key, model)
            else:
                text2, used2 = caller(retry_msgs, key, model, timeout=max(20, FUNCTION_BUDGET_S - elapsed))
            text2 = kb.normalize_citations(text2)
            checks2, cites2, unv2 = run_checks(text2)
            # Keep the rewrite only if it is strictly better: fewer hard failures, and no new ones.
            failed2 = {c["id"] for c in guardrails.needs_retry(checks2)}
            if len(failed2) < len(failed) and failed2 <= {c["id"] for c in failed}:
                before = {c["id"]: c for c in checks}
                for c in checks2:
                    if c["status"] == "pass" and before[c["id"]]["status"] == "blocked":
                        c["status"], c["detail"] = "fixed", "Fixed on automatic retry. " + before[c["id"]]["detail"]
                text, used, checks, cites, unv = text2, used2, checks2, cites2, unv2
        except llm_report.LLMError:
            pass
    still = guardrails.needs_retry(checks)
    if still:
        text = guardrails.redact(text, still)
        for c in still:
            if c["id"] in guardrails.BLOCKING:
                c["status"], c["detail"] = "removed", "Removed from the answer. " + c["detail"]
            else:
                c["status"] = "flagged"
    return {"text": text, "model": used, "unverified": unv, "cited": cites["used"], "unknown_citations": cites["unknown"],
            "guardrails": guardrails.summary(input_checks + checks, retried)}


def _report_input_checks(payload):
    cleaned = any("group names" in str(q) for q in payload.get("data_quality") or [])
    return [guardrails._check("minimised", "pass", "Only group-level figures and library passages were sent.",
                              names=guardrails.INPUT_NAMES),
            guardrails._check("labels", "fixed" if cleaned else "pass",
                              "Some group names were cleaned before sending." if cleaned else "",
                              names=guardrails.INPUT_NAMES)]


def draft(body: dict, headers: dict, caller=None) -> dict:
    payload = _check_payload(body)
    if caller is None and body.get("fallback") is False:
        caller = _single
    key, key_source = api_key_from(headers)
    model = _model(body)
    _require_key(key, model)
    passages = kb.retrieve(payload)
    _check_limit("report", headers)
    started = time.time()
    try:
        out = _guarded(llm_report.build_messages(payload, passages), key, model, caller, "report", payload, passages,
                       _report_input_checks(payload))
    except llm_report.LLMError as e:
        _log_ai("report", model, started, False)
        raise ApiError(str(e), 502)
    _log_ai("report", model, started, True, out)
    return {**out, "requested_model": model, "key": key_source, "sources": passages}


def chat(body: dict, headers: dict, caller=None) -> dict:
    payload = _check_payload(body)
    msgs = body.get("messages")
    if not isinstance(msgs, list) or not msgs:
        raise ApiError("Ask a question first.")
    history = []
    for m in msgs[-MAX_TURNS:]:
        role, content = (m or {}).get("role"), str((m or {}).get("content") or "").strip()
        if role not in ("user", "assistant") or not content:
            continue
        history.append({"role": role, "content": content[:MAX_MESSAGE_CHARS]})
    if not history or history[-1]["role"] != "user":
        raise ApiError("The last message must be a question.")

    # Input guardrails run before anything is sent to the model (and before a request is spent).
    gate = guardrails.check_input(history[-1]["content"])
    history[-1]["content"] = gate["text"]
    if not gate["allowed"]:
        return {"refused": True, "reason": gate["reason"], "text": gate["message"], "question": gate["text"],
                "model": None, "requested_model": None, "unverified": [], "sources": [], "cited": [],
                "unknown_citations": [], "guardrails": guardrails.summary(gate["checks"], False)}

    key, key_source = api_key_from(headers)
    model = _model(body)
    _require_key(key, model)
    passages = kb.retrieve_for_question(history[-1]["content"])
    _check_limit("chat", headers)
    started = time.time()
    try:
        out = _guarded(llm_report.build_chat_messages(payload, history, passages), key, model, caller, "chat",
                       payload, passages, gate["checks"])
    except llm_report.LLMError as e:
        _log_ai("chat", model, started, False)
        raise ApiError(str(e), 502)
    _log_ai("chat", model, started, True, out)
    return {**out, "refused": False, "question": gate["text"], "requested_model": model, "key": key_source,
            "sources": passages}


# --------------------------------------------------------------------------- usage limits and logging
# The site is public, and AI calls cost money, so each visitor gets a small hourly allowance. Counts live in the
# memory of the running function: good enough to stop casual abuse; set a spending limit in the Claude Console too.
AI_LIMITS = {"report": int(os.environ.get("AI_REPORTS_PER_HOUR", "12")), "chat": int(os.environ.get("AI_CHATS_PER_HOUR", "40"))}
AI_GLOBAL_PER_HOUR = int(os.environ.get("AI_CALLS_PER_HOUR_TOTAL", "300"))
_usage: dict[str, list[float]] = {}


def _visitor(headers: dict) -> str:
    """A hash of the visitor's address: never stored or logged in the clear."""
    ip = (headers.get("x-real-ip") or headers.get("x-forwarded-for") or "local").split(",")[0].strip()
    return hashlib.sha256(("fa-salt:" + ip).encode()).hexdigest()[:16]


def _check_limit(kind: str, headers: dict, now: float | None = None) -> None:
    now = time.time() if now is None else now
    cutoff = now - 3600
    for k in list(_usage):
        _usage[k] = [t for t in _usage[k] if t > cutoff]
        if not _usage[k]:
            del _usage[k]
    mine = f"{kind}:{_visitor(headers)}"
    if len(_usage.get(mine, [])) >= AI_LIMITS[kind]:
        wait = int(60 - (now - _usage[mine][0]) // 60) if _usage.get(mine) else 60
        raise ApiError(f"You have reached the limit of {AI_LIMITS[kind]} AI {'reports' if kind == 'report' else 'questions'} "
                       f"an hour. Try again in about {max(1, wait)} minutes; the standard report is always available.", 429)
    if sum(len(v) for v in _usage.values()) >= AI_GLOBAL_PER_HOUR:
        raise ApiError("The AI is busy for this hour. The standard report is available in the meantime.", 429)
    _usage.setdefault(mine, []).append(now)


def _log_ai(kind: str, model: str, started: float, ok: bool, out: dict | None = None) -> None:
    """One JSON line per AI call in the function logs: no audit figures, no text, no visitor details."""
    rec = {"event": "ai_call", "kind": kind, "model": (out or {}).get("model") or model, "ms": int((time.time() - started) * 1000),
           "ok": ok}
    if out:
        g = out.get("guardrails") or {}
        rec.update({"chars": len(out.get("text") or ""), "checks_passed": g.get("passed"), "checks_total": g.get("total"),
                    "retried": g.get("retried")})
    print(json.dumps(rec), flush=True)


# --------------------------------------------------------------------------- dispatcher
def handle(method: str, route: str, headers: dict, body: bytes) -> tuple[int, str, bytes]:
    """Return (status, content_type, body). `route` is the part after /api/, e.g. "audit"."""
    headers = {k.lower(): v for k, v in (headers or {}).items()}
    route = route.strip("/").split("?")[0]
    try:
        if method == "GET" and route == "models":
            return _json(200, list_models())
        if method == "GET" and route == "kb":
            return _json(200, {"documents": kb.documents(), "passages": [p.as_dict() for p in kb.library()]})
        if method == "GET" and route == "sample":
            return 200, "text/csv; charset=utf-8", SAMPLE_PATH.read_bytes()
        if method == "POST" and route == "docx":
            try:
                data = json.loads(body.decode() or "{}")
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise ApiError("The request body is not valid JSON.")
            import report_docx  # loaded only when a Word file is asked for
            try:
                out = report_docx.build(data if isinstance(data, dict) else {})
            except ValueError as e:
                raise ApiError(str(e))
            return 200, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", out
        if method == "POST" and route in ("audit", "report", "chat"):
            try:
                data = json.loads(body.decode() or "{}")
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise ApiError("The request body is not valid JSON.")
            if not isinstance(data, dict):
                raise ApiError("The request body must be a JSON object.")
            if route == "audit":
                return _json(200, run_audit(data))
            if route == "report":
                return _json(200, draft(data, headers))
            return _json(200, chat(data, headers))
        if method == "GET" and route == "health":
            return _json(200, {"ok": True})
        raise ApiError(f"Not found: {method} /api/{route}", 404)
    except ApiError as e:
        return _json(e.status, {"error": str(e)})
    except Exception as e:  # unexpected: keep the message short, never echo data
        return _json(500, {"error": f"Server error: {type(e).__name__}. Check the file format and try again."})


def _json(status: int, obj) -> tuple[int, str, bytes]:
    return status, "application/json; charset=utf-8", json.dumps(obj, allow_nan=False).encode()
