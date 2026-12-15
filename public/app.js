/* Fairness Auditor — front end.
   All numbers come from the Python API (/api/audit). This file renders them and talks to /api/report and /api/chat. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
const r2 = (x) => (x == null ? "—" : x.toFixed(2));
const pts = (x) => (x == null ? "—" : (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(1) + " pts");
const label = (s) => String(s).replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const STATUS = { bad: "Potential adverse impact", warn: "Monitor", ok: "Within threshold", small: "Low sample" };
const BAND_VARS = { "Outstanding": "--b-out", "Exceeds Expectations": "--b-exc", "Meets Expectations": "--b-meets",
  "Needs Improvement": "--b-ni", "Unsatisfactory": "--b-uns" };
const BAND_SHORT = { "Outstanding": "Outstanding", "Exceeds Expectations": "Exceeds", "Meets Expectations": "Meets",
  "Needs Improvement": "Needs improvement", "Unsatisfactory": "Unsatisfactory" };
const TITLES = { overview: "Overview", groups: "Group details", distribution: "Where it happens",
  datacheck: "Data check", report: "Remediation report" };
const ANALYSIS = new Set(["overview", "groups", "distribution"]);   // views that use the dimension bar
const SPARK = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2.5l1.6 4.1 4.1 1.6-4.1 1.6L10 14l-1.6-4.2-4.1-1.6 4.1-1.6zM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>`;

const state = { loaded: false, loading: false, csv: null, name: null, dims: null, top: "Exceeds or Outstanding", thr: 0.8, parity: 0.1, eo: 0.1, minN: 30, dept: "All", ref: "independent",
  data: null, view: "overview", activeDim: 0, models: null, model: null, draft: null, chat: [], busy: false, checks: null };
let runTimer = null, runSeq = 0;

/* ------------------------------------------------------------------ API */
// No user API keys: the server's key is the only one used. Clear any key an older version stored.
try { sessionStorage.removeItem("orKey"); } catch {}
async function api(path, body) {
  const headers = { "Content-Type": "application/json" };
  let res;
  try {
    res = await fetch("/api/" + path, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    // The browser lost the connection (network change, sleep, or a long wait dropped by a proxy).
    throw new Error(path === "report" || path === "chat"
      ? "The connection dropped while the AI was writing. Try again; if you picked a free model, Claude Haiku 5.5 is much faster."
      : "Could not reach the server. Check your connection and try again.");
  }
  let data;
  try { data = await res.json(); } catch { throw new Error(`The server sent an unexpected response (${res.status}). Try again.`); }
  if (!res.ok || data.error) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}
function scheduleRun(delay = 200) { clearTimeout(runTimer); runTimer = setTimeout(run, delay); }
async function run() {
  const seq = ++runSeq, first = !state.loaded;
  if (first) { state.loading = true; skeleton(); }
  try {
    const data = await api("audit", { csv: state.csv, name: state.name, dims: state.dims, top: state.top, thr: state.thr, parity_thr: state.parity, eo_thr: state.eo, min_n: state.minN, dept: state.dept, ref_source: state.ref, checks: state.checks });
    if (seq !== runSeq) return false;
    state.data = data; state.dims = data.settings.dims; state.loaded = true;
    if (state.activeDim >= data.dims.length) state.activeDim = 0;
    showError("");
    renderAll();
    return true;
  } catch (e) {
    if (seq === runSeq) { showError(e.message); if (first) { state.loaded = false; route(); } }
    return false;
  } finally {
    if (seq === runSeq) state.loading = false;
  }
}
function showError(msg) { const el = $("#error"); el.hidden = !msg; el.textContent = msg; }
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.innerHTML = `<svg viewBox="0 0 20 20" width="15" height="15"><path d="m5 10.5 3 3 7-7"/></svg>${esc(msg)}`;
  $("#toasts").appendChild(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 250); }, 2200);
}
function skeleton() {
  ["empty", ...Object.keys(TITLES)].forEach((v) => { $(`#view-${v}`).hidden = v !== "overview"; });
  $("#ov-line").innerHTML = `<span class="sk" style="display:inline-block;width:55%;height:20px"></span>`;
  $("#dim-summary").innerHTML = Array(3).fill(`<div class="dcard"><div class="sk" style="width:40%;height:18px"></div><div class="sk" style="width:30%;height:36px;margin-top:18px"></div><div class="sk" style="height:60px;margin-top:18px"></div></div>`).join("");
  $("#top-title").textContent = "Loading…";
}

/* ------------------------------------------------------------------ routing */
function route() {
  const want = (location.hash || "#overview").slice(1);
  state.view = TITLES[want] ? want : "overview";
  const show = state.loaded ? state.view : "empty";
  ["empty", ...Object.keys(TITLES)].forEach((v) => { $(`#view-${v}`).hidden = v !== show; });
  $("#ctl-bar").hidden = !(state.loaded && ANALYSIS.has(show));
  $("#dim-tabs").hidden = show === "overview";   // the overview covers every dimension
  if (state.loaded && show === "groups") requestAnimationFrame(renderGroups);       // size charts to the visible page
  if (state.loaded && show === "distribution") requestAnimationFrame(renderDist);
  $$("#nav .nav-item").forEach((a) => { a.classList.toggle("active", state.loaded && a.dataset.view === show); a.classList.toggle("disabled", !state.loaded); a.setAttribute("aria-current", a.dataset.view === show ? "page" : "false"); });
  $("#open-settings").classList.toggle("disabled", !state.loaded);
  $("#top-actions").hidden = !state.loaded;
  $("#go-report").hidden = state.view === "report";
  $("#source-card").hidden = !state.loaded;
  $("#top-title").textContent = state.loaded ? TITLES[state.view] : "New audit";
  $("#top-crumb").textContent = state.loaded ? datasetName() : "";
  $("#top-crumb").hidden = !state.loaded;
  $("#nav-hint").hidden = state.loaded;
  $(".top").hidden = !state.loaded;
  document.title = state.loaded ? `${TITLES[state.view]} · Fairness Auditor` : "Fairness Auditor for AI performance ratings";
}
function go(view) { if (location.hash !== "#" + view) location.hash = view; else route(); window.scrollTo(0, 0); }
function datasetName() { return state.csv ? state.name : "Sample dataset"; }

/* ------------------------------------------------------------------ plain language */
function who(dim, g, cap = true) {
  const d = String(dim).toLowerCase(), v = String(g);
  let s;
  if (d === "gender") s = { male: "men", female: "women", "non-binary": "non-binary employees", other: "employees of other genders" }[v.toLowerCase()] || `${v} employees`;
  else if (d.startsWith("age")) s = /^under|^over|^below|^above/i.test(v) ? `employees ${v.toLowerCase()}` : `employees aged ${v.replace("-", "–")}`;
  else if (d === "region") s = `employees from the ${v} region`;
  else if (d === "department" || d === "function") s = `employees in ${v}`;
  else s = `${label(dim).toLowerCase()} group “${v}”`;
  return cap ? s[0].toUpperCase() + s.slice(1) : s;
}
function joinAnd(xs) { return xs.length <= 1 ? (xs[0] || "") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]; }
function issues() {
  const d = state.data, out = [];
  d.dims.forEach((r, di) => {
    const ref = r.groups.find((x) => x.group === r.reference);
    r.groups.filter((g) => g.n >= d.options.min_n && (g.status === "bad" || g.status === "warn")).forEach((g) => out.push({ r, di, g, ref, level: g.status }));
  });
  return out.sort((a, b) => a.g.impact_ratio - b.g.impact_ratio);
}
/* The benchmark is the "reference rating": an independent assessment, or a manager's rating made without seeing
   the AI recommendation. Labels follow the chosen source. */
function refCaveat() {
  return state.data && state.data.settings.ref_source === "manager"
    ? "Managers' ratings can carry their own bias and are a fair benchmark only if made before seeing the AI recommendation, so read these gaps as indicative."
    : "The reference rating must be made without seeing the AI recommendation; it is still human judgement, so read these gaps as indicative.";
}
function evidenceText(g) {
  if (g.p_value == null) return "";
  const p = g.p_value < 0.001 ? "p < 0.001" : `p = ${g.p_value.toFixed(g.p_value < 0.01 ? 3 : 2)}`;
  return g.significant ? `Likely real (${p})` : `Could be chance (${p})`;
}
const visible = (r) => r.groups.filter((g) => !g.suppressed);
function hiddenNote(r) {
  const h = r.groups.filter((g) => g.suppressed);
  return h.length ? `<p class="hint">${esc(joinAnd(h.map((g) => g.group)))}: fewer than ${state.data.options.min_show} people, so ${h.length > 1 ? "their" : "its"} figures are hidden to protect individuals.</p>` : "";
}
function renderNotices() {
  const d = state.data, items = [];
  (d.settings_notes || []).forEach((n) => items.push({ level: "warn", html: `<b>Setting changed.</b> ${esc(n)}` }));
  (d.quality || []).forEach((q) => items.push({ level: q.level, html: `<b>Data quality.</b> ${esc(q.message)}` }));
  if ((d.removed_columns || []).length) items.push({ level: "info", html: `<b>Personal data removed:</b> ${esc(d.removed_columns.join(", "))}. The audit never needs names, IDs or contact details.` });
  const warn = items.some((x) => x.level === "warn");
  const html = items.length ? `<details class="notices ${warn ? "warn" : ""}" ${warn ? "open" : ""}><summary>
      <span class="dot ${warn ? "warn" : "ok"}"></span>${warn ? "Read before using these results" : "Notes on this audit"}<span class="count">${items.length} note${items.length > 1 ? "s" : ""}</span></summary>
      <ul>${items.map((x) => `<li class="${x.level}">${x.html}</li>`).join("")}</ul></details>` : "";
  $("#report-notices").innerHTML = html;
  const w = items.filter((x) => x.level === "warn");
  $("#notices").innerHTML = w.length ? `<div class="alert warn notice-short"><b>Read first:</b> ${w.map((x) => x.html.replace(/<b>[^<]*<\/b>\s*/, "")).join(" ")}</div>` : "";
}
function source(it) {
  const d = state.data, { g, ref } = it;
  if (!d.has_truth || !ref.mgmt_rate) return { key: "unknown", text: "No reference rating" };
  return g.mgmt_rate / ref.mgmt_rate >= 0.9 ? { key: "ai", text: "AI only" } : { key: "both", text: "AI and reference rating" };
}

/* ------------------------------------------------------------------ render */
function renderAll() {
  $("#source-name").textContent = datasetName();
  $("#source-meta").textContent = `${state.data.employees.toLocaleString()} employees${state.data.settings.dept !== "All" ? ", " + state.data.settings.dept : ""}`;
  renderNotices();
  renderDimViews();
  renderDataCheck();
  $("#sent-out").textContent = JSON.stringify(state.data.payload, null, 2);
  renderContext();
  renderSettings();
  renderChips();
  if (state.draft && !state.draft.error && state.draft.sig !== sig()) state.draft.stale = true;
  renderDraft();
  route();
}
function questions() {
  const d = state.data, worst = issues()[0];
  return [
    worst && d.has_truth ? `Is the gap for ${who(worst.r.dim, worst.g.group, false)} coming from the AI, or is it also in the reference rating?` : "What extra data would make this audit stronger?",
    "What should HR do first, before ratings are final?",
    "Summarise this for HR leadership in three sentences.",
    "Explain equalized odds using these results.",
  ];
}

/* One-line explanations, shown when pointing at the (i) next to a metric. */
const HELP = {
  impact: "Disparate impact ratio: how often a group gets a top rating from the AI, compared with the best-treated group. 1.00 = same rate; below 0.80 fails the four-fifths rule.",
  parity: "Statistical parity difference: the difference, in percentage points, between the groups that get a top rating from the AI most and least often.",
  odds: "Equalized odds difference: the larger of the true positive rate gap (equal opportunity) and the false positive rate gap between groups. Of the employees the reference rating says are strong performers, how many the AI also recommends for a top rating, compared across groups. A big gap means the AI overlooks strong performers in some groups.",
  mix: "Rating distribution: compare the mix of rating bands, from Outstanding to Unsatisfactory, for each group in the AI recommendation and in the reference rating.",
  score: "Each employee gets a score from 0 to 100 on the appraisal scale; 80 or more is a top rating. This compares the AI's recommended score with the reference score.",
};
const info = (k) => `<span class="info-i" tabindex="0" role="img" aria-label="${esc(HELP[k])}" data-tip="${esc(HELP[k])}">i</span>`;
function pv(g) { return g.p_value < 0.001 ? "p < 0.001" : `p = ${g.p_value.toFixed(g.p_value < 0.01 ? 3 : 2)}`; }

/* Short, plain group names for the overview table. */
function shortName(dim, g) {
  const d = String(dim).toLowerCase(), v = String(g);
  if (d === "gender") return { male: "Men", female: "Women" }[v.toLowerCase()] || v;
  if (d.startsWith("age")) return /^under|^over/i.test(v) ? `Age ${v.toLowerCase()}` : `Age ${v.replace("-", "–")}`;
  if (d === "region") return `${v} region`;
  return v;
}

/* The four fairness checks. Plain name first; the IBM AIF360 / Fairlearn name underneath. */
const CHECKS = [
  { key: "parity", plain: "Top-rating gap", tech: "Statistical parity difference", q: "Do all groups get top ratings at a similar rate?", help: "parity", sec: "sec-rates" },
  { key: "impact", plain: "Top-rating ratio", tech: "Disparate impact ratio (four-fifths rule)", q: "Does any group get top ratings less than 80% as often as the most-favoured group?", help: "impact", sec: "sec-rates" },
  { key: "tpr", plain: "Strong performers missed", tech: "Equal opportunity difference", q: "Among people the reference rates highly, does the AI recommend fewer in some groups?", help: "tpr", sec: "sec-odds" },
  { key: "fpr", plain: "Others favoured", tech: "False positive rate difference", q: "Among everyone else, does the AI still recommend more in some groups?", help: "fpr", sec: "sec-odds" },
];
function checksFor(r) {
  const d = state.data, t = d.options.thresholds, pp = (x) => (x * 100).toFixed(0);
  const ptsV = (x) => (x == null ? "—" : (x * 100).toFixed(1) + " pts");
  const big = r.groups.filter((g) => g.status !== "small" && !g.suppressed);
  const pair = (col) => {
    const v = big.filter((g) => g[col] != null);
    if (v.length < 2) return "—";
    const hi = v.reduce((a, b) => (b[col] > a[col] ? b : a)), lo = v.reduce((a, b) => (b[col] < a[col] ? b : a));
    return `${gname(hi, r.dim)} vs ${gname(lo, r.dim)}`;
  };
  const below = big.filter((g) => g.impact_ratio < t.impact_ratio), noRef = !d.has_truth;
  const vals = {
    parity: { value: ptsV(r.dpd), thr: `${pp(t.parity)} pts or less`, flag: r.flags.parity, groups: pair("selection_rate") },
    impact: { value: r2(r.worst_di), thr: `${t.impact_ratio.toFixed(2)} or more`, flag: r.flags.impact_ratio, warn: !r.flags.impact_ratio && r.status === "warn",
              groups: below.length ? below.map((g) => gname(g, r.dim)).join(", ") : gname(r.worst_group, r.dim) },
    tpr: { value: noRef ? "—" : ptsV(r.tpr_gap), thr: `${pp(t.equalised_odds)} pts or less`, flag: r.flags.tpr, na: noRef, groups: noRef ? "Needs a reference rating" : pair("tpr") },
    fpr: { value: noRef ? "—" : ptsV(r.fpr_gap), thr: `${pp(t.equalised_odds)} pts or less`, flag: r.flags.fpr, na: noRef, groups: noRef ? "Needs a reference rating" : pair("fpr") },
  };
  return CHECKS.map((c) => ({ ...c, ...vals[c.key] }));
}
const checkState = (c) => (c.na ? ["small", "Not computed"] : c.flag ? ["bad", "Flag"] : c.warn ? ["warn", "Monitor"] : ["okb", "OK"]);

/* Overview: every dimension at a glance. */
function renderOverview() {
  const d = state.data;
  $("#ov-line").innerHTML = `Audit of AI recommendations · <b>${d.employees.toLocaleString()}</b> employees · ${d.dims.length} dimension${d.dims.length > 1 ? "s" : ""} compared${d.settings.dept !== "All" ? ` · ${esc(d.settings.dept)} only` : ""}`;
  const rows = d.dims.map((r, i) => {
    const c = checksFor(r), live = c.filter((x) => !x.na), nf = live.filter((x) => x.flag).length;
    return { r, i, c, live, nf, worst: r.groups.find((g) => g.group === r.worst_group) };
  });
  const biased = rows.filter((x) => x.r.flags.impact_ratio), other = rows.filter((x) => !x.r.flags.impact_ratio && x.nf);
  const watch = rows.filter((x) => !x.nf && x.r.status === "warn"), nDims = rows.filter((x) => x.nf).length;
  const cls = biased.length ? "bad" : other.length ? "warn" : "ok";
  const pillText = { bad: "Possible bias found", warn: "Checks to review", ok: "No bias signals" }[cls];
  const head = cls === "ok" ? `No check flagged in ${rows.length} dimension${rows.length > 1 ? "s" : ""}` : `${nDims} of ${rows.length} dimensions flagged`;
  const lead = {
    bad: `The AI recommends top ratings for some groups less than ${Math.round(d.settings.thr * 100)}% as often as for the most-favoured group, the four-fifths line.`,
    warn: "No group falls below the four-fifths line, but some checks are above their thresholds.",
    ok: `Every group gets top ratings at a similar rate${d.has_truth ? ", and strong performers are recognised alike" : ""}.`,
  }[cls];
  const focus = (biased.length ? biased : other).slice(0, 3);
  const groupCard = (x) => `<button type="button" class="vg ${x.r.flags.impact_ratio ? "bad" : "warn"}" data-i="${x.i}">
      <span class="vg-num">${r2(x.r.worst_di)}</span><span class="vg-name">${esc(gname(x.r.worst_group, x.r.dim))}</span>
      <span class="vg-sub">${esc(label(x.r.dim))} · top-rating ratio</span></button>`;
  const also = [
    ...other.filter((x) => biased.length).map((x) => `${esc(label(x.r.dim))}: ${joinAnd(x.c.filter((c) => c.flag).map((c) => c.plain.toLowerCase()))}`),
    ...watch.map((x) => `${esc(gname(x.r.worst_group, x.r.dim))} to monitor (${r2(x.r.worst_di)})`),
  ];
  $("#ov-banner").className = `verdict-hero ${cls}`;
  $("#ov-banner").innerHTML = `<div class="vh-main">
      <span class="vh-pill"><span class="b-icon" aria-hidden="true">${cls === "ok" ? "✓" : "!"}</span>${pillText}</span>
      <h2>${head}</h2><p>${lead}</p></div>
    ${focus.length ? `<div class="vh-side"><div class="vh-label">${biased.length ? "Most affected" : "Flagged"}</div><div class="vh-groups">${focus.map(groupCard).join("")}</div>
      ${also.length ? `<p class="vh-also"><b>Also check</b> ${also.join(" · ")}</p>` : ""}</div>` : ""}`;
  $$("#ov-banner .vg").forEach((b) => (b.onclick = () => { state.activeDim = +b.dataset.i; renderDimViews(); go("groups"); }));

  const SHORT_CHECK = { parity: "Gap", impact: "Ratio", tpr: "Missed", fpr: "Favoured" };
  $("#dim-summary").innerHTML = rows.map((x) => {
    const st = x.nf ? ["bad", "Flag"] : x.r.status === "warn" ? ["warn", "Monitor"] : ["okb", "OK"];
    const g = visible(x.r), ref = g.find((y) => y.group === x.r.reference) || g[0];
    const line = ref.selection_rate * d.settings.thr, max = Math.max(line, ...g.map((y) => y.selection_rate)) * 1.12 || 1;
    const bars = g.map((y) => `<div class="mb-row"><span class="mb-name">${esc(gname(y, x.r.dim))}</span>
        <span class="mb-track"><span class="mb-bar" style="width:${(y.selection_rate / max * 100).toFixed(1)}%;background:${STATUS_FILL[y.status] || STATUS_FILL.ok}"></span></span>
        <span class="mb-val">${pct(y.selection_rate)}</span></div>`).join("");
    const chips = x.c.map((c) => { const [k, l] = checkState(c); return `<span class="chip ${k}" title="${esc(c.plain)}: ${l} (${c.value})"><span class="cdot ${k}"></span>${SHORT_CHECK[c.key]}</span>`; }).join("");
    return `<article class="dcard ${st[0]}" data-i="${x.i}" tabindex="0" role="button" aria-label="${esc(label(x.r.dim))}: ${st[1]}. Open details">
      <header><h3>${esc(label(x.r.dim))}</h3><span class="pill ${st[0]}"><span class="dot ${st[0]}"></span>${st[1]} · ${x.nf} of ${x.live.length}</span></header>
      <div class="dc-key"><span class="dc-num ${x.r.flags.impact_ratio ? "t-bad" : x.r.status === "warn" ? "t-warn" : ""}">${r2(x.r.worst_di)}</span>
        <span class="dc-cap">Lowest top-rating ratio<br><b>${esc(gname(x.r.worst_group, x.r.dim))}</b></span></div>
      <div class="mb"><div class="mb-cap">AI top-rating rate · dashed line: fairness line</div>${bars}
        <span class="mb-line" style="left:calc(var(--mb-name) + (100% - var(--mb-name) - var(--mb-val)) * ${(line / max).toFixed(4)})" title="Fairness line: ${pct(line)}"></span></div>
      <div class="dc-checks">${chips}</div>
      <footer>View details <span aria-hidden="true">›</span></footer>
    </article>`;
  }).join("");
  $$("#dim-summary [data-i]").forEach((el) => {
    const open = () => { state.activeDim = +el.dataset.i; renderDimViews(); go("groups"); };
    el.onclick = open; el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
  });

  const t = d.options.thresholds, pp = (x) => (x * 100).toFixed(0);
  const thr = { parity: `Flag above ${pp(t.parity)} pts`, impact: `Flag below ${t.impact_ratio.toFixed(2)}`, tpr: `Flag above ${pp(t.equalised_odds)} pts`, fpr: `Flag above ${pp(t.equalised_odds)} pts` };
  $("#how-grid").innerHTML = CHECKS.map((c) => `<div class="how-item"><span class="cdot okb"></span><div><b>${c.plain}</b><p>${c.q}</p><span class="muted small">${c.tech} · ${thr[c.key]}</span></div></div>`).join("");
}

/* Group details: one dimension, its four checks, then the charts behind them. */
function renderDetail() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const t = d.options.thresholds;
  $("#gd-sub").textContent = `${label(r.dim)} · ${d.employees.toLocaleString()} employees · ${r.groups.length} groups${d.settings.dept !== "All" ? ` · ${d.settings.dept} only` : ""}`;
  const checks = checksFor(r), live = checks.filter((c) => !c.na), nf = live.filter((c) => c.flag).length;
  const worst = r.groups.find((g) => g.group === r.worst_group), ref = r.groups.find((g) => g.group === r.reference);
  let cls = "ok", text;
  if (r.flags.impact_ratio && worst) {
    cls = "bad";
    text = `<b>${esc(who(r.dim, worst.group))}</b> get top ratings <b>${r2(worst.impact_ratio)}×</b> as often as ${esc(who(r.dim, ref.group, false))}, below the ${t.impact_ratio.toFixed(2)} line.`;
    if (d.has_truth && worst.tpr != null && ref.tpr != null) text += ` Among strong performers, the AI recommends ${pct(worst.tpr)} of ${esc(who(r.dim, worst.group, false))} vs ${pct(ref.tpr)} of ${esc(who(r.dim, ref.group, false))}.`;
    if (!worst.significant && worst.p_value != null) text += ` The gap could be chance (${pv(worst)}).`;
  } else if (nf) {
    cls = "warn";
    text = `No group falls below the ${t.impact_ratio.toFixed(2)} line, but ${joinAnd(live.filter((c) => c.flag).map((c) => c.plain.toLowerCase()))} ${nf > 1 ? "are" : "is"} above threshold.`;
  } else {
    text = `No check is flagged for ${label(r.dim).toLowerCase()}.`;
  }
  $("#gd-banner").className = `banner ${cls}`;
  $("#gd-banner").innerHTML = `<span class="b-icon" aria-hidden="true">${cls === "ok" ? "✓" : "!"}</span><p>${text}</p>`;
  const tile = (c) => { const [k, l] = checkState(c);
    return `<div class="qcheck ${k}"><div class="qc-label">${c.plain} ${info(c.help)}</div><div class="qc-val">${c.value}</div>
      <div class="qc-meta"><span class="dot ${k}"></span><b>${l}</b><span class="muted"> · limit ${c.thr}</span></div><div class="qc-tech">${c.tech}</div></div>`; };
  $("#q-rates").innerHTML = checks.filter((c) => c.sec === "sec-rates").map(tile).join("");
  $("#q-odds").innerHTML = checks.filter((c) => c.sec === "sec-odds").map(tile).join("");
  const small = r.groups.filter((g) => g.status === "small");
  $("#ov-small").innerHTML = small.length ? `<div class="note-box warn-note">${small.map((g) => g.suppressed
      ? `${esc(gname(g))} has fewer than ${d.options.min_show} people: figures hidden to protect individuals.`
      : `${esc(gname(g))} (n = ${g.n}) is below the minimum group size of ${d.options.min_n}: shown, not flagged.`).join("<br>")}</div>` : "";
}

/* Re-render everything that depends on the selected dimension. */
function renderDimViews() { renderTabs(); renderControls(); renderOverview(); renderDetail(); renderGroups(); renderDist(); }
function renderControls() {
  const d = state.data, o = d.options;
  $("#top-select").innerHTML = o.top_options.map((v) => `<option ${v === d.settings.top ? "selected" : ""}>${esc(v)}</option>`).join("");
  $("#dept-ctl").hidden = !o.dept_column;
  if (o.dept_column) $("#dept-select").innerHTML = ["All", ...o.departments].map((v) => `<option value="${esc(v)}" ${v === d.settings.dept ? "selected" : ""}>${v === "All" ? "All functions" : esc(v)}</option>`).join("");
}

/* Audit settings, shown on the Data check page. */
function renderConfig() {
  const d = state.data, o = d.options;
  const t = o.thresholds, pp = (x) => (x * 100).toFixed(0);
  const rows = [
    ["AI decision source", "AI recommendation (the rating the AI tool recommends)"],
    ["Reference benchmark", d.has_truth ? esc((d.ref_sources || {})[d.settings.ref_source] || "") : "None provided"],
    ["Rating scale", d.has_scores ? "0–100 appraisal score, five rating bands" : "Five rating bands"],
    ["Top rating means", esc(d.settings.top)],
    ["Groups compared", esc(joinAnd(d.dims.map((r) => label(r.dim))))],
    ["Departments", d.settings.dept === "All" ? "All" : esc(d.settings.dept)],
    ["Fairness thresholds", `Disparate impact ratio ${d.settings.thr.toFixed(2)} (four-fifths rule) · statistical parity difference ${pp(t.parity)} points · equal opportunity and false positive rate differences ${pp(t.equalised_odds)} points`],
    ["Small groups", `Fewer than ${o.min_n} people: not judged · fewer than ${o.min_show}: hidden`],
  ];
  $("#ov-config").innerHTML = `<table class="data config"><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;
}


function renderMatrix() {
  if (!$("#matrix")) return;
  const d = state.data;
  $("#matrix").innerHTML = `<div class="matrix">${d.dims.map((r) => `<div class="mrow"><div class="mdim">${esc(label(r.dim))}</div><div class="mcells">${r.groups.map((g) => `
      <div class="mcell ${g.status}${g.suppressed ? " hidden" : ""}" ${g.suppressed ? "" : `data-tip="${esc(tipGroup(r, g))}"`}>
        <div class="mg"><span>${esc(g.group)}${g.group === r.reference ? " (comparison)" : ""}</span><span class="dot ${g.status}"></span></div>
        <div class="mv">${g.suppressed ? "Hidden" : r2(g.impact_ratio)}</div><div class="ms">${g.suppressed ? `Under ${d.options.min_show} people` : pct(g.selection_rate, 1) + " recommended top"}</div></div>`).join("")}</div></div>`).join("")}</div>
    <div class="legend"><span><span class="dot bad"></span>Below ${d.settings.thr.toFixed(2)}: potential adverse impact</span><span><span class="dot warn"></span>${d.settings.thr.toFixed(2)}–0.90: monitor</span><span><span class="dot ok"></span>0.90 or above</span><span><span class="dot small"></span>Fewer than ${d.options.min_n} people</span></div>`;
}

/* All four charter metrics per dimension, each marked against its threshold. */
function renderScorecard() {
  if (!$("#scorecard")) return;
  const d = state.data, t = d.options.thresholds, pp = (x) => (x * 100).toFixed(0);
  const cell = (cls, value, sub, note) => `<div class="sc-v"><span class="dot ${cls}"></span><b>${value}</b>${sub ? `<span class="muted"> ${esc(sub)}</span>` : ""}</div><div class="sc-n">${note}</div>`;
  const rows = d.dims.map((r, i) => {
    const ir = r.status === "bad" ? "bad" : r.status === "warn" ? "warn" : "ok";
    const irNote = ir === "bad" ? `Below ${t.impact_ratio.toFixed(2)}` : ir === "warn" ? `Monitor (below ${t.monitor.toFixed(2)})` : "Within threshold";
    const dp = r.flags.parity ? "bad" : "ok";
    const eo = r.eod == null ? "small" : r.flags.equalised_odds ? "bad" : "ok";
    const eoNote = r.eod == null ? "Needs a reference rating" : r.flags.equalised_odds ? `Above ${pp(t.equalised_odds)} pts` : `Within ${pp(t.equalised_odds)} pts`;
    const flagged = [r.flags.impact_ratio, r.flags.parity, r.flags.equalised_odds].filter(Boolean).length;
    return `<tr data-dim="${i}" tabindex="0">
      <td><b>${esc(label(r.dim))}</b><div class="sc-n">${flagged ? `${flagged} of 3 checks flagged` : "No check flagged"}</div></td>
      <td>${cell(ir, r2(r.worst_di), r.worst_group, irNote)}</td>
      <td>${cell(dp, pct(r.dpd, 1), "", r.flags.parity ? `Above ${pp(t.parity)} pts` : `Within ${pp(t.parity)} pts`)}</td>
      <td>${cell(eo, r.eod == null ? "—" : pct(r.eod, 1), "", eoNote)}</td>
      <td>${d.has_bands ? `<button type="button" class="link-btn" data-mix="${i}">View</button><div class="sc-n">Check by eye</div>` : `<span class="muted">Needs rating bands</span>`}</td></tr>`;
  }).join("");
  $("#scorecard").innerHTML = `<div class="table-wrap"><table class="data scorecard"><thead><tr><th>Dimension</th>
      <th>Disparate impact ratio ${info("impact")}<span class="th-sub">four-fifths rule · flag below ${t.impact_ratio.toFixed(2)}</span></th>
      <th>Statistical parity difference ${info("parity")}<span class="th-sub">gap in top-rating rates · flag above ${pp(t.parity)} pts</span></th>
      <th>Equalized odds difference ${info("odds")}<span class="th-sub">missed strong performers · flag above ${pp(t.equalised_odds)} pts</span></th>
      <th>Rating distribution ${info("mix")}<span class="th-sub">visual check</span></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const open = (i, mix) => { state.activeDim = i; renderTabs(); renderGroups(); go("groups");
    if (mix) { $("details.more").open = true; setTimeout(() => $("#p-mix").scrollIntoView({ behavior: "smooth", block: "start" }), 60); }
    else setTimeout(() => $("#dim-tabs").scrollIntoView({ behavior: "smooth", block: "start" }), 60); };
  $$("#scorecard tr[data-dim]").forEach((tr) => {
    tr.onclick = (e) => { if (!e.target.closest("[data-mix]")) open(+tr.dataset.dim); };
    tr.onkeydown = (e) => { if (e.key === "Enter") open(+tr.dataset.dim); };
  });
  $$("#scorecard [data-mix]").forEach((b) => b.onclick = () => open(+b.dataset.mix, true));
}
function renderTabs() {
  $("#dim-tabs").innerHTML = state.data.dims.map((r, i) => `<button role="tab" aria-selected="${i === state.activeDim}" data-i="${i}">
    ${r.status === "bad" || r.status === "warn" ? `<span class="dot ${r.status}"></span>` : ""}${esc(label(r.dim))}</button>`).join("");
}
/* Draw charts at the width they are shown, so text stays readable on phones. */
function chartW(sel) { const el = $(sel); const w = el && el.clientWidth ? el.clientWidth : 1000; return Math.round(Math.min(1000, Math.max(380, w))); }
function renderGroups() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const ref = r.groups.find((x) => x.group === r.reference), flagged = r.groups.filter((g) => g.status === "bad");
  const chance = flagged.filter((g) => !g.significant);
  $("#readout").textContent = flagged.length
    ? `Share of each group the AI recommends for a top rating. ${joinAnd(flagged.map((g) => who(r.dim, g.group)))} fall left of the dashed fairness line.${chance.length ? ` For ${joinAnd(chance.map((g) => gname(g)))} the gap could be chance.` : ""}`
    : `Share of each group the AI recommends for a top rating. Every group is right of the dashed fairness line.`;
  $("#dim-chart").innerHTML = `<div class="chart">${chartRates(r, chartW("#dim-chart"))}</div>${hiddenNote(r)}`;
  const src = ((d.ref_sources || {})[d.settings.ref_source] || "the reference rating").toLowerCase();
  $("#odds-explain").innerHTML = d.has_truth
    ? `Green: of the strong performers (rated top by ${esc(src)}), how many the AI also recommends. Purple: of everyone else, how many it recommends anyway. Bars should be similar across groups.`
    : "Needs a reference rating column.";
  $("#odds-caveat").textContent = d.has_truth ? `Point at a bar for the counts. ${refCaveat()}` : "";
  $("#p-odds").innerHTML = d.has_truth ? `<div class="chart">${chartOdds(r, chartW("#p-odds"))}</div>` : "";
  $("#dim-table").innerHTML = `<div class="table-wrap">${tableDim(r)}</div>`;
}

function renderDist() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  $("#p-heat").innerHTML = chartHeat(r);
  $("#p-mix").innerHTML = `<div class="chart">${chartMix(r, chartW("#p-mix") - 48)}</div>`;
  $("#p-scores").innerHTML = `<div class="chart">${chartScores(r, chartW("#p-scores") - 48)}</div>`;
}

/* Data check: what was loaded, what was left out and why, group sizes, missing values, a preview. */
function renderDataCheck() {
  const d = state.data, dc = d.data_check || {}, removed = d.removed_columns || [];
  const cards = [
    { l: "Rows loaded", v: (dc.rows_loaded ?? d.employees).toLocaleString() },
    { l: "Rows audited", v: (dc.rows_used ?? d.employees).toLocaleString() },
    { l: "Rows left out", v: (dc.rows_excluded || 0).toLocaleString(), cls: dc.rows_excluded ? "warn" : "", n: dc.rows_excluded ? "Missing or invalid rating" : "None" },
    { l: "Personal columns removed", v: String(removed.length), n: removed.length ? esc(removed.slice(0, 4).join(", ")) + (removed.length > 4 ? "…" : "") : "None found" },
  ];
  $("#dc-kpis").innerHTML = cards.map((c) => `<div class="kpi"><div class="k-label">${c.l}</div><div class="k-value${c.cls ? " " + c.cls : ""}">${c.v}</div>${c.n ? `<div class="k-note">${c.n}</div>` : ""}</div>`).join("");
  const q = d.quality || [];
  $("#dc-quality").innerHTML = q.length ? `<div class="card"><div class="card-head"><h2>Data quality findings</h2></div><ul class="dq">${q.map((x) => `<li class="${x.level}"><span class="dot ${x.level === "warn" ? "warn" : "okb"}"></span>${esc(x.message)}</li>`).join("")}</ul></div>`
    : `<div class="note-box ok-note">No data quality problems found: every required column is present and every rating is valid.</div>`;
  $("#dc-groups").innerHTML = (dc.group_sizes || []).map((s) => `<h3 class="dc-h">${esc(s.label)}</h3><table class="data compact"><tbody>${s.groups.map((g) =>
    `<tr><td>${esc(shortName(s.dim, g.group))}</td><td class="num">${g.n.toLocaleString()}</td><td>${g.small ? `<span class="st"><span class="dot warn"></span>Below ${d.options.min_n}</span>` : `<span class="st"><span class="dot okb"></span>OK</span>`}</td></tr>`).join("")}</tbody></table>`).join("");
  const cols = dc.columns || [];
  $("#dc-missing").innerHTML = `<table class="data compact"><thead><tr><th>Column</th><th class="num">Missing</th></tr></thead><tbody>${cols.map((c) =>
    `<tr class="${c.missing ? "warn" : ""}"><td>${esc(c.name)}</td><td class="num">${c.missing ? `<b>${c.missing}</b>` : "0"}</td></tr>`).join("")}</tbody></table>`;
  renderConfig();
  renderPreview();
}
async function previewText() {
  if (state.csv) return state.csv;
  if (!state.sampleCsv) { try { state.sampleCsv = await fetch("/api/sample").then((r) => r.text()); } catch { state.sampleCsv = ""; } }
  return state.sampleCsv;
}
async function renderPreview() {
  const text = await previewText();
  if (!text) { $("#dc-preview").innerHTML = `<p class="muted">Preview unavailable.</p>`; return; }
  const rows = parseCSV(text), head = rows[0].map((h) => h.trim()), keep = head.map((h) => !PERSONAL_RE.test(h));
  const body = rows.slice(1).filter((r) => r.some((v) => String(v).trim())).slice(0, 50);
  $("#dc-prev-sub").textContent = `First ${body.length} of ${(rows.length - 1).toLocaleString()} rows, personal columns removed.`;
  $("#dc-preview").innerHTML = `<div class="table-wrap preview"><table class="data compact"><thead><tr>${head.filter((_, i) => keep[i]).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
    <tbody>${body.map((r) => `<tr>${r.filter((_, i) => keep[i]).map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
async function downloadAudited() {
  const text = await previewText();
  if (!text) return;
  const rows = parseCSV(text), keep = rows[0].map((h) => !PERSONAL_RE.test(h.trim()));
  const q = (v) => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
  download("data_as_audited.csv", rows.filter((r) => r.some((v) => String(v).trim())).map((r) => r.filter((_, i) => keep[i]).map(q).join(",")).join("\n"), "text/csv");
  toast("Data downloaded, personal columns removed");
}

/* ---- charts (hand-drawn SVG, no libraries) */
function niceMax(v) { return [0.1, 0.2, 0.25, 0.4, 0.5, 0.6, 0.8, 1].find((s) => s >= v * 1.05) || 1; }
function ticks(max, n = 4) { return Array.from({ length: n + 1 }, (_, i) => (max * i) / n); }
function barPath(x, y, w, h, r = 4) {
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y}h${w - rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 1 -${rr},${rr}h-${w - rr}z`;
}
function barPathLeft(x, y, w, h, r = 4) {
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x + w},${y}h-${w - rr}a${rr},${rr} 0 0 0 -${rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${w - rr}z`;
}
function curDim() { const d = state.data; return d && d.dims[state.activeDim] ? d.dims[state.activeDim].dim : ""; }
function gname(g, dim) { return shortName(dim || curDim(), typeof g === "string" ? g : g.group); }
function rowLabel(g, y, LAB, people = false) {
  return `<text x="${LAB - 12}" y="${people ? y : y + 7}" text-anchor="end" class="ink" dominant-baseline="middle">${esc(gname(g))}${g.status === "small" ? " *" : ""}</text>
          ${people ? `<text x="${LAB - 12}" y="${y + 15}" text-anchor="end" dominant-baseline="middle">${g.n} people</text>` : ""}`;
}
const key = (items) => `<div class="key">${items.map(([v, t]) => `<span><span class="sw" style="background:var(${v})"></span>${t}</span>`).join("")}</div>`;
function tipGroup(r, g) {
  const d = state.data;
  let t = `<b>${esc(gname(g))}</b>, ${g.n} people<br>AI recommends a top rating for ${pct(g.selection_rate, 1)}`;
  if (d.has_truth) t += `<br>Reference rating: top for ${pct(g.mgmt_rate, 1)}`;
  t += `<br>Disparate impact ratio ${r2(g.impact_ratio)} vs ${esc(gname(r.reference))}`;
  if (g.p_value != null) t += `<br>${esc(evidenceText(g))}`;
  if (d.has_scores) t += `<br>AI score vs reference ${pts(g.score_gap)}`;
  return t;
}

/* Value label at the end of a bar; moved inside the bar when it would collide with a dashed threshold line. */
function valLabel(xEnd, xLine, y, text, barW) {
  const clash = xLine > xEnd - 4 && xLine < xEnd + 8 + text.length * 7;
  return clash && barW > 50 ? `<text x="${xEnd - 6}" y="${y}" text-anchor="end" dominant-baseline="middle" class="in-bar">${text}</text>`
    : `<text x="${xEnd + 6}" y="${y}" dominant-baseline="middle" class="ink">${text}</text>`;
}
const STATUS_FILL = { bad: "var(--st-bad)", warn: "var(--st-warn)", ok: "var(--st-ok)", small: "var(--st-small)" };
function chartRates(r, W) {
  const d = state.data, g = visible(r), truth = d.has_truth, LAB = 118, PADR = 52;
  const ref = g.find((x) => x.group === r.reference), line = ref.selection_rate * d.settings.thr;
  const max = niceMax(Math.max(line, ...g.map((x) => x.selection_rate), ...(truth ? g.map((x) => x.mgmt_rate || 0) : [0])));
  const bh = 16, gap = 3, rbh = 9, rowH = truth ? bh + gap + rbh + 24 : bh + 26, top = 30;
  const H = top + g.length * rowH + 24, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw;
  let s = ticks(max).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 22}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, tip = esc(tipGroup(r, x));
    s += rowLabel(x, y0 + bh / 2 + (truth ? 2 : 0), LAB, true);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 4}" width="${pw + PADR}" height="${rowH - 10}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.selection_rate) - LAB, bh)}" style="fill:${STATUS_FILL[x.status] || STATUS_FILL.ok}" data-tip="${tip}"/>`;
    s += valLabel(sx(x.selection_rate), sx(line), y0 + bh / 2, pct(x.selection_rate), sx(x.selection_rate) - LAB);
    if (truth) {
      const y1 = y0 + bh + gap, w = sx(x.mgmt_rate) - LAB;
      s += `<rect x="${LAB + 0.75}" y="${y1 + 0.75}" width="${Math.max(0, w - 1.5)}" height="${rbh - 1.5}" rx="3" style="fill:var(--sunken);stroke:var(--ink-3);stroke-width:1.2" data-tip="${tip}"/>`;
      s += `<text x="${sx(x.mgmt_rate) + 6}" y="${y1 + rbh / 2}" dominant-baseline="middle" class="small-t">${pct(x.mgmt_rate)}</text>`;
    }
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 22}"/>`;
  s += `<line class="ref" x1="${sx(line)}" x2="${sx(line)}" y1="${top - 10}" y2="${H - 22}"/>
        <text x="${sx(line)}" y="${top - 16}" text-anchor="middle" class="ink">Fairness line: ${Math.round(d.settings.thr * 100)}% of ${esc(gname(r.reference))} (${pct(line)})</text>`;
  return `${statusKey(truth)}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of each group the AI recommends for a top rating${truth ? ", with the reference rating's rate" : ""}">${s}</svg>`;
}
function statusKey(withRef) {
  return `<div class="key"><span><span class="sw" style="background:var(--st-bad)"></span>Below threshold</span><span><span class="sw" style="background:var(--st-warn)"></span>Monitor</span>
    <span><span class="sw" style="background:var(--st-ok)"></span>Within threshold</span><span><span class="sw" style="background:var(--st-small)"></span>Too few to judge</span>
    ${withRef ? `<span><span class="sw outline"></span>Reference rating</span>` : ""}</div>`;
}

/* Heatmap: AI top-rating rate by function x group (red low, green high; n/a under the minimum group size). */
function chartHeat(r) {
  const d = state.data, h = r.heatmap;
  const head = `<div class="card-head"><div><h2>Top-rating rate by function and ${esc(label(r.dim).toLowerCase())}</h2>
    <p class="card-sub">Share the AI recommends for a top rating in each function. Cells with fewer than ${d.options.min_n} people show n/a.</p></div></div>`;
  if (!h) return head + `<div class="note-box">${d.settings.dept !== "All" ? "Showing one function only: set Function to All to see the heatmap." : "Needs a function or department column in the data."}</div>`;
  const vals = Object.values(h.cells).map((c) => c.rate).filter((v) => v != null);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const col = (v) => { const t = hi > lo ? (v - lo) / (hi - lo) : 0.5; const hue = 4 + t * 128; return `hsl(${hue.toFixed(0)} 62% ${(78 - 14 * Math.abs(t - 0.5) * 2).toFixed(0)}%)`; };
  return head + `<div class="table-wrap"><table class="heat"><thead><tr><th></th>${h.cols.map((c) => `<th>${esc(shortName(r.dim, c))}</th>`).join("")}</tr></thead>
    <tbody>${h.rows.map((row) => `<tr><th>${esc(row)}</th>${h.cols.map((c) => { const cell = h.cells[`${row}|${c}`] || { n: 0, rate: null };
      return cell.rate == null ? `<td class="na" data-tip="${esc(`${row}, ${shortName(r.dim, c)}: ${cell.n} people, too few to show`)}">n/a</td>`
        : `<td style="background:${col(cell.rate)}" data-tip="${esc(`${row}, ${shortName(r.dim, c)}: ${pct(cell.rate, 1)} of ${cell.n} people`)}">${pct(cell.rate)}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="hint">Colour runs from red (lowest top-rating rate in this table) to green (highest). Look for a function where one group is much redder than the others.</p>`;
}

function chartScores(r, W) {
  const d = state.data, g = visible(r), LAB = 150, PADR = 60;
  if (!d.has_scores) return `<h3>AI recommendation vs reference rating</h3><div class="note-box">Needs both an AI recommendation score and a reference score.</div>`;
  const bh = 14, gap = 3, rowH = 2 * bh + gap + 22, top = 8, H = top + g.length * rowH + 24, pw = W - LAB - PADR, sx = (v) => LAB + ((v || 0) / 100) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t * 100)}" x2="${sx(t * 100)}" y1="${top - 4}" y2="${H - 22}"/><text x="${sx(t * 100)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${x.group}</b><br>Average AI recommendation ${x.ai_avg.toFixed(1)}<br>Average reference rating ${x.mgmt_avg.toFixed(1)}<br>Difference ${pts(x.score_gap)}`);
    s += rowLabel(x, y0 + bh - 2, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 4}" width="${pw + PADR}" height="${rowH - 10}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.ai_avg) - LAB, bh)}" style="fill:var(--ai)" data-tip="${tip}"/><text x="${sx(x.ai_avg) + 6}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${x.ai_avg.toFixed(1)}</text>`;
    s += `<path d="${barPath(LAB, y1, sx(x.mgmt_avg) - LAB, bh)}" style="fill:var(--mgr)" data-tip="${tip}"/><text x="${sx(x.mgmt_avg) + 6}" y="${y1 + bh / 2}" dominant-baseline="middle">${x.mgmt_avg.toFixed(1)}</text>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 4}" y2="${H - 22}"/>`;
  return `<div class="card-head"><div><h2>Average score: AI recommendation vs reference rating</h2><p class="card-sub">Average score out of 100 for each group. A shorter blue bar than orange means the AI scores the group lower than the reference does.</p></div></div>
    ${key([["--ai", "AI recommendation"], ["--mgr", "Reference rating"]])}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI recommendation and reference scores by group">${s}</svg>`;
}

function chartOdds(r, W) {
  const d = state.data, g = visible(r), LAB = 118, PADR = 50;
  if (!d.has_truth) return `<h3>Equalized odds and equal opportunity</h3><div class="note-box">Add a reference rating to the file (an independent assessment, or a manager's rating made without seeing the AI recommendation) to compute equalized odds.</div>`;
  const bh = 11, gap = 2, rowH = 2 * bh + gap + 20, top = 12, H = top + g.length * rowH + 22, pw = W - LAB - PADR, sx = (v) => LAB + (v || 0) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${gname(x)}</b><br>${x.tp != null ? `${x.tp} of ${x.tp + x.fn} strong performers` : pct(x.tpr, 1) + " of strong performers"} recommended for a top rating (true positive rate ${pct(x.tpr, 1)})<br>${x.fp != null ? `${x.fp} of ${x.fp + x.tn} others` : pct(x.fpr, 1) + " of others"} recommended anyway (false positive rate ${pct(x.fpr, 1)})`);
    s += rowLabel(x, y0 + bh - 4, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 3}" width="${pw + PADR}" height="${rowH - 8}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.tpr) - LAB, bh)}" style="fill:var(--tpr)" data-tip="${tip}"/><text x="${sx(x.tpr) + 5}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.tpr)}</text>`;
    s += `<path d="${barPath(LAB, y1, sx(x.fpr) - LAB, bh)}" style="fill:var(--fpr)" data-tip="${tip}"/><text x="${sx(x.fpr) + 5}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.fpr)}</text>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 20}"/>`;
  return `
    ${key([["--tpr", "True positive rate"], ["--fpr", "False positive rate"]])}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="True and false positive rates by group">${s}</svg>`;
}

function chartGap(r, W) {
  const d = state.data, g = visible(r), LAB = 118, PADR = 50;
  if (!d.has_scores) return `<h3>AI recommendation vs reference score</h3><div class="note-box">Needs both an AI recommendation score and a reference score.</div>`;
  const lim = Math.max(3, Math.ceil(Math.max(...g.map((x) => Math.abs(x.score_gap || 0))) * 1.6));
  const bh = 13, rowH = 36, top = 8, H = top + g.length * rowH + 22, pw = W - LAB - PADR, x0 = LAB + pw / 2, sx = (v) => x0 + (v / lim) * (pw / 2);
  let s = [-lim, 0, lim].map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 4}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${t > 0 ? "+" : t < 0 ? "−" : ""}${Math.abs(t)}</text>`).join("");
  g.forEach((x, i) => {
    const y = top + i * rowH + 6, v = x.score_gap || 0, neg = v < 0, w = Math.abs(sx(v) - x0);
    const tip = esc(`<b>${x.group}</b><br>Average AI recommendation score ${x.ai_avg == null ? "—" : x.ai_avg.toFixed(1)}<br>Average reference score ${x.mgmt_avg == null ? "—" : x.mgmt_avg.toFixed(1)}`);
    s += rowLabel(x, y + bh / 2 - 6, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y - 6}" width="${pw}" height="${rowH - 6}" data-tip="${tip}"/>`;
    s += `<path d="${neg ? barPathLeft(x0 - w, y, w, bh) : barPath(x0, y, w, bh)}" style="fill:var(${neg ? "--neg" : "--pos"})" data-tip="${tip}"/>`;
    s += `<text x="${neg ? sx(v) - 5 : sx(v) + 5}" y="${y + bh / 2}" text-anchor="${neg ? "end" : "start"}" dominant-baseline="middle" class="ink">${pts(v)}</text>`;
  });
  s += `<line class="axis" x1="${x0}" x2="${x0}" y1="${top - 4}" y2="${H - 20}"/>`;
  return `<h3>AI recommendation score minus reference score</h3><p class="sub">Average points on the 0–100 appraisal score. Below zero means the AI recommends lower scores for the group.</p>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI recommendation score minus reference score by group">${s}</svg>`;
}

function chartMix(r, W) {
  const d = state.data, g = visible(r), LAB = 118;
  if (!d.has_bands) return `<h3>Rating distribution</h3><div class="note-box">Needs AI recommendation and reference rating bands to compare.</div>`;
  const bands = d.options.bands, bh = 11, gap = 3, rowH = 2 * bh + gap + 20, top = 4, H = top + g.length * rowH + 4, pw = W - LAB - 70;
  let s = "";
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4;
    s += rowLabel(x, y0 + bh - 4, LAB);
    [["Reference", y0, "Reference"], ["AI", y0 + bh + gap, "AI"]].forEach(([src, y, name]) => {
      const shares = (r.distribution[x.group] || {})[src] || {};
      let cx = LAB;
      s += `<text x="${LAB + pw + 8}" y="${y + bh / 2}" dominant-baseline="middle">${name}</text>`;
      bands.forEach((b) => {
        const v = shares[b] || 0, w = v * pw;
        if (w > 0.5) s += `<rect x="${cx}" y="${y}" width="${Math.max(0, w - 2)}" height="${bh}" rx="2" style="fill:var(${BAND_VARS[b]})" data-tip="${esc(`<b>${x.group}, ${name}</b><br>${b}: ${pct(v, 1)}`)}"/>`;
        cx += w;
      });
    });
  });
  return `<h3>Rating distribution: reference rating vs AI recommendation</h3><p class="sub">Share of each group in each rating band.</p>
    ${key(bands.map((b) => [BAND_VARS[b], BAND_SHORT[b]]))}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rating band mix by group">${s}</svg>`;
}

function tableDim(r) {
  const d = state.data;
  const cols = [["Group", (x) => esc(gname(x)) + (x.group === r.reference ? " <span class='muted'>(comparison group)</span>" : ""), ""],
    ["People", (x) => x.n, "num"]];
  cols.push(["AI top-rating rate", (x) => pct(x.selection_rate, 1), "num"]);
  if (d.has_truth) cols.push(["Reference top-rating rate", (x) => pct(x.mgmt_rate, 1), "num"]);
  cols.push(["Disparate impact ratio", (x) => `<span class="${x.status === "bad" ? "t-bad" : ""}">${r2(x.impact_ratio)}</span>`, "num"]);
  cols.push(["Likely real?", (x) => x.suppressed ? "Hidden" : (x.status === "bad" || x.status === "warn") ? esc(evidenceText(x)) : "", ""]);
  const SHORT = { bad: "Flag", warn: "Monitor", ok: "OK", small: `Below ${d.options.min_n}` };
  cols.push(["Status", (x) => `<span class="st"><span class="dot ${x.status === "ok" ? "okb" : x.status}"></span>${x.suppressed ? "Hidden" : SHORT[x.status] || STATUS[x.status]}</span>`, ""]);
  return `<table class="data"><thead><tr>${cols.map(([h, , c]) => `<th class="${c}">${h}</th>`).join("")}</tr></thead>
    <tbody>${r.groups.map((x) => `<tr>${cols.map(([, f, c]) => `<td class="${c}">${f(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>
    ${r.groups.some((x) => x.status === "small" && !x.suppressed) ? `<p class="hint">* Fewer than ${d.options.min_n} people: shown, but not used to judge fairness.</p>` : ""}${hiddenNote(r)}`;
}

/* ------------------------------------------------------------------ report */
function sig() { return state.data ? JSON.stringify(state.data.payload) : ""; }
function modelName(id) { const m = state.models && state.models.models.find((x) => x.id === id); return m ? m.name.replace(/\s*\(free\)/i, "") : id; }
function fmtDate(iso) { const t = new Date(iso + "T00:00:00"); return isNaN(t) ? iso : t.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }); }
function rulesHtml() {
  const d = state.data;
  const badge = (x) => `<span class="badge ${x.priority === "High" ? "bad" : x.priority === "Medium" ? "warn" : "small"}">${x.priority}</span>`;
  return `<h2>Summary</h2><p>${esc(d.summary)}</p>
    <h2>Actions</h2>
    <div class="tbl-wrap"><table class="data actions"><thead><tr><th>Priority</th><th>Finding</th><th>Owner</th><th>When</th><th>Success criteria</th></tr></thead>
      <tbody>${d.recommendations.map((x) => `<tr><td>${badge(x)}</td><td><b>${esc(x.title)}</b></td><td>${esc(x.owner || "")}</td><td>${esc(x.when || "")}</td><td>${esc(x.success || "")}</td></tr>`).join("")}</tbody></table></div>
    <h2>Findings and evidence</h2>
    ${d.recommendations.map((x) => `<div class="rec ${x.priority}"><h3>${badge(x)}${esc(x.title)}</h3>
      <p>${esc(x.finding)}</p>${x.evidence ? `<p class="evidence"><b>Evidence:</b> ${esc(x.evidence)}</p>` : ""}<ul>${x.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>`).join("")}
    ${d.follow_up_date ? `<h2>Follow-up audit</h2><p>Re-run this audit by <b>${esc(fmtDate(d.follow_up_date))}</b> (90 days), or at the next appraisal cycle if sooner, with the same settings. The actions have worked when every success criterion above is met.</p>` : ""}
    <h2>Method</h2><p>${esc(d.method)}</p>`;
}
async function draftReport() {
  if (!state.data || state.busy) return;
  go("report");
  const btn = $("#draft-btn"), status = $("#draft-status");
  state.busy = true; btn.disabled = true; $("#go-report").disabled = true; state.draft = null; renderDraft();
  const t0 = Date.now();
  const tick = () => { status.hidden = false; const sec = Math.round((Date.now() - t0) / 1000);
    const claude = /^claude-/.test(state.model || "");
    status.innerHTML = `<span class="spin"></span>Writing with ${esc(modelName(state.model))}… ${sec}s. ${claude
      ? (sec < 40 ? "Claude usually takes 10–40 seconds." : "Taking longer than usual; a free model takes over if Claude does not answer.")
      : (sec < 25 ? "Free models usually take 30–90 seconds." : "Still working: a backup free model has joined, and the first good answer is used. Gives up at 90 seconds and shows the standard report.")}`; };
  tick(); const timer = setInterval(tick, 1000);
  try {
    const res = await api("report", { payload: state.data.payload, model: state.model });
    state.draft = { ...res, sig: sig(), at: new Date() };
    toast("Report ready");
  } catch (e) {
    state.draft = { error: e.message };
  } finally {
    clearInterval(timer); status.hidden = true; state.busy = false; btn.disabled = false; $("#go-report").disabled = false;
    renderDraft();
  }
}
function renderDraft() {
  const el = $("#draft-out"), dr = state.draft;
  if (!state.data) return;
  if (!dr) {
    el.innerHTML = state.busy ? `<div class="report"><div class="report-body"><div class="sk" style="height:18px;width:40%;margin-top:24px"></div><div class="sk" style="height:12px;margin-top:16px"></div><div class="sk" style="height:12px;margin-top:10px;width:92%"></div><div class="sk" style="height:12px;margin-top:10px;width:80%"></div><div class="sk" style="height:18px;width:30%;margin-top:28px"></div><div class="sk" style="height:12px;margin-top:16px"></div><div class="sk" style="height:12px;margin-top:10px;width:70%"></div></div></div>`
      : `<div class="report"><div class="report-empty"><div class="ill">${SPARK}</div><h2>No report yet</h2><p>Generate a narrative report from the audit figures. It takes about half a minute.</p>
        <div class="row center"><button type="button" class="btn primary" id="draft-empty">Generate with AI</button></div></div></div>`;
    const b = $("#draft-empty"); if (b) b.onclick = draftReport;
    return;
  }
  if (dr.error) {
    el.innerHTML = `<div class="alert warn">${esc(dr.error)} The standard report is shown instead. <button type="button" class="link-btn" id="draft-retry">Try again</button></div>
      <div class="report"><div class="report-bar"><span class="meta">Standard report, generated from fixed rules</span></div><div class="report-body doc">${rulesHtml()}</div></div>`;
    $("#draft-retry").onclick = draftReport;
    return;
  }
  const used = dr.model !== dr.requested_model ? ` (${esc(modelName(dr.requested_model))} was busy)` : "";
  el.innerHTML = `${dr.stale ? `<div class="alert warn">The audit settings changed after this report was written. Generate it again to match the current figures.</div>` : ""}
    ${guardPanel(dr.guardrails)}
    <div class="report"><div class="report-bar"><span class="meta">${SPARK}Written by ${esc(modelName(dr.model))}${used}.</span>
      <div class="row"><button type="button" class="btn sm ghost" id="copy-draft">Copy</button><button type="button" class="btn sm" id="dl-draft">Download</button></div></div>
      <div class="review ${dr.reviewer ? "done" : ""}">${dr.reviewer
        ? `<span class="badge ok"><span class="dot ok"></span>Reviewed</span><span>Reviewed by <b>${esc(dr.reviewer)}</b> on ${dr.reviewedAt.toLocaleDateString()}. Downloads carry this sign-off.</span><button type="button" class="link-btn" id="unreview">Undo</button>`
        : `<span class="badge warn"><span class="dot warn"></span>Draft, not reviewed</span><span>An HR reviewer checks the report before it is shared.</span>
           <form id="review-form" class="row"><input id="reviewer" type="text" placeholder="Reviewer's name" maxlength="60" autocomplete="name" aria-label="Reviewer's name"><button type="submit" class="btn sm">Mark as reviewed</button></form>`}</div>
      <div class="report-body doc">${md(stripSources(dr.text), dr.sources)}</div>${sourcesPanel(dr)}</div>`;
  $("#dl-draft").onclick = () => { download("bias_audit_report.md", draftExport(dr), "text/markdown"); toast(dr.reviewer ? "Report downloaded" : "Draft downloaded, marked not reviewed"); };
  const rf = $("#review-form");
  if (rf) rf.onsubmit = (e) => { e.preventDefault(); const n = $("#reviewer").value.trim(); if (!n) { $("#reviewer").focus(); return; } dr.reviewer = n; dr.reviewedAt = new Date(); renderDraft(); toast("Marked as reviewed"); };
  const un = $("#unreview"); if (un) un.onclick = () => { dr.reviewer = null; renderDraft(); };
  $("#copy-draft").onclick = async () => { try { await navigator.clipboard.writeText(dr.text); toast("Report copied"); } catch { toast("Copy failed"); } };
}

/* ---- AI guardrails: what was checked before and after the model answered */
const G_ICON = { pass: "✓", fixed: "✓", flagged: "!", blocked: "✕", removed: "✕" };
const G_WORD = { pass: "Passed", fixed: "Fixed", flagged: "Check", blocked: "Blocked", removed: "Removed" };
function guardList(g) {
  return `<ul class="glist">${g.checks.map((c) => `<li class="${c.status}"><span class="gi">${G_ICON[c.status] || "•"}</span><div><b>${esc(c.name)}</b>
    <span class="gs">${G_WORD[c.status] || c.status}</span>${c.detail ? `<div class="gd">${esc(c.detail)}</div>` : ""}</div></li>`).join("")}</ul>`;
}
function guardPanel(g) {
  if (!g) return "";
  const bad = g.checks.filter((c) => !["pass", "fixed"].includes(c.status));
  const fixed = g.checks.filter((c) => c.status === "fixed").length;
  const head = bad.length ? `${bad.length} guardrail ${bad.length > 1 ? "checks need" : "check needs"} your attention` : `All ${g.total} guardrail checks passed`;
  return `<details class="guard ${bad.length ? "warn" : ""}" ${bad.length ? "open" : ""}><summary><span class="dot ${bad.length ? "warn" : "ok"}"></span>${head}
    <span class="muted">${fixed ? `${fixed} fixed automatically` : ""}${g.retried ? `${fixed ? ", " : ""}model asked to rewrite once` : ""}</span></summary>${guardList(g)}</details>`;
}
function guardMini(g) {
  if (!g) return "";
  const bad = g.checks.filter((c) => !["pass", "fixed"].includes(c.status));
  return `<details class="gmini ${bad.length ? "warn" : ""}"><summary>${bad.length ? `! ${bad.length} check${bad.length > 1 ? "s" : ""} flagged` : `✓ ${g.total} guardrail checks passed`}</summary>${guardList(g)}</details>`;
}
function draftExport(dr) {
  const g = dr.guardrails, day = dr.at.toISOString().slice(0, 10);
  const head = dr.reviewer ? `> Reviewed by ${dr.reviewer} on ${dr.reviewedAt.toISOString().slice(0, 10)}.`
    : "> **DRAFT, NOT REVIEWED.** Do not share until an HR reviewer has checked it.";
  const checks = g ? g.checks.map((c) => `- ${G_WORD[c.status] || c.status}: ${c.name}${c.detail ? ` (${c.detail})` : ""}`).join("\n") : "";
  return `${head}\n\n${dr.text}\n\n---\n*Generated by ${dr.model}${/^claude-/.test(dr.model || "") ? " via the Claude API" : " via OpenRouter"} from the audit figures on ${day}.*\n\n**Guardrail checks (${g ? g.passed : "?"} of ${g ? g.total : "?"} passed${g && g.retried ? "; model asked to rewrite once" : ""}):**\n${checks}\n`;
}
function stripSources(text) { return String(text || "").replace(/\n#{1,3}\s*Sources\s*\n[\s\S]*$/i, "\n"); }
function sourcesPanel(dr) {
  const all = dr.sources || [], cited = new Set(dr.cited || []);
  if (!all.length) return "";
  const item = (p) => `<div class="src-item" id="src-${p.id}"><div class="src-head"><span class="cite static">${p.id}</span><b>${esc(p.short)}</b><span class="muted">${esc(p.title)}</span></div>
    <p>${esc(p.text)}</p>${p.why ? `<div class="src-why">Retrieved for: ${esc(p.why.join("; ").toLowerCase())}</div>` : ""}</div>`;
  const used = all.filter((p) => cited.has(p.id)), unused = all.filter((p) => !cited.has(p.id));
  return `<div class="sources"><div class="src-title"><h2>Sources</h2><span class="muted small">${used.length} cited of ${all.length} retrieved from the reference library</span></div>
    ${used.map(item).join("") || `<p class="muted">The AI did not cite any passages.</p>`}
    ${unused.length ? `<details class="src-more"><summary>Retrieved but not cited (${unused.length})</summary>${unused.map(item).join("")}</details>` : ""}</div>`;
}
function renderContext() {
  const ps = state.data.passages || [];
  $("#ctx-count").textContent = `(${ps.length})`;
  $("#ctx-passages").innerHTML = ps.map((p) => `<div class="ctx-item"><span class="cite static">${p.id}</span><div><b>${esc(p.short)}: ${esc(p.title)}</b><div class="muted small">Retrieved for: ${esc((p.why || []).join("; ").toLowerCase())}</div></div></div>`).join("");
}
async function loadLibrary() {
  try {
    const k = await api("kb");
    $("#lib-count").textContent = `(${k.documents.length} documents, ${k.passages.length} sections)`;
    $("#lib-docs").innerHTML = k.documents.map((d) => `<div class="lib-doc"><div class="lib-title">${esc(d.title)}</div><div class="muted small">${esc(d.note || "")}</div>
      <ul>${d.sections.map((x) => `<li><span class="cite static">${x.id}</span>${esc(x.title)}</li>`).join("")}</ul></div>`).join("");
  } catch { $("#library").hidden = true; }
}

/* ------------------------------------------------------------------ assistant */
function renderChips() {
  $("#chips").innerHTML = state.chat.length ? "" : questions().map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join("");
}
function renderChat() {
  $("#chat").innerHTML = state.chat.map((m) => m.role === "user" ? `<div class="msg user">${esc(m.content)}</div>`
    : m.error ? `<div class="msg err">${esc(m.content)}</div>`
    : m.pending ? `<div class="msg assistant"><span class="typing"><i></i><i></i><i></i></span></div>`
    : m.refused ? `<div class="msg assistant refused"><div class="doc"><p>${esc(m.content)}</p></div><div class="meta"><span class="gtag">Blocked by a guardrail before reaching the model</span></div></div>`
    : `<div class="msg assistant"><div class="doc">${md(m.content, m.sources)}</div><div class="meta">${esc(modelName(m.model))}</div>${guardMini(m.guardrails)}</div>`).join("");
  const c = $("#chat"); c.scrollTop = c.scrollHeight;
  if (state.data) renderChips();
}
async function ask(q) {
  q = q.trim();
  if (!q || !state.data || state.busy) return;
  openChat();
  state.busy = true; $("#chat-send").disabled = true;
  state.chat.push({ role: "user", content: q }, { role: "assistant", pending: true });
  renderChat();
  const history = state.chat.filter((m) => !m.pending && !m.error && !m.refused && !m.blockedQ).map((m) => ({ role: m.role, content: m.content }));
  try {
    const res = await api("chat", { payload: state.data.payload, messages: history, model: state.model });
    const qi = state.chat.length - 2;
    if (res.question && res.question !== state.chat[qi].content) state.chat[qi].content = res.question;   // personal details removed
    if (res.refused) state.chat[qi].blockedQ = true;
    state.chat[state.chat.length - 1] = res.refused
      ? { role: "assistant", content: res.text, refused: true, guardrails: res.guardrails }
      : { role: "assistant", content: res.text, model: res.model, unverified: res.unverified, sources: res.sources, guardrails: res.guardrails };
  } catch (e) {
    state.chat[state.chat.length - 1] = { role: "assistant", content: e.message, error: true };
  } finally {
    state.busy = false; $("#chat-send").disabled = false; renderChat();
  }
}
function openChat() { if (!state.loaded) return; $("#chat-panel").hidden = false; $("#scrim").hidden = false; setTimeout(() => $("#chat-input").focus(), 50); }
function closeChat() { $("#chat-panel").hidden = true; $("#scrim").hidden = true; }

/* ------------------------------------------------------------------ settings & theme */
function openSettings() { if (!state.loaded) return; $("#settings").showModal(); }
function renderSettings() {
  const d = state.data, o = d.options, selected = new Set(d.settings.dims);
  const blocked = d.settings.dept !== "All" ? o.dept_column : null;
  $("#dims").innerHTML = o.candidates.map((c) => {
    const dis = c === blocked || (!selected.has(c) && selected.size >= 3);
    return `<label class="${dis ? "disabled" : ""}"><input type="checkbox" value="${esc(c)}" ${selected.has(c) ? "checked" : ""} ${dis ? "disabled" : ""}> ${esc(label(c))}</label>`;
  }).join("");
  const st = d.settings;
  $("#thr").value = st.thr; $("#thr-out").textContent = st.thr.toFixed(2);
  $("#par").value = Math.round(st.parity_thr * 100); $("#par-out").textContent = `${Math.round(st.parity_thr * 100)} pts`;
  $("#eo").value = Math.round(st.eo_thr * 100); $("#eo-out").textContent = `${Math.round(st.eo_thr * 100)} pts`;
  $("#minn").value = st.min_n; $("#minn-out").textContent = st.min_n;
  $("#ref-opts").innerHTML = Object.entries(d.ref_sources || {}).map(([k, v]) => `<label><input type="radio" name="ref" value="${esc(k)}" ${k === d.settings.ref_source ? "checked" : ""}> ${esc(v)}${k === d.defaults.ref_source ? " <span class='muted'>(recommended)</span>" : ""}</label>`).join("");
}
async function loadModels() {
  try {
    const m = await api("models");
    state.models = m;
    let saved = ""; try { saved = localStorage.getItem("model") || "";
      // First visit after Claude was switched on: move off an older free-model choice once.
      if (m.claude && !localStorage.getItem("claudeSeen")) { localStorage.setItem("claudeSeen", "1"); saved = ""; } } catch {}
    state.model = m.models.some((x) => x.id === saved) ? saved : m.default;
    $("#model").innerHTML = m.models.map((x) => `<option value="${esc(x.id)}" ${x.id === state.model ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  } catch {
    state.models = { server_key: false, models: [] };
    $("#model").innerHTML = `<option value="">Models unavailable</option>`;
  }
  renderAIStatus();
}
function renderAIStatus() {
  const on = state.models && state.models.server_key;
  $("#ai-status").textContent = !on
    ? "AI is off: no API key is set on the server. Ask your administrator to add one."
    : state.models.claude
      ? "AI is on. Claude models are paid per use and answer in seconds; free models are the backup."
      : "AI is on. If this model is busy, another free model answers automatically.";
}
function setTheme(t) {
  try { t === "system" ? localStorage.removeItem("theme") : localStorage.setItem("theme", t); } catch {}
  if (t === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  $$("[data-theme-set]").forEach((b) => b.setAttribute("aria-checked", b.dataset.themeSet === t));
}

/* ------------------------------------------------------------------ command palette */
const ICONS = {
  go: `<svg viewBox="0 0 20 20" width="16" height="16"><path d="M7 5l5 5-5 5"/></svg>`,
  up: `<svg viewBox="0 0 20 20" width="16" height="16"><path d="M10 13V3m0 0-4 4m4-4 4 4M3 14v3h14v-3"/></svg>`,
  ai: SPARK,
  dl: `<svg viewBox="0 0 20 20" width="16" height="16"><path d="M10 3v10m0 0-4-4m4 4 4-4M3 15v2h14v-2"/></svg>`,
  cog: `<svg viewBox="0 0 20 20" width="16" height="16"><path d="M3 6h8m4 0h2M3 14h2m4 0h8"/><circle cx="13" cy="6" r="2"/><circle cx="7" cy="14" r="2"/></svg>`,
  moon: `<svg viewBox="0 0 20 20" width="16" height="16"><path d="M16 12.5A6.5 6.5 0 0 1 7.5 4a6.5 6.5 0 1 0 8.5 8.5z"/></svg>`,
};
function commands() {
  const c = [];
  const L = state.loaded;
  if (L) {
    c.push({ g: "Go to", t: "Overview", i: "go", k: "G O", run: () => go("overview") });
    c.push({ g: "Go to", t: "Group details", i: "go", k: "G G", run: () => go("groups") });
    c.push({ g: "Go to", t: "Where it happens", i: "go", k: "G W", run: () => go("distribution") });
    c.push({ g: "Go to", t: "Data check", i: "go", k: "G C", run: () => go("datacheck") });
    c.push({ g: "Go to", t: "Remediation report", i: "go", k: "G R", run: () => go("report") });
    state.data.dims.forEach((r, i) => c.push({ g: "Go to", t: `${label(r.dim)} analysis`, i: "go", run: () => { state.activeDim = i; renderDimViews(); go("overview"); } }));
    c.push({ g: "Actions", t: "Generate report with AI", i: "ai", run: draftReport });
    c.push({ g: "Actions", t: "Ask AI about these results", i: "ai", k: "/", run: openChat });
    c.push({ g: "Actions", t: "Export metrics as CSV", i: "dl", run: exportMetrics });
    c.push({ g: "Actions", t: "Download standard report", i: "dl", run: () => { download("bias_audit_standard_report.md", state.data.report_md, "text/markdown"); toast("Standard report downloaded"); } });
    c.push({ g: "Actions", t: "Audit settings", i: "cog", run: openSettings });
  }
  c.push({ g: "Data", t: "Upload a ratings file", i: "up", run: () => { if (L) resetToUpload(); $("#file").click(); } });
  c.push({ g: "Data", t: "Use the sample dataset", i: "up", run: useSample });
  c.push({ g: "Data", t: "Download CSV template", i: "dl", run: () => { location.href = "/api/sample"; } });
  ["light", "dark", "system"].forEach((t) => c.push({ g: "Theme", t: `${t[0].toUpperCase() + t.slice(1)} theme`, i: "moon", run: () => setTheme(t) }));
  return c;
}
let cmdSel = 0, cmdItems = [];
function openCmd() { const d = $("#cmd"); if (d.open) return; $("#cmd-input").value = ""; renderCmd(); d.showModal(); $("#cmd-input").focus(); }
function renderCmd() {
  const q = $("#cmd-input").value.trim().toLowerCase();
  cmdItems = commands().filter((c) => !q || (c.g + " " + c.t).toLowerCase().includes(q));
  cmdSel = Math.min(cmdSel, Math.max(0, cmdItems.length - 1));
  let last = "", html = "";
  cmdItems.forEach((c, i) => {
    if (c.g !== last) { html += `<div class="cmd-group">${c.g}</div>`; last = c.g; }
    html += `<button type="button" class="cmd-item" role="option" data-i="${i}" aria-selected="${i === cmdSel}">${ICONS[c.i]}<span>${esc(c.t)}</span>${c.k ? `<kbd>${c.k}</kbd>` : ""}</button>`;
  });
  $("#cmd-list").innerHTML = html || `<div class="cmd-empty">No matching commands</div>`;
}
function runCmd(i) { const c = cmdItems[i]; if (!c) return; $("#cmd").close(); c.run(); }

/* ------------------------------------------------------------------ data */
/* Personal-data columns are removed here, in the browser, so they never leave the user's computer.
   Same rule as audit.PERSONAL_RE on the server, which removes them again as a second line of defence. */
const PERSONAL_RE = /(^|[_\s-])(name|first.?name|last.?name|full.?name|surname|email|e.?mail|phone|mobile|address|postcode|zip|dob|birth|date.?of.?birth|ssn|pan|aadhaar|passport|national.?id)([_\s-]|$)|^id$|(^|[_\s-])id$|^id[_\s-]|(employee|emp|staff|person|worker|manager).?(id|no|number|code)$/i;
function parseCSV(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
const csvCell = (v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
function minimise(text) {
  const rows = parseCSV(text.replace(/^\uFEFF/, ""));
  if (!rows.length) return { csv: text, removed: [], duplicate_ids: 0 };
  const head = rows[0].map((h) => h.trim()), drop = head.map((h) => PERSONAL_RE.test(h));
  const idIdx = head.findIndex((h, i) => drop[i] && /(^|[_\s-])id$|^id$|(employee|emp|staff).?(id|no|number|code)$/i.test(h));
  let dup = 0;
  if (idIdx >= 0) { const seen = new Set(); rows.slice(1).forEach((r) => { const v = (r[idIdx] || "").trim(); if (v) { if (seen.has(v)) dup++; else seen.add(v); } }); }
  const removed = head.filter((h, i) => drop[i]);
  if (!removed.length) return { csv: text, removed, duplicate_ids: dup };
  return { csv: rows.map((r) => r.filter((_, i) => !drop[i]).map(csvCell).join(",")).join("\n"), removed, duplicate_ids: dup };
}
async function loadFile(f) {
  if (!f) return;
  if (!/\.csv$/i.test(f.name)) { showError("Upload a CSV file. In Excel, use File → Save As → CSV first."); return; }
  if (f.size > 4e6) { showError("That file is larger than 4 MB. Upload a smaller extract."); return; }
  const m = minimise(await f.text());
  state.csv = m.csv; state.checks = { removed_columns: m.removed, duplicate_ids: m.duplicate_ids };
  state.name = f.name; state.dims = null; state.dept = "All"; state.draft = null; state.chat = [];
  renderChat();
  if (await run()) { go("overview"); toast(m.removed.length ? `${f.name} loaded; ${m.removed.length} personal column${m.removed.length > 1 ? "s" : ""} removed` : `${f.name} loaded`); }
}
async function useSample() {
  state.csv = null; state.checks = null; state.name = null; state.dims = null; state.dept = "All"; state.draft = null; state.chat = [];
  renderChat();
  if (await run()) { go("overview"); toast("Sample dataset loaded"); }
}
function resetToUpload() { state.loaded = false; state.data = null; state.csv = null; state.name = null; state.draft = null; state.chat = []; showError(""); closeChat(); route(); }
function exportMetrics() { if (!state.data) return; download("bias_audit_metrics.csv", state.data.metrics_csv, "text/csv"); toast("Metrics exported"); }

/* ------------------------------------------------------------------ markdown (small, safe subset) */
let citeSources = {};
function citeChip(id) {
  const p = citeSources[id];
  const tip = p ? `<b>${esc(p.short)}: ${esc(p.title)}</b><br>${esc(p.text.length > 240 ? p.text.slice(0, 240) + "…" : p.text)}` : "Not in the reference library";
  return `<button type="button" class="cite${p ? "" : " bad"}" data-cite="${id}" data-tip="${esc(tip)}">${id}</button>`;
}
function inline(s) {
  return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/\[([A-Z]{2,6}-\d{1,2})\]/g, (m, id) => citeChip(id));
}
function md(src, sources) {
  citeSources = Object.fromEntries((sources || []).map((p) => [p.id, p]));
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  let out = "", i = 0;
  const isTable = (l) => /^\s*\|.*\|\s*$/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { const n = Math.min(m[1].length + 1, 4); out += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out += "<hr>"; i++; continue; }
    if (isTable(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(l); i += 2;
      let body = "";
      while (i < lines.length && isTable(lines[i])) { body += `<tr>${cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`; i++; }
      out += `<div class="table-wrap" style="margin-top:0"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l);
      let items = "";
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) { items += `<li>${inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ""))}</li>`; i++; }
      out += ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*+]|\d+[.)])\s+|\s*\|)/.test(lines[i])) { para.push(lines[i]); i++; }
    if (!para.length) { para.push(lines[i]); i++; }
    out += `<p>${inline(para.join(" "))}</p>`;
  }
  return out;
}

/* ------------------------------------------------------------------ wiring */
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function bindTooltip() {
  const tip = $("#tip");
  document.addEventListener("mousemove", (e) => {
    const t = e.target.closest && e.target.closest("[data-tip]");
    if (!t) { tip.hidden = true; return; }
    tip.innerHTML = t.getAttribute("data-tip"); tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  });
  document.addEventListener("scroll", () => { tip.hidden = true; }, true);
}
document.addEventListener("click", (e) => {
  const c = e.target.closest && e.target.closest(".cite[data-cite]");
  if (!c) return;
  const el = document.getElementById("src-" + c.dataset.cite);
  if (!el) return;
  const more = el.closest("details"); if (more) more.open = true;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
});
function typing(e) { return ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName) || e.target.isContentEditable; }
let gPressed = 0;
function bind() {
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
  $("#dim-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.activeDim = +b.dataset.i; renderDimViews(); });
  $("#dim-tabs").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const n = state.data.dims.length; state.activeDim = (state.activeDim + (e.key === "ArrowRight" ? 1 : n - 1)) % n;
    renderDimViews(); $(`#dim-tabs [data-i="${state.activeDim}"]`).focus();
  });
  $("#draft-btn").addEventListener("click", draftReport);
  $("#go-report").addEventListener("click", () => { go("report"); if (!state.draft || state.draft.error || state.draft.stale) draftReport(); });
  $("#dl-rules").addEventListener("click", () => { if (!state.data) return; download("bias_audit_standard_report.md", state.data.report_md, "text/markdown"); toast("Standard report downloaded"); });
  $("#export").addEventListener("click", exportMetrics);
  $("#open-chat").addEventListener("click", openChat);
  $("#close-chat").addEventListener("click", closeChat);
  $("#scrim").addEventListener("click", closeChat);
  $("#config-edit").addEventListener("click", openSettings);
  $("#top-select").addEventListener("change", (e) => { state.top = e.target.value; scheduleRun(); });
  if ($("#askbar")) $("#askbar").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#askbar-input").value; $("#askbar-input").value = ""; if (v.trim()) ask(v); else openChat(); });
  if ($("#suggest")) $("#suggest").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) ask(b.textContent); });
  $("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) ask(c.textContent); });
  const ta = $("#chat-input");
  $("#chat-form").addEventListener("submit", (e) => { e.preventDefault(); const v = ta.value; ta.value = ""; ta.style.height = ""; ask(v); });
  ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(140, ta.scrollHeight) + "px"; });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); } });
  $("#chat-clear").addEventListener("click", () => { state.chat = []; renderChat(); });
  $("#open-settings").addEventListener("click", openSettings);
  $("#change-data").addEventListener("click", resetToUpload);
  $("#dims").addEventListener("change", () => { state.dims = $$("#dims input:checked").map((i) => i.value); if (!state.dims.length) state.dims = null; scheduleRun(); });
  $("#ref-opts").addEventListener("change", (e) => { state.ref = e.target.value; scheduleRun(); });
  $("#thr").addEventListener("input", (e) => { state.thr = +e.target.value; $("#thr-out").textContent = state.thr.toFixed(2); scheduleRun(250); });
  $("#par").addEventListener("input", (e) => { state.parity = +e.target.value / 100; $("#par-out").textContent = `${e.target.value} pts`; scheduleRun(250); });
  $("#eo").addEventListener("input", (e) => { state.eo = +e.target.value / 100; $("#eo-out").textContent = `${e.target.value} pts`; scheduleRun(250); });
  $("#minn").addEventListener("input", (e) => { state.minN = +e.target.value; $("#minn-out").textContent = e.target.value; scheduleRun(250); });
  $("#thr-reset").addEventListener("click", () => {
    const df = state.data ? state.data.defaults : { thr: 0.8, parity_thr: 0.1, eo_thr: 0.1, min_n: 30 };
    Object.assign(state, { thr: df.thr, parity: df.parity_thr, eo: df.eo_thr, minN: df.min_n });
    $("#thr").value = df.thr; $("#thr-out").textContent = df.thr.toFixed(2);
    $("#par").value = df.parity_thr * 100; $("#par-out").textContent = `${df.parity_thr * 100} pts`;
    $("#eo").value = df.eo_thr * 100; $("#eo-out").textContent = `${df.eo_thr * 100} pts`;
    $("#minn").value = df.min_n; $("#minn-out").textContent = df.min_n;
    scheduleRun(); toast("Thresholds reset to charter defaults");
  });
  $("#dept-select").addEventListener("change", (e) => { state.dept = e.target.value; scheduleRun(); });
  $("#thr-edit").addEventListener("click", () => { openSettings(); setTimeout(() => $("#thr-set").scrollIntoView({ block: "center" }), 50); });
  $("#dc-download").addEventListener("click", downloadAudited);
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (state.loaded) { renderGroups(); renderDist(); } }, 200); });
  $("#model").addEventListener("change", (e) => { state.model = e.target.value; try { localStorage.setItem("model", state.model); } catch {} });
  $("#file").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; loadFile(f); });
  const drop = $("#drop");
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));
  $("#use-sample").addEventListener("click", useSample);
  $$("[data-theme-set]").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.themeSet)));
  let cur = "system"; try { cur = localStorage.getItem("theme") || "system"; } catch {}
  $$("[data-theme-set]").forEach((b) => b.setAttribute("aria-checked", b.dataset.themeSet === cur));
  // command palette
  $("#open-cmd").addEventListener("click", openCmd);
  $("#new-audit").addEventListener("click", () => { if (state.loaded) resetToUpload(); go("overview"); setTimeout(() => { const d = $("#drop"); if (d) d.scrollIntoView({ behavior: "smooth", block: "center" }); }, 60); });
  $("#cmd-input").addEventListener("input", () => { cmdSel = 0; renderCmd(); });
  $("#cmd-input").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); cmdSel = (cmdSel + (e.key === "ArrowDown" ? 1 : cmdItems.length - 1)) % Math.max(1, cmdItems.length); renderCmd(); $(`#cmd-list [data-i="${cmdSel}"]`)?.scrollIntoView({ block: "nearest" }); }
    if (e.key === "Enter") { e.preventDefault(); runCmd(cmdSel); }
  });
  $("#cmd-list").addEventListener("click", (e) => { const b = e.target.closest(".cmd-item"); if (b) runCmd(+b.dataset.i); });
  $("#cmd").addEventListener("click", (e) => { if (e.target === $("#cmd")) $("#cmd").close(); });
  // keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openCmd(); return; }
    if (e.key === "Escape" && !$("#chat-panel").hidden && !$("#settings").open && !$("#cmd").open) { closeChat(); return; }
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || !state.loaded || $("#cmd").open || $("#settings").open) return;
    if (e.key === "/") { e.preventDefault(); openChat(); return; }
    if (e.key.toLowerCase() === "g") { gPressed = Date.now(); return; }
    if (Date.now() - gPressed < 800) { const v = { o: "overview", g: "groups", w: "distribution", c: "datacheck", r: "report" }[e.key.toLowerCase()]; if (v) { go(v); gPressed = 0; } }
  });
}

bind();
bindTooltip();
loadModels();
loadLibrary();
route();
