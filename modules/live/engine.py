"""Near-real-time engine: the batch pipeline, re-run as micro-batches over a rolling window.

Every tick (default 5 s) the engine
  1. polls each live source and normalizes new records with the Stage-1 normalizers,
  2. re-enriches the rolling window (cohorts + context features),
  3. runs Stage-2 detection (tripwires + IF/ECOD ensemble + cohort suppression),
  4. runs Stage-3 time-gated graph correlation,
  5. scores incidents with the Stage-4 fusion weights and the isotonic calibrator fitted on the
     benchmark (no labels exist for live data, so the full-data calibrator is reused),
and publishes a JSON snapshot (served at /api/live/snapshot and pushed over /ws/live).

Because it calls the very same functions as the batch pipeline, every behaviour reported in the
paper (tripwire floor, suppression, time-gated edges, post-clustering scoring) holds on live data.
"""
from __future__ import annotations

import json
import pathlib
import threading
import time
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from typing import Optional

import numpy as np
import pandas as pd

from modules.ingest_enrich.enrich.cohorts import CohortResolver
from modules.ingest_enrich.enrich.features import add_features
from modules.ingest_enrich.normalize import UNIFIED_FIELDS
from modules.ingest_enrich.normalize.dispatch import normalize_record

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
CALIBRATOR = REPO_ROOT / "data" / "processed" / "live_calibrator.json"
MIN_EVENTS = 60


def load_calibrator() -> tuple[np.ndarray, np.ndarray]:
    """Isotonic step function (x, y) fitted on the labelled benchmark; cached to JSON."""
    if CALIBRATOR.exists():
        d = json.loads(CALIBRATOR.read_text())
        return np.array(d["x"]), np.array(d["y"])
    from modules.risk_fusion.fuse.calibrate import _load_is_risky, fit_full
    from modules.risk_fusion.fuse.score import add_raw_risk
    det = pd.read_parquet(REPO_ROOT / "data" / "processed" / "detections.parquet")
    scored = add_raw_risk(det)
    ir = fit_full(scored["raw_risk"], _load_is_risky(scored["record_id"]))
    x, y = ir.X_thresholds_.tolist(), ir.y_thresholds_.tolist()
    CALIBRATOR.parent.mkdir(parents=True, exist_ok=True)
    CALIBRATOR.write_text(json.dumps({"x": x, "y": y}))
    return np.array(x), np.array(y)


def _clean(o):
    """JSON-safe copy: NaN/NaT -> None, numpy scalars -> Python."""
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        return None if not np.isfinite(o) else float(o)
    if o is pd.NaT:
        return None
    return o


def _median_or_none(xs: list) -> float | None:
    return float(np.median(xs)) if xs else None


class LiveEngine:
    def __init__(self, sources: list, window_min: int = 90, max_events: int = 4000):
        self.sources = {getattr(s, "name", f"src{i}"): s for i, s in enumerate(sources)}
        self.window = timedelta(minutes=window_min)
        self.max_events = max_events
        self.resolver = CohortResolver.from_config()
        self.rows: deque[dict] = deque()
        self.lock = threading.Lock()
        self.cal_x, self.cal_y = load_calibrator()
        self.ids: dict[str, str] = {}          # incident anchor record -> stable LIVE id
        self.first_seen: dict[str, str] = {}   # LIVE id -> wall-clock detection time
        self.timeline: deque[dict] = deque(maxlen=120)
        self.totals = Counter()
        self.snapshot: dict = {"status": "warming_up", "events_in_window": 0}
        self.started = datetime.now(timezone.utc)
        self.last_tick_ms = 0.0
        self.errors: deque[str] = deque(maxlen=10)
        self.backfilled: set[str] = set()   # record_ids pre-filled at startup (excluded from latency)

    # ------------------------------------------------------------------ ingestion
    def ingest(self, records: list[tuple[str, dict]], via: str) -> int:
        now = datetime.now(timezone.utc)
        n = 0
        with self.lock:
            for src, rec in records:
                try:
                    row = normalize_record(rec, source=src)
                except Exception as exc:  # malformed / unsupported record: skip, keep the stream alive
                    self.errors.append(f"{via}: {type(exc).__name__}: {exc}")
                    continue
                row["_arrived"] = now
                row["_via"] = via
                row["_scenario"] = (rec.get("_live") or {}).get("scenario")
                self.rows.append(row)
                n += 1
            self.totals[via] += n
        return n

    def _trim(self, now: datetime) -> None:
        cutoff = now - self.window
        while self.rows and (self.rows[0]["event_time"] < cutoff or len(self.rows) > self.max_events):
            self.rows.popleft()

    # ------------------------------------------------------------------ one micro-batch
    def tick(self) -> dict:
        t0 = time.perf_counter()
        now = datetime.now(timezone.utc)
        new = 0
        for name, src in self.sources.items():
            try:
                new += self.ingest(src.poll(now), via=name)
            except Exception as exc:
                self.errors.append(f"{name}: {type(exc).__name__}: {exc}")
        with self.lock:
            self._trim(now)
            rows = [dict(r) for r in self.rows]
        snap = self._process(rows, now, new)
        self.last_tick_ms = round(1000 * (time.perf_counter() - t0), 1)
        snap["tick_ms"] = self.last_tick_ms
        self.snapshot = _clean(snap)
        return snap

    def _process(self, rows: list[dict], now: datetime, new: int) -> dict:
        base = {
            "status": "running", "now": now.isoformat(), "new_events": new,
            "events_in_window": len(rows), "window_min": int(self.window.total_seconds() // 60),
            "sources": {k: int(v) for k, v in self.totals.items()},
            "errors": list(self.errors),
        }
        if len(rows) < MIN_EVENTS:
            base["status"] = "warming_up"
            base.update(self._empty(rows, now))
            return base

        meta = pd.DataFrame([{k: r.get(k) for k in ("record_id", "_arrived", "_via", "_scenario")} for r in rows])
        for r in rows:
            r["cohort"] = self.resolver.resolve(r)
        df = pd.DataFrame(rows, columns=list(UNIFIED_FIELDS) + ["cohort"])
        df = df.drop_duplicates("record_id").sort_values(["event_time", "source", "record_id"], kind="stable")
        df = add_features(df.reset_index(drop=True))

        from modules.correlation.pipeline import correlate
        from modules.detection.pipeline import run_detection
        from modules.risk_fusion.fuse.aggregate import aggregate_incidents
        from modules.risk_fusion.fuse.score import add_raw_risk

        det = run_detection(df, out_path=None)
        incidents, event_map = correlate(det)
        scored = add_raw_risk(det)
        scored["p_event"] = np.interp(scored["raw_risk"], self.cal_x, self.cal_y)
        inc = aggregate_incidents(incidents, scored) if len(incidents) else incidents
        done = pd.Timestamp.now(tz="UTC")   # incident raised once the pipeline pass completes

        det = det.merge(meta, on="record_id", how="left").merge(event_map, on="record_id", how="left")
        det = det.merge(scored[["record_id", "p_event"]], on="record_id", how="left")
        by_id = det.set_index("record_id")

        out_inc = []
        for r in inc.sort_values("risk_score", ascending=False).itertuples() if len(inc) else []:
            members = list(r.member_record_ids)
            anchor = min(members, key=lambda m: (by_id.loc[m, "event_time"], m))
            lid = self.ids.setdefault(anchor, f"LIVE-{len(self.ids) + 1:04d}")
            self.first_seen.setdefault(lid, done.isoformat())
            m = by_id.loc[members]
            first_event = m["event_time"].min()
            detected = pd.Timestamp(self.first_seen[lid])
            live_m = m[~m.index.isin(self.backfilled)]
            arrived = pd.to_datetime(live_m["_arrived"], utc=True).min() if len(live_m) else pd.NaT
            # pipeline latency: first member record received -> incident raised (engine cost);
            # end-to-end latency: first member event happened -> incident raised (+ source delivery lag)
            # None when every member was pre-filled by backfill (not a real arrival -> detection path)
            # (also None when the incident already existed before any live member arrived)
            latency_s = (detected - arrived).total_seconds() if pd.notna(arrived) else None
            if latency_s is not None and latency_s < 0:
                latency_s = None
            e2e_s = max(0.0, (detected - first_event).total_seconds())
            actions = Counter(m["action"]).most_common(3)
            scen = Counter(s for s in m["_scenario"].dropna())
            out_inc.append({
                "incident_id": lid, "risk_score": round(float(r.risk_score), 3), "risk_band": r.risk_band,
                "event_count": int(r.event_count), "n_flagged": int(r.n_flagged),
                "sources": {"cloudtrail": int(r.source_cloudtrail_count), "k8s": int(r.source_k8s_count),
                            "idp": int(r.source_idp_count)},
                "edge_types": list(r.edge_types), "principals": list(r.principal_ids)[:3],
                "namespaces": list(r.namespaces)[:3], "top_actions": [a for a, _ in actions],
                "tripwire_hits": int(r.tripwire_hits),
                "first_event": first_event.isoformat(), "last_event": m["event_time"].max().isoformat(),
                "detected_at": self.first_seen[lid], "detection_latency_s": None if latency_s is None else round(latency_s, 1),
                "end_to_end_latency_s": round(e2e_s, 1),
                "injected_scenario": scen.most_common(1)[0][0] if scen else None,
            })

        flagged = int((det["tripwire_hit"] | det["is_candidate"]).sum())
        seeds = int(det["predicted_risky"].sum())
        bands = Counter(i["risk_band"] for i in out_inc)
        self.timeline.append({
            "t": now.strftime("%H:%M:%S"), "events": len(det), "new": new, "flagged": flagged,
            "incidents": len(out_inc), "high": bands.get("HIGH", 0) + bands.get("CRITICAL", 0),
        })
        recent = det.sort_values("event_time", ascending=False).head(40)
        base.update({
            "funnel": [
                {"stage": "Events in window", "value": int(len(det))},
                {"stage": "Flagged", "value": flagged},
                {"stage": "After suppression", "value": seeds},
                {"stage": "Incidents", "value": len(out_inc)},
                {"stage": "CRITICAL/HIGH", "value": bands.get("HIGH", 0) + bands.get("CRITICAL", 0)},
            ],
            "by_source": {k: int(v) for k, v in det["source"].value_counts().items()},
            "by_cohort": {k: int(v) for k, v in det["cohort"].value_counts().items()},
            "bands": dict(bands),
            "suppressed": int(det["is_suppressed"].sum()),
            "off_hours_share": round(float(det["off_hours_flag"].fillna(0).astype(int).mean()), 3),
            "incidents": out_inc[:30],
            "recent_events": [{
                "record_id": e.record_id, "event_time": e.event_time.isoformat(), "source": e.source,
                "action": e.action, "principal_id": e.principal_id, "cohort": e.cohort,
                "namespace": e.namespace, "tripwire": bool(e.tripwire_hit),
                "flagged": bool(e.predicted_risky), "p_event": round(float(e.p_event), 3),
                "incident": self._live_id(e.incident_id, inc, by_id) if isinstance(e.incident_id, str) else None,
            } for e in recent.itertuples()],
            "timeline": list(self.timeline),
            "median_latency_s": _median_or_none([i["detection_latency_s"] for i in out_inc
                                                 if i["risk_band"] in ("HIGH", "CRITICAL")
                                                 and i["detection_latency_s"] is not None]),
        })
        return base

    def _live_id(self, batch_id, inc, by_id):
        row = inc.loc[inc["incident_id"] == batch_id]
        if not len(row):
            return None
        members = list(row.iloc[0]["member_record_ids"])
        anchor = min(members, key=lambda m: (by_id.loc[m, "event_time"], m))
        return self.ids.get(anchor)

    def _empty(self, rows, now) -> dict:
        return {"funnel": [], "by_source": dict(Counter(r["source"] for r in rows)), "by_cohort": {},
                "bands": {}, "incidents": [], "recent_events": [], "timeline": list(self.timeline),
                "median_latency_s": 0.0}

    def backfill(self, minutes: int) -> int:
        """Pre-fill the window from the simulated source (as if it had been running `minutes`)."""
        sim = self.sources.get("simulated")
        if sim is None or minutes <= 0:
            return 0
        start = datetime.now(timezone.utc) - timedelta(minutes=minutes)
        sim._last = start
        n = 0
        for i in range(1, minutes + 1):
            before = len(self.rows)
            n += self.ingest(sim.poll(start + timedelta(minutes=i)), via="simulated")
            self.backfilled.update(r["record_id"] for r in list(self.rows)[before:])
        return n

    # ------------------------------------------------------------------ control
    def inject(self, scenario: str) -> dict:
        sim = self.sources.get("simulated")
        if sim is None:
            raise RuntimeError("simulated source is not enabled (LIVE_SOURCES)")
        return sim.inject(scenario)
