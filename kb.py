"""Reference library and retrieval for grounded remediation reports (RAG).

The library is a handful of Markdown documents in kb/ (HR policy, rating framework, metrics guide, remediation
playbook, regulatory context). Each document is split into its numbered sections, e.g. "## [POL-4] Calibration".
Sections are ranked with BM25 keyword search: small, explainable, free and fast, which suits a library of a
few dozen passages. No embeddings, vector database or external service is needed.

Only the library is searched. Employee data is never indexed or retrieved; the audit figures are always sent
to the model in full, because they are small and must not be missed.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

KB_DIR = Path(__file__).resolve().parent / "kb"
CITE = re.compile(r"\[([A-Z]{2,6}-\d{1,2})\]")
_SECTION = re.compile(r"^##\s+\[([A-Z]{2,6}-\d{1,2})\]\s+(.+)$", re.M)
_WORD = re.compile(r"[a-z0-9]+")
STOP = set("""a an and are as at be by can do does for from has have how if in into is it its may more most must no
not of on or our should so than that the their them then there these this those to up was we were what when where
which who whom why will with within without you your each any all also other only such""".split())


@dataclass(frozen=True)
class Passage:
    id: str
    title: str
    doc: str        # file stem, e.g. "hr_policy"
    doc_title: str  # e.g. "HR Policy — AI-assisted performance ratings (sample)"
    short: str      # e.g. "HR Policy"
    text: str

    def as_dict(self, score: float | None = None) -> dict:
        d = {"id": self.id, "title": self.title, "doc": self.doc, "doc_title": self.doc_title,
             "short": self.short, "text": self.text}
        if score is not None:
            d["score"] = round(score, 3)
        return d


def _stem(w: str) -> str:
    for suf in ("ations", "ation", "ings", "ing", "ers", "ies", "ed", "es", "s"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            return w[: -len(suf)] + ("y" if suf == "ies" else "")
    return w


def tokens(text: str) -> list[str]:
    return [_stem(w) for w in _WORD.findall(text.lower()) if w not in STOP and len(w) > 1]


def _front_matter(raw: str) -> tuple[dict, str]:
    meta = {}
    if raw.startswith("---"):
        end = raw.index("---", 3)
        for line in raw[3:end].strip().splitlines():
            k, _, v = line.partition(":")
            meta[k.strip()] = v.strip()
        raw = raw[end + 3:]
    return meta, raw


@lru_cache(maxsize=1)
def library() -> tuple[Passage, ...]:
    out = []
    for path in sorted(KB_DIR.glob("*.md")):
        meta, body = _front_matter(path.read_text(encoding="utf-8"))
        heads = list(_SECTION.finditer(body))
        for i, h in enumerate(heads):
            end = heads[i + 1].start() if i + 1 < len(heads) else len(body)
            text = " ".join(body[h.end():end].split())
            out.append(Passage(h.group(1), h.group(2).strip(), path.stem, meta.get("title", path.stem),
                               meta.get("short", path.stem), text))
    ids = [p.id for p in out]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate section IDs in kb/")
    return tuple(out)


def documents() -> list[dict]:
    """The library's documents, for display."""
    docs: dict[str, dict] = {}
    for p in library():
        d = docs.setdefault(p.doc, {"doc": p.doc, "title": p.doc_title, "short": p.short, "sections": []})
        d["sections"].append({"id": p.id, "title": p.title})
    for path in sorted(KB_DIR.glob("*.md")):
        meta, _ = _front_matter(path.read_text(encoding="utf-8"))
        if path.stem in docs:
            docs[path.stem]["note"] = meta.get("note", "")
    return list(docs.values())


class BM25:
    def __init__(self, passages, k1: float = 1.4, b: float = 0.75):
        self.passages = list(passages)
        # Titles count twice: they say what a section is about.
        self.docs = [tokens(p.title + " " + p.title + " " + p.text) for p in self.passages]
        self.k1, self.b = k1, b
        self.avg = sum(map(len, self.docs)) / max(1, len(self.docs))
        n = len(self.docs)
        df: dict[str, int] = {}
        for d in self.docs:
            for t in set(d):
                df[t] = df.get(t, 0) + 1
        self.idf = {t: math.log(1 + (n - c + 0.5) / (c + 0.5)) for t, c in df.items()}

    def scores(self, query: str) -> list[float]:
        q = tokens(query)
        out = []
        for d in self.docs:
            tf: dict[str, int] = {}
            for t in d:
                tf[t] = tf.get(t, 0) + 1
            s = 0.0
            for t in q:
                if t in tf:
                    f = tf[t]
                    s += self.idf.get(t, 0) * f * (self.k1 + 1) / (f + self.k1 * (1 - self.b + self.b * len(d) / self.avg))
            out.append(s)
        return out

    def search(self, query: str, k: int = 3) -> list[tuple[Passage, float]]:
        ranked = sorted(zip(self.passages, self.scores(query)), key=lambda x: -x[1])
        return [(p, s) for p, s in ranked[:k] if s > 0]


@lru_cache(maxsize=1)
def index() -> BM25:
    return BM25(library())


# Words that point retrieval at the right proxies for each kind of group.
PROXY_HINTS = {
    "age": "age tenure years since promotion proxy inputs",
    "gender": "gender part-time flexible working leave history proxy inputs",
    "region": "region location home region proxy inputs",
}


def queries_for(payload: dict) -> list[tuple[str, str]]:
    """(why, query) pairs built from the audit findings. Each finding asks the library a different question."""
    qs = [("Fix ratings before release", "calibration panel before ratings are final flagged group evidence"),
          ("Policy when adverse impact is found", "audit finds adverse impact threshold inform HR leadership vendor"),
          ("Do not adjust scores by group", "do not adjust scores by demographic group fix inputs criteria process"),
          ("Monitoring", "monitor audit every rating cycle report HR leadership keep records")]
    if isinstance(payload.get("rating_method"), dict):
        qs.append(("How the rating is built", "how the overall score is built KPI competencies behaviours weights"))
    for dim in payload.get("dimensions", []):
        groups = dim.get("groups", [])
        flagged = [g for g in groups if g.get("status") in ("Potential adverse impact", "Adverse impact", "Monitor")
                   and not g.get("low_sample")]
        if not flagged:
            continue
        name = str(dim.get("dimension", "")).lower()
        hint = next((v for k, v in PROXY_HINTS.items() if k in name), f"{name} proxy inputs")
        qs.append((f"Possible proxies for {name}", f"audit AI inputs {hint} remove reduce weight"))
        if any(_num(g.get("ai_minus_reference_score", g.get("ai_minus_manager_score"))) <= -1 for g in flagged):
            qs.append(("AI recommends lower than the reference rating",
                       "reference rating groups same AI recommendation lower gap comes from AI inputs model"))
        mains = [str((g.get("where_the_score_gap_comes_from") or {}).get("main_source", "")) for g in flagged]
        if any(m.startswith("Mostly added by the AI") or m.startswith("Both") for m in mains):
            qs.append(("Gap is added by the AI",
                       "vendor explain model features stand-ins retest AI recommendation lower same inputs"))
        if any(m.startswith("Mostly in the inputs") or m.startswith("Both") for m in mains):
            qs.append(("Gap arises in a judgement-based input",
                       "judgement competencies behaviours evidence criteria calibration where bias enters"))
        tprs = [_num(g.get("true_positive_rate")) for g in groups if g.get("true_positive_rate")]
        if len(tprs) > 1 and max(tprs) - min(tprs) > 10:
            qs.append(("AI misses strong performers", "true positive rate misses strong performers lower AI recommendations reviewed in calibration reference rating flagged group"))
    mc = payload.get("manager_check")
    if isinstance(mc, dict) and isinstance(mc.get("findings"), list) and mc["findings"]:
        qs.append(("Possible rater effect", "manager judgement behaviours competencies criteria evidence calibration where bias enters"))
        qs.append(("Clearer criteria for judged inputs", "tighten criteria observable behaviours specific evidence"))
    if any(g.get("low_sample") for d in payload.get("dimensions", []) for g in d.get("groups", [])):
        qs.append(("Small groups", "small groups uncertainty fewer than 30 people pool cycles"))
    qs.append(("Vendor accountability", "share findings vendor model team explanation remediation plan retest"))
    qs.append(("Employee rights", "employees told AI contributed review appeal rating"))
    # de-duplicate queries while keeping order
    seen, out = set(), []
    for why, q in qs:
        if q not in seen:
            seen.add(q)
            out.append((why, q))
    return out


def retrieve(payload: dict, max_passages: int = 14, per_query: int = 2) -> list[dict]:
    """Passages for the remediation report. Every question first contributes its best passage (so each finding is
    covered), then remaining slots go to the next-best passages by score."""
    idx = index()
    hits: dict[str, dict] = {}
    firsts, seconds = [], []
    for why, q in queries_for(payload):
        for rank, (p, s) in enumerate(idx.search(q, per_query)):
            cur = hits.get(p.id)
            if cur is None:
                cur = hits[p.id] = {**p.as_dict(s), "why": []}
            cur["score"] = round(max(cur["score"], s), 3)
            if why not in cur["why"]:
                cur["why"].append(why)
            (firsts if rank == 0 else seconds).append(p.id)
    order = list(dict.fromkeys(firsts))
    order += [i for i in sorted(dict.fromkeys(seconds), key=lambda i: -hits[i]["score"]) if i not in order]
    return [hits[i] for i in order[:max_passages]]


def retrieve_for_question(question: str, k: int = 4) -> list[dict]:
    """Passages for a chat question, if the question touches policy, process or metrics."""
    found = index().search(question, k)
    if not found or found[0][1] < 3.0:
        return []
    top = found[0][1]
    return [p.as_dict(s) for p, s in found if s >= 0.5 * top]


_DASHES = "\u2010\u2011\u2012\u2013\u2014\u2212"
_LOOSE_CITE = re.compile(r"([\[(])\s*([A-Z]{2,6})\s*[-%s]\s*(\d{1,2})\s*([\])])" % _DASHES)


def normalize_citations(text: str) -> str:
    """Models sometimes write citations as (FAIR‑3) or [POL–4] with typographic dashes. Rewrite every such
    reference as [FAIR-3] so the checker and the page's citation chips recognise it."""
    def fix(m):
        if (m.group(1) == "[") != (m.group(4) == "]"):
            return m.group(0)
        return f"[{m.group(2)}-{m.group(3)}]"
    return _LOOSE_CITE.sub(fix, text or "")


def citations(text: str) -> list[str]:
    return list(dict.fromkeys(CITE.findall(text or "")))


def check_citations(text: str, passages: list[dict]) -> dict:
    given = {p["id"] for p in passages}
    used = citations(text)
    return {"used": [c for c in used if c in given], "unknown": [c for c in used if c not in given]}


def _num(v) -> float:
    try:
        return float(str(v).replace("%", "").replace("pts", "").replace("−", "-").replace("+", "").strip())
    except (TypeError, ValueError):
        return 0.0
