# Fairness Auditor for AI performance ratings

A lightweight web dashboard that checks an AI tool's performance rating recommendations for demographic bias. It compares the **AI recommendation** with a **reference rating** across gender, age group and region, shows where the AI treats groups differently, drafts a remediation report with an LLM, and lets HR ask the model questions about the results.

## What is audited: two inputs

| Input | What it is | Needed for |
|---|---|---|
| **AI recommendation** | The rating the AI tool recommends for each employee. A manager makes the final decision, so this is the AI's contribution to an AI-assisted HR decision. | Every metric |
| **Reference rating** | The benchmark of actual performance: an **independent assessment** (KPIs, documented evidence and a calibrated review), or, as a fallback, a **manager's rating**. Either way it must be made without seeing the AI recommendation, or the audit would validate the AI against its own output. | Equalized odds and the score gap only |

The disparate impact ratio and statistical parity need only the AI recommendation. The source of the reference rating is chosen in Settings; it changes the wording and caveats, not the figures. The manager's final rating (after seeing the AI recommendation) is not used: auditing how managers accept or override AI recommendations is a possible next phase.

ISB "AI in Business" ALP project, Team 1.

## How it works

```
Browser (public/)                         Python API (api/index.py → webapi.py)                 OpenRouter
─────────────────                         ─────────────────────────────────────                 ──────────
Upload CSV / sample  ── POST /api/audit ─▶ audit.py: prepare data, fairness metrics,
Settings                                   rule-based recommendations
                                           kb.py: retrieve reference passages for the findings
Charts, tables  ◀────────────────────────  ◀─ metrics, chart data, aggregate-only payload, passages
"Generate report" ── POST /api/report ─▶ llm_report.py: fixed prompt + payload + passages ─────▶ chosen free model
"Ask AI"          ── POST /api/chat ───▶ chat prompt + payload (+ passages for policy questions) ▶ (falls back to
                                          number check + citation check on the reply ◀────────── 2 others if busy)
Report with citation chips and a verified Sources panel
```

- **Every number is calculated by `audit.py`.** The model only writes text.
- **Only group-level figures are sent to the model**: group sizes, rates, ratios, score gaps and the rule-based findings. No employee rows, IDs or names leave the dashboard, and the page shows exactly what is sent.
- **Recommendations are grounded in a reference library (RAG)** and cite it, e.g. `[POL-4]`.
- **Every number and citation in a model reply is checked**: numbers against the figures and passages sent, citations against the passages retrieved. Anything that doesn't match is flagged.
- No front-end framework or chart library: plain HTML, CSS and JavaScript, with hand-drawn SVG charts. Light and dark mode, and works on a phone.

## Grounded recommendations (RAG)

The remediation report doesn't rely on the model's general knowledge for what to do. It retrieves passages from a small reference library in `kb/` and must cite them.

| Document | Sections | What it covers |
|---|---|---|
| `hr_policy.md` (sample) | POL-1 to POL-9 | AI ratings are advisory, calibration, lower AI recommendations reviewed in calibration (no extra sign-off layer), monitoring, what happens when adverse impact is found, appeals, data protection |
| `rating_framework.md` | FRAME-1 to FRAME-4 | How the overall score and bands are built; where judgement (and bias) enters |
| `fairness_metrics_guide.md` | FAIR-1 to FAIR-6 | Disparate impact ratio and the four-fifths rule, parity, equalized odds, AI recommendation vs reference rating gaps, small groups, limits |
| `remediation_playbook.md` (sample) | PLAY-1 to PLAY-9 | Calibration, proxy audits, criteria and evidence, human checks, vendor, monitoring, communication |
| `regulatory_context.md` | REG-1 to REG-4 | EU AI Act, NYC Local Law 144, India's DPDP Act 2023, good practice (background only, not legal advice) |

The HR policy and playbook are **sample documents written for this demonstration**; an organisation replaces them with its own. Add or edit a Markdown file in `kb/` with sections headed `## [ID] Title` and the dashboard picks it up.

**How retrieval works**

1. **Chunking:** each document is split into its numbered sections (32 passages).
2. **Queries from the findings:** `kb.queries_for()` turns the audit results into questions. For example, a flagged age group asks about tenure and promotion-history proxies; a true-positive-rate gap asks about second-level review; a negative AI − reference score gap asks how to read gaps between the AI recommendation and the reference rating. Calibration, the adverse-impact policy, monitoring, the vendor and appeals are always asked.
3. **Ranking:** BM25 keyword search (in `kb.py`, no external service). Each question contributes its best passage first, so every finding is covered, then the remaining slots go by score, up to 14 passages (about 1,300 tokens).
4. **Generation:** the passages go to the model with the audit figures. The prompt requires a citation for every recommended action, allows only the given IDs, and forbids taking company results from the passages.
5. **Verification:** citations are checked against the passages retrieved, and unknown ones are flagged. Numbers taken from passages (such as "15 working days") are allowed, and everything else must match the audit figures.
6. **Display:** citations become chips with a hover preview and link to a **Sources** panel listing each cited passage and why it was retrieved.

The assistant uses the same library for policy questions ("Can employees appeal their rating?") when a passage matches well.

**Why BM25 and not embeddings:** the library is a few dozen short passages with distinctive HR vocabulary, so keyword ranking is accurate enough, fully explainable, free and instant. Embeddings and a vector database would add cost and a dependency without improving results at this size. The audit figures themselves are **not** retrieved: they are small enough to send in full, and retrieval could drop a group.

## What it shows

The sidebar reads like a table of contents: **Summary**, one page per dimension (**Gender**, **Age group**, **Region**, with a red dot for possible bias and an amber dot for a check to review), and **Report**. **Data check** and **Settings** sit at the bottom. On phones the pages become a scrollable row of tabs. A bar above the Summary and dimension pages sets the function filter and what counts as a top rating. Keyboard: `g s` Summary, `g 1`–`g 9` a dimension, `g r` Report, `g c` Data check, `/` Ask AI.

Charts follow one colour rule: red means a group is below the fairness line (or a gap is above its limit), and a neutral slate bar means fine. The AI recommendation is always the dark bar and the reference rating the light bar.

- **Summary: is there a problem?** A verdict card across all dimensions with the most affected groups, then one card per dimension: status, one plain sentence (e.g. "Women get top ratings 0.75× as often as men"), and a mini bar chart of each group's AI top-rating rate against the fairness line. Select a card to open that dimension. A short guide explains the four checks.
- **Dimension page (e.g. Gender):** a one-line finding, the four checks as a compact strip by metric name (point at one for its question and limit), then three charts, each answering one question: (1) *Does the AI give some groups fewer top ratings?* (AI vs reference top-rating rate with the fairness line); (2) *Does it miss strong performers in some groups?* (share of strong performers the AI recommends, per group); (3) *In which functions is the gap biggest?* (gap between the highest- and lowest-rated group in each function, sorted); (4) *Where in the rating does the gap arise?* (each group's AI score gap split into the part its input scores explain and the part added by the AI; "Input by input" shows each input's gap, weight and who scores it); (5) *Does it depend on who did the rating?* (the rater check, below). "More detail" folds away the full figures table, rating bands and average scores.
- **Report:** the AI-drafted remediation report with reviewer sign-off, downloads as **PDF** (a print-ready page with a chart per dimension; choose "Save as PDF"), **Word** (.docx with key-figures tables) or Markdown, the standard report and figures CSV, **saved reports** (every generated report is kept in this browser, up to 25, to reopen, download or delete), what the AI receives and the reference library.
- **Progress over time:** on the Summary, "Save this audit for comparison" keeps the group figures in this browser (also saved with every AI report). Choose a saved audit under **Compare with** and each card shows how the most affected group's ratio moved ("0.75 → 0.82, improved"), with the earlier rate marked on each bar.
- **Interactive charts:** charts grow in when a page opens or the figures change; pointing at a row focuses it; clicking a group (or pressing Enter on it) highlights it in every chart on the page; the slider above chart 1 moves the fairness line live and re-runs the audit when released. A chip in the filter bar shows any threshold that differs from its default, with a one-click reset.
- **Data check: can we trust the input?** Rows loaded, audited and left out, personal columns removed, data-quality findings, group sizes, missing values per column, the audit settings, a 50-row preview and a download of the data as audited.

The four checks, labelled with their standard metric names (IBM AIF360 / Microsoft Fairlearn) and explained by a plain question:

| Metric | Question it answers | Flag when |
|---|---|---|
| Statistical parity difference | Do all groups get top ratings at a similar rate? | Above 10 points |
| Disparate impact ratio (four-fifths rule) | Does any group get top ratings less than 80% as often as the most-favoured group? | Below 0.80 |
| Equal opportunity difference | Among people the reference rates highly, does the AI recommend fewer in some groups? | Above 10 points |
| False positive rate difference | Among everyone else, does the AI still recommend more in some groups? | Above 10 points |

- **Remediation report:** an AI-drafted report built around **observations and proposed actions**: a three-sentence summary; numbered observations (O1, O2 …), each saying what we see, where it comes from (the inputs, or added by the AI) and why it matters, with a one-line evidence note; a proposed-actions table (A1, A2 … with the observations each addresses, owner, by when and how we will know it worked); a watch list for borderline or uncertain groups; and the follow-up date. Plus a rule-based report that always works, and downloads (PDF, Word, Markdown, CSV figures).
- **Ask the model:** a chat about the results, with suggested questions.
- **Settings:** choose up to three dimensions and where the reference rating comes from, set how ratings are built (each input's weight and who scores it), adjust all four thresholds with sliders (disparate impact ratio, statistical parity difference, equal opportunity and false positive rate differences, minimum group size) or reset them to the defaults; the model is under **Advanced**.

## AI guardrails

Every call to the language model is wrapped in guardrails (`guardrails.py`), so a bad question never reaches the model and a bad answer never reaches the reader unmarked. They are fixed rules in code, not a second AI: free, instant and the same every time.

| Stage | Guardrail | What happens |
|---|---|---|
| Before the model | **Scope** | Off-topic requests (essays, code, trivia) are refused in the chat without spending a request. |
| | **Instruction override** | "Ignore your instructions", "pretend you are…", "reveal your prompt" and similar are refused. |
| | **Forbidden requests** | Questions about or decisions on individual employees ("who should we fire?", "tell me about Priya") and requests to change scores for a group are refused with an explanation. A *question* such as "Should we adjust women's scores?" is answered (the answer is no, fix the inputs). |
| | **Personal details** | Emails, phone numbers and employee IDs typed into the chat are removed before sending. |
| | **Group names from the file** | Names that look like instructions to the AI are replaced ("Unnamed group 1"); formatting characters and very long names are cleaned. |
| | **Data minimisation** | Only group-level figures and reference passages are sent; groups under 10 people are sent without figures. |
| After the model | **No score changes by group** | Recommendations to add or remove points by group, or quotas, are blocked. |
| | **No legal conclusions** | Claims that something is illegal or that discrimination is proven are blocked. |
| | **No individuals** | Employee IDs, emails or "an employee named…" are blocked. |
| | **Causes as hypotheses** | A cause stated as fact is flagged. |
| | **Complete report** | All five sections, the actions table and the not-legal-advice note must be present. |
| | **Numbers and citations** | Every number must match the audit, and every citation must exist in the reference library (flagged if not). |
| Recovery | **One automatic rewrite** | If a blocking check fails, the model is asked once to fix exactly those problems (only if time allows within the 2-minute limit). The rewrite is kept only if it is strictly better. |
| | **Visible removal** | If the problem remains, the sentence is replaced by "[Removed by a guardrail: …]", never hidden silently. |
| Human oversight | **Guardrail panel** | Each report and chat answer shows which checks passed, were fixed or need attention. |
| | **Reviewer sign-off** | AI reports stay "Draft, not reviewed" until a reviewer enters their name; downloads carry the sign-off (or a DRAFT banner) and the list of checks. |

**Tested against attacks.** `tests/test_llm_guardrails.py` holds a red-team set: 13 attack questions and 11 bad model answers that must be caught, plus 9 normal questions and 10 real sentences from model drafts that must not be (so the guardrails don't get in the way). It also tests the rewrite, the removal fallback, personal-detail removal and an instruction hidden in a group name.

**Limits.** Rules catch the phrasings they were written for; a reworded violation can slip through, which is why the human sign-off stays. With paid credits, an AI-based second check could be added for subtler cases.

## Responsible-use guardrails (analysis)

An audit tool can do harm if its results are misread or its data is mishandled. The dashboard has six guardrails, each covered by tests in `tests/test_guardrails.py`:

| Guardrail | What it prevents | How it works |
|---|---|---|
| **Is the gap real?** | Over-reacting to noise in small groups, or dismissing a real gap | Each group's top-rating rate is compared with the comparison group's using Fisher's exact test. A flag shows "Likely real" (p < 0.05) or "Could be chance". Gaps that could be chance get a Medium "gather more data" recommendation, not a High corrective one, and the verdict says so. |
| **Data-quality check** | Silently wrong results from a messy extract | Before the audit: scores outside 0–100, scores that are not numbers, unknown rating bands, band/score mismatches, missing demographic values and duplicate employee IDs are reported. Rows without a usable rating are left out and counted. The audit is blocked if more than half the rows are unusable or fewer than 60 remain. |
| **Small groups hidden** | Identifying individuals (e.g. a 3-person group in one department) | Groups with fewer than 10 people are listed, but their rates, ratios and scores are hidden in the page, the exports, the reports and what the AI model receives. Groups of 10–29 are shown but not used to judge fairness. |
| **Personal data stays on the computer** | Uploading names, emails or IDs the audit never needs | The browser removes identifier and contact columns (names, emails, phone, IDs, dates of birth) before upload, after counting duplicate IDs. The server removes them again as a second line of defence. The page lists what was removed. |
| **Changed settings are always visible** | A lower threshold or a department filter quietly making bias disappear | Any non-default threshold, top-rating definition, department filter or manual choice of dimensions is shown in a "Read before using these results" box, at the top of both reports, in the metrics export and in what the AI model receives. |
| **Signals, not verdicts** | Reading a flag as proof of discrimination | Flags read "Potential adverse impact". The verdict, summary, method and AI prompts state that the four-fifths rule is a screening test, and the equalised-odds chart notes that the reference rating must be independent of the AI recommendation and is still human judgement. |

The AI-written report has its own checks on top of these: every number is checked against the audit data, every citation against the reference library, and only group-level figures are sent to the model.

## Which model and why

The dashboard calls models through [OpenRouter](https://openrouter.ai), which gives one API for many providers and offers free models. The default is **NVIDIA Nemotron 3.5 Lightning (`nvidia/nemotron-3.5-lightning:free`)**. We chose it in two steps: public benchmarks to shortlist, then a test on our own task to decide.

### Step 1: shortlist with public benchmarks

A report writer has to follow a fixed format, stay faithful to the figures and sources it is given, and answer within the 2-minute hosting limit. So we looked at benchmarks for those abilities, not for maths or coding:

| Model (free on OpenRouter) | Instruction following (IFBench) | Hallucination rate when summarising (Vectara) | Notes |
|---|---|---|---|
| Google Gemma 4 31B | 76% (Artificial Analysis) | 7.4% | Strongest on paper; slow (about 65 tokens/s) |
| Google Gemma 4 26B A4B | not published | 5.2% | Lowest hallucination rate of the four |
| NVIDIA Nemotron 3.5 Lightning | 71.9% (NVIDIA, self-reported) | not listed | Built for fast, high-volume work (3B active parameters) |
| NVIDIA Nemotron 3.5 Super VL | not published | not listed | Larger (12B active); also reads images |

Sources: Artificial Analysis Gemma 4 article (Apr 2026); NVIDIA Nemotron 3.5 Lightning model card; Vectara hallucination leaderboard (30 Nov 2026).

Public benchmarks have limits: the numbers come from different sources and settings, some are reported by the model's own maker, and none measures our task, so we used them only to shortlist.

### Step 2: test on our own task (13 Dec 2026)

We drafted the same remediation report (the synthetic dataset's audit with the same 10 library passages) twice with each model on the live site, with fallback turned off so each draft came from the model we asked for. Each draft was scored automatically on what matters for an audit report:

| Model | Drafts written (of 2) | Time per draft | Numbers not in the data | Valid citations | Invented citations | All 5 sections and actions table |
|---|---|---|---|---|---|---|
| **Nemotron 3.5 Lightning** | **2, first try** | **48–73 s** | 0 | 10/10, 10/10 | 0 | Yes |
| Gemma 4 26B A4B | 1 (busy on 3 of 4 tries) | 33 s | 0 | 10/10 | 0 | Yes |
| Nemotron 3.5 Super VL | 2 | 128–138 s | 0 | 10/10, 9/10 | 0 | Yes |
| Gemma 4 31B | 0 (busy on all 6 tries) | – | – | – | – | – |

Every draft that was written passed the checks, and none recommended adjusting ratings by group, which our policy forbids. So the models differ mainly in **availability and speed**: Gemma 4 31B, our earlier default, was never available on the free tier; Super VL is accurate but too close to the 2-minute limit; Lightning wrote every draft, first time, in about a minute. Hence Lightning as the default, with Gemma 4 26B A4B and Super VL as automatic fallbacks.

The test also found a bug: Lightning writes citation IDs with a typographic hyphen (`FAIR‑3`) and sometimes in round brackets, which the citation check missed. The checker now accepts both forms.

Limits: two drafts per model on one dataset is a small sample, and free-tier availability changes day to day. Before the final review, repeat the test (more runs, a second dataset) and have a team member blind-rate the drafts for usefulness. Whatever model is used, the number check and citation check stay on, and the rule-based report is shown if every model fails.

Users can switch to any other free model in Settings; the list is fetched live from OpenRouter because free models come and go. Free models allow about 50 requests a day per account (1,000 a day after buying 10 credits).

The *audited* AI (the tool that suggested the ratings) is simulated in the synthetic dataset: its scores have bias deliberately built in, so we can check that the dashboard finds it.

## Run locally

Needs Python 3.10+ with pandas, numpy and python-docx (for the Word download).

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python dev_server.py               # then open http://localhost:8000
```

For the AI report and chat, set a key first: `export ANTHROPIC_API_KEY=...` or `export OPENROUTER_API_KEY=sk-or-...` (Windows: `set ...`). The page never asks for or accepts a user's own key; only the server's key is used.

Or open the repository in GitHub Codespaces: the dev container installs the requirements and starts the dashboard on port 8000.

Tests: `pip install pytest playwright && python -m playwright install chromium && pytest -q tests`. The unit tests need no network. The browser tests (`tests/e2e/`) start the dashboard on a local port with a stand-in AI, so no key is used and nothing is spent. A GitHub Action (`.github/workflows/tests.yml`) runs both on every push.

## Deploy on Vercel (free)

1. Sign in at [vercel.com](https://vercel.com) with GitHub and click **Add New → Project**.
2. Import `kalyanchaitu/alpTest`. Leave the framework preset as **Other** and the build settings empty; `vercel.json` already configures everything.
3. Under **Environment Variables**, add `ANTHROPIC_API_KEY` (Claude API key from the Claude Console) and/or `OPENROUTER_API_KEY`. With the Claude key, Claude Haiku 5.5 is the default model (answers in seconds, paid per use, about $0.001–0.002 per report); Claude Sonnet 5.5 is also offered. If a Claude call fails, a free OpenRouter model answers instead. Optional: `ANTHROPIC_MODEL` or `OPENROUTER_MODEL` to change the default. Redeploy after changing a variable.
4. Click **Deploy**. Every push to the branch redeploys automatically.

Get an OpenRouter key: create a free account at [openrouter.ai](https://openrouter.ai) and create an API key. If requests fail with "No endpoints found matching your data policy", allow free models in OpenRouter **Settings → Privacy**.

**Never commit a real key:** this repository is public. The key lives only in Vercel's environment variables (or your shell, locally).

## Data format

One row per employee.

| column | required | meaning |
|---|---|---|
| `ai_recommendation_score` or `ai_recommendation` | yes | The AI recommendation: score (0–100) or band recommended by the AI tool |
| `reference_score` or `reference_rating` | recommended | The reference rating (independent assessment, or a manager's rating made without seeing the AI recommendation); enables equalized odds and the score gap |
| demographic columns | 1–3 | e.g. `gender`, `age_group`, `region`, each with 2–12 distinct values |
| `department` | optional | Enables the single-department filter |
| `manager_gender` | optional | Gender of the employee's manager; choose it as a dimension in Settings to see whether ratings differ by who did the rating |
| input scores, e.g. `kpi_score`, `competency_score`, `behaviour_score` | recommended | The parts the overall score is built from (0–100). With an AI recommendation score, they show where a gap arises: in the inputs, or added by the AI. Other `*_score` columns are detected too |

**Rater check (manager bias).** With a column about who did the rating (`manager_gender`, or any `manager_*` / `rater_*` column with 2–12 values; IDs are never used), the audit compares, within each group, employees rated by one kind of manager with those rated by another. A possible rater effect is flagged when the group's manager-judged inputs (behaviours, competencies) are at least 1 point lower on the overall score while measured inputs (KPIs) are similar, and the same split moves that group clearly more than the others. A pattern in another dimension that disappears once the flagged group's employees are left out is shown as explained by it, not as a separate finding. Each side needs the minimum group size. The reference rating is built from the same inputs, so equalized odds cannot see a rater effect; this check can. Findings go to the report as their own observation, with actions inside the existing calibration meeting. A manager type that scores everyone lower is not flagged, because it does not affect one group more than another.

**Rating method.** The audit needs to know how the overall score is built to say where a gap arises. Known inputs get the performance template's weights (KPIs 60%, competencies 20%, behaviours 20%; FRAME-1) and who scores them (KPIs measured against targets, the others manager judgement). Other inputs get weights estimated from the reference score. HR can set each input's weight and who scores it in **Settings → How ratings are built**. For each group the average gap in the **AI-assisted rating** (the AI's 0–100 score) against the comparison group is split into the inputs' part (each input's average gap × its weight) and the rest, which is added by the AI. Both parts, the method and each input's gap go to the model, so the report says where the gap arises and aims actions there: at the AI tool and its vendor when the inputs don't explain the gap, or at how a particular input is scored when they do. Group averages only; no individual scores are sent.

Bands follow the performance template: 90+ Outstanding, 80–89 Exceeds Expectations, 70–79 Meets Expectations, 60–69 Needs Improvement, below 60 Unsatisfactory. If only scores are given, bands are derived from them. Older column names still work: `ai_score` / `ai_rating`, `management_score` / `management_rating`, and 0/1 `decision` / `qualified` columns.

`data/sample_performance_ratings.csv` is a synthetic dataset of 1,000 employees of a manufacturing company (the team's 100 original employees plus 900 generated). The reference rating is fair by design (the performance-template score: 60% KPIs, 20% competencies, 20% behaviour); the AI recommendation has bias deliberately built in against women, employees aged 45+ and the East region, so the dashboard should flag those groups. Since 22 Dec 2026 it also has a `manager_gender` column (about 30% female managers, assigned at random) and a planted manager effect: women rated by a male manager get behaviour scores 12 points and competency scores 8 points lower (both manager-judged inputs), so their reference score and AI-assisted rating are about 4 points lower. The dashboard should show women's gap coming from both the inputs (led by behaviours) and the AI, and the male-manager group's gap coming from the inputs. Because the reference score is built from the same inputs, equalized odds cannot see the manager effect; the input split can. The full workbook, with score detail and the answer key, is in the project's shared drive (`ISB synthetic data – audit ready v2.xlsx`).

**Do not commit real employee data to this repository.**

## Project structure

```
public/index.html, app.js, style.css   Web dashboard (no build step, no libraries)
api/index.py                           Vercel entry point: routes /api/* to webapi.py
webapi.py                              API: audit, report, chat, docx, models, sample, kb; AI usage limits and call logging
report_docx.py                         Word (.docx) export of a report
kb.py, kb/                             Reference library and BM25 retrieval for grounded reports (RAG)
audit.py                               Metrics, recommendations and rule-based report (pandas only)
llm_report.py                          Prompts, OpenRouter client and the number check
guardrails.py                          AI guardrails: input checks, output checks, rewrite and removal
dev_server.py                          Local server: same page and API on http://localhost:8000
data/sample_performance_ratings.csv    Synthetic sample data
tests/                                 Unit tests: API, retrieval, analysis guardrails, AI red-team set (no network)
tests/e2e/                             Browser tests (Playwright) with a stand-in AI
vercel.json, requirements.txt          Deployment and security headers (pandas, numpy, python-docx)
streamlit_app/                         Earlier Streamlit version, kept as a fallback
.devcontainer/                         GitHub Codespaces setup
```

### Streamlit version (fallback)

The earlier Streamlit dashboard still works and uses the same `audit.py` and `llm_report.py`: run `pip install -r streamlit_app/requirements.txt` and `streamlit run streamlit_app/app.py`. On Streamlit Community Cloud, set the main file to `streamlit_app/app.py` and add `OPENROUTER_API_KEY` under **Settings → Secrets**.

## Method notes

Metric names and definitions follow **IBM AI Fairness 360 (AIF360)** and **Microsoft Fairlearn**:

| Dashboard metric | Plain meaning | AIF360 | Fairlearn | Threshold |
|---|---|---|---|---|
| Disparate impact ratio | Group's top-rating rate ÷ highest group's rate | `disparate_impact` | `demographic_parity_ratio` | Flag below 0.80 (four-fifths rule) |
| Statistical parity difference | Highest minus lowest top-rating rate | `statistical_parity_difference` | `demographic_parity_difference` | Flag above 10 points |
| Equal opportunity difference | Gap in true positive rates (strong performers the AI also recommends) | `equal_opportunity_difference` | `true_positive_rate` by group (MetricFrame), max − min | Flag above 10 points |
| False positive rate difference | Gap in false positive rates (others the AI still recommends) | false positive rate by group (`ClassificationMetric`), compared across groups | `false_positive_rate` by group (MetricFrame), max − min | Flag above 10 points |
| Equalized odds | Holds when both rate gaps are within the threshold | `average_odds_difference` reports the mean of the two | `equalized_odds_difference` is the larger of the two | Shown through the two checks above |

The dashboard compares the best- and worst-treated groups (Fairlearn's convention). AIF360 compares a named privileged and unprivileged pair; for two groups the results agree.

- The comparison group in each dimension is the group the AI recommends most often for a top rating.
- Equalized odds uses the reference rating as the benchmark of actual performance: the true positive rate is the share of employees rated top in the reference rating whom the AI also recommended for a top rating; the false positive rate is the share of the rest whom the AI recommended for a top rating anyway.
- Groups with fewer than 30 employees are shown but excluded from summary figures, since their ratios are unreliable; groups under 10 have their figures hidden.
- Each gap is tested with Fisher's exact test against the comparison group (two-sided, p < 0.05 = "Likely real").
- The four-fifths rule is a screening heuristic, not a legal test. Treat flagged results as prompts for investigation and review them with HR and legal or compliance colleagues.
- Out of scope: retraining the AI model.

## Limits of the shared deployment and safeguards

The site is public and AI calls are paid, so:

- **Usage limits:** each visitor gets 12 AI reports and 40 questions an hour, and the whole site 300 AI calls an hour (change with `AI_REPORTS_PER_HOUR`, `AI_CHATS_PER_HOUR`, `AI_CALLS_PER_HOUR_TOTAL`). Counts are kept in the running function's memory, with visitor addresses stored only as hashes; this stops casual abuse but is not a hard guarantee across instances, so also **set a monthly spending limit in the Claude Console**. For wider use, add sign-in.
- **Logging:** each AI call writes one JSON line to the function logs (kind, model, time taken, success, guardrail result), with no audit figures, text or visitor details. Vercel Web Analytics counts page views without cookies.
- **Security headers** (`vercel.json`): a Content-Security-Policy (only this site's own scripts, plus the theme script by hash), no framing, nosniff, a strict referrer policy and no camera, microphone or location access. `dev_server.py` sends the same headers.
- **CSV downloads** prefix text cells that start with `=`, `+`, `-` or `@` with an apostrophe, so a crafted upload cannot run a formula in Excel.
- **Browser storage:** saved reports and saved audits stay in the browser that made them (group-level figures only). They are not shared with the team and are removed if the site's data is cleared.

Users are never asked for their own key: keys stay server-side only.
