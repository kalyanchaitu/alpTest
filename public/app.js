/* AI Bias Audit dashboard — front end.
   All numbers come from the Python API (/api/audit). This file only draws them and talks to /api/report and /api/chat. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 1) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
const r2 = (x) => (x == null ? "—" : x.toFixed(2));
const pts = (x) => (x == null ? "—" : (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(1) + " pts");
const label = (s) => String(s).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const STATUS = { bad: "Adverse impact", warn: "Monitor", ok: "Within threshold", small: "Low sample" };
const BAND_VARS = { "Outstanding": "--b-out", "Exceeds Expectations": "--b-exc", "Meets Expectations": "--b-meets",
  "Needs Improvement": "--b-ni", "Unsatisfactory": "--b-uns" };
const BAND_SHORT = { "Outstanding": "Outstanding", "Exceeds Expectations": "Exceeds", "Meets Expectations": "Meets",
  "Needs Improvement": "Needs impr.", "Unsatisfactory": "Unsatisfactory" };

const state = {
  csv: null, name: null, dims: null, top: "Exceeds or Outstanding", thr: 0.8, dept: "All",
  data: null, activeDim: 0, models: null, model: null, draft: null, chat: [], busy: false,
};
let runTimer = null, runSeq = 0;

/* ------------------------------------------------------------------ API */
function ownKey() { return sessionStorage.getItem("orKey") || ""; }
async function api(path, body) {
  const headers = { "Content-Type": "application/json" };
  if (ownKey()) headers["X-OpenRouter-Key"] = ownKey();
  const res = await fetch("/api/" + path, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  let data;
  try { data = await res.json(); } catch { throw new Error(`The server returned an unexpected response (${res.status}).`); }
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
    state.data = data;
    state.dims = data.settings.dims;
    if (state.activeDim >= data.dims.length) state.activeDim = 0;
    showError("");
    renderAll();
  } catch (e) {
    if (seq === runSeq) showError(e.message);
  } finally {
    if (seq === runSeq) document.body.classList.remove("loading");
  }
}

function showError(msg) {
  const el = $("#error");
  el.hidden = !msg;
  el.textContent = msg;
}

/* ------------------------------------------------------------------ controls */
function renderControls() {
  const d = state.data, o = d.options;
  const selected = new Set(d.settings.dims);
  const blocked = d.settings.dept !== "All" ? o.dept_column : null;
  $("#dims").innerHTML = o.candidates.map((c) => {
    const dis = c === blocked || (!selected.has(c) && selected.size >= 3);
    return `<label class="${dis ? "disabled" : ""}"><input type="checkbox" value="${esc(c)}" ${selected.has(c) ? "checked" : ""} ${dis ? "disabled" : ""}> ${esc(label(c))}</label>`;
  }).join("") || `<p class="hint">No group columns found.</p>`;

  $("#dept-wrap").hidden = !o.dept_column;
  if (o.dept_column) {
    $("#dept").innerHTML = ["All", ...o.departments].map((v) => `<option ${v === d.settings.dept ? "selected" : ""}>${esc(v)}</option>`).join("");
  }
  $("#top").innerHTML = o.top_options.map((t) => `<label><input type="radio" name="top" value="${esc(t)}" ${t === d.settings.top ? "checked" : ""}> ${esc(t)}</label>`).join("");
}

function bindControls() {
  $("#dims").addEventListener("change", () => {
    state.dims = $$("#dims input:checked").map((i) => i.value);
    if (!state.dims.length) state.dims = null;
    scheduleRun();
  });
  $("#dept").addEventListener("change", (e) => { state.dept = e.target.value; scheduleRun(); });
  $("#top").addEventListener("change", (e) => { state.top = e.target.value; scheduleRun(); });
  $("#thr").addEventListener("input", (e) => { state.thr = +e.target.value; $("#thr-out").textContent = state.thr.toFixed(2); scheduleRun(250); });
  $("#file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 4e6) { showError("The file is larger than 4 MB. Upload a smaller extract."); return; }
    state.csv = await f.text(); state.name = f.name; state.dims = null; state.dept = "All"; resetAI();
    e.target.value = "";
    run();
  });
  $("#use-sample").addEventListener("click", () => { state.csv = null; state.name = null; state.dims = null; state.dept = "All"; resetAI(); run(); });
  $("#model").addEventListener("change", (e) => { state.model = e.target.value; localStorage.setItem("model", state.model); });
  const key = $("#own-key");
  key.value = ownKey();
  key.addEventListener("change", () => { key.value.trim() ? sessionStorage.setItem("orKey", key.value.trim()) : sessionStorage.removeItem("orKey"); renderAIStatus(); });
}

function resetAI() { state.draft = null; state.chat = []; renderDraft(); renderChat(); }

async function loadModels() {
  try {
    const m = await api("models");
    state.models = m;
    const saved = localStorage.getItem("model");
    state.model = m.models.some((x) => x.id === saved) ? saved : m.default;
    $("#model").innerHTML = m.models.map((x) => `<option value="${esc(x.id)}" ${x.id === state.model ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  } catch (e) {
    $("#model").innerHTML = `<option value="">Models unavailable</option>`;
    state.models = { server_key: false, models: [] };
  }
  renderAIStatus();
}

function renderAIStatus() {
  const on = (state.models && state.models.server_key) || ownKey();
  $("#ai-status").innerHTML = on
    ? `<span class="status"><span class="dot ok"></span>AI features on</span> · ${ownKey() ? "using your key" : "shared key"}. Free models: about 50 requests a day.`
    : `<span class="status"><span class="dot small"></span>AI features off</span>: no API key on the server. Add your own key below, or set <code>OPENROUTER_API_KEY</code> in the deployment.`;
}

/* ------------------------------------------------------------------ overview */
function renderAll() {
  const d = state.data;
  $("#source-line").textContent = `${d.source} · ${d.employees.toLocaleString()} employees · top rating = ${d.settings.top}`;
  renderControls();
  renderKpis();
  renderHeatmap();
  renderTabs();
  renderDim();
  renderRules();
  $("#sent-out").textContent = JSON.stringify(d.payload, null, 2);
  renderChips();
  if (state.draft && state.draft.sig !== sig()) { state.draft.stale = true; renderDraft(); }
}

function renderKpis() {
  const d = state.data, o = d.overall;
  const tiles = [
    { label: "Employees audited", value: d.employees.toLocaleString(), note: `${o.dimensions} dimension${o.dimensions > 1 ? "s" : ""}` },
    d.has_truth
      ? { label: "Top ratings · AI vs managers", value: `${pct(o.ai_top_rate)} vs ${pct(o.mgmt_top_rate)}`, note: `AI ${pts((o.ai_top_rate - o.mgmt_top_rate) * 100).replace(" pts", " points")} vs managers` }
      : { label: "Top ratings by AI", value: pct(o.ai_top_rate), note: "No management rating in this file" },
    { label: "Dimensions with adverse impact", value: `${o.flagged} of ${o.dimensions}`,
      note: `<span class="status"><span class="dot ${o.flagged ? "bad" : "ok"}"></span>${o.flagged ? "Below " + d.settings.thr.toFixed(2) + " threshold" : "All within threshold"}</span>` },
    { label: "Lowest impact ratio", value: r2(o.worst_di), note: `${esc(o.worst_group)} · ${esc(o.worst_dim)}` },
  ];
  $("#kpis").innerHTML = tiles.map((t) => `<div class="kpi"><div class="label">${t.label}</div><div class="value">${t.value}</div><div class="note">${t.note}</div></div>`).join("");
}

function renderHeatmap() {
  const d = state.data, minN = d.options.min_n;
  $("#heatmap").innerHTML = `<table><tbody>${d.dims.map((r) => `<tr><th scope="row">${esc(r.label)}</th>${r.groups.map((g) => `
      <td><div class="cell ${g.status}" data-tip="${esc(tipGroup(r, g))}">
        <div class="g">${esc(g.group)}${g.group === r.reference ? " · reference" : ""}</div>
        <div class="r">${r2(g.impact_ratio)}</div>
        <div class="s"><span class="dot ${g.status}"></span>${STATUS[g.status]}</div>
      </div></td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const t = d.settings.thr.toFixed(2);
  $("#heat-legend").innerHTML = `<span><span class="dot bad"></span>Below ${t}: adverse impact</span><span><span class="dot warn"></span>${t}–0.90: monitor</span><span><span class="dot ok"></span>0.90 or above</span><span><span class="dot small"></span>Fewer than ${minN} employees</span>`;
}

function tipGroup(r, g) {
  const d = state.data;
  let t = `<b>${esc(g.group)}</b> · ${g.n} employees<br>AI top-rating rate ${pct(g.selection_rate)}<br>Impact ratio ${r2(g.impact_ratio)} (vs ${esc(r.reference)})`;
  if (d.has_truth) t += `<br>Managers' top-rating rate ${pct(g.mgmt_rate)}`;
  if (d.has_scores) t += `<br>AI − manager score ${pts(g.score_gap)}`;
  return t;
}

/* ------------------------------------------------------------------ detail */
function renderTabs() {
  $("#dim-tabs").innerHTML = state.data.dims.map((r, i) => `<button role="tab" class="tab ${i === state.activeDim ? "active" : ""}" aria-selected="${i === state.activeDim}" data-i="${i}">
      ${r.status === "bad" || r.status === "warn" ? `<span class="dot ${r.status}"></span>` : ""}${esc(r.label)}</button>`).join("");
}

function renderDim() {
  const d = state.data, r = d.dims[state.activeDim];
  if (!r) { $("#dim-panel").innerHTML = ""; return; }
  const g = r.groups, big = g.filter((x) => x.n >= d.options.min_n);
  const pool = big.length ? big : g;
  let gapTile = `<div><div class="label">AI − manager score</div><div class="value">—</div><div class="note">Needs both scores</div></div>`;
  if (d.has_scores) {
    const lo = pool.reduce((a, b) => (b.score_gap < a.score_gap ? b : a));
    gapTile = `<div><div class="label">Largest AI under-scoring</div><div class="value">${pts(lo.score_gap)}</div><div class="note">${esc(lo.group)}</div></div>`;
  }
  $("#dim-panel").innerHTML = `
    <p><span class="status"><span class="dot ${r.status}"></span>${esc(r.status_text)}</span>
      <span class="muted"> · reference group: ${esc(r.reference)} (highest AI top-rating rate)</span></p>
    <div class="mini">
      <div><div class="label">Parity difference</div><div class="value">${pct(r.dpd)}</div><div class="note">Highest minus lowest top-rating rate</div></div>
      <div><div class="label">Equalised odds difference</div><div class="value">${pct(r.eod)}</div><div class="note">${d.has_truth ? "Largest TPR or FPR gap" : "Needs a management rating"}</div></div>
      <div><div class="label">Lowest impact ratio</div><div class="value">${r2(r.worst_di)}</div><div class="note">${esc(r.worst_group)}</div></div>
      ${gapTile}
    </div>
    <div class="charts">
      <div class="chart">${chartRates(r)}</div>
      <div class="chart">${chartOdds(r)}</div>
      <div class="chart">${chartGap(r)}</div>
      <div class="chart">${chartMix(r)}</div>
    </div>
    <div class="table-wrap">${tableDim(r)}</div>`;
}

/* ---- chart helpers (hand-drawn SVG: no libraries, works offline) */
const W = 520, LAB = 118, PADR = 56;
function niceMax(v) {
  if (v <= 0) return 1;
  const steps = [0.1, 0.2, 0.25, 0.4, 0.5, 0.6, 0.8, 1];
  return steps.find((s) => s >= v * 1.05) || 1;
}
function ticks(max, n = 4) { return Array.from({ length: n + 1 }, (_, i) => (max * i) / n); }
function barPath(x, y, w, h, r = 4) {           // rounded at the data end (right), square at the baseline
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y}h${w - rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 1 -${rr},${rr}h-${w - rr}z`;
}
function barPathLeft(x, y, w, h, r = 4) {       // rounded at the left end (negative bars)
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x + w},${y}h-${w - rr}a${rr},${rr} 0 0 0 -${rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${w - rr}z`;
}
function rowLabel(g, r, y) {
  const small = g.status === "small";
  return `<text x="${LAB - 10}" y="${y}" text-anchor="end" class="ink" dominant-baseline="middle">${esc(g.group)}${small ? " *" : ""}</text>
          <text x="${LAB - 10}" y="${y + 13}" text-anchor="end" dominant-baseline="middle">n=${g.n}</text>`;
}
const key = (items) => `<div class="key">${items.map(([v, t]) => `<span><span class="sw" style="background:var(${v})"></span>${t}</span>`).join("")}</div>`;

function chartRates(r) {
  const d = state.data, g = r.groups, truth = d.has_truth;
  const ref = g.find((x) => x.group === r.reference), line = ref.selection_rate * d.settings.thr;
  const max = niceMax(Math.max(line, ...g.map((x) => x.selection_rate), ...(truth ? g.map((x) => x.mgmt_rate || 0) : [0])));
  const bh = 12, gap = 2, rowH = truth ? 2 * bh + gap + 16 : bh + 22, top = 26;
  const H = top + g.length * rowH + 22, pw = W - LAB - PADR, sx = (v) => LAB + (v / max) * pw;
  let s = ticks(max).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, cy = y0 + (truth ? bh + gap / 2 : bh / 2);
    s += rowLabel(x, r, cy - 6);
    const tip = esc(tipGroup(r, x));
    s += `<rect class="hit" x="${LAB}" y="${y0 - 3}" width="${pw + PADR}" height="${rowH - 8}" data-tip="${tip}"/>`;
    s += `<path class="mark" d="${barPath(LAB, y0, sx(x.selection_rate) - LAB, bh)}" style="fill:var(--ai)" data-tip="${tip}"/>`;
    s += `<text x="${sx(x.selection_rate) + 5}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.selection_rate, 0)}</text>`;
    if (truth) {
      const y1 = y0 + bh + gap;
      s += `<path class="mark" d="${barPath(LAB, y1, sx(x.mgmt_rate) - LAB, bh)}" style="fill:var(--mgr)" data-tip="${tip}"/>`;
      s += `<text x="${sx(x.mgmt_rate) + 5}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.mgmt_rate, 0)}</text>`;
    }
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 20}"/>`;
  s += `<line class="ref" x1="${sx(line)}" x2="${sx(line)}" y1="${top - 10}" y2="${H - 20}"/>
        <text x="${sx(line)}" y="${top - 14}" text-anchor="middle" class="ink">${Math.round(d.settings.thr * 100)}% of ${esc(r.reference)} · ${pct(line, 0)}</text>`;
  return `<h3>Top-rating rate by group</h3><p class="sub">Share of each group rated ${esc(d.settings.top.toLowerCase())}. Bars left of the dashed line fail the threshold.</p>
    ${truth ? key([["--ai", "AI"], ["--mgr", "Managers"]]) : ""}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Top-rating rate by group, AI${truth ? " and managers" : ""}">${s}</svg>`;
}

function chartOdds(r) {
  const d = state.data, g = r.groups;
  if (!d.has_truth) return `<h3>Equalised odds</h3><div class="note-box">Add a <code>management_score</code> or <code>management_rating</code> column to compare the AI with managers.</div>`;
  const bh = 12, gap = 2, rowH = 2 * bh + gap + 16, top = 12;
  const H = top + g.length * rowH + 22, pw = W - LAB - PADR, sx = (v) => LAB + (v || 0) * pw;
  let s = ticks(1).map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 6}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${Math.round(t * 100)}%</text>`).join("");
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4, y1 = y0 + bh + gap;
    s += rowLabel(x, r, y0 + bh - 5);
    const tip = esc(`<b>${x.group}</b><br>True positive rate ${pct(x.tpr)}: of employees managers rated top, the AI also rated them top<br>False positive rate ${pct(x.fpr)}: of the rest, the AI rated them top anyway`);
    s += `<rect class="hit" x="${LAB}" y="${y0 - 3}" width="${pw + PADR}" height="${rowH - 8}" data-tip="${tip}"/>`;
    s += `<path class="mark" d="${barPath(LAB, y0, sx(x.tpr) - LAB, bh)}" style="fill:var(--tpr)" data-tip="${tip}"/>`;
    s += `<text x="${sx(x.tpr) + 5}" y="${y0 + bh / 2}" dominant-baseline="middle" class="ink">${pct(x.tpr, 0)}</text>`;
    s += `<path class="mark" d="${barPath(LAB, y1, sx(x.fpr) - LAB, bh)}" style="fill:var(--fpr)" data-tip="${tip}"/>`;
    s += `<text x="${sx(x.fpr) + 5}" y="${y1 + bh / 2}" dominant-baseline="middle">${pct(x.fpr, 0)}</text>`;
  });
  s += `<line class="axis" x1="${LAB}" x2="${LAB}" y1="${top - 6}" y2="${H - 20}"/>`;
  return `<h3>Equalised odds · AI agreement with managers</h3><p class="sub">Gap between groups: TPR ${pct(r.tpr_gap)}, FPR ${pct(r.fpr_gap)}. Similar bars across groups = fair errors.</p>
    ${key([["--tpr", "True positive rate"], ["--fpr", "False positive rate"]])}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="True and false positive rates by group">${s}</svg>`;
}

function chartGap(r) {
  const d = state.data, g = r.groups;
  if (!d.has_scores) return `<h3>AI − manager score</h3><div class="note-box">Needs both an <code>ai_score</code> and a <code>management_score</code> column.</div>`;
  const lim = Math.max(3, Math.ceil(Math.max(...g.map((x) => Math.abs(x.score_gap || 0))) * 1.25));
  const bh = 14, rowH = 34, top = 8, H = top + g.length * rowH + 22, pw = W - LAB - PADR;
  const x0 = LAB + pw / 2, sx = (v) => x0 + (v / lim) * (pw / 2);
  const tv = [-lim, -lim / 2, 0, lim / 2, lim];
  let s = tv.map((t) => `<line class="grid" x1="${sx(t)}" x2="${sx(t)}" y1="${top - 4}" y2="${H - 20}"/><text x="${sx(t)}" y="${H - 6}" text-anchor="middle">${t > 0 ? "+" : t < 0 ? "−" : ""}${Math.abs(+t.toFixed(1))}</text>`).join("");
  g.forEach((x, i) => {
    const y = top + i * rowH + 6, v = x.score_gap || 0, neg = v < 0;
    s += rowLabel(x, r, y + bh / 2 - 6);
    const tip = esc(`<b>${x.group}</b><br>Average AI score ${x.ai_avg == null ? "—" : x.ai_avg.toFixed(1)}<br>Average manager score ${x.mgmt_avg == null ? "—" : x.mgmt_avg.toFixed(1)}<br>Difference ${pts(v)}`);
    s += `<rect class="hit" x="${LAB}" y="${y - 6}" width="${pw}" height="${rowH - 6}" data-tip="${tip}"/>`;
    const w = Math.abs(sx(v) - x0);
    s += `<path class="mark" d="${neg ? barPathLeft(x0 - w, y, w, bh) : barPath(x0, y, w, bh)}" style="fill:var(${neg ? "--neg" : "--pos"})" data-tip="${tip}"/>`;
    s += `<text x="${neg ? sx(v) - 5 : sx(v) + 5}" y="${y + bh / 2}" text-anchor="${neg ? "end" : "start"}" dominant-baseline="middle" class="ink">${pts(v)}</text>`;
  });
  s += `<line class="axis" x1="${x0}" x2="${x0}" y1="${top - 4}" y2="${H - 20}"/>`;
  return `<h3>Average AI score minus manager score</h3><p class="sub">Points on the 0–100 appraisal score. Below zero = the AI scores the group lower than its managers do.</p>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average AI minus manager score by group">${s}</svg>`;
}

function chartMix(r) {
  const d = state.data, g = r.groups;
  if (!d.has_bands) return `<h3>Rating mix</h3><div class="note-box">Needs AI and management ratings (or scores) to compare rating bands.</div>`;
  const bands = d.options.bands, bh = 12, gap = 3, rowH = 2 * bh + gap + 18, top = 6;
  const H = top + g.length * rowH + 6, pw = W - LAB - 64;
  let s = "";
  g.forEach((x, i) => {
    const y0 = top + i * rowH + 4;
    s += rowLabel(x, r, y0 + bh - 4);
    [["Manager", y0], ["AI", y0 + bh + gap]].forEach(([src, y]) => {
      const shares = (r.distribution[x.group] || {})[src] || {};
      let cx = LAB;
      s += `<text x="${LAB + pw + 8}" y="${y + bh / 2}" dominant-baseline="middle">${src === "AI" ? "AI" : "Managers"}</text>`;
      bands.forEach((b) => {
        const v = shares[b] || 0, w = v * pw;
        if (w > 0.5) {
          const tip = esc(`<b>${x.group} · ${src === "AI" ? "AI" : "Managers"}</b><br>${b}: ${pct(v)}`);
          s += `<rect class="mark" x="${cx}" y="${y}" width="${Math.max(0, w - 2)}" height="${bh}" rx="2" style="fill:var(${BAND_VARS[b]})" data-tip="${tip}"/>`;
        }
        cx += w;
      });
    });
  });
  return `<h3>Rating mix · managers vs AI</h3><p class="sub">Share of each group in each rating band. Hover a segment for its share.</p>
    ${key(bands.map((b) => [BAND_VARS[b], BAND_SHORT[b]]))}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rating band mix by group for managers and the AI">${s}</svg>`;
}

function tableDim(r) {
  const d = state.data;
  const cols = [["Group", (x) => esc(x.group) + (x.group === r.reference ? " <span class='muted'>(reference)</span>" : ""), ""],
    ["Employees", (x) => x.n, "num"], ["AI top rate", (x) => pct(x.selection_rate), "num"]];
  if (d.has_truth) cols.push(["Manager top rate", (x) => pct(x.mgmt_rate), "num"]);
  cols.push(["Impact ratio", (x) => r2(x.impact_ratio), "num"]);
  if (d.has_scores) cols.push(["AI − manager score", (x) => pts(x.score_gap), "num"]);
  if (d.has_truth) cols.push(["TPR", (x) => pct(x.tpr), "num"], ["FPR", (x) => pct(x.fpr), "num"]);
  cols.push(["Status", (x) => `<span class="status"><span class="dot ${x.status}"></span>${STATUS[x.status]}</span>`, ""]);
  return `<table class="data"><thead><tr>${cols.map(([h, , c]) => `<th class="${c}">${h}</th>`).join("")}</tr></thead>
    <tbody>${r.groups.map((x) => `<tr>${cols.map(([, f, c]) => `<td class="${c}">${f(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>
    ${r.groups.some((x) => x.status === "small") ? `<p class="hint">* Fewer than ${d.options.min_n} employees: shown, but left out of summary figures.</p>` : ""}`;
}

/* ------------------------------------------------------------------ reports */
function renderRules() {
  const d = state.data;
  $("#rules-out").innerHTML = `<p><b>Summary.</b> ${esc(d.summary)}</p>
    <details><summary>Method</summary><p>${esc(d.method)}</p></details>
    ${d.recommendations.map((x) => `<div class="rec ${x.priority}"><h3><span class="pill">${x.priority}</span>${esc(x.title)}</h3>
      <p>${esc(x.finding)}</p><ul>${x.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>`).join("")}`;
}

function sig() { return state.data ? JSON.stringify(state.data.payload) : ""; }
function modelName(id) { const m = state.models && state.models.models.find((x) => x.id === id); return m ? m.name : id; }

async function draftReport() {
  if (!state.data || state.busy) return;
  const btn = $("#draft-btn"), status = $("#draft-status");
  state.busy = true; btn.disabled = true;
  const t0 = Date.now();
  const tick = setInterval(() => { status.innerHTML = `<span class="spin"></span> Drafting with ${esc(modelName(state.model))}… ${Math.round((Date.now() - t0) / 1000)} s (free models can take up to a minute)`; }, 500);
  try {
    const res = await api("report", { payload: state.data.payload, model: state.model });
    state.draft = { ...res, sig: sig(), at: new Date() };
    status.textContent = "";
  } catch (e) {
    state.draft = { error: e.message };
    status.textContent = "";
  } finally {
    clearInterval(tick); state.busy = false; btn.disabled = false;
    renderDraft();
  }
}

function renderDraft() {
  const el = $("#draft-out"), dr = state.draft;
  if (!dr) { el.innerHTML = `<p class="sub" style="margin-top:12px">Click <b>Draft report with AI</b> to have the selected model write a narrative report for HR leadership from the figures above. The rule-based report is always available in the next tab.</p>`; return; }
  if (dr.error) { el.innerHTML = `<div class="alert" style="margin-top:12px">${esc(dr.error)} The rule-based report is still available in the next tab.</div>`; return; }
  el.innerHTML = `${dr.stale ? `<div class="alert warn" style="margin-top:12px">The settings changed since this draft was written. Draft again to match the current figures.</div>` : ""}
    ${dr.unverified.length ? `<div class="alert warn" style="margin-top:12px">These numbers in the draft don't match the audit figures. Check them before using the report: ${dr.unverified.map(esc).join(", ")}</div>` : ""}
    <div class="draft doc">${md(dr.text)}</div>
    <div class="meta"><span>Drafted by <b>${esc(dr.model)}</b> via OpenRouter · AI-generated: review before sharing.</span>
      <button type="button" class="btn ghost" id="dl-draft">Download (.md)</button>
      <button type="button" class="btn ghost" id="copy-draft">Copy</button></div>`;
  $("#dl-draft").onclick = () => download("bias_audit_report_ai.md", `${dr.text}\n\n---\n*Drafted by ${dr.model} via OpenRouter from the audit metrics on ${dr.at.toISOString().slice(0, 10)}. Reviewed by: ______*\n`, "text/markdown");
  $("#copy-draft").onclick = async (e) => { await navigator.clipboard.writeText(dr.text); e.target.textContent = "Copied"; };
}

/* ------------------------------------------------------------------ chat */
function renderChips() {
  const d = state.data, o = d.overall;
  const qs = [
    `Which group is most affected, and how serious is it?`,
    d.has_truth ? `Is the gap for ${o.worst_group} coming from the AI or from managers?` : `What extra data would make this audit stronger?`,
    `Explain equalised odds using these results, in plain language.`,
    `What should HR do first, before ratings are finalised?`,
  ];
  $("#chips").innerHTML = qs.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join("");
}

function renderChat() {
  $("#chat").innerHTML = state.chat.map((m) => m.role === "user"
    ? `<div class="msg user">${esc(m.content)}</div>`
    : m.error ? `<div class="msg err">${esc(m.content)}</div>`
    : m.pending ? `<div class="msg assistant"><span class="spin"></span> Thinking…</div>`
    : `<div class="msg assistant"><div class="doc">${md(m.content)}</div>
        <div class="meta">${esc(m.model)}${m.unverified && m.unverified.length ? ` · ⚠ check these numbers: ${m.unverified.map(esc).join(", ")}` : ""}</div></div>`).join("");
  const c = $("#chat"); c.scrollTop = c.scrollHeight;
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
    state.busy = false; $("#chat-send").disabled = false;
    renderChat();
  }
}

/* ------------------------------------------------------------------ markdown (small, safe subset) */
function inline(s) {
  return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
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
    let para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*+]|\d+[.)])\s+|\s*\|)/.test(lines[i])) { para.push(lines[i]); i++; }
    if (!para.length) { para.push(lines[i]); i++; }
    out += `<p>${inline(para.join(" "))}</p>`;
  }
  return out;
}

/* ------------------------------------------------------------------ misc */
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
    tip.innerHTML = t.getAttribute("data-tip");
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  });
  document.addEventListener("scroll", () => { tip.hidden = true; }, true);
}

function bindStatic() {
  $("#dim-tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (!b) return;
    state.activeDim = +b.dataset.i; renderTabs(); renderDim();
  });
  $$("[data-rtab]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-rtab]").forEach((x) => { x.classList.toggle("active", x === b); x.setAttribute("aria-selected", x === b); });
    $$("[data-rpanel]").forEach((p) => { p.hidden = p.dataset.rpanel !== b.dataset.rtab; });
  }));
  $("#draft-btn").addEventListener("click", draftReport);
  $("#dl-rules").addEventListener("click", () => state.data && download("bias_audit_report.md", state.data.report_md, "text/markdown"));
  $("#dl-metrics").addEventListener("click", () => state.data && download("bias_audit_metrics.csv", state.data.metrics_csv, "text/csv"));
  $("#chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) ask(c.textContent); });
  $("#chat-form").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#chat-input").value; $("#chat-input").value = ""; ask(v); });
  $("#chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); } });
  $("#chat-clear").addEventListener("click", () => { state.chat = []; renderChat(); });
}

bindStatic();
bindControls();
bindTooltip();
renderDraft();
loadModels();
run();
