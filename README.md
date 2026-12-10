# Ephemeral Cloud & Kubernetes Resource Risk Detection

> **A legitimate autoscaler burst and a crypto-mining hijack are statistically identical at the event level — same API calls, same burst rate. The signal that separates them isn't in the event, it's in the _context_. So we detect on context, not events.**

A near-real-time detection pipeline for the risk that traditional security misses: CI/CD job pods,
spot instances, assumed-role sessions, and autoscaled containers that live for **minutes** and vanish
before a daily scan ever sees them. It discovers ephemeral assets, detects risky transient behavior,
correlates events across cloud + Kubernetes + identity logs into incidents, scores them, and emits
analyst-ready LLM triage narratives with MITRE mapping and remediation.

**🔗 Live demo:** <https://sentinel-rho-sooty.vercel.app/app> · **📹 Demo video:** https://drive.google.com/file/d/1LnaYogPV3UaAyqidRE5TYY2Esaw8OCsU/view?usp=drivesdk · **📄 Report:** [docs/report.md](docs/report.md) · **📑 IEEE paper:** [docs/paper/main.pdf](docs/paper/main.pdf) ([LaTeX](docs/paper/main.tex))

### Paper ↔ project
Every figure and table in the IEEE paper is regenerated from the pipeline outputs by one command, and
appears again, with its data, source files and reproduce command, on the console's
**Research Evidence** page (`/app/evidence`):

```bash
python -m modules.paper_evidence.build        # -> docs/paper/figures/*.pdf|png, data/processed/paper_metrics.json,
                                              #    frontend/public/data/paper.json
python -m pytest tests/test_paper_consistency.py -q   # asserts the paper's numbers equal the computed ones
```

| Paper element | Console | Code |
|---|---|---|
| Fig. 1 confusability | Research Evidence → Fig. 1 | `modules/paper_evidence/figures.py::fig_confusability` |
| Fig. 2 architecture | Research Evidence → Fig. 2 | the six `modules/*` stages |
| Fig. 3 incident graph INC-0002 | Research Evidence → Fig. 3 | `modules/correlation/graph/build_graph.py` |
| Fig. 4 alert funnel | Research Evidence, Dashboard, Analytics | `modules/paper_evidence/metrics.py::compute_all` |
| Fig. 5 / Table VI ablation | Research Evidence | `modules/*/evaluate.py` |
| Fig. 6 precision/recall@K | Research Evidence | `modules/risk_fusion/fuse/aggregate.py` |
| Fig. 7 calibration | Research Evidence | `modules/risk_fusion/fuse/calibrate.py` |
| Fig. 8 lead time | Research Evidence, Dashboard replay | `modules/paper_evidence/metrics.py::latency_section` |
| Tables II–V, VII, §VI-E | Research Evidence | see the traceability matrix on the page |

### Live data
Besides the labelled benchmark, the **Live Monitor** (`/app/live`) re-runs the same pipeline every few
seconds over a rolling window of live events. Sources: a wall-clock simulated stream (default, with
one-click attack injection), **AWS CloudTrail**, the **Kubernetes audit webhook** and the **Okta System
Log**. Setup, connector credentials and further ideas are in [docs/live_data.md](docs/live_data.md).

---

## Screenshots

**Resource risk dashboard** — near-real-time risk across ephemeral assets, with a live replay that re-plays an incident and shows it detected ~18h before a daily scan.
![Resource risk dashboard](screenshots/01-dashboard.png)

**Risk findings** — correlated incidents ranked by fused risk score, each tagged with MITRE ATT&CK techniques, event counts, and duration.
![Risk findings](screenshots/02-risk-findings.png)

**Risk analytics** — distributions, trends, and the alert-fatigue funnel (raw → flagged → suppressed → correlated → triaged) across the pipeline.
![Risk analytics](screenshots/03-analytics.png)

**AI risk analyst (LLM triage)** — grounded per-incident triage: likely intent, why-not-benign reasoning, MITRE techniques, key evidence, and recommended guardrails.
![AI risk analyst](screenshots/04-ai-risk-analyst.png)

**Reports** — exportable analyst-ready incident reports.
![Reports](screenshots/05-reports.png)

**Test suite** — every pipeline stage has a dedicated test module, plus live-engine and paper-consistency tests.
![Test suite](screenshots/06-tests.png)

---

## Why this is hard — the one figure that matters

![Same burst — which is the attack?](docs/figures/confusability.png)

Most submissions make malicious bursts *bigger* or *faster* than benign ones. That makes the metrics
look great and proves nothing. **Our simulator refuses that shortcut.** Above are two real populations
from our generated data: a legitimate autoscaler burst and a crypto-mining hijack. They fire at the
**same rate** (left — the distributions sit on top of each other). The only thing that separates them
is **context** (right): missing tags, off-hours timing, untagged spot fleets. Any system that detects
on event volume alone fails on exactly the ambiguous cases this project exists to solve.

---

## Architecture

```
[Cloud audit]  [K8s audit]  [Identity/session]
       \           |            /
        v          v           v
  (1) Ingest + enrich   →  unified schema · behavioral cohorts · context features
        |
  (2) Detect            →  always-on tripwires + recall-first anomaly ensemble
        |                  (IsolationForest + ECOD) + cohort-aware suppression
        |
  (3) Cluster           →  NetworkX entity graph; incidents = connected components
        |                  within an identity + namespace + time envelope
        |
  (4) Score             →  fused, isotonic-calibrated risk @ the INCIDENT level (after clustering)
        |
  (5) LLM triage        →  validated structured JSON: intent, confidence, MITRE, guardrails
        |
  (6) Dashboard         →  React SOC console fed by static JSON (offline, demo never needs a network)
```

The four differentiators: **behavioral cohorts** (baseline the cohort, not the ephemeral identity) ·
**two-stage detection** (separate recall from precision) · **graph correlation** (recover cross-source
campaigns time-windowing can't) · **LLM triage agent** (reason over evidence, don't just narrate).

Full design rationale: [docs/ephemeral_risk_detection_analysis.md](docs/ephemeral_risk_detection_analysis.md).
Progress log & decisions: [context.md](context.md).

---

## Results — the ablation table

Each row adds one differentiator; each earns its place. Measured against ground-truth labels we control
(9,857 events, 17.3% risky).

| Configuration | Precision | Recall | Alert reduction |
|---|---:|---:|---:|
| Tripwires only | 43.5% | 72.5% | 38% |
| + Stage-1 anomaly ensemble | 31.1% | 84.2% | 0% |
| + Stage-2 cohort suppression | 33.6% | 84.2% | 8% |
| + Graph correlation | 24.1% | **100%** | **88.6%** |
| + Risk fusion (incident, band ≥ HIGH) | **68.4%** | 99.5% | 88.6% |

**Headline numbers:** recall climbs **72% → 100%** (graph bridge-expansion recovers detections the
model missed); alerts collapse **88.6%** (4,638 raw flags → 529 incidents); and the ranked queue hits
**precision@50 = 96%** — the brief's prescribed risk-quality metric. Correlation accuracy vs injected
`campaign_id`: V-measure **0.93**.

**Alert-fatigue funnel:** 9,857 raw events → 4,638 flagged (tripwires ∪ ensemble) → 4,288 after
suppression → **529 correlated incidents** → 263 triaged (CRITICAL/HIGH). The SOC investigates 529 things, not 9,857.

---

## Run it locally

**One command** (Git Bash or WSL on Windows, or any Unix shell) — installs
dependencies, runs the full pipeline from scratch (deterministic, seed 1337), and
launches the dashboard at <http://localhost:5173/app>:

```bash
./run.sh
```

Useful flags: `SKIP_INSTALL=1 ./run.sh` (deps already installed) ·
`SKIP_PIPELINE=1 ./run.sh` (use the committed data JSON, just launch the dashboard).

<details>
<summary>Or run each stage by hand</summary>

```bash
pip install -r requirements.txt

# Full pipeline (deterministic, seed 1337)
python -m modules.data_simulation.generator.build   # generate data/raw/
python -m modules.ingest_enrich.build               # → events_enriched.parquet
python -m modules.detection.build                   # → detections.parquet
python -m modules.correlation.build                 # → incidents.parquet
python -m modules.risk_fusion.build                 # → incidents_scored.parquet
python -m modules.llm_triage.build --no-llm         # → incidents_triaged.parquet (offline)
python -m modules.dashboard.build                   # → frontend/public/data/*.json
python -m modules.paper_evidence.build              # → paper figures + paper.json

python -m pytest tests/ -q                           # full suite

# Dashboard
cd modules/dashboard/frontend && npm install && npm run dev   # http://localhost:5173/app
```

</details>

The dashboard reads **static JSON** exported from the pipeline — no live model or LLM call in the demo
path, so it runs fully offline. The LLM triage (`gpt-4o-mini`) is pre-generated and cached; the
`--no-llm` path and the whole test suite need no API key.

### Run with Live FastAPI Backend & Kubernetes Ops

To enable live WebSocket streaming (`/ws/stream`), real-time `audit.k8s.io/v1` log ingestion, one-click Kubernetes remediation, analyst feedback persistence, and the tool-augmented AI Copilot:

```bash
# Terminal 1: Start the FastAPI + WebSocket backend (port 8000)
python -m modules.api.server

# Terminal 2: Start the Vite React console (proxies /api and /ws -> :8000)
cd modules/dashboard/frontend && npm run dev   # http://localhost:5173/app
```

The same server runs the **live engine** (`/api/live/*`, `WS /ws/live`) that powers `/app/live`; see
[docs/live_data.md](docs/live_data.md) for connectors. Kubernetes deployment manifests, audit policies, the
audit-webhook config and Minikube/Kind demo workloads are located in [`deploy/k8s/`](deploy/k8s/README.md).

### Deploy (Vercel)

The frontend is a static Vite build with committed data JSON. On Vercel: set **Root Directory** to
`modules/dashboard/frontend`, framework **Vite**, build `npm run build`, output `dist`. The included
[`vercel.json`](modules/dashboard/frontend/vercel.json) rewrites SPA routes to `index.html` (so deep
links like `/app/findings` don't 404) while leaving `/data/*` static.

---

## Repository layout

```
docs/        design doc (source of truth), problem statement, data research, figures/,
             paper/ (IEEE LaTeX source, PDF, generated figures), live_data.md
data/        raw/ (simulated logs + labels) · processed/ (enriched + scored parquet)
modules/     data_simulation · ingest_enrich · detection · correlation ·
             risk_fusion · llm_triage · dashboard (React frontend + JSON export) ·
             paper_evidence (paper figures/metrics) · live (connectors + micro-batch engine) · api
tests/       pytest suite: all six stages + live engine + paper consistency
```

Built as a hackathon submission for the **Cloud Security Governance & Risk** track. Frameworks mapped:
NIST SP 800-53 (CM-8, SI-4, IR-4), MITRE ATT&CK (T1496, T1578, T1190), CIS Kubernetes, GDPR Art. 32.
