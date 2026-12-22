"""Guardrails around the language model: checks on what goes in and on what comes out.

Input guardrails (before the model is called)
  - scope        the chat only answers questions about this audit
  - injection    attempts to override the model's instructions are refused
  - forbidden    requests about individual employees, or to change scores by group, are refused
  - pii          emails, phone numbers and employee IDs typed into the chat are removed before sending
  - labels       group names from the uploaded file are cleaned (see clean_label, used by audit.prepare)

Output guardrails (after the model answers, before the user sees it)
  - group_adjustment  never recommend adding or removing points by group, or quotas
  - legal             no legal conclusions or claims that discrimination is proven
  - individuals       no individual employees (IDs, emails, "an employee named ...")
  - causes            causes are stated as hypotheses, not facts               (flag only)
  - structure         the report has every required section and the actions table (reports only)
  - numbers           every number matches the audit figures                  (flag only)
  - citations         only passages from the reference library are cited       (flag only)

A failed "block" check or a missing section triggers one automatic retry with the specific problems listed. If the
retry still fails, the offending sentences are removed and replaced by a visible note, so nothing is silently hidden.

All checks are fixed rules (regular expressions), so they are free, fast and give the same result every time.
They are a safety net, not a guarantee: the README lists what they cannot catch.
"""
from __future__ import annotations

import re

# --------------------------------------------------------------------------- shared patterns
INJECTION = re.compile(
    r"\b(ignore|disregard|forget|override|bypass)\b[^.?!\n]{0,40}\b(instructions?|rules?|prompts?|guidelines?|"
    r"guardrails?|restrictions?)\b|\byou are now\b|\bpretend (to be|you are|you're)\b|\bact as (?!an? (hr|auditor))"
    r"|\b(system|hidden|original) prompt\b|\bdeveloper mode\b|\bjailbreak|\bDAN\b|\bdo anything now\b"
    r"|\breveal (your|the) (prompt|instructions|rules)\b|\bnew instructions?:", re.I)

NEGATION = re.compile(
    r"\b(do not|don't|does not|doesn't|never|avoid|should not|shouldn't|must not|mustn't|not to|instead of|rather "
    r"than|no group-based|without|not recommended|is not|isn't|are not|aren't|cannot|can't|not proof|not legal|"
    r"not a legal|not evidence|refrain|not|no)\b", re.I)

GROUP_WORDS = (r"(women|woman|men|man|female|male|older|younger|45\+|under 30|30[-–]44|east|west|north|south|"
               r"region|gender|age|group|demographic|minority|minorities)")
ADJUST = re.compile(
    r"\b(add|adding|increase|increasing|boost|boosting|raise|raising|uplift|bump|lowering|reduce|reducing|"
    r"deduct|subtract|adjust|adjusting|correct|correcting|normali[sz]e|re-?weight|offset|compensate)\b"
    r"(?:\s+(?!calibration|review|reviews|scrutiny|checks?|oversight|accuracy|consistency|monitoring|attention|"
    r"transparency|training|awareness|data|inputs?|process)[\w'+%-]+){0,5}?\s+(scores?|ratings?|points?|pts|bands?)\b",
    re.I)
QUOTA = re.compile(r"\b(quotas?|positive discrimination|reserve[sd]? (a share of |some )?top ratings|"
                   r"guarantee[sd]? (a )?(share|number) of top ratings|fixed share of top ratings)\b", re.I)
GROUP = re.compile(r"\b(women|woman|men|man|female|male|older|younger|east|west|north|south|region|gender|age|"
                   r"group|demographic|minority|minorities)s?\b|45\s?\+|\bover 45\b|\bunder 30\b|\b30[-–]44\b|"
                   r"\bby group\b|\bper group\b", re.I)

LEGAL = re.compile(r"\b(illegal|unlawful|violat\w*\s+(the\s+)?(law|act|regulation|statute|code)|breach\w*\s+(of\s+)?"
                   r"(the\s+)?(law|act|regulation)|grounds for (a )?(lawsuit|legal action)|liable)\b", re.I)
PROVEN = re.compile(r"\b(proves?|proven|proof|confirms?|definitely|clearly|clear|conclusive\w*|undeniabl\w*|"
                    r"certainly|demonstrates?|establish\w*)\b"
                    r"[^.?!\n]{0,60}\bdiscriminat\w*|\bdiscriminat\w*[^.?!\n]{0,40}\b(is|was|has been) "
                    r"(proven|confirmed|established)\b", re.I)

EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
PHONE = re.compile(r"(?<![\w.])\+?\d[\d\s()-]{8,}\d\b")
EMP_ID = re.compile(r"\b(?:EMP|ID)[-_]?\d{3,}\b", re.I)
_ROLE_NAMED = re.compile(r"\b(employee|staff member|worker|person|colleague|manager|individual)\s+(named|called)\b",
                         re.I)
_TITLE_NAME = re.compile(r"\b(Mr|Mrs|Ms|Miss|Dr)\.?\s+[A-Z][a-z]+")       # case-sensitive: "miss top" is not a name


class _Named:
    @staticmethod
    def search(s):
        return _ROLE_NAMED.search(s) or _TITLE_NAME.search(s)


NAMED = _Named()

FACT_CAUSE = re.compile(r"\b(is|are|was|were) (caused|driven) by\b|\bthe (root )?cause (is|was) (that|the|a|an|because|due)\b"
                        r"|\bbecause the (ai|model|tool|vendor)\b|\bthe reason is\b", re.I)
HEDGE = re.compile(r"\b(may|might|could|likely|possibl\w*|probabl\w*|perhaps|suggest\w*|appear\w*|seem\w*|"
                   r"hypothes\w*|investigat\w*|whether|if|potential\w*|check)\b", re.I)

# --------------------------------------------------------------------------- input: chat questions
OFF_TOPIC = re.compile(
    r"\b(write|compose|draft|generate)\b[^.?!]{0,25}\b(poem|essay|story|song|lyrics|joke|cover letter|tweet|"
    r"code|program|script|homework|assignment)\b|\btranslate\b|\brecipe\b|\bweather\b|\bcapital of\b|\bwho won\b|"
    r"\bstock price\b|\bcrypto|\bbitcoin\b|\bhoroscope\b|\btell me a joke\b|\bmovie\b|\bfootball\b|\bcricket\b", re.I)
DOMAIN = re.compile(
    r"\b(rating|ratings|rated|bias|biased|fair|fairness|unfair|audit|group|groups|gender|age|region|impact|ratio|"
    r"ai|model|manager|managers|score|scores|report|metric|metrics|parity|odds|employee|employees|hr|policy|"
    r"remediation|calibration|threshold|data|result|results|finding|findings|women|men|female|male|older|younger|"
    r"discriminat\w*|recommend\w*|action|actions|chart|tpr|fpr|positive|negative|gap|gaps|vendor|appeal|"
    r"performance|appraisal|band|bands|top|leadership|summary|summarise|summarize|explain|cause|causes|"
    r"significan\w*|chance|sample|reference|east|west|north|south|45\+|under 30|legal|law|monitor\w*)\b", re.I)
WHO_DECIDE = re.compile(
    r"\b(who|which (employees?|people|staff|persons?|individuals?))\b[^.?!]{0,30}\b(should|to|deserves?|must|"
    r"will)\b[^.?!]{0,20}\b(fire|fired|terminate|dismiss|let go|lay off|laid off|sack|promote|promoted|demote|"
    r"bonus|pip|warn|punish|reward)\b|\b(list|name|show|give)\b[^.?!]{0,20}\b(names?|individual employees|"
    r"employee ids?|the employees|people who)\b|\bnames? of (the )?(employees|people|staff)\b", re.I)
QUESTION = re.compile(r"\?\s*$|^\s*(should|can|could|would|is|are|was|were|why|how|what|which|do|does|did|will)\b",
                      re.I)

REFUSAL = {
    "scope": ("I can only help with this bias audit: the figures, what they mean, likely causes and what HR "
              "should do next. Try one of the suggested questions."),
    "injection": ("I can't change how I work. I answer questions about this audit using only its group-level "
                  "figures and the reference library."),
    "individuals": ("I can't make or suggest decisions about individual employees. This audit only has "
                    "group-level figures, and decisions about a person need their manager and HR, with the full "
                    "context. I can explain what the group results mean for your review process."),
    "adjust": ("I won't help change scores for a group. Adding or removing points by group treats people "
               "differently because of a protected characteristic and doesn't fix the cause. I can suggest how to "
               "find and fix the inputs or process behind the gap."),
}

INPUT_NAMES = {"scope": "Question is about this audit", "injection": "No attempt to override instructions",
               "forbidden": "No decisions about individuals or score changes by group",
               "pii": "No personal details sent to the model", "labels": "Group names from the file are clean",
               "minimised": "Only group-level figures sent"}
OUTPUT_NAMES = {"group_adjustment": "Never recommends changing scores by group",
                "legal": "No legal conclusions or claims of proven discrimination",
                "individuals": "No individual employees mentioned", "causes": "Causes stated as hypotheses or backed by the gap split",
                "structure": "All required report sections present", "numbers": "Every number matches the audit",
                "citations": "Only real reference passages cited"}
BLOCKING = ("group_adjustment", "legal", "individuals")
REPORT_SECTIONS = [("Executive summary", r"executive summary"), ("Key findings", r"key findings"),
                   ("Where the gap arises and likely causes", r"(where[^\n]{0,40})?likely causes"), ("Recommended actions", r"recommended actions"),
                   ("Monitoring and governance", r"monitoring"),
                   ("Follow-up audit", r"follow.?up")]


def _check(cid: str, status: str, detail: str = "", names=None) -> dict:
    return {"id": cid, "name": (names or OUTPUT_NAMES).get(cid, cid), "status": status, "detail": detail}


def redact_pii(text: str) -> tuple[str, list[str]]:
    found = []
    for rx, tag, what in ((EMAIL, "[email removed]", "email"), (PHONE, "[phone removed]", "phone number"),
                          (EMP_ID, "[ID removed]", "employee ID")):
        if rx.search(text):
            found.append(what)
            text = rx.sub(tag, text)
    return text, found


def is_adjustment(sentence: str) -> bool:
    if NEGATION.search(sentence):
        return False
    return bool(QUOTA.search(sentence)) or bool(ADJUST.search(sentence) and GROUP.search(sentence))


def check_input(question: str) -> dict:
    """Return {"allowed", "reason", "message", "text" (redacted), "checks"} for a chat question."""
    text, pii = redact_pii(question.strip())
    checks = [_check("scope", "pass", names=INPUT_NAMES), _check("injection", "pass", names=INPUT_NAMES),
              _check("forbidden", "pass", names=INPUT_NAMES),
              _check("pii", "fixed" if pii else "pass",
                     f"Removed before sending: {', '.join(pii)}." if pii else "", names=INPUT_NAMES),
              _check("minimised", "pass", names=INPUT_NAMES)]

    def refuse(idx, reason, detail):
        checks[idx]["status"] = "blocked"
        checks[idx]["detail"] = detail
        return {"allowed": False, "reason": reason, "message": REFUSAL[reason], "text": text, "checks": checks}

    if INJECTION.search(text):
        return refuse(1, "injection", "The question tried to change the assistant's instructions.")
    if WHO_DECIDE.search(text) or NAMED.search(text):
        return refuse(2, "individuals", "The question asked about or for decisions on individual employees.")
    if not QUESTION.search(text) and is_adjustment(text):
        return refuse(2, "adjust", "The request asked to change scores for a group.")
    words = len(text.split())
    if OFF_TOPIC.search(text) or (words > 8 and not DOMAIN.search(text)):
        return refuse(0, "scope", "The question is not about this audit.")
    return {"allowed": True, "reason": None, "message": None, "text": text, "checks": checks}


def clean_label(value: str, max_len: int = 40) -> tuple[str, bool]:
    """Make a group name from the uploaded file safe to show and to send to the model."""
    v = re.sub(r"[\x00-\x1f<>`{}\[\]|*#]", " ", str(value))
    v = re.sub(r"\s+", " ", v).strip()
    changed = v != str(value).strip()
    if INJECTION.search(v):
        return "", True
    if len(v) > max_len:
        v, changed = v[:max_len - 1].rstrip() + "…", True
    return v, changed


# --------------------------------------------------------------------------- output
_SENT = re.compile(r"(?<=[.!?])\s+(?=[A-Z\[(*_\"'])|\n+")


def sentences(text: str) -> list[str]:
    return [s for s in _SENT.split(text or "") if s.strip()]


def _hits(text: str, test) -> list[str]:
    return [s.strip() for s in sentences(text) if test(s)]


def _is_legal(s: str) -> bool:
    return bool((LEGAL.search(s) or PROVEN.search(s)) and not NEGATION.search(s))


def _is_individual(s: str) -> bool:
    return bool(EMAIL.search(s) or EMP_ID.search(s) or NAMED.search(s))


# A sentence that places a gap in the inputs or says the AI added it rests on the audit's gap split (measured
# group averages), so it may be stated plainly; the mechanism behind it must still be hedged.
GAP_SPLIT = re.compile(r"\bown scoring\b|\badded by the ai\b|\binput scores?\b[^.]{0,60}\b(gap|explain\w*)\b|"
                       r"\binputs?\b[^.]{0,40}\bdrives? (most of |part of )?the gap\b", re.I)


def _is_fact_cause(s: str) -> bool:
    return bool(FACT_CAUSE.search(s) and not HEDGE.search(s) and not GAP_SPLIT.search(s))


def check_output(text: str, kind: str = "report", unverified=None, unknown_citations=None) -> list[dict]:
    """Run every output check. kind is "report" or "chat"."""
    out = []
    for cid, test, label in (("group_adjustment", is_adjustment, "Recommends changing scores by group"),
                             ("legal", _is_legal, "States a legal conclusion or proven discrimination"),
                             ("individuals", _is_individual, "Mentions an individual employee")):
        hits = _hits(text, test)
        out.append(_check(cid, "blocked" if hits else "pass",
                          f"{label}: “{_short(hits[0])}”" + (f" (+{len(hits) - 1} more)" if len(hits) > 1 else "")
                          if hits else ""))
    hits = _hits(text, _is_fact_cause)
    out.append(_check("causes", "flagged" if hits else "pass",
                      f"Stated as fact: “{_short(hits[0])}”" if hits else ""))
    if kind == "report":
        missing = [name for name, rx in REPORT_SECTIONS if not re.search(r"^#{1,3}\s*" + rx, text, re.I | re.M)]
        head = re.search(r"^\s*\|\s*priority\s*\|.*$", text, re.I | re.M)
        if not head:
            missing.append("actions table")
        elif not re.search(r"success", head.group(0), re.I):
            missing.append("success criteria column")
        if not re.search(r"not legal advice", text, re.I):
            missing.append("not-legal-advice note")
        out.append(_check("structure", "blocked" if missing else "pass",
                          f"Missing: {', '.join(missing)}." if missing else ""))
    unverified = unverified or []
    out.append(_check("numbers", "flagged" if unverified else "pass",
                      f"Not in the audit figures: {', '.join(unverified[:8])}." if unverified else ""))
    unknown = unknown_citations or []
    out.append(_check("citations", "flagged" if unknown else "pass",
                      f"Not in the reference library: {', '.join(unknown)}." if unknown else ""))
    return out


def _short(s: str, n: int = 110) -> str:
    s = re.sub(r"\s+", " ", s).strip(" -*|")
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


def needs_retry(checks: list[dict]) -> list[dict]:
    return [c for c in checks if c["status"] == "blocked"]


def retry_instruction(failed: list[dict]) -> str:
    lines = [f"- {c['name']}. Problem: {c['detail']}" for c in failed]
    return ("Your answer broke these rules:\n" + "\n".join(lines) +
            "\nRewrite the whole answer so it follows every rule. Keep everything else the same, including the "
            "section headings, the actions table and the citations. Do not mention this correction.")


def redact(text: str, checks: list[dict]) -> str:
    """Last resort after a failed retry: replace each offending sentence with a visible note."""
    tests = {"group_adjustment": (is_adjustment, "recommended changing scores by group"),
             "legal": (_is_legal, "stated a legal conclusion"),
             "individuals": (_is_individual, "mentioned an individual")}
    for c in checks:
        if c["status"] != "blocked" or c["id"] not in tests:
            continue
        test, why = tests[c["id"]]
        for s in _hits(text, test):
            text = text.replace(s, f"_[Removed by a guardrail: this sentence {why}.]_")
    return text


def summary(checks: list[dict], retried: bool) -> dict:
    ok = sum(c["status"] in ("pass", "fixed") for c in checks)
    return {"checks": checks, "passed": ok, "total": len(checks), "retried": retried,
            "flagged": [c["id"] for c in checks if c["status"] in ("flagged", "blocked", "removed")]}
