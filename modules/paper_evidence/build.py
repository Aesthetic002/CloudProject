"""Reproduce the paper's numbers, tables and figures from the pipeline artifacts.

    python -m modules.paper_evidence.build            # metrics + figures (uses cached runtime)
    python -m modules.paper_evidence.build --time     # also re-time stages 1-4 in memory

Outputs
  data/processed/paper_metrics.json                  full metrics payload
  modules/dashboard/frontend/public/data/paper.json  same payload + paper<->project trace map
  docs/paper/figures/fig_*.pdf / .png                figures embedded in docs/paper/main.tex
"""
from __future__ import annotations

import argparse
import json
import pathlib

from modules.paper_evidence.figures import render_all
from modules.paper_evidence.metrics import PROC, REPO_ROOT, compute_all

FIG_DIR = REPO_ROOT / "docs" / "paper" / "figures"
DASH_JSON = REPO_ROOT / "modules" / "dashboard" / "frontend" / "public" / "data" / "paper.json"

# Paper element -> where it lives in the project and how it is produced. The dashboard's
# "Research Evidence" page renders one card per entry, so every figure/table in the paper has a
# live, explained counterpart in the project.
TRACE = [
    {"id": "architecture", "paper": "Fig. 2", "title": "Pipeline architecture",
     "code": ["modules/ingest_enrich", "modules/detection", "modules/correlation", "modules/risk_fusion",
              "modules/llm_triage", "modules/dashboard"],
     "command": "./run.sh",
     "how": "Six independent stages, each reading the previous stage's Parquet artifact and writing its own."},
    {"id": "confusability", "paper": "Fig. 1", "title": "Burst volume overlaps; context separates",
     "code": ["modules/ingest_enrich/enrich/features.py"], "command": "python -m modules.ingest_enrich.build",
     "how": "burst_rate, tag_completeness, off_hours_flag, is_spot and controller_owner are read from "
            "events_enriched.parquet; legitimate-autoscale and crypto-burst events are selected with the "
            "evaluation-only scenario_type label."},
    {"id": "tripwires", "paper": "Table II", "title": "Deterministic tripwires",
     "code": ["modules/detection/detect/tripwires.py"], "command": "python -m modules.detection.build",
     "how": "Each rule is evaluated on every event; precision is the fraction of hits that are labelled risky."},
    {"id": "edges", "paper": "Table III", "title": "Time-gated typed edges",
     "code": ["modules/correlation/graph/entities.py", "modules/correlation/graph/build_graph.py"],
     "command": "python -m modules.correlation.build",
     "how": "EDGE_SPECS defines the linkage keys and time windows; edge counts are taken from incidents.parquet."},
    {"id": "incident_graph", "paper": "Fig. 3", "title": "Cross-source incident INC-0002",
     "code": ["modules/correlation/graph/build_graph.py"], "command": "python -m modules.paper_evidence.build",
     "how": "The production build_graph() is re-run on INC-0002's member events; nodes are events and edges "
            "are the typed links that joined them."},
    {"id": "dataset", "paper": "Table IV", "title": "Multi-source benchmark",
     "code": ["modules/data_simulation/generator/build.py", "modules/data_simulation/validate.py"],
     "command": "python -m modules.data_simulation.generator.build",
     "how": "Counts per source and the risky ratio are read from the raw JSONL files and labels.jsonl."},
    {"id": "funnel", "paper": "Fig. 4", "title": "Alert-reduction funnel",
     "code": ["modules/detection/pipeline.py", "modules/correlation/pipeline.py", "modules/llm_triage/pipeline.py"],
     "command": "python -m modules.correlation.evaluate",
     "how": "Raw events -> tripwire OR ensemble flags -> after cohort suppression -> connected-component "
            "incidents -> CRITICAL/HIGH incidents sent to triage."},
    {"id": "scorecard", "paper": "Table V", "title": "End-to-end scorecard",
     "code": ["modules/risk_fusion/evaluate.py", "modules/correlation/evaluate.py"],
     "command": "python -m modules.risk_fusion.evaluate",
     "how": "Every metric is recomputed from the Parquet artifacts against the ground-truth sidecar."},
    {"id": "ablation", "paper": "Table VI / Fig. 5", "title": "Stage-by-stage ablation",
     "code": ["modules/detection/evaluate.py", "modules/correlation/evaluate.py", "modules/risk_fusion/evaluate.py"],
     "command": "python -m modules.risk_fusion.evaluate",
     "how": "Each row adds one stage. Event-level rows score events against is_risky; the fusion row scores "
            "incidents against ground-truth severity >= HIGH."},
    {"id": "precision_at_k", "paper": "Fig. 6", "title": "Queue precision and recall at K",
     "code": ["modules/risk_fusion/fuse/aggregate.py", "modules/risk_fusion/evaluate.py"],
     "command": "python -m modules.risk_fusion.evaluate",
     "how": "Incidents are sorted by risk_rank; an incident is relevant when its worst risky member has "
            "ground-truth severity >= HIGH."},
    {"id": "calibration", "paper": "Fig. 7", "title": "Isotonic calibration reliability",
     "code": ["modules/risk_fusion/fuse/calibrate.py"], "command": "python -m modules.risk_fusion.build",
     "how": "Events are split into probability deciles; each point compares mean p(e) with the observed risky rate."},
    {"id": "lead_time", "paper": "Fig. 8", "title": "Detection lead time over a daily scan",
     "code": ["modules/dashboard/build.py (build_replay)"], "command": "python -m modules.dashboard.build",
     "how": "For each CRITICAL/HIGH incident, lead time = next 00:00 UTC scan - time of the incident's last event."},
    {"id": "canonical", "paper": "Table VII", "title": "Canonical scenario recovery",
     "code": ["modules/data_simulation/generator/scenarios/canonical.py", "modules/correlation/evaluate.py"],
     "command": "python -m modules.correlation.evaluate",
     "how": "Member events of each hand-built incident are mapped to the incidents the graph produced."},
    {"id": "triage", "paper": "Section VI-E", "title": "Schema-constrained LLM triage",
     "code": ["modules/llm_triage/triage/schema.py", "modules/llm_triage/pipeline.py"],
     "command": "python -m modules.llm_triage.build",
     "how": "Each cached response is re-validated against the strict JSON schema and the MITRE regex."},
]


def build(time_stages: bool = False) -> dict:
    m = compute_all(time_stages=time_stages)
    PROC.mkdir(parents=True, exist_ok=True)
    (PROC / "paper_metrics.json").write_text(json.dumps(m, indent=2), encoding="utf-8")
    payload = dict(m)
    payload["trace"] = TRACE
    DASH_JSON.parent.mkdir(parents=True, exist_ok=True)
    DASH_JSON.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    paths = render_all(m, FIG_DIR)
    return {"metrics": m, "figures": paths}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--time", action="store_true", help="re-run stages 1-4 in memory and time them")
    args = ap.parse_args()
    res = build(time_stages=args.time)
    m = res["metrics"]
    print("Paper evidence rebuilt")
    print(f"  events            {m['dataset']['total_events']:,} ({m['dataset']['risky_pct']}% risky)")
    print(f"  recall            {m['ablation'][0]['recall']}% -> {m['ablation'][3]['recall']}%")
    print(f"  alert reduction   {m['correlation']['raw_flags']:,} -> {m['correlation']['n_incidents']} "
          f"({m['correlation']['alert_reduction_pct']}%)")
    print(f"  precision@50      {m['risk']['at_k']['50']['precision']}%")
    print(f"  V-measure         {m['correlation']['v_measure']}")
    print(f"  calibration       max|pred-obs| = {m['calibration']['max_abs_dev']}")
    print(f"  demo lead time    {m['latency']['demo_lead_hours']} h ({m['latency']['demo_incident']})")
    if m.get("runtime"):
        print(f"  runtime (1-4)     {m['runtime']['total_s']} s")
    print(f"  figures           {len(res['figures'])} files -> {FIG_DIR.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
