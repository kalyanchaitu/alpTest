/* Fairness Auditor — front end.
   All numbers come from the Python API (/api/audit). This file renders them and talks to /api/report and /api/chat. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
const r2 = (x) => (x == null ? "—" : x.toFixed(2));
const pts = (x) => (x == null ? "—" : (Math.abs(x) < 0.05 ? "" : x > 0 ? "+" : "−") + Math.abs(x).toFixed(1) + " pts");
const label = (s) => String(s).replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const STATUS = { bad: "Potential adverse impact", warn: "Monitor", ok: "Within threshold", small: "Low sample" };
const BAND_VARS = { "Outstanding": "--b-out", "Exceeds Expectations": "--b-exc", "Meets Expectations": "--b-meets",
  "Needs Improvement": "--b-ni", "Unsatisfactory": "--b-uns" };
const BAND_SHORT = { "Outstanding": "Outstanding", "Exceeds Expectations": "Exceeds", "Meets Expectations": "Meets",
  "Needs Improvement": "Needs improvement", "Unsatisfactory": "Unsatisfactory" };
const TITLES = { overview: "Summary", groups: "Group", datacheck: "Data check", report: "Report" };
const ANALYSIS = new Set(["overview", "groups"]);   // views that show the Function / Top rating controls
const SPARK = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2.5l1.6 4.1 4.1 1.6-4.1 1.6L10 14l-1.6-4.2-4.1-1.6 4.1-1.6zM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>`;

const state = { loaded: false, loading: false, csv: null, name: null, dims: null, top: "Exceeds or Outstanding", thr: 0.8, parity: 0.1, eo: 0.1, minN: 30, dept: "All", ref: "independent",
  data: null, view: "overview", activeDim: 0, models: null, model: null, draft: null, chat: [], busy: false, checks: null, method: null };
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
    const data = await api("audit", { csv: state.csv, name: state.name, dims: state.dims, top: state.top, thr: state.thr, parity_thr: state.parity, eo_thr: state.eo, min_n: state.minN, dept: state.dept, ref_source: state.ref, checks: state.checks, method: state.method });
    if (seq !== runSeq) return false;
    state.data = data; state.dims = data.settings.dims; state.loaded = true;
    state.animate = true;   // new figures: grow the charts in again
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
/* Pages: #overview (Summary), #dim-0, #dim-1, ... (one page per dimension), #report, #datacheck. */
function route() {
  const want = (location.hash || "#overview").slice(1), m = /^dim-(\d+)$/.exec(want);
  const nd = state.data ? state.data.dims.length : 0;
  if (m && (!state.data || +m[1] < nd)) { state.view = "groups"; if (state.data && state.activeDim !== +m[1]) { state.activeDim = +m[1]; renderDetail(); } }
  else state.view = TITLES[want] && want !== "groups" ? want : "overview";
  const show = state.loaded ? state.view : "empty";
  ["empty", ...Object.keys(TITLES)].forEach((v) => { $(`#view-${v}`).hidden = v !== show; });
  $("#ctl-bar").hidden = !(state.loaded && ANALYSIS.has(show));
  if (state.loaded && show === "groups") { state.animate = true; requestAnimationFrame(renderGroups); }       // size charts to the visible page
  const cur = show === "groups" ? `dim-${state.activeDim}` : show;
  $$(".side .nav-item[data-view]").forEach((a) => { const on = state.loaded && a.dataset.view === cur; a.classList.toggle("active", on); a.classList.toggle("disabled", !state.loaded); a.setAttribute("aria-current", on ? "page" : "false"); });
  $("#nav-dims-label").hidden = !state.loaded;
  $("#open-settings").classList.toggle("disabled", !state.loaded);
  $("#top-actions").hidden = !state.loaded;
  $("#source-card").hidden = !state.loaded;
  const title = show === "groups" && state.data ? label(state.data.dims[state.activeDim].dim) : TITLES[state.view];
  $("#top-title").textContent = state.loaded ? title : "New audit";
  $("#top-crumb").textContent = state.loaded ? datasetName() : "";
  $("#top-crumb").hidden = !state.loaded;
  $("#nav-hint").hidden = state.loaded;
  $(".top").hidden = !state.loaded;
  document.title = state.loaded ? `${title} · Fairness Auditor` : "Fairness Auditor for AI performance ratings";
}
function goDim(i) { go(`dim-${i}`); }
/* One sidebar link per dimension, with a dot when something is flagged. */
function renderNavDims() {
  const ICON = `<svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><path d="M4 16V9M10 16V4M16 16v-5"/></svg>`;
  $("#nav-dims").innerHTML = state.data.dims.map((r, i) => {
    const flagged = checksFor(r).some((c) => c.flag), st = r.flags.impact_ratio ? "bad" : flagged || r.status === "warn" ? "warn" : "";
    return `<a href="#dim-${i}" data-view="dim-${i}" class="nav-item">${ICON}<span>${esc(label(r.dim))}</span>${st ? `<span class="nav-dot ${st}" title="${st === "bad" ? "Possible bias" : "Review"}"></span>` : ""}</a>`;
  }).join("");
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
  else if (/^manager.?gender$/.test(d)) s = `employees with a ${v.toLowerCase()} manager`;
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
  if (state.draft && !state.draft.error) state.draft.stale = state.draft.sig !== sig();
  renderDraft();
  renderSaved();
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
  if (/^manager.?gender$/.test(d)) return `${v} manager`;
  return v;
}

/* The four fairness checks. Plain name first; the IBM AIF360 / Fairlearn name underneath. */
const CHECKS = [
  { key: "parity", name: "Statistical parity difference", plain: "Top-rating gap", tech: "Statistical parity difference", q: "Do all groups get top ratings at a similar rate?", help: "parity", sec: "sec-rates" },
  { key: "impact", name: "Disparate impact ratio", note: "four-fifths rule", plain: "Top-rating ratio", tech: "Disparate impact ratio (four-fifths rule)", q: "Does any group get top ratings less than 80% as often as the most-favoured group?", help: "impact", sec: "sec-rates" },
  { key: "tpr", name: "Equal opportunity difference", plain: "Strong performers missed", tech: "Equal opportunity difference", q: "Among people the reference rates highly, does the AI recommend fewer in some groups?", help: "tpr", sec: "sec-odds" },
  { key: "fpr", name: "False positive rate difference", plain: "Others favoured", tech: "False positive rate difference", q: "Among everyone else, does the AI still recommend more in some groups?", help: "fpr", sec: "sec-odds" },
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

/* ---- Progress over time: snapshots of the group figures, kept in this browser, and a comparison on the Summary. */
const SNAP_KEY = "fa.snapshots.v1", MAX_SNAPS = 30;
function loadSnaps() { try { const a = JSON.parse(localStorage.getItem(SNAP_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } }
function storeSnaps(list) { try { localStorage.setItem(SNAP_KEY, JSON.stringify(list)); return true; } catch { return false; } }
function makeSnap(note) {
  const d = state.data;
  return { id: `s${Date.now().toString(36)}`, at: new Date().toISOString(), dataset: state.name || "Sample dataset", setup: setupLine(),
    sig: sig(), note: note || "", employees: d.employees, thr: d.settings.thr,
    dims: d.dims.map((r) => ({ dim: r.dim, worst_group: r.worst_group, worst_di: r.worst_di, flagged: !!r.flags.impact_ratio,
      groups: r.groups.filter((g) => !g.suppressed).map((g) => ({ group: g.group, sel: g.selection_rate, ref: g.mgmt_rate, di: g.impact_ratio, tpr: g.tpr, status: g.status })) })) };
}
function saveSnap(note) {
  if (!state.data) return null;
  let list = loadSnaps();
  const same = list.find((x) => x.sig === sig());
  if (same) { if (note && !same.note) { same.note = note; storeSnaps(list); } return same; }   // these figures are already saved
  const snap = makeSnap(note);
  list.unshift(snap); list = list.slice(0, MAX_SNAPS);
  while (list.length && !storeSnaps(list)) list.pop();
  return list.some((x) => x.id === snap.id) ? snap : null;
}
function baseSnap() { return state.compareId ? loadSnaps().find((x) => x.id === state.compareId) || null : null; }
function baseDim(dim) { const b = baseSnap(); return b ? b.dims.find((x) => x.dim === dim) || null : null; }
function baseLabel() { const b = baseSnap(); return b ? new Date(b.at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : ""; }
function deltaChip(dv, unit = "pts") {
  const v = Math.round(dv * 100);
  if (!v) return `<span class="delta same" title="No change">±0</span>`;
  return `<span class="delta ${v > 0 ? "up" : "down"}" title="${v > 0 ? "Up" : "Down"} ${Math.abs(v)} ${unit} since ${esc(baseLabel())}">${v > 0 ? "▲" : "▼"}${Math.abs(v)}</span>`;
}
/* For a dimension: how the most affected group's ratio moved since the chosen saved audit. */
function trendLine(r) {
  const prev = baseDim(r.dim); if (!prev) return "";
  const g = r.groups.find((x) => x.group === r.worst_group), p = g && prev.groups.find((x) => x.group === g.group);
  if (!g || !p || g.impact_ratio == null || p.di == null) return `<p class="dc-trend muted">Not in the ${esc(baseLabel())} audit.</p>`;
  const dv = g.impact_ratio - p.di, better = dv > 0.005, worse = dv < -0.005;
  return `<p class="dc-trend ${better ? "better" : worse ? "worse" : ""}">Since ${esc(baseLabel())}: ${esc(gname(g, r.dim))} disparate impact ratio ${r2(p.di)} → <b>${r2(g.impact_ratio)}</b>
    <span>${better ? "improved" : worse ? "worse" : "no real change"}</span></p>`;
}
function renderCompare() {
  const el = $("#ov-compare"); if (!el) return;
  const snaps = loadSnaps().filter((x) => x.sig !== sig());
  if (state.compareId && !snaps.some((x) => x.id === state.compareId)) state.compareId = null;
  const savedHere = loadSnaps().some((x) => x.sig === sig());
  const fmt = (x) => `${new Date(x.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${x.dataset}${x.note ? ` · ${x.note}` : ""}`;
  el.innerHTML = `<span class="oc-label">Progress</span>
    ${snaps.length ? `<label class="ctl">Compare with <select id="compare-sel"><option value="">No comparison</option>${snaps.map((x) => `<option value="${x.id}" ${x.id === state.compareId ? "selected" : ""}>${esc(fmt(x))}</option>`).join("")}</select></label>`
      : `<span class="muted small">Save this audit, then compare the next one with it to see whether the gaps closed.</span>`}
    <button type="button" class="btn sm ${savedHere ? "ghost" : ""}" id="snap-save" ${savedHere ? "disabled" : ""}>${savedHere ? "Saved for comparison" : "Save this audit for comparison"}</button>
    ${snaps.length || savedHere ? `<button type="button" class="link-btn small" id="snap-manage">Manage</button>` : ""}`;
  const sel = $("#compare-sel");
  if (sel) sel.onchange = () => { state.compareId = sel.value || null; renderOverview(); };
  $("#snap-save").onclick = () => { const s = saveSnap(); toast(s ? "Audit saved in this browser for later comparison" : "Could not save in this browser"); renderCompare(); };
  const mg = $("#snap-manage");
  if (mg) mg.onclick = () => {
    const list = loadSnaps();
    el.insertAdjacentHTML("beforeend", `<div class="snap-list" id="snap-list">${list.map((x) => `<div class="snap-row"><span>${esc(fmt(x))}${x.sig === sig() ? " <b>(this audit)</b>" : ""}</span>
      <button type="button" class="btn sm ghost danger" data-del="${x.id}">Delete</button></div>`).join("")}<p class="muted small">Saved in this browser only, up to ${MAX_SNAPS}.</p></div>`);
    mg.remove();
    $("#snap-list").onclick = (e) => { const b = e.target.closest("[data-del]"); if (!b) return;
      storeSnaps(loadSnaps().filter((x) => x.id !== b.dataset.del)); if (state.compareId === b.dataset.del) state.compareId = null; renderOverview(); };
  };
}

/* One plain sentence per dimension, for the Summary cards. */
function dimSentence(r) {
  const d = state.data, worst = r.groups.find((g) => g.group === r.worst_group), ref = r.groups.find((g) => g.group === r.reference);
  if (!worst || !ref) return "Not enough people in each group to compare.";
  const checks = checksFor(r), flagged = checks.filter((c) => c.flag);
  if (r.flags.impact_ratio) return `<b>${esc(who(r.dim, worst.group))}</b> get top ratings <b>${r2(worst.impact_ratio)}×</b> as often as ${esc(who(r.dim, ref.group, false))}.`;
  if (flagged.length) return `Top ratings are shared fairly, but the ${esc(joinAnd(flagged.map((c) => c.name.toLowerCase())))} ${flagged.length > 1 ? "are above their limits" : "is above its limit"}.`;
  if (r.status === "warn") return `${esc(who(r.dim, worst.group))} are close to the fairness line (${r2(worst.impact_ratio)}×).`;
  return `All groups get top ratings at a similar rate${d.has_truth ? ", and strong performers are recognised alike" : ""}.`;
}

/* Summary: every dimension at a glance. */
function renderOverview() {
  const d = state.data;
  renderCompare();
  $("#ov-line").innerHTML = `Audit of AI recommendations · <b>${d.employees.toLocaleString()}</b> employees · ${d.dims.length} dimension${d.dims.length > 1 ? "s" : ""} compared${d.settings.dept !== "All" ? ` · ${esc(d.settings.dept)} only` : ""}`;
  const rows = d.dims.map((r, i) => {
    const c = checksFor(r), live = c.filter((x) => !x.na), nf = live.filter((x) => x.flag).length;
    return { r, i, c, live, nf, worst: r.groups.find((g) => g.group === r.worst_group) };
  });
  const biased = rows.filter((x) => x.r.flags.impact_ratio), other = rows.filter((x) => !x.r.flags.impact_ratio && x.nf);
  const watch = rows.filter((x) => !x.nf && x.r.status === "warn"), nDims = rows.filter((x) => x.nf).length;
  const cls = biased.length ? "bad" : other.length ? "warn" : "ok";
  const pillText = { bad: "Possible bias found", warn: "Checks to review", ok: "No bias signals" }[cls];
  const nOther = rows.length - biased.length;
  const head = cls === "ok" ? `No check flagged in ${rows.length} dimension${rows.length > 1 ? "s" : ""}`
    : biased.length ? `Possible bias in ${biased.length} of ${rows.length} dimension${rows.length > 1 ? "s" : ""}`
    : `${other.length} of ${rows.length} dimension${rows.length > 1 ? "s" : ""} to review`;
  const lead = {
    bad: `The AI recommends top ratings for some groups less than ${Math.round(d.settings.thr * 100)}% as often as for the most-favoured group, the four-fifths line.`,
    warn: "No group falls below the four-fifths line, but some checks are above their thresholds.",
    ok: `Every group gets top ratings at a similar rate${d.has_truth ? ", and strong performers are recognised alike" : ""}.`,
  }[cls];
  const focus = (biased.length ? biased : other).slice(0, 3);
  const groupCard = (x) => `<button type="button" class="vg ${x.r.flags.impact_ratio ? "bad" : "warn"}" data-i="${x.i}">
      <span class="vg-num">${r2(x.r.worst_di)}</span><span class="vg-name">${esc(gname(x.r.worst_group, x.r.dim))}</span>
      <span class="vg-sub">${esc(label(x.r.dim))} · disparate impact ratio</span></button>`;
  const raters = ((d.manager_check || {}).findings || []).filter((f) => f.flag);
  const also = [
    ...raters.map((f) => `<a href="#" class="also-mgr" data-dim="${esc(f.dim)}">${esc(who(f.dim, f.group))} rated by ${esc(f.manager.toLowerCase())} managers: lower manager-judged scores</a>`),
    ...other.filter((x) => biased.length).map((x) => `${esc(label(x.r.dim))}: ${joinAnd(x.c.filter((c) => c.flag).map((c) => c.name.toLowerCase()))}`),
    ...watch.map((x) => `${esc(gname(x.r.worst_group, x.r.dim))} to monitor (${r2(x.r.worst_di)})`),
  ];
  $("#ov-banner").className = `verdict-hero ${cls}`;
  $("#ov-banner").innerHTML = `<div class="vh-main">
      <span class="vh-pill"><span class="b-icon" aria-hidden="true">${cls === "ok" ? "✓" : "!"}</span>${pillText}</span>
      <h2>${head}</h2><p>${lead}</p></div>
    ${focus.length ? `<div class="vh-side"><div class="vh-label">${biased.length ? "Most affected" : "Flagged"}</div><div class="vh-groups">${focus.map(groupCard).join("")}</div>
      ${also.length ? `<p class="vh-also"><b>Also check</b> ${also.join(" · ")}</p>` : ""}</div>` : ""}`;
  $$("#ov-banner .vg").forEach((b) => (b.onclick = () => goDim(+b.dataset.i)));
  $$("#ov-banner .also-mgr").forEach((a) => (a.onclick = (e) => { e.preventDefault(); const i = d.dims.findIndex((x) => x.dim === a.dataset.dim); if (i >= 0) goDim(i); }));

  $("#dim-summary").innerHTML = rows.map((x) => {
    const st = x.r.flags.impact_ratio ? ["bad", "Possible bias"] : x.nf ? ["warn", "Review"] : x.r.status === "warn" ? ["warn", "Monitor"] : ["okb", "No bias signal"];
    const g = visible(x.r), ref = g.find((y) => y.group === x.r.reference) || g[0];
    const line = ref.selection_rate * d.settings.thr, max = Math.max(line, ...g.map((y) => y.selection_rate)) * 1.12 || 1;
    const prev = baseDim(x.r.dim);
    const bars = g.map((y) => { const p = prev && prev.groups.find((q) => q.group === y.group);
      return `<div class="mb-row"><span class="mb-name">${esc(gname(y, x.r.dim))}</span>
        <span class="mb-track"><span class="mb-bar" style="width:${(y.selection_rate / max * 100).toFixed(1)}%;background:${y.status === "bad" ? "var(--st-bad)" : "var(--bar)"}"></span>${p ? `<span class="mb-prev" style="left:${(Math.min(p.sel, max) / max * 100).toFixed(1)}%" title="${esc(baseLabel())}: ${pct(p.sel)}"></span>` : ""}</span>
        <span class="mb-val">${pct(y.selection_rate)}${p ? deltaChip(y.selection_rate - p.sel) : ""}</span></div>`; }).join("");
    return `<article class="dcard ${st[0]}" data-i="${x.i}" tabindex="0" role="button" aria-label="${esc(label(x.r.dim))}: ${st[1]}. Open">
      <header><h3>${esc(label(x.r.dim))}</h3><span class="pill ${st[0]}"><span class="dot ${st[0]}"></span>${st[1]}</span></header>
      <p class="dc-say">${dimSentence(x.r)}</p>${trendLine(x.r)}
      <div class="mb${prev ? " cmp" : ""}"><div class="mb-cap">Share given a top rating by the AI · dashed line = fairness line</div>${bars}
        <span class="mb-line" style="left:calc(var(--mb-name) + (100% - var(--mb-name) - var(--mb-val)) * ${(line / max).toFixed(4)})" title="Fairness line: ${pct(line)}"></span></div>
      <footer>Open ${esc(label(x.r.dim).toLowerCase())} <span aria-hidden="true">›</span></footer>
    </article>`;
  }).join("");
  $$("#dim-summary [data-i]").forEach((el) => {
    const open = () => goDim(+el.dataset.i);
    el.onclick = open; el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
  });

  const t = d.options.thresholds, pp = (x) => (x * 100).toFixed(0);
  const thr = { parity: `Flag above ${pp(t.parity)} pts`, impact: `Flag below ${t.impact_ratio.toFixed(2)}`, tpr: `Flag above ${pp(t.equalised_odds)} pts`, fpr: `Flag above ${pp(t.equalised_odds)} pts` };
  $("#how-grid").innerHTML = CHECKS.map((c) => `<div class="how-item"><span class="cdot okb"></span><div><b>${c.name}</b><p>${c.q}</p><span class="muted small">${c.note ? `${c.note[0].toUpperCase() + c.note.slice(1)} · ` : ""}${thr[c.key]}</span></div></div>`).join("");
}

/* Group details: one dimension, its four checks, then the charts behind them. */
function renderDetail() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const t = d.options.thresholds;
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
    text = `No group falls below the ${t.impact_ratio.toFixed(2)} line, but the ${joinAnd(live.filter((c) => c.flag).map((c) => c.name.toLowerCase()))} ${nf > 1 ? "are above their limits" : "is above its limit"}.`;
  } else {
    text = `No check is flagged for ${label(r.dim).toLowerCase()}.`;
  }
  $("#gd-banner").className = `banner ${cls}`;
  $("#gd-banner").innerHTML = `<span class="b-icon" aria-hidden="true">${cls === "ok" ? "✓" : "!"}</span><p>${text}</p>`;
  $("#check-strip").innerHTML = `<span class="cs-label">The four checks</span>` + checks.map((c) => { const [k, l] = checkState(c);
    return `<span class="cs-item ${k}" tabindex="0" data-tip="${esc(`<b>${c.name}</b>${c.note ? ` (${c.note})` : ""}<br>${c.q}<br>Value ${c.value} · limit ${c.thr}`)}"><span class="dot ${k}"></span>${c.name}<b>${c.value}</b><span class="cs-st">${l}</span></span>`; }).join("");
  const small = r.groups.filter((g) => g.status === "small");
  $("#ov-small").innerHTML = small.length ? `<div class="note-box warn-note">${small.map((g) => g.suppressed
      ? `${esc(gname(g))} has fewer than ${d.options.min_show} people: figures hidden to protect individuals.`
      : `${esc(gname(g))} (n = ${g.n}) is below the minimum group size of ${d.options.min_n}: shown, not flagged.`).join("<br>")}</div>` : "";
}

/* Re-render everything that depends on the selected dimension. */
function renderDimViews() { renderNavDims(); renderControls(); renderOverview(); renderDetail(); renderGroups(); }
function renderControls() {
  const d = state.data, o = d.options;
  $("#top-select").innerHTML = o.top_options.map((v) => `<option ${v === d.settings.top ? "selected" : ""}>${esc(v)}</option>`).join("");
  $("#dept-ctl").hidden = !o.dept_column;
  // Say so whenever a threshold is not at its default: it changes every page and the AI report.
  const df = d.defaults || {}, st = d.settings, ch = [];
  if (df.thr != null && Math.abs(st.thr - df.thr) > 1e-6) ch.push(`fairness line ${Math.round(st.thr * 100)}%`);
  if (df.parity_thr != null && Math.abs(st.parity_thr - df.parity_thr) > 1e-6) ch.push(`gap limit ${Math.round(st.parity_thr * 100)} pts`);
  if (df.eo_thr != null && Math.abs(st.eo_thr - df.eo_thr) > 1e-6) ch.push(`performer-gap limit ${Math.round(st.eo_thr * 100)} pts`);
  if (df.min_n != null && st.min_n !== df.min_n) ch.push(`minimum group ${st.min_n}`);
  const tc = $("#thr-changed");
  tc.hidden = !ch.length;
  if (ch.length) { tc.innerHTML = `<span class="dot warn"></span>Changed from defaults: ${esc(ch.join(", "))} <b>Reset</b>`; tc.title = "Reset every threshold to its default"; }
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
    ["Function", d.settings.dept === "All" ? "All functions" : esc(d.settings.dept)],
    ["Fairness thresholds", `Disparate impact ratio ${d.settings.thr.toFixed(2)} (four-fifths rule) · statistical parity difference ${pp(t.parity)} points · equal opportunity and false positive rate differences ${pp(t.equalised_odds)} points`],
    ["Small groups", `Fewer than ${o.min_n} people: not judged · fewer than ${o.min_show}: hidden`],
  ];
  $("#ov-config").innerHTML = `<table class="data config"><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;
}


/* Draw charts at the width they are shown, so text stays readable on phones. */
function chartW(sel) { const el = $(sel); const w = el && el.clientWidth ? el.clientWidth : 1000; return Math.round(Math.min(1000, Math.max(380, w))); }
function renderGroups() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const view = $("#view-groups");
  view.classList.toggle("anim", !!state.animate && !view.hidden);   // grow the charts in when a page opens or the data changes
  if (!view.hidden) state.animate = false;
  if (state.pin && !r.groups.some((g) => g.group === state.pin)) state.pin = null;
  const flagged = r.groups.filter((g) => g.status === "bad"), chance = flagged.filter((g) => !g.significant);
  $("#readout").innerHTML = flagged.length
    ? `${esc(joinAnd(flagged.map((g) => who(r.dim, g.group))))} fall short of the dashed fairness line (${Math.round(d.settings.thr * 100)}% of the best-treated group's rate).${chance.length ? ` For ${esc(joinAnd(chance.map((g) => gname(g))))} the gap could be chance.` : ""}`
    : `Every group reaches the dashed fairness line (${Math.round(d.settings.thr * 100)}% of the best-treated group's rate).`;
  $("#dim-chart").innerHTML = `<div class="chart">${chartRates(r, chartW("#dim-chart"))}</div>${hiddenNote(r)}`;
  const src = ((d.ref_sources || {})[d.settings.ref_source] || "the reference rating").toLowerCase();
  $("#odds-explain").innerHTML = d.has_truth
    ? `Take the people ${esc(src)} rates as top performers. What share of them does the AI also recommend for a top rating? The bars should be about the same.`
    : "Needs a reference rating column.";
  $("#odds-caveat").textContent = d.has_truth ? refCaveat() : "";
  $("#p-odds").innerHTML = d.has_truth ? `<div class="chart">${chartTpr(r, chartW("#p-odds"))}</div>` : `<div class="note-box">Add a reference rating to the file to answer this question.</div>`;
  const fn = funcGaps(r);
  $("#func-read").innerHTML = fn ? fn.read : "";
  $("#p-func").innerHTML = fn ? `<div class="chart">${chartFunc(r, fn, chartW("#p-func"))}</div>`
    : `<div class="note-box">${d.settings.dept !== "All" ? "Showing one function only: set Function to All functions to compare functions." : "Needs a function or department column in the data."}</div>`;
  const srcs = r.gap_sources || {};
  $("#src-read").innerHTML = sourcesReadout(r, srcs);
  $("#p-src").innerHTML = Object.keys(srcs).length ? `<div class="chart">${chartSources(r, srcs, chartW("#p-src"))}</div>${tableInputs(r, srcs)}`
    : `<div class="note-box">${d.rating_method ? "No group has enough people to split its score gap." : "Add the input scores the rating is built from (for example kpi_score, competency_score, behaviour_score) and an AI recommendation score to see where a gap arises."}</div>`;
  renderManager(r);
  $("#dim-table").innerHTML = `<div class="table-wrap">${tableDim(r)}</div>`;
  const wMore = Math.max(380, chartW("#dim-chart"));
  $("#p-mix").innerHTML = d.has_bands ? `<div class="chart">${chartMix(r, wMore)}</div>` : "";
  $("#p-scores").innerHTML = d.has_scores ? `<div class="chart">${chartScores(r, wMore)}</div>` : "";
  applyPin();
  makeRowsFocusable($("#view-groups"));
  bindLiveThr(r);
}

/* Click a group in any chart to keep it highlighted across the page; click again (or the chip) to clear. */
function applyPin() {
  const view = $("#view-groups"), pin = state.pin;
  view.classList.toggle("pinned", !!pin);
  $$("[data-g]", view).forEach((el) => { el.classList.toggle("on", !!pin && el.dataset.g === pin); if (el.matches("g.pick")) el.setAttribute("aria-pressed", el.classList.contains("on") ? "true" : "false"); });
  let chip = $("#pin-chip");
  if (!chip) { chip = document.createElement("button"); chip.id = "pin-chip"; chip.type = "button"; chip.className = "pin-chip"; $("#check-strip").after(chip);
    chip.addEventListener("click", () => { state.pin = null; applyPin(); }); }
  chip.hidden = !pin;
  if (pin) chip.innerHTML = `Highlighting <b>${esc(gname(pin))}</b> in every chart <span aria-hidden="true">✕</span>`;
}

/* The slider above chart 1 moves the fairness line and recolours the bars while you drag; letting go re-runs the audit. */
function bindLiveThr(r) {
  const inp = $("#live-thr"), svg = $("#dim-chart .rates-svg");
  if (!inp || !svg) return;
  const LAB = +svg.dataset.lab, pw = +svg.dataset.pw, max = +svg.dataset.max, ref = +svg.dataset.ref;
  inp.addEventListener("input", () => {
    const v = +inp.value, line = ref * v, x = LAB + Math.min(1, line / max) * pw;
    $("#live-thr-out").textContent = `${Math.round(v * 100)}%`;
    $$(".fl-line", svg).forEach((l) => { l.setAttribute("x1", x); l.setAttribute("x2", x); });
    const lab = $(".fl-label", svg); lab.setAttribute("x", x); lab.textContent = `Fairness line ${pct(line)}`;
    $(".fl-zone", svg).setAttribute("width", Math.max(0, x - LAB));
    $$(".bar-ai", svg).forEach((b) => { b.style.fill = b.dataset.small === "1" ? "var(--bar-small)" : +b.dataset.rate < line ? "var(--st-bad)" : "var(--bar)"; });
  });
  inp.addEventListener("change", () => {
    state.thr = +inp.value; state.animate = true;
    $("#thr").value = state.thr; $("#thr-out").textContent = state.thr.toFixed(2);
    scheduleRun(0);
  });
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
    <tbody>${body.map((r) => `<tr>${r.filter((_, i) => keep[i]).map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div><p class="scroll-hint" hidden></p>`;
  requestAnimationFrame(() => {   // wide files: say that the table scrolls sideways
    const w = $("#dc-preview .table-wrap"), hint = $("#dc-preview .scroll-hint");
    if (w && hint && w.scrollWidth > w.clientWidth + 4) { hint.hidden = false; hint.textContent = `Scroll sideways to see all ${keep.filter(Boolean).length} columns →`; }
  });
}
async function downloadAudited() {
  const text = await previewText();
  if (!text) return;
  const rows = parseCSV(text), keep = rows[0].map((h) => !PERSONAL_RE.test(h.trim()));
  // CSV-injection guard: a text cell starting with = + - @ (and not a plain number) gets an apostrophe first.
  const safe = (v) => { v = String(v ?? ""); return /^[=+\-@\t\r]/.test(v) && !/^[-+]?\d+(\.\d+)?$/.test(v) ? `'${v}` : v; };
  const q = (v) => { v = safe(v); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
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
  if (d.has_scores) t += `<br>AI-assisted rating vs reference ${pts(g.score_gap)}`;
  return t;
}

/* Value label at the end of a bar; moved inside the bar when it would collide with a dashed threshold line. */
function valLabel(xEnd, xLine, y, text, barW) {
  const clash = xLine > xEnd - 4 && xLine < xEnd + 8 + text.length * 7;
  return clash && barW > 50 ? `<text x="${xEnd - 6}" y="${y}" text-anchor="end" dominant-baseline="middle" class="in-bar">${text}</text>`
    : `<text x="${xEnd + 6}" y="${y}" dominant-baseline="middle" class="ink">${text}</text>`;
}
const STATUS_FILL = { bad: "var(--st-bad)", warn: "var(--bar)", ok: "var(--bar)", small: "var(--bar-small)" };
const KEY_AI = `<span><span class="sw" style="background:var(--bar)"></span>AI recommendation</span>`;
const KEY_BAD = `<span><span class="sw" style="background:var(--st-bad)"></span>Below the fairness line</span>`;
function keyRef() { return `<span><span class="sw" style="background:var(--bar-ref)"></span>${state.data.settings.ref_source === "manager" ? "Manager's rating" : "Independent assessment"}</span>`; }
/* Round axis steps: 5, 10, 20 or 25 points. */
function niceTicks(max) {
  const step = [0.05, 0.1, 0.2, 0.25].find((st) => max / st <= 5) || 0.25, out = [];
  for (let t = 0; t <= max + 1e-9; t += step) out.push(+t.toFixed(4));
  return out;
}
function niceTop(v) { const st = [0.05, 0.1, 0.2, 0.25].find((s) => (v * 1.08) / s <= 5) || 0.25; return Math.min(1, Math.ceil((v * 1.08) / st) * st); }
function gridX(tk, sx, y1, y2, fmt) {
  return tk.map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${y1}" y2="${y2}"/><text x="${sx(t)}" y="${y2 + 16}" text-anchor="middle" class="axis-t">${fmt(t)}</text>`).join("");
}
const refName = () => (state.data.settings.ref_source === "manager" ? "Manager's rating" : "Independent assessment");
const KEY_TICK = () => `<span><span class="sw tick"></span>${refName()}</span>`;
const KEY_ZONE = `<span><span class="sw zone"></span>Below the fairness line</span>`;

/* Question 1: one bar per group (AI), a tick for the reference rating, and the zone below the fairness line shaded. */
function chartRates(r, W) {
  const d = state.data, g = visible(r), truth = d.has_truth, LAB = W < 640 ? 100 : 124, PADR = 56;
  const ref = g.find((x) => x.group === r.reference), line = ref.selection_rate * d.settings.thr;
  const max = niceTop(Math.max(line, ...g.map((x) => x.selection_rate), ...(truth ? g.map((x) => x.mgmt_rate || 0) : [0])));
  const bh = 22, rowH = truth ? bh + 34 : bh + 24, top = 34;
  const H = top + g.length * rowH, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw, yEnd = H - 8;
  let s = `<rect x="${LAB}" y="${top - 12}" width="${sx(line) - LAB}" height="${yEnd - top + 12}" class="zone fl-zone"/>`;
  s += gridX(niceTicks(max), sx, top - 12, yEnd, (t) => `${Math.round(t * 100)}%`);
  g.forEach((x, i) => {
    const y0 = top + i * rowH, tip = esc(tipGroup(r, x)), xe = sx(x.selection_rate);
    s += `<g class="row pick" data-row="${esc(x.group)}" data-g="${esc(x.group)}" style="--i:${i}">`;
    s += `<rect class="hit" x="0" y="${y0 - 6}" width="${W}" height="${rowH - 4}" data-tip="${tip}"/>`;
    s += `<text x="${LAB - 14}" y="${y0 + bh / 2 - 7}" text-anchor="end" dominant-baseline="middle" class="ink lbl">${esc(gname(x))}${x.status === "small" ? " *" : ""}</text>
          <text x="${LAB - 14}" y="${y0 + bh / 2 + 10}" text-anchor="end" dominant-baseline="middle" class="axis-t">${x.n} people</text>`;
    s += `<path d="${barPath(LAB, y0, xe - LAB, bh, 5)}" class="grow bar-ai" data-rate="${x.selection_rate}" data-small="${x.status === "small" ? 1 : 0}" style="fill:${STATUS_FILL[x.status] || STATUS_FILL.ok}" data-tip="${tip}"/>`;
    const xt0 = truth && x.mgmt_rate != null ? sx(x.mgmt_rate) : null;
    const tickHits = xt0 != null && xt0 > xe - 52 && xt0 < xe + 4;   // the tick would cut through a label inside the bar end
    s += xe - LAB > 56 && !tickHits
      ? `<text x="${xe - 9}" y="${y0 + bh / 2}" text-anchor="end" dominant-baseline="middle" class="in-bar val fade">${pct(x.selection_rate)}</text>`
      : `<text x="${Math.max(xe, xt0 || 0) + 9}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink val fade">${pct(x.selection_rate)}</text>`;
    if (truth && x.mgmt_rate != null) {
      const xt = sx(x.mgmt_rate);
      s += `<rect x="${xt - 1.5}" y="${y0 - 4}" width="3" height="${bh + 8}" rx="1.5" class="ref-tick pop" data-tip="${tip}"/>`;
      s += `<text x="${xt}" y="${y0 + bh + 15}" text-anchor="middle" class="axis-t fade">${pct(x.mgmt_rate)}</text>`;
    }
    s += `</g>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 12}" y2="${yEnd}"/>`;
  s += `<line class="ref fl-line" x1="${sx(line)}" x2="${sx(line)}" y1="${top - 16}" y2="${yEnd}"/>
        <text x="${sx(line)}" y="${top - 22}" text-anchor="middle" class="ink small-b fl-label">Fairness line ${pct(line)}</text>`;
  const thrPct = Math.round(d.settings.thr * 100);
  return `<div class="chart-top"><div class="key">${KEY_AI}${truth ? KEY_TICK() : ""}${KEY_ZONE}<span class="key-hint">Click a group to highlight it in every chart</span></div>
      <label class="live-thr" title="Drag to move the fairness line. The audit re-runs when you let go.">Fairness line at
        <input type="range" id="live-thr" min="0.6" max="0.95" step="0.01" value="${d.settings.thr}" aria-label="Fairness line, as a share of the best-treated group's rate">
        <output id="live-thr-out">${thrPct}%</output> of ${esc(gname(ref))}</label></div>
    <svg viewBox="0 0 ${W} ${H + 18}" class="rates-svg" data-lab="${LAB}" data-pw="${pw}" data-max="${max}" data-ref="${ref.selection_rate}" role="img" aria-label="Share of each group the AI recommends for a top rating${truth ? ", with the reference rating marked" : ""}">${s}</svg>`;
}

/* Question 2: of the strong performers (per the reference rating), the share the AI also recommends.
   The faint segment after each bar is the shortfall against the best group. */
function chartTpr(r, W) {
  const d = state.data, g = visible(r).filter((x) => x.tpr != null), narrow = W < 640, LAB = narrow ? 100 : 124, PADR = narrow ? 110 : 210, thr = d.options.thresholds.equalised_odds;
  if (!g.length) return `<div class="note-box">No strong performers to compare.</div>`;
  const bestG = g.reduce((a, b) => (b.tpr > a.tpr ? b : a)), best = bestG.tpr;
  const bh = 22, rowH = bh + 22, top = 10, H = top + g.length * rowH, pw = W - LAB - PADR, sx = (v) => LAB + (v || 0) * pw, yEnd = H - 8;
  let s = gridX(niceTicks(1), sx, top - 6, yEnd, (t) => `${Math.round(t * 100)}%`);
  let anyBad = false;
  g.forEach((x, i) => {
    const y0 = top + i * rowH, short = best - x.tpr, bad = x.status !== "small" && short > thr, xe = sx(x.tpr);
    anyBad = anyBad || bad;
    const strong = x.tp != null ? x.tp + x.fn : null;
    const tip = esc(`<b>${gname(x)}</b><br>${strong != null ? `${x.tp} of ${strong} strong performers` : pct(x.tpr, 1) + " of strong performers"} recommended for a top rating<br>Others recommended anyway: ${x.fp != null ? `${x.fp} of ${x.fp + x.tn}` : pct(x.fpr, 1)}`);
    s += `<g class="row pick" data-row="${esc(x.group)}" data-g="${esc(x.group)}" style="--i:${i}">`;
    s += `<rect class="hit" x="0" y="${y0 - 6}" width="${W}" height="${rowH - 4}" data-tip="${tip}"/>`;
    s += `<text x="${LAB - 14}" y="${y0 + bh / 2}" text-anchor="end" dominant-baseline="middle" class="ink lbl">${esc(gname(x))}${x.status === "small" ? " *" : ""}</text>`;
    if (short > 0.005) s += `<path d="${barPath(xe - 6, y0, sx(best) - xe + 6, bh, 5)}" class="${bad ? "gap-bad" : "gap-ok"} grow-late" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, xe - LAB, bh, 5)}" class="grow" style="fill:${bad ? "var(--st-bad)" : "var(--bar)"}" data-tip="${tip}"/>`;
    const xl = sx(best) + 10;
    s += `<text x="${xl}" y="${y0 + bh / 2}" dominant-baseline="middle" class="fade"><tspan class="ink val">${pct(x.tpr)}</tspan>${narrow
      ? (short > 0.005 ? `<tspan class="${bad ? "ink small-b" : "axis-t"}" dx="8">−${Math.round(short * 100)} ${Math.round(short * 100) === 1 ? "pt" : "pts"}</tspan>` : "")
      : `${strong != null ? `<tspan class="axis-t" dx="5">of ${strong}</tspan>` : ""}${short > 0.005
      ? `<tspan class="${bad ? "ink small-b" : "axis-t"}" dx="10">${Math.round(short * 100)} ${Math.round(short * 100) === 1 ? "pt" : "pts"} below ${esc(gname(bestG))}</tspan>` : `<tspan class="axis-t" dx="10">highest</tspan>`}`}</text></g>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${yEnd}"/>`;
  return `<div class="key">${KEY_AI}<span><span class="sw gapk"></span>Shortfall against the highest group</span>${anyBad ? `<span><span class="sw" style="background:var(--st-bad)"></span>More than ${Math.round(thr * 100)} pts short</span>` : ""}</div>
    <svg viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="Share of strong performers the AI recommends for a top rating, by group">${s}</svg>`;
}

/* Question 3: per function, the gap between the groups with the highest and lowest AI top-rating rate. */
function funcGaps(r) {
  const d = state.data, h = r.heatmap;
  if (!h) return null;
  const rows = [], few = [];
  h.rows.forEach((fn) => {
    const cells = h.cols.map((c) => ({ c, ...(h.cells[`${fn}|${c}`] || { n: 0, rate: null }) })).filter((x) => x.rate != null);
    if (cells.length < 2) { few.push(fn); return; }
    const hi = cells.reduce((a, b) => (b.rate > a.rate ? b : a)), lo = cells.reduce((a, b) => (b.rate < a.rate ? b : a));
    rows.push({ fn, gap: hi.rate - lo.rate, hi, lo });
  });
  rows.sort((a, b) => b.gap - a.gap);
  const thr = d.options.thresholds.parity, big = rows.filter((x) => x.gap > thr);
  const read = rows.length
    ? (big.length ? `The gap between the highest- and lowest-rated group in each function. Largest in <b>${esc(rows[0].fn)}</b>: ${esc(shortName(r.dim, rows[0].lo.c))} ${pct(rows[0].lo.rate)} vs ${esc(shortName(r.dim, rows[0].hi.c))} ${pct(rows[0].hi.rate)}.`
                  : `The gap between the highest- and lowest-rated group in each function. No function has a gap above ${Math.round(thr * 100)} points.`)
    : "";
  return rows.length ? { rows, few, thr, read } : null;
}
/* Question 3: per function, a dot for the lowest- and the highest-rated group, joined by a line. */
function chartFunc(r, fn, W) {
  const narrow = W < 640, LAB = narrow ? 100 : 124, rowH = 36, top = 12, rows = fn.rows;
  // Right-hand column: gap plus "Group a% · Group b%". Size it to the longest line (about 6.6 px per character at 11.5 px).
  const detailLen = Math.max(...rows.map((x) => `${shortName(r.dim, x.lo.c)} ${pct(x.lo.rate)} · ${shortName(r.dim, x.hi.c)} ${pct(x.hi.rate)}`.length));
  const showDetail = !narrow && 18 + 64 + detailLen * 6.6 < W * 0.42;
  const PADR = narrow ? 76 : showDetail ? Math.ceil(18 + 74 + detailLen * 6.6) : 96;
  const max = niceTop(Math.max(...rows.map((x) => x.hi.rate)));
  const H = top + rows.length * rowH, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw, yEnd = H - 6;
  let s = gridX(niceTicks(max), sx, top - 8, yEnd, (t) => `${Math.round(t * 100)}%`);
  rows.forEach((x, i) => {
    const y = top + i * rowH + rowH / 2 - 6, bad = x.gap > fn.thr, x1 = sx(x.lo.rate), x2 = sx(x.hi.rate);
    const lo = shortName(r.dim, x.lo.c), hi = shortName(r.dim, x.hi.c);
    const tip = esc(`<b>${x.fn}</b><br>${lo}: ${pct(x.lo.rate, 1)} of ${x.lo.n} given a top rating<br>${hi}: ${pct(x.hi.rate, 1)} of ${x.hi.n}<br>Gap ${(x.gap * 100).toFixed(1)} pts`);
    s += `<g class="row" data-row="${esc(x.fn)}" style="--i:${i}"><rect class="hit" x="0" y="${y - rowH / 2 + 2}" width="${W}" height="${rowH - 4}" data-tip="${tip}"/>`;
    if (i % 2 === 0) s += `<rect x="${LAB}" y="${y - rowH / 2 + 2}" width="${pw}" height="${rowH - 4}" rx="4" class="band"/>`;
    s += `<text x="${LAB - 14}" y="${y}" text-anchor="end" dominant-baseline="middle" class="ink lbl">${esc(x.fn)}</text>`;
    s += `<line x1="${x1}" x2="${Math.max(x2, x1 + 0.5)}" y1="${y}" y2="${y}" class="${bad ? "db-bad" : "db-ok"} grow-late"/>`;
    s += `<circle cx="${x2}" cy="${y}" r="6.5" class="dot-hi pop-late" data-g="${esc(x.hi.c)}" data-tip="${tip}"/>`;
    s += `<circle cx="${x1}" cy="${y}" r="6.5" style="fill:${bad ? "var(--st-bad)" : "var(--bar)"}" class="dot-lo pop" data-g="${esc(x.lo.c)}" data-tip="${tip}"/>`;
    s += `<text x="${LAB + pw + 18}" y="${y}" dominant-baseline="middle" class="fade"><tspan class="${bad ? "ink small-b" : "ink"}">${(x.gap * 100).toFixed(1)} pts</tspan>${showDetail ? `<tspan class="axis-t" dx="10">${esc(lo)} ${pct(x.lo.rate)} · ${esc(hi)} ${pct(x.hi.rate)}</tspan>` : ""}</text></g>`;
  });
  s += `<text x="${LAB + pw + 18}" y="${top - 2}" class="axis-t">Gap</text>`;
  return `<div class="key"><span><span class="sw dotk"></span>Lowest-rated group</span><span><span class="sw dotk hi"></span>Highest-rated group</span><span><span class="sw" style="background:var(--st-bad)"></span>Gap above ${Math.round(fn.thr * 100)} pts</span></div>
    <svg viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="AI top-rating rate of the lowest- and highest-rated group in each function">${s}</svg>
    ${fn.few.length ? `<p class="hint">Not shown, too few people to compare: ${esc(joinAnd(fn.few))}.</p>` : ""}`;
}

function chartScores(r, W) {
  const d = state.data, g = visible(r), LAB = 150, PADR = 60;
  if (!d.has_scores) return `<h3>AI recommendation vs reference rating</h3><div class="note-box">Needs both an AI recommendation score and a reference score.</div>`;
  const bh = 14, gap = 3, rowH = 2 * bh + gap + 22, top = 8, H = top + g.length * rowH + 24, pw = W - LAB - PADR - 120, sx = (v) => LAB + ((v || 0) / 100) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t * 100)}" x2="${sx(t * 100)}" y1="${top - 4}" y2="${H - 22}"/><text x="${sx(t * 100)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${x.group}</b><br>Average AI recommendation ${x.ai_avg.toFixed(1)}<br>Average reference rating ${x.mgmt_avg.toFixed(1)}<br>Difference ${pts(x.score_gap)}`);
    s += `<g class="row pick" data-row="${esc(x.group)}" data-g="${esc(x.group)}" style="--i:${i}">` + rowLabel(x, y0 + bh - 2, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 4}" width="${pw + PADR}" height="${rowH - 10}" data-tip="${tip}"/>`;
    const diff = x.ai_avg - x.mgmt_avg;
    s += `<path d="${barPath(LAB, y0, sx(x.ai_avg) - LAB, bh)}" class="grow" style="fill:var(--bar)" data-tip="${tip}"/><text x="${sx(x.ai_avg) + 6}" y="${y0 + bh / 2}" dominant-baseline="middle"><tspan class="ink val">${x.ai_avg.toFixed(1)}</tspan>${Math.abs(diff) >= 0.5 ? `<tspan class="${diff <= -2 ? "ink small-b" : "axis-t"}" dx="8">${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)} vs reference</tspan>` : ""}</text>`;
    s += `<path d="${barPath(LAB, y1, sx(x.mgmt_avg) - LAB, bh)}" class="grow" style="fill:var(--bar-ref)" data-tip="${tip}"/><text x="${sx(x.mgmt_avg) + 6}" y="${y1 + bh / 2}" dominant-baseline="middle">${x.mgmt_avg.toFixed(1)}</text></g>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 4}" y2="${H - 22}"/>`;
  return `<h3 class="sub-h">Average score out of 100</h3><p class="sub">A shorter dark bar than light bar means the AI scores the group lower than the reference rating does.</p>
    <div class="key">${KEY_AI}${keyRef()}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI recommendation and reference scores by group">${s}</svg>`;
}

/* Where a group's AI-assisted rating gap arises: the part its input scores explain (each input's gap x weight) and
   the part added by the AI. Bars grow left for a gap against the group, right for one in its favour. */
function sourcesReadout(r, srcs) {
  const e = Object.entries(srcs).filter(([, v]) => v.main !== "none").sort((a, b) => Math.abs(b[1].ai_gap) - Math.abs(a[1].ai_gap))[0];
  if (!e) return Object.keys(srcs).length ? `No group's average AI-assisted rating differs from ${esc(who(r.dim, r.reference, false))}'s by 1 point or more.` : "";
  const [g, v] = e, gW = who(r.dim, g), refW = who(r.dim, r.reference, false);
  const base = `The AI-assisted rating for ${esc(who(r.dim, g, false))} is ${pts(v.ai_gap).replace(" pts", " points")} against ${esc(refW)} on average.`;
  if (v.main === "ai") return `${base} <b>${pts(v.from_ai).replace(" pts", " points")} of that is added by the AI</b>: their input scores are about the same (${pts(v.from_inputs)}), so the inputs don't explain it.`;
  if (v.main === "inputs") return `${base} <b>Most of it comes from the input scores</b>, led by ${esc(v.lead)} (${esc(v.lead_scored_by.toLowerCase())}), not added by the AI.`;
  return `${base} Part comes from the input scores (led by ${esc(v.lead)}) and part is added by the AI.`;
}
function chartSources(r, srcs, W) {
  const rows = Object.entries(srcs), LAB = 150, PADR = 16, bh = 14, gap = 3, rowH = 2 * bh + gap + 20, top = 8;
  const H = top + rows.length * rowH + 24, pw = W - LAB - PADR;
  const m = Math.max(3, ...rows.flatMap(([, v]) => [Math.abs(v.from_inputs), Math.abs(v.from_ai)])) * 1.15;
  const x0 = LAB + pw / 2, sx = (v) => (v / m) * (pw / 2);
  let s = [-m, -m / 2, 0, m / 2, m].map((t) => `<line class="grid" x1="${x0 + sx(t)}" x2="${x0 + sx(t)}" y1="${top - 4}" y2="${H - 22}"/><text x="${x0 + sx(t)}" y="${H - 6}" text-anchor="middle">${t > 0 ? "+" : t < 0 ? "−" : ""}${Math.abs(t).toFixed(1)}</text>`).join("");
  rows.forEach(([g, v], i) => {
    const grp = r.groups.find((x) => x.group === g) || { group: g, n: 0 };
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${g}</b> vs ${r.reference}<br>AI-assisted rating gap ${pts(v.ai_gap)}<br>From input scores ${pts(v.from_inputs)}<br>Added by the AI ${pts(v.from_ai)}<br>${v.where}`);
    s += `<g class="row pick" data-row="${esc(g)}" data-g="${esc(g)}" style="--i:${i}">` + rowLabel(grp, y0 + bh - 2, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 4}" width="${pw}" height="${rowH - 10}" data-tip="${tip}"/>`;
    [[v.from_inputs, y0, "var(--bar-ref)"], [v.from_ai, y1, v.from_ai <= -1 ? "var(--st-bad)" : "var(--bar)"]].forEach(([val, y, fill]) => {
      const w = Math.abs(sx(val));
      s += val < 0 ? `<path d="${barPathLeft(x0 - w, y, w, bh)}" class="grow" style="fill:${fill}" data-tip="${tip}"/><text x="${x0 - w - 6}" y="${y + bh / 2}" text-anchor="end" dominant-baseline="middle" class="ink">${pts(val)}</text>`
        : `<path d="${barPath(x0, y, w, bh)}" class="grow" style="fill:${fill}" data-tip="${tip}"/><text x="${x0 + w + 6}" y="${y + bh / 2}" dominant-baseline="middle" class="ink">${pts(val)}</text>`;
    });
    s += `</g>`;
  });
  s += `<line class="axis" x1="${x0}" x2="${x0}" y1="${top - 4}" y2="${H - 22}"/>`;
  return `<p class="sub">Each group's average AI-assisted rating against ${esc(gname(r.reference))}, split in two. Bars to the left work against the group.</p>
    ${key([["--bar-ref", "From the input scores (KPIs, competencies, behaviours)"], ["--st-bad", "Added by the AI"]])}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Where each group's AI-assisted rating gap arises">${s}</svg>`;
}
function tableInputs(r, srcs) {
  const rows = Object.entries(srcs).flatMap(([g, v]) => v.inputs.map((i, k) => `<tr><td>${k ? "" : esc(gname(g))}</td><td>${esc(i.input)}</td><td>${esc(i.scored_by)}</td><td class="num">${Math.round(i.weight * 100)}%</td><td class="num">${pts(i.gap)}</td><td class="num">${pts(i.contribution)}</td></tr>`));
  const m = state.data.rating_method;
  return `<details class="more-inline"><summary>Input by input</summary>
    <p class="hint">Weights: ${esc(m ? m.source_text : "")}. Change them in Settings, under How ratings are built.</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>Group</th><th>Input</th><th>Scored by</th><th class="num">Weight</th><th class="num">Average gap</th><th class="num">Effect on score</th></tr></thead><tbody>${rows.join("")}</tbody></table></div></details>`;
}

/* Rater check: within each group, are employees rated by one kind of manager given lower manager-judged scores
   (behaviours, competencies) while their measured results (KPIs) are similar? */
function renderManager(r) {
  const d = state.data, mc = d.manager_check || { columns: [], findings: [] };
  if (!mc.columns.length) {
    $("#mgr-read").textContent = "";
    $("#p-mgr").innerHTML = `<div class="note-box">Add a column about who did the rating (for example <code>manager_gender</code>) to check whether scores depend on the manager.</div>`;
    return;
  }
  const rows = mc.findings.filter((f) => f.dim === r.dim);
  const flagged = rows.filter((f) => f.flag);
  const rater = (f, which) => { const v = which === "a" ? f.manager : f.comparison_manager; return /^manager.?gender$/i.test(f.manager_attribute.replace(/ /g, "_")) ? `${v.toLowerCase()} managers` : `${f.manager_attribute.toLowerCase()} ${v}`; };
  $("#mgr-read").innerHTML = flagged.length
    ? flagged.map((f) => { const gaps = Object.entries(f.input_gaps).sort((a, b) => a[1] - b[1]).filter(([, v]) => v <= -0.5).map(([k, v]) => `${esc(k)} ${Math.abs(v).toFixed(1)} points`);
        const others = Object.entries(f.other_groups || {}).map(([g, v]) => `${esc(who(r.dim, g, false))} ${pts(v)}`);
        return `<b>${esc(who(r.dim, f.group))} rated by ${esc(rater(f, "a"))} get ${joinAnd(gaps)} lower</b> than those rated by ${esc(rater(f, "b"))}, while their KPI results are similar.${others.length ? ` For ${joinAnd(others.map((o) => o.replace(/ ([−+]?[\d.]+ pts)$/, " ($1)")))} the manager makes little difference.` : ""} The reference rating uses the same scores, so the other checks can't see this.`; }).join("<br>")
    : `No separate pattern by ${esc(label(r.dim).toLowerCase())}: no group's manager-judged scores depend on who rated them.${rows.filter((f) => f.explained_by).map((f) => ` The difference for ${esc(gname(f.group, r.dim))} comes from the ${esc(f.explained_by)} pattern and disappears without those employees.`).join("")}`;
  const tr = rows.map((f) => `<tr class="${f.flag ? "t-flag" : ""}"><td>${esc(gname(f.group, r.dim))}</td><td>${esc(f.manager)} vs ${esc(f.comparison_manager)}</td><td class="num">${f.n} / ${f.comparison_n}</td>
      <td class="num ${f.flag ? "t-bad" : ""}">${pts(f.judged_effect_gap)}</td><td class="num">${pts(f.measured_effect_gap)}</td>
      <td class="num">${pct(f.ai_top_rate, 1)} vs ${pct(f.comparison_ai_top_rate, 1)}</td>
      <td>${f.flag ? `<span class="st"><span class="dot bad"></span>Possible rater effect</span>` : f.explained_by ? `<span class="muted">Explained by ${esc(f.explained_by)}</span>` : `<span class="st"><span class="dot okb"></span>No pattern</span>`}</td></tr>`).join("");
  $("#p-mgr").innerHTML = rows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Group</th><th>${esc(mc.columns.join(", "))}</th><th class="num">People</th><th class="num">Manager-judged scores</th><th class="num">KPI results</th><th class="num">Top AI recommendation</th><th>Result</th></tr></thead><tbody>${tr}</tbody></table></div>
    <p class="hint">Effect on the overall score of each group's manager-judged inputs (behaviours, competencies) and measured inputs (KPIs), employees rated by one kind of manager against the other. Groups need at least ${d.options.min_n} people on each side.</p>`
    : `<div class="note-box">Not enough people on each side to compare (at least ${d.options.min_n} needed).</div>`;
}

function chartMix(r, W) {
  const d = state.data, g = visible(r), LAB = 170;
  if (!d.has_bands) return `<h3>Rating distribution</h3><div class="note-box">Needs AI recommendation and reference rating bands to compare.</div>`;
  const bands = d.options.bands, bh = 20, gap = 4, rowH = 2 * bh + gap + 22, top = 4, H = top + g.length * rowH, pw = W - LAB - 8;
  const DARK = new Set([0, 1]);   // the two darkest bands get light text
  let s = "";
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4;
    s += `<g class="row pick" data-row="${esc(x.group)}" data-g="${esc(x.group)}" style="--i:${i}">`;
    s += `<text x="12" y="${y0 + bh + gap / 2}" dominant-baseline="middle" class="ink lbl">${esc(gname(x))}${x.status === "small" ? " *" : ""}</text>`;
    [["Reference", y0, "Reference"], ["AI", y0 + bh + gap, "AI"]].forEach(([src, y, name]) => {
      const shares = (r.distribution[x.group] || {})[src] || {};
      let cx = LAB;
      s += `<text x="${LAB - 10}" y="${y + bh / 2}" text-anchor="end" dominant-baseline="middle" class="axis-t">${name}</text>`;
      bands.forEach((b, bi) => {
        const v = shares[b] || 0, w = v * pw;
        if (w > 0.5) {
          s += `<rect x="${cx}" y="${y}" width="${Math.max(0, w - 2)}" height="${bh}" rx="3" class="grow" style="fill:var(${BAND_VARS[b]})" data-tip="${esc(`<b>${x.group}, ${name}</b><br>${b}: ${pct(v, 1)}`)}"/>`;
          if (w > 38) s += `<text x="${cx + (w - 2) / 2}" y="${y + bh / 2}" text-anchor="middle" dominant-baseline="middle" class="${DARK.has(bi) ? "seg-t light" : "seg-t"} fade">${pct(v)}</text>`;
        }
        cx += w;
      });
    });
    s += `</g>`;
  });
  return `<h3 class="sub-h">Rating bands</h3><p class="sub">Share of each group in each rating band: the reference rating, then the AI.</p>
    ${key(bands.map((b) => [BAND_VARS[b], BAND_SHORT[b]]))}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rating band mix by group">${s}</svg>`;
}

function tableDim(r) {
  const d = state.data;
  const cols = [["Group", (x) => esc(gname(x)) + (x.group === r.reference ? " <span class='muted'>(comparison)</span>" : ""), ""],
    ["People", (x) => x.n, "num"]];
  cols.push(["Top rating (AI)", (x) => pct(x.selection_rate, 1), "num"]);
  if (d.has_truth) cols.push(["Top rating (reference)", (x) => pct(x.mgmt_rate, 1), "num"]);
  if (d.has_truth) {
    cols.push(["True positive rate", (x) => pct(x.tpr, 1), "num"]);
    cols.push(["False positive rate", (x) => pct(x.fpr, 1), "num"]);
  }
  cols.push(["Disparate impact ratio", (x) => `<span class="${x.status === "bad" ? "t-bad" : ""}">${r2(x.impact_ratio)}</span>`, "num"]);
  cols.push(["Likely real?", (x) => x.suppressed ? "Hidden" : (x.status === "bad" || x.status === "warn") ? esc(evidenceText(x)) : "", ""]);
  const SHORT = { bad: "Flag", warn: "Monitor", ok: "OK", small: `Below ${d.options.min_n}` };
  cols.push(["Status", (x) => `<span class="st"><span class="dot ${x.status === "ok" ? "okb" : x.status}"></span>${x.suppressed ? "Hidden" : SHORT[x.status] || STATUS[x.status]}</span>`, ""]);
  return `<table class="data"><thead><tr>${cols.map(([h, , c]) => `<th class="${c}">${h}</th>`).join("")}</tr></thead>
    <tbody>${r.groups.map((x) => `<tr>${cols.map(([, f, c]) => `<td class="${c}">${f(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>
    ${r.groups.some((x) => x.status === "small" && !x.suppressed) ? `<p class="hint">* Fewer than ${d.options.min_n} people: shown, but not used to judge fairness.</p>` : ""}${hiddenNote(r)}`;
}

/* ------------------------------------------------------------------ report */
/* A short fingerprint of the audit figures, so a report can tell whether it still matches what is on screen. */
function sig() {
  const t = state.data ? JSON.stringify(state.data.payload) : "";
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36) + t.length.toString(36);
}
function modelName(id) { const m = state.models && state.models.models.find((x) => x.id === id); return m ? m.name.replace(/\s*\(free\)/i, "") : id; }
function fmtDate(iso) { const t = new Date(iso + "T00:00:00"); return isNaN(t) ? iso : t.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }); }
function rulesHtml() {
  const d = state.data;
  const badge = (x) => `<span class="badge ${x.priority === "High" ? "bad" : x.priority === "Medium" ? "warn" : "small"}">${x.priority}</span>`;
  return `<h2>Summary</h2><p>${esc(d.summary)}</p>
    <h2>Proposed actions</h2>
    <div class="tbl-wrap"><table class="data actions"><thead><tr><th>Priority</th><th>Observation</th><th>Owner</th><th>When</th><th>How we will know it worked</th></tr></thead>
      <tbody>${d.recommendations.map((x) => `<tr><td>${badge(x)}</td><td><b>${esc(x.title)}</b></td><td>${esc(x.owner || "")}</td><td>${esc(x.when || "")}</td><td>${esc(x.success || "")}</td></tr>`).join("")}</tbody></table></div>
    <h2>Observations and evidence</h2>
    ${d.recommendations.map((x) => `<div class="rec ${x.priority}"><h3>${badge(x)}${esc(x.title)}</h3>
      <p>${esc(x.finding)}</p>${x.evidence ? `<p class="evidence"><b>Evidence:</b> ${esc(x.evidence)}</p>` : ""}<ul>${x.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>`).join("")}
    ${d.follow_up_date ? `<h2>Follow-up audit</h2><p>Re-run this audit by <b>${esc(fmtDate(d.follow_up_date))}</b> (90 days), or at the next appraisal cycle if sooner, with the same settings. The actions have worked when every check under How we will know it worked is met.</p>` : ""}
    <h2>Method</h2><p>${esc(d.method)}</p>`;
}
async function draftReport() {
  if (!state.data || state.busy) return;
  go("report");
  const btn = $("#draft-btn"), status = $("#draft-status");
  state.busy = true; btn.disabled = true; state.draft = null; renderDraft();
  const t0 = Date.now();
  const tick = () => { status.hidden = false; const sec = Math.round((Date.now() - t0) / 1000);
    const claude = /^claude-/.test(state.model || "");
    status.innerHTML = `<span class="spin"></span>Writing with ${esc(modelName(state.model))}… ${sec}s. ${claude
      ? (sec < 40 ? "Claude usually takes 10–40 seconds." : "Taking longer than usual; a free model takes over if Claude does not answer.")
      : (sec < 25 ? "Free models usually take 30–90 seconds." : "Still working: a backup free model has joined, and the first good answer is used. Gives up at 90 seconds and shows the standard report.")}`; };
  tick(); const timer = setInterval(tick, 1000);
  try {
    const res = await api("report", { payload: state.data.payload, model: state.model });
    state.draft = { ...res, sig: sig(), at: new Date(), id: `r${Date.now().toString(36)}`,
      dataset: state.name || "Sample dataset", setup: setupLine() };
    const kept = saveReport(state.draft);
    saveSnap("with AI report");
    toast(kept ? "Report ready and saved in this browser" : "Report ready (could not save it in this browser)");
  } catch (e) {
    state.draft = { error: e.message };
  } finally {
    clearInterval(timer); status.hidden = true; state.busy = false; btn.disabled = false; 
    renderDraft();
  }
}
function renderDraft() {
  const el = $("#draft-out"), dr = state.draft;
  if (!state.data) return;
  if (!dr) {
    el.innerHTML = state.busy ? `<div class="report"><div class="report-body"><div class="sk" style="height:18px;width:40%;margin-top:24px"></div><div class="sk" style="height:12px;margin-top:16px"></div><div class="sk" style="height:12px;margin-top:10px;width:92%"></div><div class="sk" style="height:12px;margin-top:10px;width:80%"></div><div class="sk" style="height:18px;width:30%;margin-top:28px"></div><div class="sk" style="height:12px;margin-top:16px"></div><div class="sk" style="height:12px;margin-top:10px;width:70%"></div></div></div>`
      : `<div class="report"><div class="report-empty"><div class="ill">${SPARK}</div><h2>No report yet</h2><p>Generate a narrative report from the audit figures. With Claude it takes about 10 to 40 seconds.</p>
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
  const used = dr.requested_model && dr.model !== dr.requested_model ? ` (${esc(modelName(dr.requested_model))} was busy)` : "";
  const when = dr.at ? dr.at.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  el.innerHTML = `${dr.opened ? `<div class="alert info saved-open"><span>Saved report from <b>${esc(when)}</b>${dr.dataset ? `, ${esc(dr.dataset)}` : ""}${dr.setup ? ` · ${esc(dr.setup)}` : ""}.</span><button type="button" class="link-btn" id="close-saved">Close</button></div>` : ""}
    ${dr.stale ? `<div class="alert warn">${dr.opened ? "This saved report was written from different figures or settings than the ones on screen now. Its numbers describe that earlier audit." : "The audit settings changed after this report was written. Generate it again to match the current figures."}</div>` : ""}
    ${guardPanel(dr.guardrails)}
    <div class="report"><div class="report-bar"><span class="meta">${SPARK}Written by ${esc(modelName(dr.model))}${used}.</span>
      <div class="row"><button type="button" class="btn sm ghost" id="copy-draft">Copy</button>
        <span class="dl-group" role="group" aria-label="Download the report"><span class="dl-label">Download</span>
        <button type="button" class="btn sm" id="dl-pdf" title="Print-ready page with charts; choose Save as PDF">PDF</button><button type="button" class="btn sm" id="dl-docx">Word</button><button type="button" class="btn sm ghost" id="dl-draft" title="Markdown text">.md</button></span></div></div>
      <div class="review ${dr.reviewer ? "done" : ""}">${dr.reviewer
        ? `<span class="badge ok"><span class="dot ok"></span>Reviewed</span><span>Reviewed by <b>${esc(dr.reviewer)}</b> on ${dr.reviewedAt.toLocaleDateString()}. Downloads carry this sign-off.</span><button type="button" class="link-btn" id="unreview">Undo</button>`
        : `<span class="badge warn"><span class="dot warn"></span>Draft, not reviewed</span><span>An HR reviewer checks the report before it is shared.</span>
           <form id="review-form" class="row"><input id="reviewer" type="text" placeholder="Reviewer's name" maxlength="60" autocomplete="name" aria-label="Reviewer's name"><button type="submit" class="btn sm">Mark as reviewed</button></form>`}</div>
      <div class="report-body doc">${md(stripSources(dr.text), dr.sources)}</div>${sourcesPanel(dr)}</div>`;
  $("#dl-draft").onclick = () => { download(`bias_audit_report_${localDay(dr.at)}.md`, draftExport(dr), "text/markdown"); toast(dr.reviewer ? "Report downloaded" : "Draft downloaded, marked not reviewed"); };
  $("#dl-docx").onclick = () => downloadDocx(dr);
  $("#dl-pdf").onclick = () => printReport(dr);
  const rf = $("#review-form");
  if (rf) rf.onsubmit = (e) => { e.preventDefault(); const n = $("#reviewer").value.trim(); if (!n) { $("#reviewer").focus(); return; } dr.reviewer = n; dr.reviewedAt = new Date(); saveReport(dr); renderDraft(); toast("Marked as reviewed"); };
  const un = $("#unreview"); if (un) un.onclick = () => { dr.reviewer = null; dr.reviewedAt = null; saveReport(dr); renderDraft(); };
  $("#copy-draft").onclick = async () => { try { await navigator.clipboard.writeText(dr.text); toast("Report copied"); } catch { toast("Copy failed"); } };
  const cs = $("#close-saved"); if (cs) cs.onclick = () => { state.draft = null; renderDraft(); renderSaved(); };
}

/* ---- Saved reports: kept in this browser only (localStorage), newest first, up to MAX_SAVED. */
const SAVED_KEY = "fa.savedReports.v1", MAX_SAVED = 25;
function setupLine() {
  const d = state.data; if (!d) return "";
  const st = d.settings;
  return [st.dept && st.dept !== "All" ? st.dept : "All functions", `fairness line ${Math.round(st.thr * 100)}%`,
    (d.ref_sources || {})[st.ref_source] ? `vs ${(d.ref_sources[st.ref_source]).toLowerCase()}` : ""].filter(Boolean).join(" · ");
}
function loadSaved() {
  try { const a = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
function storeSaved(list) {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); return true; } catch { return false; }
}
function saveReport(dr) {
  if (!dr || dr.error || !dr.text) return false;
  const rec = { id: dr.id, at: dr.at.toISOString(), dataset: dr.dataset, setup: dr.setup, sig: dr.sig, text: dr.text, model: dr.model,
    requested_model: dr.requested_model, guardrails: dr.guardrails, sources: dr.sources, cited: dr.cited, unknown_citations: dr.unknown_citations,
    unverified: dr.unverified, reviewer: dr.reviewer || null, reviewedAt: dr.reviewedAt ? dr.reviewedAt.toISOString() : null };
  let list = loadSaved().filter((x) => x.id !== rec.id);
  list.unshift(rec);
  list.sort((a, b) => (a.at < b.at ? 1 : -1));
  list = list.slice(0, MAX_SAVED);
  while (list.length && !storeSaved(list)) list.pop();   // browser storage full: drop the oldest until it fits
  renderSaved();
  return list.some((x) => x.id === rec.id);
}
function openSaved(id) {
  const rec = loadSaved().find((x) => x.id === id);
  if (!rec) return;
  state.draft = { ...rec, at: new Date(rec.at), reviewedAt: rec.reviewedAt ? new Date(rec.reviewedAt) : null, opened: true };
  state.draft.stale = rec.sig !== sig();
  renderDraft(); renderSaved();
  $("#draft-out").scrollIntoView({ behavior: "smooth", block: "start" });
}
function renderSaved() {
  const el = $("#saved-reports"); if (!el) return;
  const list = loadSaved(), cur = state.draft && state.draft.id;
  $("#saved-count").textContent = list.length ? `${list.length}` : "";
  if (!state.draft && !state.busy && list.length) $("#saved-card").open = true;   // nothing on screen: show past reports
  if (!list.length) { el.innerHTML = `<p class="muted small">Reports you generate are saved here automatically, in this browser only.</p>`; return; }
  el.innerHTML = `<p class="muted small">Saved in this browser only: not shared with your team, and removed if you clear this site's data. Up to ${MAX_SAVED} are kept.</p>
    <ul class="saved-list">${list.map((x) => {
      const t = new Date(x.at), g = x.guardrails, bad = g ? g.checks.filter((c) => !["pass", "fixed"].includes(c.status)).length : 0;
      return `<li class="${x.id === cur ? "current" : ""}">
        <div class="sv-main"><b>${esc(t.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }))}</b>
          <span class="muted">${esc(x.dataset || "")}${x.setup ? ` · ${esc(x.setup)}` : ""}</span>
          <span class="sv-meta">${esc(modelName(x.model))} · ${x.reviewer ? `<span class="badge ok"><span class="dot ok"></span>Reviewed by ${esc(x.reviewer)}</span>` : `<span class="badge warn"><span class="dot warn"></span>Not reviewed</span>`}
          ${g ? `· <span class="${bad ? "t-bad" : ""}">${bad ? `${bad} check${bad > 1 ? "s" : ""} flagged` : `all ${g.total} checks passed`}</span>` : ""}${x.sig === sig() ? ` · <span class="sv-match">matches the current audit</span>` : ""}</span></div>
        <div class="row"><button type="button" class="btn sm ghost" data-open="${x.id}">${x.id === cur ? "Showing" : "Open"}</button>
          <button type="button" class="btn sm ghost" data-dl="${x.id}" aria-label="Download">Download</button>
          <button type="button" class="btn sm ghost danger" data-del="${x.id}">Delete</button></div></li>`; }).join("")}</ul>`;
}
function bindSaved() {
  $("#saved-reports").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.open) openSaved(b.dataset.open);
    if (b.dataset.dl) {
      const rec = loadSaved().find((x) => x.id === b.dataset.dl); if (!rec) return;
      const dr = { ...rec, at: new Date(rec.at), reviewedAt: rec.reviewedAt ? new Date(rec.reviewedAt) : null };
      download(`bias_audit_report_${localDay(new Date(rec.at))}.md`, draftExport(dr), "text/markdown"); toast("Report downloaded");
    }
    if (b.dataset.del) {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Confirm delete"; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ""; b.textContent = "Delete"; } }, 4000); return; }
      storeSaved(loadSaved().filter((x) => x.id !== b.dataset.del));
      if (state.draft && state.draft.id === b.dataset.del && state.draft.opened) { state.draft = null; renderDraft(); }
      renderSaved(); toast("Report deleted");
    }
  });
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
const localDay = (t) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
function draftExport(dr) {
  const g = dr.guardrails, day = localDay(dr.at);
  const head = dr.reviewer ? `> Reviewed by ${dr.reviewer} on ${localDay(dr.reviewedAt)}.`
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
  const m = d.rating_method;
  $("#method-set").hidden = !m;
  if (m) {
    $("#method-rows").innerHTML = m.inputs.map((x) => `<div class="method-row" data-col="${esc(x.col)}"><span class="m-name">${esc(x.label)}</span>
      <label><input type="number" class="m-w" min="0" max="100" step="5" value="${Math.round(x.weight * 100)}" aria-label="${esc(x.label)} weight"> %</label>
      <select class="m-by" aria-label="Who scores ${esc(x.label)}">${m.scored_by_options.map((o) => `<option ${o === x.scored_by ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></div>`).join("");
    $("#method-hint").textContent = `Weights now: ${m.source_text}. Weights are scaled to add up to 100%. They split each group's AI-assisted rating gap into the part the inputs explain and the part added by the AI.`;
  }
}
function readMethod() {
  const out = {};
  $$("#method-rows .method-row").forEach((row) => { out[row.dataset.col] = { weight: +$(".m-w", row).value, scored_by: $(".m-by", row).value }; });
  return out;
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
    c.push({ g: "Go to", t: "Summary", i: "go", k: "G S", run: () => go("overview") });
    state.data.dims.forEach((r, i) => c.push({ g: "Go to", t: label(r.dim), i: "go", k: i < 9 ? `G ${i + 1}` : "", run: () => goDim(i) }));
    c.push({ g: "Go to", t: "Report", i: "go", k: "G R", run: () => go("report") });
    c.push({ g: "Go to", t: "Data check", i: "go", k: "G C", run: () => go("datacheck") });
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
function resetToUpload() { state.loaded = false; state.data = null; state.csv = null; state.name = null; state.draft = null; state.method = null; state.chat = []; showError(""); closeChat(); route(); }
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
/* ---- Report exports: Word (built on the server) and PDF (a print-ready page; the browser saves it as PDF). */
const STATUS_SHORT = (d) => ({ bad: "Flag", warn: "Monitor", ok: "OK", small: `Below ${d.options.min_n}` });
function keyFigures() {
  const d = state.data;
  return d.dims.map((r) => ({
    dimension: label(r.dim),
    header: ["Group", "People", "Top rating (AI)", ...(d.has_truth ? ["Top rating (reference)"] : []), "Disparate impact ratio", "Status"],
    rows: r.groups.filter((g) => !g.suppressed).map((g) => [gname(g, r.dim), String(g.n), pct(g.selection_rate, 1),
      ...(d.has_truth ? [pct(g.mgmt_rate, 1)] : []), r2(g.impact_ratio), STATUS_SHORT(d)[g.status] || g.status]),
  }));
}
function exportMeta(dr) {
  const when = dr.at ? dr.at.toLocaleString(undefined, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  return [`${dr.dataset || state.name || "Sample dataset"} · ${state.data ? state.data.employees.toLocaleString() + " employees" : ""}`,
    dr.setup || setupLine(), `Generated ${when}`];
}
function guardLine(g) { return g ? `Guardrail checks: ${g.passed} of ${g.total} passed${g.retried ? "; model asked to rewrite once" : ""}` : ""; }
async function downloadDocx(dr) {
  const btn = $("#dl-docx"); btn.disabled = true; btn.textContent = "Preparing…";
  try {
    const cited = new Set(dr.cited || []);
    const res = await fetch("/api/docx", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      title: "AI performance rating fairness audit", meta: exportMeta(dr), reviewer: dr.reviewer || null,
      reviewed_on: dr.reviewedAt ? localDay(dr.reviewedAt) : null, model: modelName(dr.model), generated_on: dr.at ? localDay(dr.at) : "",
      text: stripSources(dr.text), figures: dr.stale ? [] : keyFigures(),
      sources: (dr.sources || []).filter((p) => cited.has(p.id)).map((p) => ({ id: p.id, short: p.short, title: p.title })),
      guardrails: guardLine(dr.guardrails) }) });
    if (!res.ok) { let m = "The Word file could not be made."; try { m = (await res.json()).error || m; } catch {} throw new Error(m); }
    const blob = await res.blob(), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `bias_audit_report_${localDay(dr.at || new Date())}.docx`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(dr.reviewer ? "Word report downloaded" : "Word draft downloaded, marked not reviewed");
  } catch (e) { toast(e.message || "The Word file could not be made"); }
  finally { btn.disabled = false; btn.textContent = "Word"; }
}
function printReport(dr) {
  const d = state.data, keep = state.activeDim, cited = new Set(dr.cited || []);
  let charts = "";
  if (!dr.stale) d.dims.forEach((r, i) => { state.activeDim = i; charts += `<section class="pr-dim"><h3>${esc(label(r.dim))}</h3><div class="chart">${chartRates(r, 680)}</div></section>`; });
  state.activeDim = keep;
  const root = document.createElement("div");
  root.id = "print-root";
  root.innerHTML = `<header class="pr-head"><div class="pr-brand">Fairness Auditor</div><h1>AI performance rating fairness audit</h1>
      ${exportMeta(dr).map((l) => `<p class="pr-meta">${esc(l)}</p>`).join("")}
      <p class="pr-sign ${dr.reviewer ? "" : "draft"}">${dr.reviewer ? `Reviewed by ${esc(dr.reviewer)} on ${esc(localDay(dr.reviewedAt))}.` : "DRAFT, NOT REVIEWED. Do not share until an HR reviewer has checked it."}</p></header>
    ${charts ? `<h2>Key figures</h2><p class="pr-note">Share of each group the AI recommends for a top rating. The tick marks the reference rating; bars in the red zone fall below the fairness line.</p>${charts}` : `<p class="pr-note">Charts are left out: this saved report was written from different figures than the ones loaded now.</p>`}
    <div class="pr-break"></div><div class="report-body doc">${md(stripSources(dr.text), dr.sources)}</div>
    ${(dr.sources || []).filter((p) => cited.has(p.id)).length ? `<h2>Sources cited</h2><ul class="pr-src">${dr.sources.filter((p) => cited.has(p.id)).map((p) => `<li><b>[${esc(p.id)}]</b> ${esc(p.short)}: ${esc(p.title)}</li>`).join("")}</ul>` : ""}
    <p class="pr-foot">Written by ${esc(modelName(dr.model))}. ${esc(guardLine(dr.guardrails))}. A gap between groups is a reason to investigate, not proof of discrimination. This report is not legal advice.</p>`;
  const theme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = "light";   // print in light colours whatever the screen theme
  document.body.appendChild(root);
  document.body.classList.add("printing");
  const done = () => { document.body.classList.remove("printing"); root.remove(); window.removeEventListener("afterprint", done);
    if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; };
  window.addEventListener("afterprint", done);
  setTimeout(() => { window.print(); setTimeout(() => { if (document.getElementById("print-root")) done(); }, 1500); }, 60);
  toast("Choose “Save as PDF” as the printer");
}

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
  // Keyboard: show the same details when an element with a tooltip gets focus.
  document.addEventListener("focusin", (e) => {
    const t = e.target.closest && e.target.closest("[data-tip]") || (e.target.matches && e.target.matches("g.row") && e.target.querySelector("[data-tip]"));
    if (!t) { tip.hidden = true; return; }
    tip.innerHTML = t.getAttribute("data-tip"); tip.hidden = false;
    const r = (e.target.getBoundingClientRect ? e.target : t).getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = Math.min(innerWidth - w - 8, Math.max(8, r.left + 12)), y = r.bottom + 8;
    if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 8);
    tip.style.left = x + "px"; tip.style.top = y + "px";
  });
  document.addEventListener("focusout", () => { tip.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") tip.hidden = true; });
}
/* Chart rows are reachable by keyboard: Tab to a row to read its details; Enter or Space highlights a group. */
function makeRowsFocusable(root) {
  $$(".chart svg g.row", root).forEach((g) => {
    const t = g.querySelector("[data-tip]");
    const text = t ? t.getAttribute("data-tip").replace(/<br\s*\/?>/g, ". ").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'") : "";
    g.setAttribute("tabindex", "0");
    g.setAttribute("aria-label", text);
    if (g.classList.contains("pick")) { g.setAttribute("role", "button"); g.setAttribute("aria-pressed", g.classList.contains("on") ? "true" : "false"); }
    else g.setAttribute("role", "img");
  });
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
  $("#draft-btn").addEventListener("click", draftReport);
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
  $("#method-rows").addEventListener("change", () => { state.method = readMethod(); scheduleRun(250); });
  $("#method-reset").addEventListener("click", () => { state.method = null; scheduleRun(0); toast("Rating method reset"); });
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
    state.animate = true; scheduleRun(0); toast("Thresholds reset to defaults");
  });
  $("#thr-changed").addEventListener("click", () => $("#thr-reset").click());
  $("#dept-select").addEventListener("change", (e) => { state.dept = e.target.value; scheduleRun(); });
  $("#thr-edit").addEventListener("click", () => { openSettings(); setTimeout(() => $("#thr-set").scrollIntoView({ block: "center" }), 50); });
  $("#dc-download").addEventListener("click", downloadAudited);
  bindSaved();
  $(".skip-link").addEventListener("click", (e) => { e.preventDefault(); $("#main").focus(); });   // keep the page address (the router uses it)
  $("#view-groups").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".chart g.pick")) {
      e.preventDefault(); state.pin = state.pin === e.target.dataset.g ? null : e.target.dataset.g; applyPin();
    }
  });
  $("#view-groups").addEventListener("click", (e) => {
    const el = e.target.closest(".chart g.pick, .chart circle[data-g]");
    if (!el) return;
    state.pin = state.pin === el.dataset.g ? null : el.dataset.g;
    applyPin();
  });
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (state.loaded) renderGroups(); }, 200); });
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
    if (Date.now() - gPressed < 800) { const k = e.key.toLowerCase(), v = { s: "overview", o: "overview", c: "datacheck", r: "report" }[k];
      if (v) { go(v); gPressed = 0; } else if (/^[1-9]$/.test(k) && +k <= state.data.dims.length) { goDim(+k - 1); gPressed = 0; } }
  });
}

bind();
bindTooltip();
loadModels();
loadLibrary();
route();
