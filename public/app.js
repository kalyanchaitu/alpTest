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
const TITLES = { overview: "Overview", groups: "Demographic fairness", report: "Remediation report" };
const SPARK = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2.5l1.6 4.1 4.1 1.6-4.1 1.6L10 14l-1.6-4.2-4.1-1.6 4.1-1.6zM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>`;

const state = { loaded: false, loading: false, csv: null, name: null, dims: null, top: "Exceeds or Outstanding", thr: 0.8, dept: "All", ref: "independent",
  data: null, view: "overview", activeDim: 0, models: null, model: null, draft: null, chat: [], busy: false, checks: null };
let runTimer = null, runSeq = 0;

/* ------------------------------------------------------------------ API */
function ownKey() { try { return sessionStorage.getItem("orKey") || ""; } catch { return ""; } }
async function api(path, body) {
  const headers = { "Content-Type": "application/json" };
  if (ownKey()) headers["X-OpenRouter-Key"] = ownKey();
  const res = await fetch("/api/" + path, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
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
    const data = await api("audit", { csv: state.csv, name: state.name, dims: state.dims, top: state.top, thr: state.thr, dept: state.dept, ref_source: state.ref, checks: state.checks });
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
  ["empty", "groups", "report"].forEach((v) => { $(`#view-${v}`).hidden = true; });
  $("#view-overview").hidden = false;
  $("#verdict").innerHTML = `<div class="sk" style="width:150px;height:26px;border-radius:99px"></div><div class="sk" style="width:70%;height:34px;margin-top:16px"></div><div class="sk" style="width:45%;height:16px;margin-top:12px"></div>`;
  $("#simple-table").innerHTML = Array(6).fill(`<div class="sk" style="height:22px;margin:14px 0"></div>`).join("");
  $("#top-title").textContent = "Loading…";
}

/* ------------------------------------------------------------------ routing */
function route() {
  const want = (location.hash || "#overview").slice(1);
  state.view = TITLES[want] ? want : "overview";
  const show = state.loaded ? state.view : "empty";
  ["empty", "overview", "groups", "report"].forEach((v) => { $(`#view-${v}`).hidden = v !== show; });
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
  renderOverview();
  renderTabs();
  renderGroups();
  $("#sent-out").textContent = JSON.stringify(state.data.payload, null, 2);
  renderContext();
  renderSettings();
  renderChips();
  renderSuccess();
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

function renderOverview() {
  const d = state.data, list = issues(), bad = list.filter((x) => x.level === "bad"), warn = list.filter((x) => x.level === "warn");
  const dims = joinAnd(d.dims.map((r) => label(r.dim).toLowerCase()));
  const real = bad.filter((x) => x.g.significant);
  const names = (xs) => joinAnd([...new Set(xs.map((x) => who(x.r.dim, x.g.group, false)))]);
  let cls, lab, title, first = "";
  if (real.length) {
    cls = "bad"; lab = "Possible bias found";
    title = `The AI recommends fewer top ratings for ${names(real)} than for other employees.`;
    first = `hold the AI recommendations for ${names(real)} for a calibration review before ratings are final.`;
  } else if (bad.length) {
    cls = "warn"; lab = "Possible gap";
    title = `The AI recommends fewer top ratings for ${names(bad)}, but this could be chance.`;
    first = "add the next cycle's data and check again before acting.";
  } else if (warn.length) {
    cls = "warn"; lab = "Watch"; title = `No group is clearly treated unfairly, but ${names(warn)} are close to the line.`;
    first = "check these groups again next cycle.";
  } else { cls = "ok"; lab = "No bias found"; title = "The AI recommends top ratings for every group at a similar rate."; }
  $("#verdict").innerHTML = `<span class="pill ${cls}"><span class="dot ${cls}"></span>${lab}</span><h2>${esc(title)}</h2>
    ${first ? `<p class="v-line"><b>First step:</b> ${esc(first)}</p>` : ""}
    <p class="v-meta">${d.employees.toLocaleString()} employees · by ${esc(dims)}${d.settings.dept !== "All" ? ` · ${esc(d.settings.dept)} only` : ""} · <button type="button" id="scope-edit">Change</button></p>`;
  $("#scope-edit").onclick = openSettings;
  renderOverviewCards();

  // One table: every group, problems first.
  const order = { bad: 0, warn: 1, ok: 2, small: 3 };
  const rows = d.dims.flatMap((r, di) => r.groups.map((g) => ({ r, di, g }))).sort((a, b) =>
    (order[a.g.status] - order[b.g.status]) || (a.di - b.di) || ((a.g.selection_rate ?? 1) - (b.g.selection_rate ?? 1)));
  const status = (g) => g.suppressed ? ["small", "Hidden (under " + d.options.min_show + " people)"]
    : g.status === "bad" ? ["bad", g.significant ? "Flagged" : "Flagged, could be chance"]
    : g.status === "warn" ? ["warn", "Watch"] : g.status === "small" ? ["small", "Too few people to judge"] : ["ok", "OK"];
  const people = (g) => g.suppressed ? `Under ${d.options.min_show}` : g.n.toLocaleString();
  $("#simple-table").innerHTML = `<table class="data simple"><thead><tr><th>Group</th><th class="num">People</th>
      <th class="num">AI gives a top rating</th>${d.has_truth ? `<th class="num">Reference gives a top rating</th>` : ""}<th>Status</th></tr></thead>
    <tbody>${rows.map(({ r, di, g }) => { const [c, t] = status(g); return `<tr data-dim="${di}" class="${c}">
      <td><b>${esc(shortName(r.dim, g.group))}</b></td><td class="num muted">${people(g)}</td><td class="num">${pct(g.selection_rate)}</td>${d.has_truth ? `<td class="num">${pct(g.mgmt_rate)}</td>` : ""}
      <td><span class="st"><span class="dot ${c}"></span>${t}</span></td></tr>`; }).join("")}</tbody></table>
    <p class="hint">Flagged: the AI gives this group a top rating less than ${Math.round(d.settings.thr * 100)}% as often as the best-treated group. A signal to investigate, not proof of discrimination.</p>`;
  $$("#simple-table tr[data-dim]").forEach((tr) => tr.onclick = () => { state.activeDim = +tr.dataset.dim; renderTabs(); renderGroups(); go("groups"); });
  renderScorecard();
}

/* Summary cards and audit settings on the overview. */
function renderOverviewCards() {
  const d = state.data, a = d.averages || {}, o = d.options;
  const groups = d.dims.flatMap((r) => r.groups);
  const flagged = groups.filter((g) => g.status === "bad").length, watch = groups.filter((g) => g.status === "warn").length;
  const nDept = o.dept_column ? (d.settings.dept !== "All" ? 1 : o.departments.length) : 0;
  const sc = (v) => (v == null ? "—" : v.toFixed(1));
  const cards = [
    { l: "Employees audited", v: d.employees.toLocaleString(), n: nDept ? (d.settings.dept !== "All" ? `${esc(d.settings.dept)} only` : `Across ${nDept} departments`) : "" },
    { l: "Groups flagged", v: String(flagged), cls: flagged ? "bad" : "", n: flagged ? "Need investigation" + (watch ? `, ${watch} to watch` : "") : watch ? `${watch} to watch` : "None below the fairness line" },
    { l: "Average AI recommendation", v: sc(a.ai_avg), n: a.ai_avg == null ? "Needs an AI score" : `Out of 100 · top rating for ${pct(a.ai_top)}` },
    { l: "Average reference rating", v: sc(a.ref_avg), n: a.ref_avg == null ? "Needs a reference score" : `Out of 100 · top rating for ${pct(a.ref_top)}` },
  ];
  $("#ov-kpis").innerHTML = cards.map((c) => `<div class="kpi"><div class="k-label">${c.l}</div><div class="k-value${c.cls ? " " + c.cls : ""}">${c.v}</div><div class="k-note">${c.n}</div></div>`).join("");
  const t = o.thresholds, pp = (x) => (x * 100).toFixed(0);
  const rows = [
    ["AI decision source", "AI recommendation (the rating the AI tool recommends)"],
    ["Reference benchmark", d.has_truth ? esc((d.ref_sources || {})[d.settings.ref_source] || "") : "None provided"],
    ["Rating scale", d.has_scores ? "0–100 appraisal score, five rating bands" : "Five rating bands"],
    ["Top rating means", esc(d.settings.top)],
    ["Groups compared", esc(joinAnd(d.dims.map((r) => label(r.dim))))],
    ["Departments", d.settings.dept === "All" ? "All" : esc(d.settings.dept)],
    ["Fairness thresholds", `Disparate impact ratio ${d.settings.thr.toFixed(2)} (four-fifths rule) · statistical parity difference ${pp(t.parity)} points · equalized odds ${pp(t.equalised_odds)} points`],
    ["Small groups", `Fewer than ${o.min_n} people: not judged · fewer than ${o.min_show}: hidden`],
  ];
  $("#ov-config").innerHTML = `<table class="data config"><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;
}

/* Success criteria for the next audit, on the report page. */
function renderSuccess() {
  const d = state.data, el = $("#success-card");
  if (!el) return;
  const recs = (d.recommendations || []).filter((x) => x.success);
  el.hidden = !recs.length;
  el.innerHTML = `<div class="card-head"><div><h2>Success criteria for the next audit</h2>
      <p class="card-sub">Re-run by ${esc(fmtDate(d.follow_up_date))} with the same settings. The actions worked when each line below is met.</p></div></div>
    <ul class="success">${recs.map((x) => `<li><span class="badge ${x.priority === "High" ? "bad" : x.priority === "Medium" ? "warn" : "small"}">${x.priority}</span><span>${esc(x.success)}<span class="muted"> ${esc(x.owner)}</span></span></li>`).join("")}</ul>`;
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
function renderGroups() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const ref = r.groups.find((x) => x.group === r.reference), flagged = r.groups.filter((g) => g.status === "bad");
  const chance = flagged.filter((g) => !g.significant);
  $("#readout").textContent = flagged.length
    ? `${joinAnd(flagged.map((g) => who(r.dim, g.group)))} fall left of the dashed line: the AI recommends them for a top rating less than ${Math.round(d.settings.thr * 100)}% as often as ${who(r.dim, ref.group, false)}.${chance.length ? ` For ${joinAnd(chance.map((g) => g.group))} the gap could be chance.` : ""} This is a signal to investigate, not proof of discrimination.`
    : `Every group is right of the dashed line, so no group fails the four-fifths test for ${label(r.dim).toLowerCase()}.`;
  $("#dim-chart").innerHTML = `<div class="chart">${chartRates(r, 1000, true)}</div>${hiddenNote(r)}`;
  const pool = r.groups.filter((x) => x.n >= d.options.min_n && !x.suppressed);
  const lo = d.has_scores && (pool.length ? pool : visible(r)).reduce((a, b) => (b.score_gap < a.score_gap ? b : a));
  const t = d.options.thresholds, pp = (x) => (x * 100).toFixed(0);
  const irNote = r.status === "bad" ? `below ${t.impact_ratio.toFixed(2)}` : r.status === "warn" ? `monitor, below ${t.monitor.toFixed(2)}` : "within threshold";
  const ptsV = (x) => (x == null ? "—" : (x * 100).toFixed(1) + " pts");
  const tiles = [
    { l: "Statistical parity difference", v: ptsV(r.dpd), cls: r.flags.parity ? "bad" : "ok",
      n: `<span class="dot ${r.flags.parity ? "bad" : "ok"}"></span> Gap in top-rating rates. Threshold ${pp(t.parity)} points` },
    { l: "Disparate impact ratio", v: r2(r.worst_di), cls: r.status === "bad" ? "bad" : r.status === "warn" ? "warn" : "ok",
      n: `<span class="dot ${r.status}"></span> ${esc(gname(r.worst_group))}: ${irNote}. Four-fifths threshold ${t.impact_ratio.toFixed(2)}` },
    { l: "Equalized odds difference", v: d.has_truth ? ptsV(r.eod) : "—", cls: !d.has_truth ? "" : r.flags.equalised_odds ? "bad" : "ok",
      n: !d.has_truth ? "Needs a reference rating"
        : `<span class="dot ${r.flags.equalised_odds ? "bad" : "ok"}"></span> Largest gap in true or false positive rate. Threshold ${pp(t.equalised_odds)} points` },
    { l: "Mean score difference (lowest)", v: lo ? pts(lo.score_gap) : "—", n: lo ? `${esc(gname(lo))}: AI minus reference, 0–100 score` : "Needs both scores" },
  ];
  $("#dim-metrics").innerHTML = tiles.map((t) => `<div class="kpi"><div class="k-label">${t.l}</div><div class="k-value${t.cls ? " " + t.cls : ""}">${t.v}</div><div class="k-note">${t.n}</div></div>`).join("");
  $("#p-scores").innerHTML = `<div class="chart">${chartScores(r, 1000)}</div>`;
  $("#top-select").innerHTML = d.options.top_options.map((o) => `<option ${o === d.settings.top ? "selected" : ""}>${esc(o)}</option>`).join("");
  $("#p-odds").innerHTML = `<div class="chart">${chartOdds(r, 1000)}</div>`;
  $("#p-mix").innerHTML = `<div class="chart">${chartMix(r, 1000)}</div>`;
  $("#dim-table").innerHTML = `<div class="table-wrap">${tableDim(r)}</div>`;
  renderMatrix();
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
function gname(g) { return shortName(curDim(), typeof g === "string" ? g : g.group); }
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

function chartRates(r, W, big) {
  const d = state.data, g = visible(r), truth = d.has_truth, LAB = big ? 150 : 118, PADR = 60;
  const ref = g.find((x) => x.group === r.reference), line = ref.selection_rate * d.settings.thr;
  const max = niceMax(Math.max(line, ...g.map((x) => x.selection_rate), ...(truth ? g.map((x) => x.mgmt_rate || 0) : [0])));
  const bh = big ? 16 : 12, gap = 3, rowH = truth ? 2 * bh + gap + 22 : bh + 26, top = 30;
  const H = top + g.length * rowH + 24, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw;
  let s = ticks(max).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 22}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, tip = esc(tipGroup(r, x));
    s += rowLabel(x, y0 + (truth ? bh - 2 : bh / 2 - 4), LAB, true);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 4}" width="${pw + PADR}" height="${rowH - 10}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.selection_rate) - LAB, bh)}" style="fill:var(--ai)" data-tip="${tip}"/>`;
    s += `<text x="${sx(x.selection_rate) + 6}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.selection_rate)}</text>`;
    if (truth) {
      const y1 = y0 + bh + gap;
      s += `<path d="${barPath(LAB, y1, sx(x.mgmt_rate) - LAB, bh)}" style="fill:var(--mgr)" data-tip="${tip}"/>`;
      s += `<text x="${sx(x.mgmt_rate) + 6}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.mgmt_rate)}</text>`;
    }
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 22}"/>`;
  s += `<line class="ref" x1="${sx(line)}" x2="${sx(line)}" y1="${top - 10}" y2="${H - 22}"/>
        <text x="${sx(line)}" y="${top - 16}" text-anchor="middle" class="ink">Fairness line: ${Math.round(d.settings.thr * 100)}% of ${esc(gname(r.reference))} (${pct(line)})</text>`;
  return `${truth ? key([["--ai", "AI recommendation"], ["--mgr", "Reference rating"]]) : ""}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of each group recommended for a top rating by the AI${truth ? " and rated top in the reference rating" : ""}">${s}</svg>`;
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
  return `<div class="card-head"><div><h2>AI recommendation vs reference rating</h2><p class="card-sub">Average score out of 100 for each group, same colours as above. A shorter blue bar than orange means the AI scores the group lower than the reference does.</p></div></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI recommendation and reference scores by group">${s}</svg>`;
}

function chartOdds(r, W) {
  const d = state.data, g = visible(r), LAB = 118, PADR = 50;
  if (!d.has_truth) return `<h3>Equalized odds and equal opportunity</h3><div class="note-box">Add a reference rating to the file (an independent assessment, or a manager's rating made without seeing the AI recommendation) to compute equalized odds.</div>`;
  const bh = 11, gap = 2, rowH = 2 * bh + gap + 20, top = 12, H = top + g.length * rowH + 22, pw = W - LAB - PADR, sx = (v) => LAB + (v || 0) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${x.group}</b><br>Of the people the reference rating rated top, the AI also recommended ${pct(x.tpr, 1)} for a top rating<br>Of the rest, the AI still recommended ${pct(x.fpr, 1)}`);
    s += rowLabel(x, y0 + bh - 4, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 3}" width="${pw + PADR}" height="${rowH - 8}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.tpr) - LAB, bh)}" style="fill:var(--tpr)" data-tip="${tip}"/><text x="${sx(x.tpr) + 5}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.tpr)}</text>`;
    s += `<path d="${barPath(LAB, y1, sx(x.fpr) - LAB, bh)}" style="fill:var(--fpr)" data-tip="${tip}"/><text x="${sx(x.fpr) + 5}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.fpr)}</text>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 20}"/>`;
  return `<h3>Equalized odds and equal opportunity</h3><p class="sub">True positive rate (strong performers the AI also recommended) and false positive rate by group. Equal opportunity compares the true positive rates; equalized odds takes the larger of the two gaps. ${refCaveat()}</p>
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
  const avg = (v) => (v == null ? "—" : v.toFixed(1));
  if (d.has_scores) cols.push(["AI avg.", (x) => avg(x.ai_avg), "num"], ["Reference avg.", (x) => avg(x.mgmt_avg), "num"]);
  cols.push(["AI top-rating %", (x) => pct(x.selection_rate, 1), "num"]);
  if (d.has_truth) cols.push(["Reference top-rating %", (x) => pct(x.mgmt_rate, 1), "num"]);
  cols.push(["Disparate impact ratio", (x) => r2(x.impact_ratio), "num"]);
  cols.push(["Likely real?", (x) => x.suppressed ? "Hidden" : (x.status === "bad" || x.status === "warn") ? esc(evidenceText(x)) : "", ""]);
  const SHORT = { bad: "Flagged", warn: "Watch", ok: "OK", small: "Too few to judge" };
  cols.push(["Status", (x) => `<span class="st"><span class="dot ${x.status}"></span>${x.suppressed ? "Hidden" : SHORT[x.status] || STATUS[x.status]}</span>`, ""]);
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
  const tick = () => { status.hidden = false; status.innerHTML = `<span class="spin"></span>Writing with ${esc(modelName(state.model))}… ${Math.round((Date.now() - t0) / 1000)}s. Free models can take up to two minutes.`; };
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
    el.innerHTML = `<div class="alert warn">${esc(dr.error)} The standard report is shown instead.</div>
      <div class="report"><div class="report-bar"><span class="meta">Standard report, generated from fixed rules</span></div><div class="report-body doc">${rulesHtml()}</div></div>`;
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
  return `${head}\n\n${dr.text}\n\n---\n*Generated by ${dr.model} via OpenRouter from the audit figures on ${day}.*\n\n**Guardrail checks (${g ? g.passed : "?"} of ${g ? g.total : "?"} passed${g && g.retried ? "; model asked to rewrite once" : ""}):**\n${checks}\n`;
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
  $("#dept-wrap").hidden = !o.dept_column;
  if (o.dept_column) $("#dept").innerHTML = ["All", ...o.departments].map((v) => `<option ${v === d.settings.dept ? "selected" : ""}>${esc(v)}</option>`).join("");
  $("#top-opts").innerHTML = o.top_options.map((t) => `<label><input type="radio" name="top" value="${esc(t)}" ${t === d.settings.top ? "checked" : ""}> ${esc(t)}</label>`).join("");
  $("#ref-opts").innerHTML = Object.entries(d.ref_sources || {}).map(([k, v]) => `<label><input type="radio" name="ref" value="${esc(k)}" ${k === d.settings.ref_source ? "checked" : ""}> ${esc(v)}${k === d.defaults.ref_source ? " <span class='muted'>(recommended)</span>" : ""}</label>`).join("");
}
async function loadModels() {
  try {
    const m = await api("models");
    state.models = m;
    let saved = ""; try { saved = localStorage.getItem("model") || ""; } catch {}
    state.model = m.models.some((x) => x.id === saved) ? saved : m.default;
    $("#model").innerHTML = m.models.map((x) => `<option value="${esc(x.id)}" ${x.id === state.model ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  } catch {
    state.models = { server_key: false, models: [] };
    $("#model").innerHTML = `<option value="">Models unavailable</option>`;
  }
  renderAIStatus();
}
function renderAIStatus() {
  const on = (state.models && state.models.server_key) || ownKey();
  $("#ai-status").textContent = on
    ? `AI is on${ownKey() ? ", using your key" : ""}. If this model is busy, another free model answers automatically.`
    : "AI is off: no OpenRouter key is set on the server. Add your own key below.";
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
    c.push({ g: "Go to", t: "Details", i: "go", k: "G G", run: () => go("groups") });
    c.push({ g: "Go to", t: "Remediation report", i: "go", k: "G R", run: () => go("report") });
    state.data.dims.forEach((r, i) => c.push({ g: "Go to", t: `${label(r.dim)} analysis`, i: "go", run: () => { state.activeDim = i; renderTabs(); renderGroups(); go("groups"); } }));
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
  $("#dim-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.activeDim = +b.dataset.i; renderTabs(); renderGroups(); });
  $("#dim-tabs").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const n = state.data.dims.length; state.activeDim = (state.activeDim + (e.key === "ArrowRight" ? 1 : n - 1)) % n;
    renderTabs(); renderGroups(); $(`#dim-tabs [data-i="${state.activeDim}"]`).focus();
  });
  $("#draft-btn").addEventListener("click", draftReport);
  $("#go-report").addEventListener("click", () => { go("report"); if (!state.draft || state.draft.error || state.draft.stale) draftReport(); });
  $("#dl-rules").addEventListener("click", () => { if (!state.data) return; download("bias_audit_standard_report.md", state.data.report_md, "text/markdown"); toast("Standard report downloaded"); });
  $("#export").addEventListener("click", exportMetrics);
  $("#open-chat").addEventListener("click", openChat);
  $("#close-chat").addEventListener("click", closeChat);
  $("#scrim").addEventListener("click", closeChat);
  $("#see-details").addEventListener("click", () => go("groups"));
  $("#config-edit").addEventListener("click", openSettings);
  $("#top-select").addEventListener("change", (e) => { state.top = e.target.value; scheduleRun(); });
  $("#simple-report").addEventListener("click", () => { go("report"); if (!state.draft || state.draft.error || state.draft.stale) draftReport(); });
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
  $("#dept").addEventListener("change", (e) => { state.dept = e.target.value; scheduleRun(); });
  $("#top-opts").addEventListener("change", (e) => { state.top = e.target.value; scheduleRun(); });
  $("#ref-opts").addEventListener("change", (e) => { state.ref = e.target.value; scheduleRun(); });
  $("#thr").addEventListener("input", (e) => { state.thr = +e.target.value; $("#thr-out").textContent = state.thr.toFixed(2); scheduleRun(250); });
  $("#model").addEventListener("change", (e) => { state.model = e.target.value; try { localStorage.setItem("model", state.model); } catch {} });
  const key = $("#own-key"); key.value = ownKey();
  key.addEventListener("change", () => { try { key.value.trim() ? sessionStorage.setItem("orKey", key.value.trim()) : sessionStorage.removeItem("orKey"); } catch {} renderAIStatus(); });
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
    if (Date.now() - gPressed < 800) { const v = { o: "overview", g: "groups", r: "report" }[e.key.toLowerCase()]; if (v) { go(v); gPressed = 0; } }
  });
}

bind();
bindTooltip();
loadModels();
loadLibrary();
route();
