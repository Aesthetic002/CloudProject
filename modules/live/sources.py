"""Live event sources. Every source yields records in the *native* log schema of its provider
(AWS CloudTrail JSON, audit.k8s.io/v1 Event, Okta System Log), so the existing Stage-1
normalizers ingest them unchanged.

  SimulatedLiveSource  replays benchmark campaigns re-stamped to the current wall-clock time and
                       re-keyed with fresh IDs; attacks are injected at a configurable rate or on
                       demand. Needs no credentials, so the live demo always works.
  CloudTrailSource     polls AWS CloudTrail LookupEvents (management events, ~5 min delivery lag)
                       with boto3 using the standard AWS credential chain.
  OktaSource           polls the Okta System Log API (/api/v1/logs?since=...) with an SSWS token.
  (Kubernetes)         push-based: point the API server's audit webhook backend at
                       POST /api/live/k8s-audit (see deploy/k8s/audit-webhook.yaml).

A source exposes `poll(now) -> list[(source_name, record)]`.
"""
from __future__ import annotations

import heapq
import json
import os
import pathlib
import random
import re
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
RAW = REPO_ROOT / "data" / "raw"
FILES = {"cloudtrail": "cloudtrail.jsonl", "k8s_audit": "k8s_audit.jsonl", "idp_session": "idp_session.jsonl"}
ID_FIELD = {"cloudtrail": "eventID", "k8s_audit": "auditID", "idp_session": "uuid"}
TS_FIELD = {"cloudtrail": "eventTime", "k8s_audit": "requestReceivedTimestamp", "idp_session": "published"}

ATTACKS = ("crypto_burst", "public_exposure", "identity_anomaly")
BENIGN = ("routine", "legit_autoscale", "legit_cicd")

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")


def _parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc)


def _fmt(dt: datetime, like: str) -> str:
    if "." in like:
        return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _shift(obj, delta: timedelta, scale: float, anchor: datetime):
    """Recursively move every ISO timestamp: t' = now + (t - anchor) / scale."""
    if isinstance(obj, dict):
        return {k: _shift(v, delta, scale, anchor) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_shift(v, delta, scale, anchor) for v in obj]
    if isinstance(obj, str) and _ISO.match(obj):
        t = _parse(obj)
        return _fmt(anchor + delta + (t - anchor) / scale, obj)
    return obj


class SimulatedLiveSource:
    """Wall-clock replay of benchmark campaigns (benign background + attacks)."""

    name = "simulated"

    def __init__(self, events_per_min: float = 40.0, attack_prob: float = 0.08,
                 time_scale: float = 1.0, seed: Optional[int] = None, raw_dir: pathlib.Path = RAW):
        self.events_per_min = events_per_min
        self.attack_prob = attack_prob
        self.time_scale = time_scale          # >1 compresses long campaigns so they play in minutes
        self.rng = random.Random(seed)
        self._pending: list[tuple[datetime, int, str, dict]] = []
        self._seq = 0
        self._last: Optional[datetime] = None
        self.injected: list[dict] = []
        self.campaigns = self._load(raw_dir)
        self._benign_pool = [(sc, t) for sc in BENIGN for t in self.campaigns.get(sc, [])]

    @staticmethod
    def _load(raw_dir: pathlib.Path) -> dict[str, list[list[tuple[str, dict]]]]:
        labels = {}
        with open(raw_dir / "labels.jsonl", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    r = json.loads(line)
                    labels[r["record_id"]] = r
        groups: dict[str, list[tuple[str, dict]]] = defaultdict(list)
        scen: dict[str, str] = {}
        for src, fname in FILES.items():
            with open(raw_dir / fname, encoding="utf-8") as f:
                for line in f:
                    if not line.strip():
                        continue
                    rec = json.loads(line)
                    lab = labels.get(rec.get(ID_FIELD[src]))
                    if not lab:
                        continue
                    cid = lab["campaign_id"]
                    groups[cid].append((src, rec))
                    scen[cid] = lab["scenario_type"]
        by_scen: dict[str, list[list[tuple[str, dict]]]] = defaultdict(list)
        for cid, recs in groups.items():
            recs.sort(key=lambda sr: sr[1][TS_FIELD[sr[0]]])
            if len(recs) <= 120:            # keep templates small enough to read as one burst
                by_scen[scen[cid]].append(recs)
        return dict(by_scen)

    def _schedule(self, template: list[tuple[str, dict]], now: datetime, scenario: str) -> int:
        """Re-stamp + re-key one campaign and queue its records for release at their new times."""
        anchor = _parse(template[0][1][TS_FIELD[template[0][0]]])
        blob = json.dumps(template)
        remap: dict[str, str] = {}
        blob = _UUID.sub(lambda m: remap.setdefault(m.group(0), str(uuid.uuid4())), blob)
        recs = json.loads(blob)
        delta = now - anchor
        for src, rec in recs:
            rec = _shift(rec, delta, self.time_scale, anchor)
            rec["_live"] = {"scenario": scenario}  # demo bookkeeping only; never read by detection
            t = _parse(rec[TS_FIELD[src]])
            self._seq += 1
            heapq.heappush(self._pending, (t, self._seq, src, rec))
        return len(recs)

    def inject(self, scenario: str, now: Optional[datetime] = None) -> dict:
        now = now or datetime.now(timezone.utc)
        pool = self.campaigns.get(scenario)
        if not pool:
            raise ValueError(f"no templates for scenario {scenario!r}")
        n = self._schedule(self.rng.choice(pool), now, scenario)
        info = {"scenario": scenario, "events": n, "at": now.isoformat()}
        self.injected.append(info)
        return info

    def poll(self, now: Optional[datetime] = None) -> list[tuple[str, dict]]:
        now = now or datetime.now(timezone.utc)
        if self._last is None:
            self._last = now - timedelta(seconds=5)
        elapsed_min = max(0.0, (now - self._last).total_seconds() / 60.0)
        self._last = now
        budget = self.events_per_min * elapsed_min
        while budget > 0:
            # uniform over all benign campaigns => the benchmark's scenario mix (routine dominates,
            # autoscaler/CI bursts appear at their natural frequency)
            scen, tpl = self.rng.choice(self._benign_pool)
            budget -= self._schedule(tpl, now, scen)
        if self.rng.random() < self.attack_prob * elapsed_min * 12:   # ~attack_prob per 5 s tick
            self.inject(self.rng.choice(ATTACKS), now)
        out = []
        while self._pending and self._pending[0][0] <= now:
            _, _, src, rec = heapq.heappop(self._pending)
            out.append((src, rec))
        return out


class CloudTrailSource:
    """Poll AWS CloudTrail LookupEvents for management events since the last poll.

    Credentials come from the standard AWS chain (env vars, ~/.aws, instance role). Minimum IAM:
    cloudtrail:LookupEvents. CloudTrail typically delivers events within ~5 minutes.
    """

    name = "cloudtrail"

    def __init__(self, region: Optional[str] = None, lookback_min: int = 15, client=None):
        if client is None:
            import boto3  # optional dependency, only needed for real AWS ingestion
            client = boto3.client("cloudtrail", region_name=region or os.getenv("AWS_REGION", "us-east-1"))
        self.client = client
        self.since = datetime.now(timezone.utc) - timedelta(minutes=lookback_min)
        self.seen: set[str] = set()

    def poll(self, now: Optional[datetime] = None) -> list[tuple[str, dict]]:
        now = now or datetime.now(timezone.utc)
        out = []
        kwargs = {"StartTime": self.since, "EndTime": now, "MaxResults": 50}
        while True:
            resp = self.client.lookup_events(**kwargs)
            for ev in resp.get("Events", []):
                rec = json.loads(ev["CloudTrailEvent"])
                if rec.get("eventID") in self.seen:
                    continue
                self.seen.add(rec.get("eventID"))
                out.append(("cloudtrail", rec))
            token = resp.get("NextToken")
            if not token:
                break
            kwargs["NextToken"] = token
        # CloudTrail delivery lags; re-query a 10-minute overlap and de-duplicate by eventID.
        self.since = now - timedelta(minutes=10)
        return out


class OktaSource:
    """Poll the Okta System Log API. Env: OKTA_ORG_URL (https://<org>.okta.com), OKTA_API_TOKEN."""

    name = "okta"

    def __init__(self, org_url: Optional[str] = None, token: Optional[str] = None,
                 lookback_min: int = 15, session=None):
        self.org_url = (org_url or os.environ["OKTA_ORG_URL"]).rstrip("/")
        self.token = token or os.environ["OKTA_API_TOKEN"]
        if session is None:
            import httpx
            session = httpx.Client(timeout=15)
        self.http = session
        self.since = datetime.now(timezone.utc) - timedelta(minutes=lookback_min)
        self.seen: set[str] = set()

    def poll(self, now: Optional[datetime] = None) -> list[tuple[str, dict]]:
        now = now or datetime.now(timezone.utc)
        url = f"{self.org_url}/api/v1/logs"
        params = {"since": self.since.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "sortOrder": "ASCENDING", "limit": 1000}
        headers = {"Authorization": f"SSWS {self.token}", "Accept": "application/json"}
        out = []
        resp = self.http.get(url, params=params, headers=headers)
        resp.raise_for_status()
        for rec in resp.json():
            if rec.get("uuid") in self.seen:
                continue
            self.seen.add(rec.get("uuid"))
            out.append(("idp_session", rec))
        self.since = now - timedelta(minutes=2)
        return out


def k8s_webhook_records(body) -> list[tuple[str, dict]]:
    """Accept an audit.k8s.io/v1 EventList (what the webhook backend POSTs) or a single Event."""
    if isinstance(body, dict) and body.get("kind") == "EventList":
        items: Iterable = body.get("items") or []
    elif isinstance(body, list):
        items = body
    else:
        items = [body]
    return [("k8s_audit", r) for r in items if isinstance(r, dict) and r.get("requestReceivedTimestamp")]


def sources_from_env() -> list:
    """LIVE_SOURCES=simulated,cloudtrail,okta (default: simulated)."""
    names = [s.strip() for s in os.getenv("LIVE_SOURCES", "simulated").split(",") if s.strip()]
    out = []
    for n in names:
        if n == "simulated":
            out.append(SimulatedLiveSource(
                events_per_min=float(os.getenv("LIVE_EVENTS_PER_MIN", "40")),
                attack_prob=float(os.getenv("LIVE_ATTACK_PROB", "0.08")),
                time_scale=float(os.getenv("LIVE_TIME_SCALE", "1"))))
        elif n == "cloudtrail":
            out.append(CloudTrailSource())
        elif n == "okta":
            out.append(OktaSource())
    return out
