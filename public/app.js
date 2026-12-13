/* Rating fairness audit — front end.
   All numbers come from the Python API (/api/audit). This file turns them into plain language and charts,
   and talks to /api/report and /api/chat. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
const r2 = (x) => (x == null ? "—" : x.toFixed(2));
const pts = (x) => (x == null ? "—" : (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(1) + " pts");
const label = (s) => String(s).replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const STATUS = { bad: "Below threshold", warn: "Close to threshold", ok: "Fair", small: "Too few people" };
const BAND_VARS = { "Outstanding": "--b-out", "Exceeds Expectations": "--b-exc", "Meets Expectations": "--b-meets",
  "Needs Improvement": "--b-ni", "Unsatisfactory": "--b-uns" };
const BAND_SHORT = { "Outstanding": "Outstanding", "Exceeds Expectations": "Exceeds", "Meets Expectations": "Meets",
  "Needs Improvement": "Needs improvement", "Unsatisfactory": "Unsatisfactory" };
const ICON = {
  bad: `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 1.5 15 14H1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 6v3.5M8 11.5v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  warn: `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.5V9M8 11v.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  ok: `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m5 8.2 2 2 4-4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

const state = { csv: null, name: null, dims: null, top: "Exceeds or Outstanding", thr: 0.8, dept: "All",
  data: null, activeDim: 0, models: null, model: null, draft: null, chat: [], busy: false };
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
  const seq = ++runSeq;
  document.body.classList.add("loading");
  try {
    const data = await api("audit", { csv: state.csv, name: state.name, dims: state.dims, top: state.top, thr: state.thr, dept: state.dept });
    if (seq !== runSeq) return;
    state.data = data; state.dims = data.settings.dims;
    if (state.activeDim >= data.dims.length) state.activeDim = 0;
    showError("");
    renderAll();
  } catch (e) {
    if (seq === runSeq) { showError(e.message); if (!state.data) $("#status").innerHTML = "Could not run the audit"; }
  } finally {
    if (seq === runSeq) document.body.classList.remove("loading");
  }
}
function showError(msg) { const el = $("#error"); el.hidden = !msg; el.textContent = msg; }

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
  d.dims.forEach((r) => {
    const ref = r.groups.find((x) => x.group === r.reference);
    r.groups.filter((g) => g.n >= d.options.min_n && (g.status === "bad" || g.status === "warn"))
      .forEach((g) => out.push({ r, g, ref, level: g.status }));
  });
  return out.sort((a, b) => a.g.impact_ratio - b.g.impact_ratio);
}

function explain(it) {
  const d = state.data, { r, g, ref } = it;
  const less = Math.round((1 - g.impact_ratio) * 100);
  const title = `${who(r.dim, g.group)} get top AI ratings ${less}% less often than ${who(r.dim, ref.group, false)}.`;
  const parts = [`The AI rated ${pct(g.selection_rate)} of them ${d.settings.top.toLowerCase()}, against ${pct(ref.selection_rate)} of ${who(r.dim, ref.group, false)}.`];
  let tag = "";
  if (d.has_truth && ref.mgmt_rate) {
    const m = g.mgmt_rate / ref.mgmt_rate;
    if (m >= 0.9) { parts.push(`Their managers rated them about the same (${pct(g.mgmt_rate)} vs ${pct(ref.mgmt_rate)}), so the gap comes from the AI.`); tag = "Gap comes from the AI"; }
    else { parts.push(`Managers also rated them lower (${pct(g.mgmt_rate)} vs ${pct(ref.mgmt_rate)}), so check the managers' ratings as well as the AI.`); tag = "AI and managers both rate lower"; }
  }
  if (d.has_scores && g.score_gap != null && g.score_gap <= -1) parts.push(`On average the AI scores them ${Math.abs(g.score_gap).toFixed(1)} points below their managers.`);
  return { title, body: parts.join(" "), tag };
}

/* ------------------------------------------------------------------ render */
function renderAll() {
  renderVerdict();
  renderFindings();
  renderTabs();
  renderDim();
  renderReportStatic();
  renderSettings();
  renderChips();
  if (state.draft && !state.draft.error && state.draft.sig !== sig()) { state.draft.stale = true; renderDraft(); }
}

function renderVerdict() {
  const d = state.data, list = issues(), bad = list.filter((x) => x.level === "bad"), warn = list.filter((x) => x.level === "warn");
  const st = $("#status");
  if (bad.length) {
    st.className = "status bad"; st.innerHTML = `${ICON.bad} Possible bias found`;
    const names = [...new Map(bad.map((x) => [x.r.dim + x.g.group, who(x.r.dim, x.g.group, false)])).values()];
    $("#headline").textContent = `The AI gives ${joinAnd(names)} fewer top ratings than other employees.`;
  } else if (warn.length) {
    st.className = "status warn"; st.innerHTML = `${ICON.warn} Close to the line`;
    $("#headline").textContent = `No group fails the fairness test, but ${warn.length === 1 ? "one group is" : warn.length + " groups are"} close.`;
  } else {
    st.className = "status ok"; st.innerHTML = `${ICON.ok} No bias found`;
    $("#headline").textContent = "The AI gives top ratings to every group at a similar rate.";
  }
  const dims = joinAnd(d.dims.map((r) => label(r.dim).toLowerCase()));
  const src = state.csv ? `${esc(state.name)}` : "the sample data";
  $("#scope").innerHTML = `Based on ${d.employees.toLocaleString()} employees in ${src}${d.settings.dept !== "All" ? `, ${esc(d.settings.dept)} only` : ""}, comparing ${esc(dims)}. A top rating means ${esc(d.settings.top.toLowerCase())}. <button type="button" id="scope-change">Change</button>`;
  $("#scope-change").onclick = openSettings;
}

function renderFindings() {
  const list = issues(), bad = list.filter((x) => x.level === "bad"), warn = list.filter((x) => x.level === "warn");
  $("#affected-block").hidden = !bad.length && !warn.length;
  const shown = bad.length ? bad : warn;
  $("#findings").innerHTML = shown.map((it) => {
    const e = explain(it);
    return `<li class="finding ${it.level}">
      <div><h3>${esc(e.title)}</h3><p>${esc(e.body)}</p></div>
      <div class="mini">${miniChart(it)}</div></li>`;
  }).join("");
  $("#watch").innerHTML = bad.length && warn.length
    ? `Also worth watching: ${esc(joinAnd(warn.map((x) => `${who(x.r.dim, x.g.group, false)} (${Math.round((1 - x.g.impact_ratio) * 100)}% fewer top ratings)`)))}. They are within the threshold but close to it.`
    : "";
}

function miniChart(it) {
  const d = state.data, { r, g, ref } = it, W = 260, LAB = 74, bh = 9, gap = 3;
  const rows = [["AI", "selection_rate", "--ai"]];
  if (d.has_truth) rows.push(["Managers", "mgmt_rate", "--mgr"]);
  const max = Math.max(...rows.flatMap(([, k]) => [g[k], ref[k]]), 0.01) * 1.15;
  const sx = (v) => ((W - LAB - 40) * v) / max;
  let s = "", y = 4;
  rows.forEach(([name, k, c]) => {
    s += `<text x="0" y="${y + bh + 1}" dominant-baseline="middle" class="ink">${name}</text>`;
    s += `<rect x="${LAB}" y="${y}" width="${Math.max(1, sx(g[k]))}" height="${bh}" rx="3" style="fill:var(${c})"><title>${esc(g.group)}: ${pct(g[k])}</title></rect>`;
    s += `<text x="${LAB + sx(g[k]) + 5}" y="${y + bh / 2}" dominant-baseline="middle" class="ink">${pct(g[k])}</text>`;
    s += `<rect x="${LAB}" y="${y + bh + gap}" width="${Math.max(1, sx(ref[k]))}" height="${bh}" rx="3" style="fill:var(--ref)"><title>${esc(ref.group)}: ${pct(ref[k])}</title></rect>`;
    s += `<text x="${LAB + sx(ref[k]) + 5}" y="${y + bh + gap + bh / 2}" dominant-baseline="middle">${pct(ref[k])}</text>`;
    y += 2 * bh + gap + 14;
  });
  return `<svg viewBox="0 0 ${W} ${y + 4}" role="img" aria-label="Top-rating rates: ${esc(g.group)} compared with ${esc(ref.group)}">${s}</svg>
    <p class="hint" style="margin-top:4px">Coloured bar: ${esc(g.group)}. Grey bar: ${esc(ref.group)}.</p>`;
}

function renderTabs() {
  $("#dim-tabs").innerHTML = state.data.dims.map((r, i) => `<button role="tab" aria-selected="${i === state.activeDim}" data-i="${i}">
    ${r.status === "bad" || r.status === "warn" ? `<span class="dot ${r.status}" aria-label="${STATUS[r.status]}"></span>` : ""}${esc(label(r.dim))}</button>`).join("");
}

function renderDim() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) return;
  const ref = r.groups.find((x) => x.group === r.reference);
  const flagged = r.groups.filter((g) => g.status === "bad");
  const read = flagged.length
    ? `${joinAnd(flagged.map((g) => who(r.dim, g.group)))} fall left of the dashed line: they get top AI ratings less than ${Math.round(d.settings.thr * 100)}% as often as ${who(r.dim, ref.group, false)}.`
    : `Every group is right of the dashed line, so no group fails the four-fifths test for ${label(r.dim).toLowerCase()}.`;
  $("#dim-chart").innerHTML = `<div class="chart">${chartRates(r, 820, true)}</div><p class="readout">${esc(read)}</p>`;
  const pool = r.groups.filter((x) => x.n >= d.options.min_n);
  const lo = d.has_scores && (pool.length ? pool : r.groups).reduce((a, b) => (b.score_gap < a.score_gap ? b : a));
  $("#dim-detail").innerHTML = `
    <div class="metrics">
      <div><div class="label">Lowest impact ratio</div><div class="value">${r2(r.worst_di)}</div><div class="label">${esc(r.worst_group)}</div></div>
      <div><div class="label">Parity difference</div><div class="value">${pct(r.dpd, 1)}</div><div class="label">highest minus lowest rate</div></div>
      <div><div class="label">Equalised odds difference</div><div class="value">${pct(r.eod, 1)}</div><div class="label">largest error-rate gap</div></div>
      <div><div class="label">Largest AI under-scoring</div><div class="value">${lo ? pts(lo.score_gap) : "—"}</div><div class="label">${lo ? esc(lo.group) : "needs both scores"}</div></div>
    </div>
    <div class="charts">
      <div class="chart">${chartOdds(r, 460)}</div>
      <div class="chart">${chartGap(r, 460)}</div>
      <div class="chart">${chartMix(r, 460)}</div>
    </div>
    <div class="table-wrap">${tableDim(r)}</div>`;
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
function rowLabel(g, y, LAB) {
  return `<text x="${LAB - 12}" y="${y}" text-anchor="end" class="ink" dominant-baseline="middle">${esc(g.group)}${g.status === "small" ? " *" : ""}</text>
          <text x="${LAB - 12}" y="${y + 15}" text-anchor="end" dominant-baseline="middle">${g.n} people</text>`;
}
const key = (items) => `<div class="key">${items.map(([v, t]) => `<span><span class="sw" style="background:var(${v})"></span>${t}</span>`).join("")}</div>`;
function tipGroup(r, g) {
  const d = state.data;
  let t = `<b>${esc(g.group)}</b>, ${g.n} people<br>AI top ratings ${pct(g.selection_rate, 1)}`;
  if (d.has_truth) t += `<br>Managers' top ratings ${pct(g.mgmt_rate, 1)}`;
  t += `<br>Impact ratio ${r2(g.impact_ratio)} vs ${esc(r.reference)}`;
  if (d.has_scores) t += `<br>AI score vs managers ${pts(g.score_gap)}`;
  return t;
}

function chartRates(r, W, big) {
  const d = state.data, g = r.groups, truth = d.has_truth, LAB = big ? 150 : 118, PADR = 60;
  const ref = g.find((x) => x.group === r.reference), line = ref.selection_rate * d.settings.thr;
  const max = niceMax(Math.max(line, ...g.map((x) => x.selection_rate), ...(truth ? g.map((x) => x.mgmt_rate || 0) : [0])));
  const bh = big ? 16 : 12, gap = 3, rowH = truth ? 2 * bh + gap + 22 : bh + 26, top = 30;
  const H = top + g.length * rowH + 24, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw;
  let s = ticks(max).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 22}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, tip = esc(tipGroup(r, x));
    s += rowLabel(x, y0 + (truth ? bh - 2 : bh / 2 - 4), LAB);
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
        <text x="${sx(line)}" y="${top - 16}" text-anchor="middle" class="ink">Fairness line: ${Math.round(d.settings.thr * 100)}% of ${esc(r.reference)} (${pct(line)})</text>`;
  return `${truth ? key([["--ai", "AI rating"], ["--mgr", "Manager rating"]]) : ""}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of each group given a top rating by the AI${truth ? " and by managers" : ""}">${s}</svg>`;
}

function chartOdds(r, W) {
  const d = state.data, g = r.groups, LAB = 118, PADR = 50;
  if (!d.has_truth) return `<h3>Agreement with managers</h3><div class="note-box">Add a management rating to the file to compare the AI with managers.</div>`;
  const bh = 11, gap = 2, rowH = 2 * bh + gap + 20, top = 12, H = top + g.length * rowH + 22, pw = W - LAB - PADR, sx = (v) => LAB + (v || 0) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    const tip = esc(`<b>${x.group}</b><br>Of the people managers rated top, the AI also rated ${pct(x.tpr, 1)} top<br>Of the rest, the AI still rated ${pct(x.fpr, 1)} top`);
    s += rowLabel(x, y0 + bh - 4, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 3}" width="${pw + PADR}" height="${rowH - 8}" data-tip="${tip}"/>`;
    s += `<path d="${barPath(LAB, y0, sx(x.tpr) - LAB, bh)}" style="fill:var(--tpr)" data-tip="${tip}"/><text x="${sx(x.tpr) + 5}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.tpr)}</text>`;
    s += `<path d="${barPath(LAB, y1, sx(x.fpr) - LAB, bh)}" style="fill:var(--fpr)" data-tip="${tip}"/><text x="${sx(x.fpr) + 5}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.fpr)}</text>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 20}"/>`;
  return `<h3>Agreement with managers (equalised odds)</h3><p class="sub">Similar bars in every group mean the AI makes the same kinds of mistakes for everyone.</p>
    ${key([["--tpr", "Top performers the AI also rated top"], ["--fpr", "Others the AI rated top"]])}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="True and false positive rates by group">${s}</svg>`;
}

function chartGap(r, W) {
  const d = state.data, g = r.groups, LAB = 118, PADR = 50;
  if (!d.has_scores) return `<h3>AI score vs managers</h3><div class="note-box">Needs both an AI score and a management score.</div>`;
  const lim = Math.max(3, Math.ceil(Math.max(...g.map((x) => Math.abs(x.score_gap || 0))) * 1.25));
  const bh = 13, rowH = 36, top = 8, H = top + g.length * rowH + 22, pw = W - LAB - PADR, x0 = LAB + pw / 2, sx = (v) => x0 + (v / lim) * (pw / 2);
  let s = [-lim, 0, lim].map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 4}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${t > 0 ? "+" : t < 0 ? "−" : ""}${Math.abs(t)}</text>`).join("");
  g.forEach((x, i) => {
    const y = top + i * rowH + 6, v = x.score_gap || 0, neg = v < 0, w = Math.abs(sx(v) - x0);
    const tip = esc(`<b>${x.group}</b><br>Average AI score ${x.ai_avg == null ? "—" : x.ai_avg.toFixed(1)}<br>Average manager score ${x.mgmt_avg == null ? "—" : x.mgmt_avg.toFixed(1)}`);
    s += rowLabel(x, y + bh / 2 - 6, LAB);
    s += `<rect class="hit" x="${LAB}" y="${y - 6}" width="${pw}" height="${rowH - 6}" data-tip="${tip}"/>`;
    s += `<path d="${neg ? barPathLeft(x0 - w, y, w, bh) : barPath(x0, y, w, bh)}" style="fill:var(${neg ? "--neg" : "--pos"})" data-tip="${tip}"/>`;
    s += `<text x="${neg ? sx(v) - 5 : sx(v) + 5}" y="${y + bh / 2}" text-anchor="${neg ? "end" : "start"}" dominant-baseline="middle" class="ink">${pts(v)}</text>`;
  });
  s += `<line class="axis" x1="${x0}" x2="${x0}" y1="${top - 4}" y2="${H - 20}"/>`;
  return `<h3>AI score minus manager score</h3><p class="sub">Average points on the 0–100 appraisal score. Below zero means the AI scores the group lower.</p>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI score minus manager score by group">${s}</svg>`;
}

function chartMix(r, W) {
  const d = state.data, g = r.groups, LAB = 118;
  if (!d.has_bands) return `<h3>Rating mix</h3><div class="note-box">Needs AI and management ratings to compare rating bands.</div>`;
  const bands = d.options.bands, bh = 11, gap = 3, rowH = 2 * bh + gap + 20, top = 4, H = top + g.length * rowH + 4, pw = W - LAB - 70;
  let s = "";
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4;
    s += rowLabel(x, y0 + bh - 4, LAB);
    [["Manager", y0, "Managers"], ["AI", y0 + bh + gap, "AI"]].forEach(([src, y, name]) => {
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
  return `<h3>Rating mix: managers vs AI</h3><p class="sub">Share of each group in each rating band.</p>
    ${key(bands.map((b) => [BAND_VARS[b], BAND_SHORT[b]]))}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rating band mix by group">${s}</svg>`;
}

function tableDim(r) {
  const d = state.data;
  const cols = [["Group", (x) => esc(x.group) + (x.group === r.reference ? " <span class='muted'>(reference)</span>" : ""), ""],
    ["People", (x) => x.n, "num"], ["AI top rate", (x) => pct(x.selection_rate, 1), "num"]];
  if (d.has_truth) cols.push(["Manager top rate", (x) => pct(x.mgmt_rate, 1), "num"]);
  cols.push(["Impact ratio", (x) => r2(x.impact_ratio), "num"]);
  if (d.has_scores) cols.push(["AI − manager score", (x) => pts(x.score_gap), "num"]);
  if (d.has_truth) cols.push(["TPR", (x) => pct(x.tpr, 1), "num"], ["FPR", (x) => pct(x.fpr, 1), "num"]);
  cols.push(["Status", (x) => `<span class="st"><span class="dot ${x.status}"></span>${STATUS[x.status]}</span>`, ""]);
  return `<table class="data"><thead><tr>${cols.map(([h, , c]) => `<th class="${c}">${h}</th>`).join("")}</tr></thead>
    <tbody>${r.groups.map((x) => `<tr>${cols.map(([, f, c]) => `<td class="${c}">${f(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>
    ${r.groups.some((x) => x.status === "small") ? `<p class="hint">* Fewer than ${d.options.min_n} people: shown, but not used to judge fairness.</p>` : ""}`;
}

/* ------------------------------------------------------------------ report */
function renderReportStatic() { $("#sent-out").textContent = JSON.stringify(state.data.payload, null, 2); }
function sig() { return state.data ? JSON.stringify(state.data.payload) : ""; }
function modelName(id) { const m = state.models && state.models.models.find((x) => x.id === id); return m ? m.name.replace(/\s*\(free\)/i, "") : id; }

function rulesHtml() {
  const d = state.data;
  return `<h2>Summary</h2><p>${esc(d.summary)}</p>
    ${d.recommendations.map((x) => `<div class="rec ${x.priority}"><h3><span class="pri">${x.priority} priority</span>${esc(x.title)}</h3>
      <p>${esc(x.finding)}</p><ul>${x.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>`).join("")}
    <h2>Method</h2><p class="muted">${esc(d.method)}</p>`;
}

async function draftReport() {
  if (!state.data || state.busy) return;
  const btn = $("#draft-btn"), status = $("#draft-status");
  state.busy = true; btn.disabled = true; state.draft = null; $("#draft-out").innerHTML = "";
  const t0 = Date.now();
  const tick = () => { status.innerHTML = `<span class="spin"></span> Writing with ${esc(modelName(state.model))}… ${Math.round((Date.now() - t0) / 1000)} s`; };
  tick(); const timer = setInterval(tick, 1000);
  try {
    const res = await api("report", { payload: state.data.payload, model: state.model });
    state.draft = { ...res, sig: sig(), at: new Date() };
  } catch (e) {
    state.draft = { error: e.message };
  } finally {
    clearInterval(timer); status.textContent = ""; state.busy = false; btn.disabled = false;
    renderDraft();
  }
}

function renderDraft() {
  const el = $("#draft-out"), dr = state.draft;
  if (!dr) { el.innerHTML = ""; return; }
  if (dr.error) {
    el.innerHTML = `<div class="notice warn">${esc(dr.error)} Here is the standard report instead.</div><div class="report-doc doc">${rulesHtml()}</div>`;
    return;
  }
  const used = dr.model !== dr.requested_model ? ` (${esc(modelName(dr.requested_model))} was busy, so another free model answered)` : "";
  el.innerHTML = `${dr.stale ? `<div class="notice warn">The settings changed since this report was written. Write it again to match the figures on screen.</div>` : ""}
    ${dr.unverified.length ? `<div class="notice warn">Check these numbers before sharing: ${dr.unverified.map(esc).join(", ")}. They don't match the audit figures.</div>` : ""}
    <div class="report-doc doc">${md(dr.text)}</div>
    <div class="report-meta"><span>Written by ${esc(modelName(dr.model))}${used}. Review it before sharing.</span>
      <button type="button" class="btn small-btn" id="dl-draft">Download (.md)</button>
      <button type="button" class="btn small-btn" id="copy-draft">Copy text</button></div>`;
  $("#dl-draft").onclick = () => download("bias_audit_report.md", `${dr.text}\n\n---\n*Written by ${dr.model} via OpenRouter from the audit figures on ${dr.at.toISOString().slice(0, 10)}. Reviewed by: ______*\n`, "text/markdown");
  $("#copy-draft").onclick = async (e) => { try { await navigator.clipboard.writeText(dr.text); e.target.textContent = "Copied"; } catch { e.target.textContent = "Copy failed"; } };
}

/* ------------------------------------------------------------------ chat */
function renderChips() {
  const d = state.data, worst = issues()[0];
  const qs = [
    "Summarise the results in three sentences for HR leadership.",
    worst && d.has_truth ? `Is the gap for ${who(worst.r.dim, worst.g.group, false)} coming from the AI or from managers?` : "What extra data would make this audit stronger?",
    "What should HR do first, before ratings are final?",
    "Explain equalised odds using these results.",
  ];
  $("#chips").innerHTML = state.chat.length ? "" : qs.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join("");
}
function renderChat() {
  $("#chat").innerHTML = state.chat.map((m) => m.role === "user" ? `<div class="msg user">${esc(m.content)}</div>`
    : m.error ? `<div class="msg err">${esc(m.content)}</div>`
    : m.pending ? `<div class="msg assistant"><span class="spin"></span> Thinking…</div>`
    : `<div class="msg assistant"><div class="doc">${md(m.content)}</div><div class="meta">${esc(modelName(m.model))}${m.unverified && m.unverified.length ? `. Check these numbers: ${m.unverified.map(esc).join(", ")}` : ""}</div></div>`).join("");
  const c = $("#chat"); c.scrollTop = c.scrollHeight;
  renderChips();
}
async function ask(q) {
  q = q.trim();
  if (!q || !state.data || state.busy) return;
  state.busy = true; $("#chat-send").disabled = true;
  state.chat.push({ role: "user", content: q }, { role: "assistant", pending: true });
  renderChat();
  const history = state.chat.filter((m) => !m.pending && !m.error).map((m) => ({ role: m.role, content: m.content }));
  try {
    const res = await api("chat", { payload: state.data.payload, messages: history, model: state.model });
    state.chat[state.chat.length - 1] = { role: "assistant", content: res.text, model: res.model, unverified: res.unverified };
  } catch (e) {
    state.chat[state.chat.length - 1] = { role: "assistant", content: e.message, error: true };
  } finally {
    state.busy = false; $("#chat-send").disabled = false; renderChat();
  }
}
function openChat() { $("#chat-panel").hidden = false; $("#open-chat").hidden = true; $("#chat-input").focus(); }
function closeChat() { $("#chat-panel").hidden = true; $("#open-chat").hidden = false; $("#open-chat").focus(); }

/* ------------------------------------------------------------------ settings */
function openSettings() { $("#settings").showModal(); }
function renderSettings() {
  const d = state.data, o = d.options, selected = new Set(d.settings.dims);
  const blocked = d.settings.dept !== "All" ? o.dept_column : null;
  $("#data-line").textContent = state.csv ? `Using ${state.name} (${d.employees.toLocaleString()} employees).` : `Using the sample data: ${d.employees.toLocaleString()} made-up employees with bias built in.`;
  $("#dims").innerHTML = o.candidates.map((c) => {
    const dis = c === blocked || (!selected.has(c) && selected.size >= 3);
    return `<label class="${dis ? "disabled" : ""}"><input type="checkbox" value="${esc(c)}" ${selected.has(c) ? "checked" : ""} ${dis ? "disabled" : ""}> ${esc(label(c))}</label>`;
  }).join("");
  $("#dept-wrap").hidden = !o.dept_column;
  if (o.dept_column) $("#dept").innerHTML = ["All", ...o.departments].map((v) => `<option ${v === d.settings.dept ? "selected" : ""}>${esc(v)}</option>`).join("");
  $("#top-opts").innerHTML = o.top_options.map((t) => `<label><input type="radio" name="top" value="${esc(t)}" ${t === d.settings.top ? "checked" : ""}> ${esc(t)}</label>`).join("");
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
    : "AI is off: no OpenRouter key is set on the server. Add your own key below, or ask the team lead to set OPENROUTER_API_KEY.";
}

/* ------------------------------------------------------------------ markdown (small, safe subset) */
function inline(s) {
  return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
}
function md(src) {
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
function bind() {
  $("#dim-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.activeDim = +b.dataset.i; renderTabs(); renderDim(); });
  $("#dim-tabs").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const n = state.data.dims.length; state.activeDim = (state.activeDim + (e.key === "ArrowRight" ? 1 : n - 1)) % n;
    renderTabs(); renderDim(); $(`#dim-tabs [data-i="${state.activeDim}"]`).focus();
  });
  $("#draft-btn").addEventListener("click", draftReport);
  $("#dl-rules").addEventListener("click", () => state.data && download("bias_audit_standard_report.md", state.data.report_md, "text/markdown"));
  $("#dl-metrics").addEventListener("click", () => state.data && download("bias_audit_metrics.csv", state.data.metrics_csv, "text/csv"));
  $("#open-chat").addEventListener("click", openChat);
  $("#close-chat").addEventListener("click", closeChat);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#chat-panel").hidden && !$("#settings").open) closeChat(); });
  $("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) ask(c.textContent); });
  $("#chat-form").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#chat-input").value; $("#chat-input").value = ""; ask(v); });
  $("#chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); } });
  $("#chat-clear").addEventListener("click", () => { state.chat = []; renderChat(); });
  $("#open-settings").addEventListener("click", openSettings);
  $("#dims").addEventListener("change", () => { state.dims = $$("#dims input:checked").map((i) => i.value); if (!state.dims.length) state.dims = null; scheduleRun(); });
  $("#dept").addEventListener("change", (e) => { state.dept = e.target.value; scheduleRun(); });
  $("#top-opts").addEventListener("change", (e) => { state.top = e.target.value; scheduleRun(); });
  $("#thr").addEventListener("input", (e) => { state.thr = +e.target.value; $("#thr-out").textContent = state.thr.toFixed(2); scheduleRun(250); });
  $("#model").addEventListener("change", (e) => { state.model = e.target.value; try { localStorage.setItem("model", state.model); } catch {} });
  const key = $("#own-key"); key.value = ownKey();
  key.addEventListener("change", () => { try { key.value.trim() ? sessionStorage.setItem("orKey", key.value.trim()) : sessionStorage.removeItem("orKey"); } catch {} renderAIStatus(); });
  $("#file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 4e6) { showError("That file is larger than 4 MB. Upload a smaller extract."); return; }
    state.csv = await f.text(); state.name = f.name; state.dims = null; state.dept = "All"; state.draft = null; state.chat = [];
    e.target.value = ""; renderDraft(); renderChat(); run();
  });
  $("#use-sample").addEventListener("click", () => { state.csv = null; state.name = null; state.dims = null; state.dept = "All"; state.draft = null; state.chat = []; renderDraft(); renderChat(); run(); });
}

bind();
bindTooltip();
loadModels();
run();
