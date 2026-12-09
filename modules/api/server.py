"""FastAPI + WebSocket backend for Sentinel Ephemeral Cloud & Kubernetes Risk Detection.

Run locally:
    python -m modules.api.server
    # or: uvicorn modules.api.server:app --reload --port 8000

Serves:
  - /api/health             Backend, dataset & Kubernetes cluster status
  - /api/data/{name}        Dashboard datasets with live feedback/remediation overlays
  - /api/feedback           Analyst TP/FP/Benign verdicts + adaptive suppression stats
  - /api/remediate          Kubernetes/IAM remediation execution (live kubectl or dry-run)
  - /api/k8s/ingest         Real-time audit.k8s.io/v1 log normalization, cohort & risk scoring
  - /api/chat               Interactive AI Security Copilot with investigative tools
  - /ws/stream              WebSocket live telemetry streamer (uses Stage-1 enrich_stream)
"""
from __future__ import annotations

import asyncio
import json
import pathlib
from collections import Counter
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from modules.api.copilot import answer_copilot_query
from modules.api.k8s_remediator import (
    SUPPORTED_ACTIONS,
    analyze_k8s_audit_events,
    detect_cluster_status,
    execute_remediation,
    get_sample_k8s_templates,
    load_remediations,
)
from modules.data_simulation.replay.stream import replay_events
from modules.ingest_enrich.enrich.cohorts import CohortResolver
from modules.ingest_enrich.pipeline import DEFAULT_RAW, enrich_stream

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
DATA_JSON_DIR = REPO_ROOT / "modules" / "dashboard" / "frontend" / "public" / "data"
PROCESSED_DIR = REPO_ROOT / "data" / "processed"
FEEDBACK_FILE = PROCESSED_DIR / "analyst_feedback.json"

ALLOWED_DATASETS = {"incidents", "events", "metrics", "reports", "notifications", "replay"}
ALLOWED_VERDICTS = {"true_positive", "false_positive", "benign_autoscale"}

app = FastAPI(
    title="Sentinel Cloud & K8s Risk API",
    version="2.0.0",
    description="Live streaming, Kubernetes remediation, analyst feedback, and AI Copilot backend.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------- helpers & state
@lru_cache(maxsize=8)
def _load_json_dataset(name: str) -> Any:
    path = DATA_JSON_DIR / f"{name}.json"
    if not path.exists():
        raise FileNotFoundError(f"Exported dashboard JSON not found at {path}. Run `python -m modules.dashboard.build`.")
    return json.loads(path.read_text(encoding="utf-8"))


def _load_feedback(path: pathlib.Path = FEEDBACK_FILE) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _save_feedback(data: dict[str, dict[str, Any]], path: pathlib.Path = FEEDBACK_FILE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def _compute_feedback_summary(feedback: dict[str, dict[str, Any]], incidents: list[dict[str, Any]]) -> dict[str, Any]:
    counts = Counter(v.get("verdict") for v in feedback.values() if isinstance(v, dict))
    fp_cohorts: Counter[str] = Counter()
    inc_by_id = {i["incident_id"]: i for i in incidents}
    for inc_id, entry in feedback.items():
        if entry.get("verdict") in ("false_positive", "benign_autoscale"):
            inc = inc_by_id.get(inc_id)
            if inc:
                for ev in inc.get("top_events") or []:
                    if ev.get("cohort"):
                        fp_cohorts[ev["cohort"]] += 1

    # Adaptive suppression recommendation: tighten cohort percentile if FP feedback accumulates
    suggestions = []
    for cohort, n_fp in fp_cohorts.most_common():
        if cohort != "unknown":
            new_pct = min(0.90, round(0.75 + 0.03 * n_fp, 2))
            suggestions.append({
                "cohort": cohort,
                "false_positives": n_fp,
                "current_suppression_pct": 0.75,
                "recommended_suppression_pct": new_pct,
            })

    total = sum(counts.values())
    tp = counts.get("true_positive", 0)
    fp = counts.get("false_positive", 0) + counts.get("benign_autoscale", 0)
    precision_obs = round(tp / (tp + fp), 3) if (tp + fp) > 0 else None
    return {
        "total_reviewed": total,
        "true_positive": tp,
        "false_positive": counts.get("false_positive", 0),
        "benign_autoscale": counts.get("benign_autoscale", 0),
        "observed_precision": precision_obs,
        "adaptive_suppression_recommendations": suggestions,
    }


# --------------------------------------------------------------------------- Pydantic models
class FeedbackRequest(BaseModel):
    incident_id: str
    verdict: str = Field(..., description="true_positive | false_positive | benign_autoscale")
    note: str = ""
    analyst: str = "SOC Analyst"


class RemediateRequest(BaseModel):
    incident_id: str
    action: str = Field(..., description=", ".join(SUPPORTED_ACTIONS.keys()))
    namespace: Optional[str] = None
    resource_id: Optional[str] = None
    principal_id: Optional[str] = None
    dry_run: bool = True


class K8sIngestRequest(BaseModel):
    events: list[dict[str, Any]]


class ChatRequest(BaseModel):
    question: str
    use_live_llm: bool = False


# --------------------------------------------------------------------------- endpoints
@app.get("/api/health")
def health() -> dict[str, Any]:
    cluster = detect_cluster_status()
    feedback = _load_feedback()
    remediations = load_remediations()
    incidents_ready = (DATA_JSON_DIR / "incidents.json").exists()
    return {
        "status": "ok",
        "backend": "fastapi",
        "version": "2.0.0",
        "datasets_ready": incidents_ready,
        "cluster": cluster,
        "feedback_count": len(feedback),
        "remediation_count": len(remediations),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/data/{dataset}")
def get_dataset(dataset: str) -> Any:
    if dataset not in ALLOWED_DATASETS:
        raise HTTPException(status_code=404, detail=f"Unknown dataset '{dataset}'")
    try:
        payload = _load_json_dataset(dataset)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return payload


@app.get("/api/feedback")
def get_feedback() -> dict[str, Any]:
    feedback = _load_feedback()
    incidents = _load_json_dataset("incidents") if (DATA_JSON_DIR / "incidents.json").exists() else []
    return {
        "verdicts": feedback,
        "summary": _compute_feedback_summary(feedback, incidents),
    }


@app.post("/api/feedback")
def post_feedback(req: FeedbackRequest) -> dict[str, Any]:
    if req.verdict not in ALLOWED_VERDICTS:
        raise HTTPException(status_code=400, detail=f"verdict must be one of {sorted(ALLOWED_VERDICTS)}")
    feedback = _load_feedback()
    feedback[req.incident_id] = {
        "incident_id": req.incident_id,
        "verdict": req.verdict,
        "note": req.note.strip(),
        "analyst": req.analyst,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    _save_feedback(feedback)
    incidents = _load_json_dataset("incidents") if (DATA_JSON_DIR / "incidents.json").exists() else []
    return {
        "saved": feedback[req.incident_id],
        "verdicts": feedback,
        "summary": _compute_feedback_summary(feedback, incidents),
    }


@app.get("/api/remediations")
def get_remediations() -> dict[str, Any]:
    return {
        "cluster": detect_cluster_status(),
        "supported_actions": SUPPORTED_ACTIONS,
        "remediations": load_remediations(),
    }


@app.post("/api/remediate")
def post_remediate(req: RemediateRequest) -> dict[str, Any]:
    if req.action not in SUPPORTED_ACTIONS:
        raise HTTPException(status_code=400, detail=f"Unsupported action '{req.action}'")
    receipt = execute_remediation(
        incident_id=req.incident_id,
        action=req.action,
        namespace=req.namespace,
        resource_id=req.resource_id,
        principal_id=req.principal_id,
        dry_run=req.dry_run,
    )
    return {
        "receipt": receipt,
        "remediations": load_remediations(),
    }


@app.get("/api/k8s/status")
def get_k8s_status() -> dict[str, Any]:
    return {
        "cluster": detect_cluster_status(),
        "sample_templates": get_sample_k8s_templates(),
        "supported_actions": SUPPORTED_ACTIONS,
    }


@app.post("/api/k8s/ingest")
def post_k8s_ingest(req: K8sIngestRequest) -> dict[str, Any]:
    if not req.events:
        raise HTTPException(status_code=400, detail="Provide at least one audit.k8s.io/v1 event object.")
    analyzed = analyze_k8s_audit_events(req.events)
    return {
        "count": len(analyzed),
        "events": analyzed,
    }


@app.post("/api/chat")
def post_chat(req: ChatRequest) -> dict[str, Any]:
    incidents = _load_json_dataset("incidents") if (DATA_JSON_DIR / "incidents.json").exists() else []
    events = _load_json_dataset("events") if (DATA_JSON_DIR / "events.json").exists() else []
    feedback = _load_feedback()
    remediations = load_remediations()
    return answer_copilot_query(
        req.question,
        incidents,
        events,
        feedback=feedback,
        remediations=remediations,
        use_live_llm=req.use_live_llm,
    )


@app.websocket("/ws/stream")
async def ws_stream(websocket: WebSocket) -> None:
    """Stream normalized + cohort-resolved events from Stage-0/1 replay in real time."""
    await websocket.accept()
    params = websocket.query_params
    try:
        limit = min(int(params.get("limit", "150")), 500)
    except ValueError:
        limit = 150
    try:
        delay_ms = max(20, min(int(params.get("delay_ms", "120")), 2000))
    except ValueError:
        delay_ms = 120

    try:
        resolver = CohortResolver.from_config()
        raw_iter = replay_events(DEFAULT_RAW, speed=0.0, limit=limit)
        for row in enrich_stream(raw_iter, resolver=resolver):
            ts = row.get("event_time")
            payload = {
                "type": "event",
                "seq": row.get("_seq"),
                "record_id": row.get("record_id"),
                "source": row.get("source"),
                "event_time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                "action": row.get("action"),
                "principal_id": row.get("principal_id"),
                "cohort": row.get("cohort"),
                "namespace": row.get("namespace"),
                "resource_id": row.get("resource_id"),
                "controller_owner": row.get("controller_owner"),
                "privileged": bool(row.get("privileged")),
                "exposed_open": bool(row.get("exposed_open")),
                "broad_rbac": bool(row.get("broad_rbac")),
            }
            await websocket.send_json(payload)
            await asyncio.sleep(delay_ms / 1000.0)
        await websocket.send_json({"type": "complete", "streamed": limit})
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "detail": str(exc)})
        except Exception:
            pass


def main() -> None:
    import uvicorn

    uvicorn.run("modules.api.server:app", host="127.0.0.1", port=8000, reload=False)


if __name__ == "__main__":
    main()
