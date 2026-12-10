"""Live ingestion: sources emit native records that flow through the unchanged pipeline."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from modules.live.engine import LiveEngine
from modules.live.sources import (
    CloudTrailSource, OktaSource, SimulatedLiveSource, k8s_webhook_records,
)


def _warm(src, minutes=40, inject=("crypto_burst", "public_exposure")):
    eng = LiveEngine([src])
    start = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    src._last = start
    for i in range(minutes):
        t = start + timedelta(minutes=i)
        if i == minutes - 15:
            for sc in inject:
                src.inject(sc, t)
        eng.ingest(src.poll(t), "simulated")
    return eng


def test_simulated_source_restamps_and_rekeys():
    src = SimulatedLiveSource(events_per_min=10, attack_prob=0, time_scale=1, seed=7)
    now = datetime.now(timezone.utc)
    src.inject("crypto_burst", now - timedelta(minutes=30))
    recs = src.poll(now)
    assert recs, "injected campaign should be released"
    ids = [r["eventID"] for s, r in recs if s == "cloudtrail"]
    assert len(ids) == len(set(ids))
    t = datetime.fromisoformat(recs[0][1]["eventTime"].replace("Z", "+00:00"))
    assert abs((now - t).total_seconds()) < 3600


def test_engine_detects_injected_attacks():
    eng = _warm(SimulatedLiveSource(events_per_min=8, attack_prob=0, time_scale=1, seed=3))
    snap = eng.tick()
    assert snap["status"] == "running"
    top = [i for i in snap["incidents"] if i["risk_band"] in ("CRITICAL", "HIGH")]
    scen = {i["injected_scenario"] for i in top}
    assert {"crypto_burst", "public_exposure"} <= scen
    json.dumps(snap)  # snapshot must be JSON-serialisable for the WebSocket


class _FakeCT:
    def __init__(self, recs):
        self.recs = recs

    def lookup_events(self, **kw):
        return {"Events": [{"CloudTrailEvent": json.dumps(r)} for r in self.recs]}


def test_cloudtrail_source_dedupes():
    rec = {"eventID": "e1", "eventTime": "2026-12-10T00:00:00Z", "eventName": "RunInstances",
           "userIdentity": {"type": "IAMUser", "principalId": "AID1", "arn": "arn:aws:iam::1:user/x"}}
    src = CloudTrailSource(client=_FakeCT([rec]))
    assert len(src.poll()) == 1
    assert len(src.poll()) == 0


class _Resp:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


class _FakeHTTP:
    def __init__(self, data):
        self.data = data
        self.calls = []

    def get(self, url, params=None, headers=None):
        self.calls.append((url, params, headers))
        return _Resp(self.data)


def test_okta_source_uses_system_log_api():
    http = _FakeHTTP([{"uuid": "u1", "published": "2026-12-10T00:00:00.000Z", "eventType": "user.session.start",
                       "actor": {"alternateId": "a@b.c"}}])
    src = OktaSource(org_url="https://example.okta.com", token="t", session=http)
    assert len(src.poll()) == 1
    url, params, headers = http.calls[0]
    assert url.endswith("/api/v1/logs") and headers["Authorization"].startswith("SSWS ")


def test_k8s_webhook_accepts_eventlist():
    ev = {"kind": "Event", "requestReceivedTimestamp": "2026-12-10T00:00:00.000Z", "auditID": "a"}
    assert len(k8s_webhook_records({"kind": "EventList", "items": [ev, ev]})) == 2
    assert len(k8s_webhook_records(ev)) == 1


def test_live_api_endpoints(monkeypatch):
    monkeypatch.setenv("LIVE_AUTOSTART", "0")
    from fastapi.testclient import TestClient
    from modules.api import server
    server._LIVE["engine"] = None
    with TestClient(server.app) as c:
        assert c.get("/api/live/snapshot").status_code == 200
        r = c.post("/api/live/inject", json={"scenario": "crypto_burst"})
        assert r.status_code == 200 and r.json()["events"] > 0
        assert c.post("/api/live/inject", json={"scenario": "nope"}).status_code == 400
        r = c.post("/api/live/control", json={"events_per_min": 30})
        assert r.json()["events_per_min"] == 30
        assert c.get("/api/data/paper").status_code == 200
