# AI Bias Audit Dashboard — Performance Ratings

A lightweight web dashboard that checks AI-suggested annual performance ratings for demographic bias. It compares the AI's ratings with the managers' ratings across gender, age group and region, shows where the AI treats groups differently, drafts a remediation report with an LLM, and lets HR ask the model questions about the results.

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
| `hr_policy.md` (sample) | POL-1 to POL-9 | AI ratings are advisory, calibration, second-level review, monitoring, what happens when adverse impact is found, appeals, data protection |
| `rating_framework.md` | FRAME-1 to FRAME-4 | How the overall score and bands are built; where judgement (and bias) enters |
| `fairness_metrics_guide.md` | FAIR-1 to FAIR-6 | Impact ratio and the four-fifths rule, parity, equalised odds, AI vs manager gaps, small groups, limits |
| `remediation_playbook.md` (sample) | PLAY-1 to PLAY-9 | Calibration, proxy audits, criteria and evidence, human checks, vendor, monitoring, communication |
| `regulatory_context.md` | REG-1 to REG-4 | EU AI Act, NYC Local Law 144, India's DPDP Act 2023, good practice (background only, not legal advice) |

The HR policy and playbook are **sample documents written for this demonstration**; an organisation replaces them with its own. Add or edit a Markdown file in `kb/` with sections headed `## [ID] Title` and the dashboard picks it up.

**How retrieval works**

1. **Chunking:** each document is split into its numbered sections (32 passages).
2. **Queries from the findings:** `kb.queries_for()` turns the audit results into questions. For example, a flagged age group asks about tenure and promotion-history proxies; a true-positive-rate gap asks about second-level review; a negative AI−manager score gap asks how to read AI vs manager gaps. Calibration, the adverse-impact policy, monitoring, the vendor and appeals are always asked.
3. **Ranking:** BM25 keyword search (in `kb.py`, no external service). Each question contributes its best passage first, so every finding is covered, then the remaining slots go by score, up to 10 passages (about 900 tokens).
4. **Generation:** the passages go to the model with the audit figures. The prompt requires a citation for every recommended action, allows only the given IDs, and forbids taking company results from the passages.
5. **Verification:** citations are checked against the passages retrieved, and unknown ones are flagged. Numbers taken from passages (such as "15 working days") are allowed, and everything else must match the audit figures.
6. **Display:** citations become chips with a hover preview and link to a **Sources** panel listing each cited passage and why it was retrieved.

The assistant uses the same library for policy questions ("Can employees appeal their rating?") when a passage matches well.

**Why BM25 and not embeddings:** the library is a few dozen short passages with distinctive HR vocabulary, so keyword ranking is accurate enough, fully explainable, free and instant. Embeddings and a vector database would add cost and a dependency without improving results at this size. The audit figures themselves are **not** retrieved: they are small enough to send in full, and retrieval could drop a group.

## What it shows

- **Overview:** employees audited, AI vs managers' top-rating rates, dimensions with adverse impact, the lowest impact ratio, and an impact-ratio heatmap of every group.
- **Detail for each dimension:** parity difference, equalised odds difference, top-rating rates (AI vs managers, with the four-fifths line), true and false positive rates, the average AI − manager score gap, the rating-band mix, and a table of every figure.
- **Remediation report:** an AI-drafted narrative (executive summary, findings, likely causes, actions table with owners and timing, monitoring), a rule-based report that always works, and downloads (.md report, .csv metrics).
- **Ask the model:** a chat about the results, with suggested questions.
- **Settings:** compare up to three dimensions, filter to one department, choose what counts as a top rating, adjust the impact-ratio threshold, pick the model, and optionally use your own OpenRouter key.

## Which model and why

The dashboard calls models through [OpenRouter](https://openrouter.ai), which gives one API for many providers and offers free models. The default is **Google Gemma 4 31B (`google/gemma-4-31b-it:free`)**:

- **A named model, not the free router.** `openrouter/free` picks a different model for each request, so the wording changes and we can't say which model wrote a report. A fixed model makes reports consistent, and the model's name is printed on every draft.
- **Suited to a fixed structure.** The report prompt asks for five set sections, a table and exact numbers copied from the data. Gemma 4 31B is a recent instruction-tuned model from Google built for this kind of task. Before Review 2, the team should confirm the choice by drafting the same report with two or three models and comparing how many numbers the number check flags.
- **Free, with a long context.** It costs nothing on OpenRouter's free tier and its 262K-token context is far more than our payload needs (about 5K tokens).
- **Reliable.** NVIDIA's Nemotron 3 Ultra is also offered, but it had the most rate-limit errors and the lowest availability of the free models when we checked on 7 December 2026.

Users can switch to any other free model in the dropdown, which is fetched live from OpenRouter because free models come and go. Free models allow about 50 requests a day per account (1,000 a day after buying 10 credits).

The *audited* AI (the tool that suggested the ratings) is simulated in the synthetic dataset: its scores have bias deliberately built in, so we can check that the dashboard finds it.

## Run locally

Needs Python 3.10+ with pandas and numpy only.

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python dev_server.py               # then open http://localhost:8000
```

For the AI report and chat, set a key first: `export OPENROUTER_API_KEY=sk-or-...` (Windows: `set OPENROUTER_API_KEY=sk-or-...`), or paste your own key in the page under **AI model → Use my own OpenRouter key**.

Or open the repository in GitHub Codespaces: the dev container installs the requirements and starts the dashboard on port 8000.

Tests: `pip install pytest && pytest -q`.

## Deploy on Vercel (free)

1. Sign in at [vercel.com](https://vercel.com) with GitHub and click **Add New → Project**.
2. Import `kalyanchaitu/alpTest`. Leave the framework preset as **Other** and the build settings empty; `vercel.json` already configures everything.
3. Under **Environment Variables**, add `OPENROUTER_API_KEY` with your OpenRouter key. Optionally add `OPENROUTER_MODEL` to change the default model.
4. Click **Deploy**. Every push to the branch redeploys automatically.

Get an OpenRouter key: create a free account at [openrouter.ai](https://openrouter.ai) and create an API key. If requests fail with "No endpoints found matching your data policy", allow free models in OpenRouter **Settings → Privacy**.

**Never commit a real key:** this repository is public. The key lives only in Vercel's environment variables (or your shell, locally).

## Data format

One row per employee.

| column | required | meaning |
|---|---|---|
| `ai_score` or `ai_rating` | yes | Score (0–100) or band suggested by the AI tool |
| `management_score` or `management_rating` | recommended | Score or band given by management; enables equalised odds and the score gap |
| demographic columns | 1–3 | e.g. `gender`, `age_group`, `region`, each with 2–12 distinct values |
| `department` | optional | Enables the single-department filter |

Bands follow the performance template: 90+ Outstanding, 80–89 Exceeds Expectations, 70–79 Meets Expectations, 60–69 Needs Improvement, below 60 Unsatisfactory. If only scores are given, bands are derived from them. Files with a 0/1 `decision` (AI outcome) and `qualified` (benchmark) column also work.

`data/sample_performance_ratings.csv` is a synthetic dataset of 1,000 employees of a manufacturing company (the team's 100 original employees plus 900 generated). Management ratings are fair by design; the AI score has bias deliberately built in against women, employees aged 45+ and the East region, so the dashboard should flag those groups. The full workbook, with score detail and the answer key, is in the project's shared drive (`ISB synthetic data – audit ready.xlsx`).

**Do not commit real employee data to this repository.**

## Project structure

```
public/index.html, app.js, style.css   Web dashboard (no build step, no libraries)
api/index.py                           Vercel entry point: routes /api/* to webapi.py
webapi.py                              API: audit, report, chat, models, sample, kb
kb.py, kb/                             Reference library and BM25 retrieval for grounded reports (RAG)
audit.py                               Metrics, recommendations and rule-based report (pandas only)
llm_report.py                          Prompts, OpenRouter client and the number check
dev_server.py                          Local server: same page and API on http://localhost:8000
data/sample_performance_ratings.csv    Synthetic sample data
tests/                                 Tests for the API and retrieval (no network needed)
vercel.json, requirements.txt          Deployment (only pandas and numpy are installed)
streamlit_app/                         Earlier Streamlit version, kept as a fallback
.devcontainer/                         GitHub Codespaces setup
```

### Streamlit version (fallback)

The earlier Streamlit dashboard still works and uses the same `audit.py` and `llm_report.py`: run `pip install -r streamlit_app/requirements.txt` and `streamlit run streamlit_app/app.py`. On Streamlit Community Cloud, set the main file to `streamlit_app/app.py` and add `OPENROUTER_API_KEY` under **Settings → Secrets**.

## Method notes

- The reference group in each dimension is the group with the highest AI top-rating rate.
- Equalised odds uses the management rating as the benchmark of actual performance: the true positive rate is the share of employees managers rated top whom the AI also rated top; the false positive rate is the share of the rest whom the AI rated top anyway.
- Groups with fewer than 30 employees are shown but excluded from summary figures, since their ratios are unreliable.
- The four-fifths rule is a screening heuristic, not a legal test. Treat flagged results as prompts for investigation and review them with HR and legal or compliance colleagues.
- Out of scope: retraining the AI model.

## Limits of the shared deployment

The API is public, so anyone with the link can use the shared OpenRouter key's daily free requests. That's fine for a course demo; for wider use, add sign-in or rate limiting, or ask users to bring their own key.
