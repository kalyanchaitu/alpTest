"""LLM-drafted remediation report via OpenRouter.

Design
------
- All numbers are computed in `audit.py`. The LLM only writes the narrative.
- Only group-level aggregates are sent (group sizes, rates, ratios, score gaps, rule-based findings).
  No employee rows, IDs or names ever leave the app.
- Every number in the draft is checked against the numbers that were sent; anything that does not
  match is listed so a reviewer can check it.
- If no API key is set or the call fails, the app keeps showing the rule-based report.

Configuration (Streamlit secrets or environment variables)
----------------------------------------------------------
OPENROUTER_API_KEY   required to enable the AI draft
OPENROUTER_MODEL     optional; default "nvidia/nemotron-3.5-lightning:free" (a named free model, so the output is
                     consistent and we can say which model wrote it). "openrouter/free" lets OpenRouter
                     pick any free model each time.
"""
from __future__ import annotations

import concurrent.futures
import json
import threading
import time
import re
import urllib.error
import urllib.request
from dataclasses import dataclass

import pandas as pd

import audit
from audit import STATUS_TEXT, label

API_URL = "https://openrouter.ai/api/v1/chat/completions"
DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning:free"
TIMEOUT_S = 90

SYSTEM_PROMPT = """You are an HR analytics and AI-fairness specialist writing an audit report for HR leadership \
of a manufacturing company. The company uses an AI tool that recommends annual performance ratings (the "AI \
recommendation"); a manager makes the final decision. The "reference rating" is the benchmark of actual performance; \
its source is given in the data as reference_source.

You receive group-level fairness metrics that have already been calculated, plus rule-based findings. \
Write a clear, practical remediation report in Markdown for non-technical HR readers.

Rules:
- Use ONLY the numbers in the data provided. Do not calculate new statistics, estimate, or invent figures.
- When you cite a number, copy it exactly as written in the data (e.g. "36.6%", "0.75", "-3.3 pts").
- Name the groups exactly as they appear in the data.
- Name the metrics as IBM AI Fairness 360 and Fairlearn do: "disparate impact ratio", "statistical parity
  difference", "equal opportunity difference" (true positive rate gap) and "false positive rate difference";
  equalized odds holds only when both rate gaps are within the threshold. Explain each in plain words the
  first time you use it.
- Call the AI's output the "AI recommendation" and the benchmark the "reference rating" (say once what it is, using
  reference_source). Call the AI's 0-100 score the "AI-assisted rating" (never "AI score"). Do not call the AI's
  output a decision.
- rating_method says how the overall score is built from its inputs and who scores each one. For each affected
  group, where_the_score_gap_comes_from splits the group's AI-assisted rating gap against the comparison group into the
  part the input scores explain and the part added by the AI. Use it to say WHERE in the rating process the gap
  arises, citing its figures: if it is added by the AI, the employees' inputs do not explain it, so
  point causes and actions at the AI tool (its features, stand-ins for the group, the model) and its vendor, not at
  managers; if an input drives it, name that input and who scores it, and aim actions at how that input is scored;
  say there is no material gap only where main_source says "No material score gap", and cover every group that has
  where_the_score_gap_comes_from, including groups marked Monitor. The exact mechanism inside the AI or the input is still to be confirmed, so
  present mechanisms as things to check, not facts. Where rating_method is not provided, describe causes as
  hypotheses to investigate.
- manager_check compares, within each group, employees rated by different kinds of manager. A finding means that
  group gets lower manager-judged input scores (e.g. Behaviours) from one kind of manager while its measured inputs
  (KPIs) are similar: a possible rater effect, i.e. bias in the people doing the rating, not in the AI. Make each
  finding its own observation (e.g. "Women rated by male managers get lower behaviour and competency scores"); say
  the reference rating is built from the same inputs, so it carries the gap too; aim actions at how those managers
  score the judged inputs, inside the existing calibration meeting. If findings is "none", say in one short sentence
  in the Summary that no manager effect was found. Do not say this was checked if manager_check is "not available".
- Do not recommend adjusting scores by demographic group; recommend fixing inputs, process and oversight.
- Keep the process simple for managers and HR: fit actions into steps that already exist (the calibration meeting
  before ratings are final, the relationship with the AI vendor, the next audit). Do not propose new approval
  layers, sign-offs, forms or review rounds. Each "How we will know it worked" must be something that action itself
  can change and the follow-up can check (e.g. "Every lower AI recommendation for Female employees reviewed in
  calibration before ratings were final").
- Groups marked as low sample must not be treated as conclusive. Where gap_vs_comparison_group is "Could be chance", say the
  gap may be chance and recommend gathering more data rather than corrective action.
- A flag is a screening signal, not proof of discrimination: say "potential adverse impact" and recommend investigation.
- If non_default_settings or data_quality lists anything, mention it in the summary; if they are empty, say nothing
  about them.
- Write for busy HR leaders: plain words, short sentences, one or two figures per point. Put metric names and
  p-values only in the Evidence lines. Every proposed action must answer an observation, and every observation
  must lead to at least one action or to the watch list.
- This is not legal advice; say so once, in the Follow-up section.
- Hard limits: about 550 words in total, not counting Sources; at most 4 observations; at most 5 proposed actions,
  each Action cell under 30 words; at most 3 watch-list bullets, one sentence each. Each observation bullet is one or
  two sentences. No group or point appears in two sections: a group that is an observation is never on the watch
  list. Merge related actions rather than listing similar ones.

Use exactly these sections:
## Summary
(at most 3 sentences: the most important observation, how serious and how sure it is, and the most urgent action)
## Observations
(one numbered observation per affected group or closely related set of groups, most serious first, at most 4 (a manager_check finding is always one of them).
Groups marked Monitor or whose gap could be chance go to the watch list, not here, unless a rate-gap check
is also above its threshold; then they are an observation and not on the watch list. Format each as:
### O1. <plain headline that says who is affected and how, e.g. "Women aged 45+ ... get far fewer top ratings">
- **What we see:** the AI recommendation's top-rating rate for the group against the comparison group, and what
  the reference rating shows for the same groups.
- **Where it comes from:** from where_the_score_gap_comes_from: how much of the AI-assisted rating gap the inputs
  explain (name the leading input and who scores it) and how much is added by the AI; then the mechanisms to check.
- **Why it matters:** the effect on these employees (top ratings drive pay rises, bonuses and promotion), and how
  sure we are (likely real or could be chance).
- *Evidence:* disparate impact ratio against its threshold, p_value, group sizes (employees), and the equal
  opportunity / false positive rate differences when above their threshold, copied from the data.)
## Proposed actions
(a Markdown table with columns: # | Action | Addresses | Owner | By when | How we will know it worked.
Number actions A1, A2 ... most urgent first, 3-5 actions. Addresses names the observations, e.g. "O1, O2".
Make each action specific to where its gap comes from: the AI tool and its vendor for gaps added by the AI; how the
named input is scored, and by whom, for gaps from the inputs. Owners are roles such as HR Business Partner, People
Analytics, Line managers, AI vendor, Legal/Compliance. By when is e.g. "Before ratings are final", "Within 30 days".
How we will know it worked is a check the follow-up audit can make, e.g. "Disparate impact ratio for Female at least
0.80"; rule_based_findings suggests an owner, timing and check for each finding. Include one governance action:
re-run this audit every rating cycle before ratings are final.)
## Watch list
(bullets: groups in the 0.80-0.90 watch band, gaps that could be chance and low-sample groups, each with what to
monitor; write "Nothing to watch." if there are none)
## Follow-up
(one or two sentences: re-run the audit by follow_up_audit_date with the same settings and check each "How we will
know it worked"; then the not-legal-advice note)"""

GROUNDING_RULES = """

Reference passages:
You also receive numbered passages from the organisation's reference library (HR policy, rating framework,
fairness metrics guide, remediation playbook, regulatory context). Ground the report in them:
- Base every proposed action on one or more passages and cite them inline with their ID in square brackets,
  e.g. "Hold a calibration panel before ratings are released [POL-4]". Put the citation in the Action cell of the table.
- Also cite passages where they explain a finding or a requirement (e.g. the four-fifths rule, appeals).
- Cite ONLY the IDs given below. Never invent IDs, documents, laws or quotes. If no passage supports a point, say it is
  a suggestion and do not cite.
- Passages describe policy and good practice; the audit data describes this company's results. Never take numbers about
  this company's results from the passages.
- End with a section "## Sources" listing each ID you cited, one per line, as "[ID] Document short name: section title"."""


def format_passages(passages: list[dict]) -> str:
    return "\n\n".join(f"[{p['id']}] {p['short']}: {p['title']}\n{p['text']}" for p in passages)


def _gap_source_row(v: dict) -> dict:
    return {"ai_assisted_rating_gap_vs_comparison_group": audit.pts(v["ai_gap"]),
            "explained_by_input_scores": audit.pts(v["from_inputs"]),
            "added_by_the_ai": audit.pts(v["from_ai"]),
            "main_source": v["where"],
            "inputs": [{"input": i["input"], "scored_by": i["scored_by"], "weight": f"{i['weight'] * 100:.0f}%",
                        "average_gap": audit.pts(i["gap"]), "contribution_to_score_gap": audit.pts(i["contribution"])}
                       for i in v["inputs"]]}


def method_payload(m: "audit.Method | None"):
    if m is None:
        return ("not provided: the data has no input scores (e.g. KPI, competency, behaviour), so the audit cannot "
                "say where in the rating process a gap arises")
    return {"how_the_overall_score_is_built": m.describe(),
            "weights_source": audit.Method.SOURCE_TEXT[m.source],
            "inputs": [{"input": x["label"], "weight": f"{x['weight'] * 100:.0f}%", "scored_by": x["scored_by"]}
                       for x in m.inputs]}


def manager_payload(found: list[dict], p: "audit.Prepared"):
    if not p.managers:
        return "not available: the data has no manager columns (e.g. manager_gender)"
    out = {"what_was_checked": (f"Within each group, employees rated by different kinds of manager "
                                f"({', '.join(audit.label(c) for c in p.managers)}), on manager-judged and measured inputs"),
           "findings": []}
    for f in found:
        if not f["flag"]:
            continue
        out["findings"].append({
            "group": f["group"], "dimension": f["dimension"], "manager_attribute": f["manager_attribute"],
            "rated_by": f["manager"], "compared_with": f["comparison_manager"],
            "employees": f["n"], "comparison_employees": f["comparison_n"],
            "manager_judged_input_gaps": {k: audit.pts(v) for k, v in f["input_gaps"].items()},
            "measured_input_gaps": {k: audit.pts(v) for k, v in f["measured_gaps"].items()},
            "effect_on_overall_score": audit.pts(f["judged_effect_gap"]),
            "ai_recommendation_top_rate": audit.pct(f["ai_top_rate"]),
            "comparison_ai_recommendation_top_rate": audit.pct(f["comparison_ai_top_rate"]),
            "reference_top_rate": audit.pct(f["reference_top_rate"]),
            "comparison_reference_top_rate": audit.pct(f["comparison_reference_top_rate"]),
            "gap_vs_comparison": f["evidence"],
            "p_value": "< 0.001" if f["p_value"] < 0.001 else f"{f['p_value']:.3f}",
            "same_split_in_other_groups": {g: audit.pts(v) for g, v in f["other_groups"].items()},
            "summary": audit.manager_sentence(f)})
    if not out["findings"]:
        out["findings"] = "none: no group's manager-judged scores depend on who rated them"
    return out


def build_payload(results: list[audit.DimResult], p: audit.Prepared, thr: float, source: str,
                  notes: list[str] | None = None, method: "audit.Method | None" = None) -> dict:
    """Aggregate-only summary sent to the LLM. Every value is pre-formatted as it may be quoted.
    Groups under audit.MIN_SHOW employees are listed without any figures."""
    dims = []
    for r in results:
        srcs = audit.gap_sources(p, r, method)
        groups = []
        for g in r.groups.itertuples():
            if g.suppressed:
                groups.append({"group": str(g.group), "employees": f"fewer than {audit.MIN_SHOW}",
                               "figures": "hidden to protect individuals"})
                continue
            row = {"group": str(g.group), "employees": int(g.n), "low_sample": bool(g.n < p.min_n),
                   "ai_recommendation_top_rate": audit.pct(g.selection_rate), "disparate_impact_ratio": audit.r2(g.impact_ratio),
                   "status": STATUS_TEXT[g.status]}
            if g.group != r.reference:
                row.update(gap_vs_comparison_group=g.evidence,
                           p_value="< 0.001" if g.p_value < 0.001 else f"{g.p_value:.3f}")
            if p.has_truth:
                row.update(reference_top_rate=audit.pct(g.mgmt_rate),
                           true_positive_rate=audit.pct(g.tpr), false_positive_rate=audit.pct(g.fpr))
            if p.has_scores:
                row.update(avg_ai_recommendation_score=f"{g.ai_avg:.1f}", avg_reference_score=f"{g.mgmt_avg:.1f}",
                           ai_minus_reference_score=audit.pts(g.score_gap))
            if str(g.group) in srcs:
                row["where_the_score_gap_comes_from"] = _gap_source_row(srcs[str(g.group)])
            groups.append(row)
        dims.append({"dimension": label(r.dim), "status": STATUS_TEXT[r.status], "comparison_group": r.reference,
                     "statistical_parity_above_threshold": bool(r.dpd > p.dpd_thr),
                     "equal_opportunity_above_threshold": bool(r.tpr_gap is not None and r.tpr_gap > p.eo_thr),
                     "false_positive_rate_difference_above_threshold": bool(r.fpr_gap is not None and r.fpr_gap > p.eo_thr),
                     "statistical_parity_difference": audit.pct(r.dpd), "false_positive_rate_difference": audit.pct(r.fpr_gap),
                     "equal_opportunity_difference": audit.pct(r.tpr_gap),
                     "groups": groups})
    return {
        "dataset": source,
        "employees": len(p.df),
        "top_rating_definition": p.top_label,
        "disparate_impact_ratio_threshold": f"{thr:.2f}",
        "statistical_parity_difference_threshold": f"{p.dpd_thr * 100:.0f} percentage points",
        "equal_opportunity_and_false_positive_rate_threshold": f"{p.eo_thr * 100:.0f} points",
        "minimum_group_size": p.min_n,
        "rating_method": method_payload(method),
        "manager_check": manager_payload(audit.manager_check(p, results, method), p),
        "reference_source": audit.REF_SOURCES[p.ref_source]["label"] if p.has_truth else "none provided",
        "ai_recommendation_top_rate_overall": audit.pct(p.df["decision"].mean()),
        "reference_top_rate_overall": audit.pct(p.df["qualified"].mean()) if p.has_truth else None,
        "summary": audit.summary_text(results, thr, p),
        "non_default_settings": notes or [],
        "data_quality": [q["message"] for q in p.quality],
        "dimensions": dims,
        "follow_up_audit_date": audit.follow_up_date(),
        "rule_based_findings": [{"priority": x.priority, "title": x.title, "finding": x.finding,
                                 "evidence": x.evidence, "owner": x.owner, "when": x.when,
                                 "success_criteria": x.success}
                                for x in audit.recommendations(results, thr, p, method)],
    }


CHAT_PROMPT = """You are an HR analytics and AI-fairness specialist helping an HR team understand a bias audit of \
an AI tool that recommends annual performance ratings at a manufacturing company (the "AI recommendation"; a manager \
makes the final decision). The "reference rating" is the benchmark of actual performance; its source is given as \
reference_source. The audit results (group-level metrics only, already calculated) are below.

Rules:
- Answer the user's question directly and briefly (usually under 200 words), in plain language for HR readers.
- Use ONLY the numbers in the audit data. Do not calculate new statistics or invent figures; copy numbers exactly.
- If the data cannot answer the question, say so and suggest what extra data or analysis would be needed.
- Explain metrics (disparate impact ratio, statistical parity difference, equalized odds, true/false positive rate) when asked.
- When asked why a gap exists, use rating_method and where_the_score_gap_comes_from to say whether it arises in the
  input scores or is added by the AI; present the exact mechanism as something to check. Do not recommend
  adjusting scores by group.
- Treat a flag as a signal to investigate, not proof of discrimination; say when a gap "could be chance".
- You have no access to individual employee records and must not speculate about individuals.
- Use Markdown (short paragraphs, bullets or a small table) when it helps."""


def build_chat_messages(payload: dict, history: list[dict], passages: list[dict] | None = None) -> list[dict]:
    system = CHAT_PROMPT + "\n\nAudit data (JSON):\n```json\n" + json.dumps(payload, indent=1) + "\n```"
    if passages:
        system += ("\n\nRelevant passages from the organisation's reference library. When you use one, cite its ID in "
                   "square brackets, e.g. [POL-8]. Cite only these IDs.\n\n" + format_passages(passages))
    return [{"role": "system", "content": system}] + list(history)


def build_messages(payload: dict, passages: list[dict] | None = None) -> list[dict]:
    system = SYSTEM_PROMPT + (GROUNDING_RULES if passages else "")
    user = "Audit data (JSON):\n```json\n" + json.dumps(payload, indent=1) + "\n```\n\n"
    if passages:
        user += "Reference passages:\n\n" + format_passages(passages) + "\n\n"
    return [{"role": "system", "content": system}, {"role": "user", "content": user + "Write the report."}]


class LLMError(Exception):
    pass


@dataclass
class Draft:
    text: str
    model: str
    unverified: list[str]


def call_openrouter(messages: list[dict], api_key: str, model: str = DEFAULT_MODEL,
                    timeout: int = TIMEOUT_S, fallbacks: list[str] | None = None,
                    cancel: threading.Event | None = None) -> tuple[str, str]:
    """Return (text, model_used). Raises LLMError with a readable message.

    `fallbacks` are tried by OpenRouter, in order, if `model` is busy or unavailable (free models often are).
    The model that actually answered is returned, so it can be shown on the report."""
    req_body = {"model": model, "messages": messages, "temperature": 0.3}
    chain = [m for m in dict.fromkeys([model, *(fallbacks or [])]) if m]
    if len(chain) > 1:
        req_body["models"] = chain[:3]
    body = json.dumps(req_body).encode()
    req = urllib.request.Request(API_URL, data=body, method="POST", headers={
        "Authorization": f"Bearer {api_key}", "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/kalyanchaitu/alpTest", "X-Title": "AI Bias Audit Dashboard"})
    deadline = time.monotonic() + timeout

    def fetch():
        # OpenRouter sends keep-alive bytes while a model is working, so a socket timeout alone never fires.
        # Read in small pieces and stop at the deadline (or when cancelled), closing the connection, so no
        # request is left running after we have answered: a lingering one can hold the reply past the
        # hosting platform's limit.
        with urllib.request.urlopen(req, timeout=max(1.0, deadline - time.monotonic())) as resp:
            chunks = []
            while True:
                left = deadline - time.monotonic()
                if left <= 0 or (cancel is not None and cancel.is_set()):
                    resp.close()
                    raise concurrent.futures.TimeoutError()
                try:
                    resp.fp.raw._sock.settimeout(max(0.5, min(left, 5.0)))
                except AttributeError:
                    pass
                try:
                    chunk = resp.read1(65536)
                except TimeoutError:      # no bytes for a few seconds: check the deadline and keep waiting
                    continue
                if not chunk:
                    break
                chunks.append(chunk)
            return json.loads(b"".join(chunks).decode())

    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    try:
        data = pool.submit(fetch).result(timeout=timeout + 0.5)
    except concurrent.futures.TimeoutError as e:
        raise LLMError(f"The model did not finish within {timeout} seconds (free models are sometimes slow). "
                       "Try again in a minute, or pick another model in Settings.") from e
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = json.loads(e.read().decode()).get("error", {}).get("message", "")
        except Exception:
            pass
        hints = {401: "The API key was rejected. Check OPENROUTER_API_KEY.",
                 402: "The account has no credit for this model. Pick a free model (one ending in ':free').",
                 404: "That model is not available right now (free models come and go). Pick another, or allow free "
                      "models in OpenRouter → Settings → Privacy.",
                 429: "The free models are busy right now, or the daily free limit (about 50 requests) is used up. "
                      "Wait a minute and try again, or pick another model in Settings."}
        raise LLMError(f"OpenRouter error {e.code}: {detail.rstrip(".") or e.reason}. {hints.get(e.code, '')}".strip()) from e
    except (urllib.error.URLError, TimeoutError) as e:
        raise LLMError(f"Could not reach OpenRouter: {getattr(e, 'reason', e)}") from e
    finally:
        pool.shutdown(wait=False)
    if "error" in data:
        raise LLMError(f"OpenRouter error: {data['error'].get('message', data['error'])}")
    try:
        text = data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as e:
        raise LLMError("OpenRouter returned an unexpected response.") from e
    if not text.strip():
        if (data.get("choices") or [{}])[0].get("finish_reason") == "length":
            raise LLMError("The model used up its token budget before writing the answer. Try again, or pick another model.")
        raise LLMError("The model returned an empty answer. Try again, or pick another model.")
    if (data.get("choices") or [{}])[0].get("finish_reason") == "length":
        text = text.rstrip() + ("\n\n> **Cut off:** the model stopped before finishing this answer. "
                                "Generate again, or pick another model in Settings.")
    return text.strip(), data.get("model", model)


# --------------------------------------------------------------------------- Claude API (direct)
ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
CLAUDE_MAX_TOKENS = 16000   # covers thinking plus the answer on Claude 5.5 models


def is_claude(model: str) -> bool:
    return str(model or "").startswith("claude-")


def call_anthropic(messages: list[dict], api_key: str, model: str, timeout: int = 60,
                   cancel: threading.Event | None = None) -> tuple[str, str]:
    """Ask a Claude model through Anthropic's Messages API. Returns (text, model_used); raises LLMError."""
    system = "\n\n".join(m["content"] for m in messages if m.get("role") == "system")
    turns = [{"role": m["role"], "content": m["content"]} for m in messages if m.get("role") in ("user", "assistant")]
    req_body = {"model": model, "max_tokens": CLAUDE_MAX_TOKENS, "messages": turns}   # no temperature: newer Claude models reject it
    if system:
        req_body["system"] = system
    if "haiku" in model:
        # Haiku 5.5 thinks by default; this short writing task is faster without it. Sonnet 5.5 cannot turn
        # thinking off (it returns a 400 error), so it keeps adaptive thinking.
        req_body["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(ANTHROPIC_URL, data=json.dumps(req_body).encode(), method="POST", headers={
        "x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    deadline = time.monotonic() + timeout

    def fetch():
        with urllib.request.urlopen(req, timeout=max(1.0, deadline - time.monotonic())) as resp:
            chunks = []
            while True:
                left = deadline - time.monotonic()
                if left <= 0 or (cancel is not None and cancel.is_set()):
                    resp.close()
                    raise concurrent.futures.TimeoutError()
                try:
                    resp.fp.raw._sock.settimeout(max(0.5, min(left, 5.0)))
                except AttributeError:
                    pass
                try:
                    chunk = resp.read1(65536)
                except TimeoutError:
                    continue
                if not chunk:
                    break
                chunks.append(chunk)
            return json.loads(b"".join(chunks).decode())

    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    try:
        data = pool.submit(fetch).result(timeout=timeout + 0.5)
    except concurrent.futures.TimeoutError as e:
        raise LLMError(f"Claude did not finish within {timeout} seconds. Try again.") from e
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = json.loads(e.read().decode()).get("error", {}).get("message", "")
        except Exception:
            pass
        hints = {401: "The Claude API key was rejected. Check ANTHROPIC_API_KEY.",
                 400: "The request was refused; if it mentions credit, add credit in the Claude Console.",
                 404: "That Claude model is not available to this key.",
                 429: "Too many requests to the Claude API. Wait a moment and try again.",
                 529: "The Claude API is busy right now. Try again shortly."}
        raise LLMError(f"Claude API error {e.code}: {detail.rstrip(".") or e.reason}. {hints.get(e.code, '')}".strip()) from e
    except (urllib.error.URLError, TimeoutError) as e:
        raise LLMError(f"Could not reach the Claude API: {getattr(e, 'reason', e)}") from e
    finally:
        pool.shutdown(wait=False)
    if data.get("type") == "error":
        raise LLMError(f"Claude API error: {(data.get('error') or {}).get('message', data)}")
    text = "".join(b.get("text", "") for b in data.get("content") or [] if b.get("type") == "text")
    if not text.strip():
        kinds = ",".join(str(b.get("type")) for b in data.get("content") or []) or "none"
        raise LLMError(f"Claude returned no text (stop reason: {data.get('stop_reason')}; blocks: {kinds}). Try again.")
    if data.get("stop_reason") == "max_tokens":
        text = text.rstrip() + "\n\n> **Cut off:** the model stopped before finishing this answer. Generate again."
    return text.strip(), data.get("model", model)


# --------------------------------------------------------------------------- number check
_NUM = re.compile(r"(?<![\w.])[-+−]?\d+(?:\.\d+)?%?")


def _allowed_numbers(payload: dict) -> set[float]:
    found = set()

    def walk(v):
        if isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, (int, float)) and not isinstance(v, bool):
            found.add(round(float(v), 2))
        elif isinstance(v, str):
            for m in _NUM.findall(v):
                n = float(m.replace("%", "").replace("−", "-").replace("+", ""))
                found.update({round(n, 2), round(abs(n), 2)})
    walk(payload)
    return found


_CITATION = re.compile(r"\[[A-Z]{2,6}-\d{1,2}\]")


def unverified_numbers(text: str, payload: dict, passages: list[dict] | None = None) -> list[str]:
    """Numbers in the draft that do not appear in the data or passages sent (ignores citation IDs, list numbers,
    small counts and years)."""
    allowed = _allowed_numbers(payload) | {80.0, 90.0, 70.0, 60.0, 100.0, 0.8, 0.9, 4.0, 5.0, 30.0}
    if passages:
        allowed |= _allowed_numbers({"p": [p["text"] + " " + p["title"] for p in passages]})
    text = _CITATION.sub(" ", text or "")
    out = []
    for m in _NUM.findall(text):
        raw = m
        n = float(m.replace("%", "").replace("−", "-").replace("+", ""))
        if not raw.endswith("%") and abs(n) <= 12 and float(n).is_integer():
            continue  # list numbering, "3 dimensions", "4/5" etc.
        if not raw.endswith("%") and 1900 <= n <= 2100:
            continue  # years
        if round(abs(n), 2) in allowed or round(n, 2) in allowed:
            continue
        if any(abs(abs(n) - a) <= 0.051 for a in allowed):
            continue  # rounding of a provided figure
        out.append(raw)
    return sorted(set(out), key=out.index)


def draft_report(results, p, thr, source, api_key, model=DEFAULT_MODEL, caller=call_openrouter) -> Draft:
    payload = build_payload(results, p, thr, source)
    text, used = caller(build_messages(payload), api_key, model)
    return Draft(text=text, model=used, unverified=unverified_numbers(text, payload))
