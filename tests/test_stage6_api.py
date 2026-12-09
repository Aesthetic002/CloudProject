"""Regression & integration tests for the FastAPI live backend, K8s remediation,
live audit.k8s.io/v1 ingestion, analyst feedback loop, AI Copilot, and WebSocket stream.
"""
from __future__ import annotations

import pathlib
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from modules.api import k8s_remediator, server  # noqa: E402


@pytest.fixture()
def isolated_client(tmp_path, monkeypatch):
    """TestClient with feedback/remediation persistence isolated to tmp_path."""
    fb_file = tmp_path / "analyst_feedback.json"
    rem_file = tmp_path / "remediations.json"
    monkeypatch.setattr(server, "FEEDBACK_FILE", fb_file)
    monkeypatch.setattr(k8s_remediator, "REMEDIATIONS_FILE", rem_file)
    monkeypatch.setattr(server, "load_remediations", lambda: k8s_remediator.load_remediations(rem_file))
    monkeypatch.setattr(
        server,
        "execute_remediation",
        lambda **kw: k8s_remediator.execute_remediation(**kw, store_path=rem_file),
    )
    return TestClient(server.app)


def test_health_endpoint(isolated_client):
    res = isolated_client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["backend"] == "fastapi"
    assert "cluster" in body


def test_k8s_audit_ingest_separates_malicious_vs_legit_hpa(isolated_client):
    templates = k8s_remediator.get_sample_k8s_templates()
    res = isolated_client.post(
        "/api/k8s/ingest",
        json={"events": [templates["bare_crypto_pod"], templates["legit_hpa_pod"]]},
    )
    assert res.status_code == 200
    events = res.json()["events"]
    assert len(events) == 2

    bad, good = events[0], events[1]
    assert bad["cohort"] == "unknown"
    assert bad["tripwire_hit"] is True
    assert bad["risk_band"] == "CRITICAL"
    assert bad["suggested_action"] == "delete_pod"

    assert good["cohort"] == "hpa_autoscaler"
    assert good["controller_owner"] == "ReplicaSet"
    assert good["tripwire_hit"] is False
    assert good["risk_band"] == "LOW"


def test_remediate_dry_run_persists_receipt(isolated_client):
    res = isolated_client.post(
        "/api/remediate",
        json={
            "incident_id": "INC-0001",
            "action": "quarantine_pod",
            "namespace": "production",
            "resource_id": "xmrig-worker-9f2a",
            "principal_id": "ci-override-temp",
            "dry_run": True,
        },
    )
    assert res.status_code == 200
    body = res.json()
    receipt = body["receipt"]
    assert receipt["remediation_id"].startswith("REM-")
    assert receipt["status"] == "simulated_verified"
    assert "kubectl apply" in receipt["command"]
    assert "NetworkPolicy" in receipt["manifest_yaml"]
    assert len(body["remediations"]) == 1


def test_analyst_feedback_loop_and_adaptive_recommendations(isolated_client):
    r1 = isolated_client.post(
        "/api/feedback",
        json={"incident_id": "INC-0002", "verdict": "true_positive", "note": "Confirmed crypto burst"},
    )
    assert r1.status_code == 200
    assert r1.json()["summary"]["true_positive"] == 1

    r2 = isolated_client.post(
        "/api/feedback",
        json={"incident_id": "INC-0004", "verdict": "benign_autoscale", "note": "Planned HPA scale-out"},
    )
    assert r2.status_code == 200
    summary = r2.json()["summary"]
    assert summary["total_reviewed"] == 2
    assert summary["benign_autoscale"] == 1
    assert summary["observed_precision"] == 0.5


def test_copilot_query_tools(isolated_client):
    res = isolated_client.post("/api/chat", json={"question": "Compare cohort baseline for unknown"})
    assert res.status_code == 200
    body = res.json()
    assert "unknown" in body["reply"].lower()
    assert "compare_cohort_baseline" in body["tools_used"]


def test_websocket_live_stream(isolated_client):
    with isolated_client.websocket_connect("/ws/stream?limit=5&delay_ms=20") as ws:
        msgs = []
        while True:
            msg = ws.receive_json()
            msgs.append(msg)
            if msg.get("type") in ("complete", "error"):
                break
        events = [m for m in msgs if m.get("type") == "event"]
        assert len(events) == 5
        assert all("cohort" in e and "action" in e for e in events)
