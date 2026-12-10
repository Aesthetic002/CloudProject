"""Compute every quantitative claim made in the paper from the pipeline artifacts.

All inputs are the Parquet files the six pipeline stages write to data/processed/. Ground-truth
labels (data/raw/labels.jsonl) are joined here for *evaluation only*, exactly as Section VI of the
paper describes; no label ever flows back into detection, correlation or scoring.

The returned dict is JSON-serialisable and is the single source for:
  * the paper's tables and figures (modules/paper_evidence/figures.py),
  * the dashboard's "Research Evidence" page (public/data/paper.json),
  * tests/test_paper_consistency.py.
"""
from __future__ import annotations

import json
import pathlib
import time
from collections import Counter
from datetime import timedelta
from typing import Any

import numpy as np
import pandas as pd
from sklearn.metrics import homogeneity_completeness_v_measure

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
RAW = REPO_ROOT / "data" / "raw"
PROC = REPO_ROOT / "data" / "processed"

SEV_ORD = {"none": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}
CANONICAL = {
    "INC-A": "Crypto-mining hijack",
    "INC-B": "Exposed debug pod",
    "INC-C": "Federated PII exfiltration",
    "INC-D": "Buried credential theft",
}
MITRE_NAMES = {
    "T1496": "Resource Hijacking",
    "T1578": "Modify Cloud Compute Infrastructure",
    "T1578.002": "Create Cloud Instance",
    "T1610": "Deploy Container",
    "T1190": "Exploit Public-Facing Application",
    "T1078": "Valid Accounts",
    "T1078.004": "Valid Accounts: Cloud Accounts",
    "T1530": "Data from Cloud Storage",
    "T1098": "Account Manipulation",
    "T1041": "Exfiltration Over C2 Channel",
    "T1071": "Application Layer Protocol",
    "T1611": "Escape to Host",
    "T1613": "Container and Resource Discovery",
}


# --------------------------------------------------------------------------- loading
def _labels() -> pd.DataFrame:
    rows = [json.loads(l) for l in (RAW / "labels.jsonl").open(encoding="utf-8") if l.strip()]
    return pd.DataFrame(rows).set_index("record_id")


def load_artifacts() -> dict[str, pd.DataFrame]:
    need = {
        "enriched": "events_enriched.parquet",
        "det": "detections.parquet",
        "inc": "incidents_scored.parquet",
        "evinc": "event_incidents.parquet",
        "escored": "events_scored.parquet",
        "triaged": "incidents_triaged.parquet",
    }
    out = {}
    for k, f in need.items():
        p = PROC / f
        if not p.exists():
            raise FileNotFoundError(f"{p} missing - run the pipeline first (./run.sh or README)")
        out[k] = pd.read_parquet(p)
    out["labels"] = _labels()
    return out


def _pct(x: float, nd: int = 2) -> float:
    return round(100.0 * float(x), nd)


def _prf(y: np.ndarray, yhat: np.ndarray) -> tuple[float, float]:
    tp = int(((y == 1) & (yhat == 1)).sum())
    fp = int(((y == 0) & (yhat == 1)).sum())
    fn = int(((y == 1) & (yhat == 0)).sum())
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return p, r


# --------------------------------------------------------------------------- sections
def dataset_section(a) -> dict:
    lab, en = a["labels"], a["enriched"]
    src = en["source"].value_counts().to_dict()
    risky = int(lab["is_risky"].sum())
    t0, t1 = en["event_time"].min(), en["event_time"].max()
    unknown = en[en["cohort"] == "unknown"]
    unk_risky = int(lab.loc[unknown["record_id"], "is_risky"].sum()) if len(unknown) else 0
    scen = lab["scenario_type"].value_counts().to_dict()
    return {
        "seed": 1337,
        "total_events": int(len(en)),
        "by_source": {k: int(v) for k, v in src.items()},
        "risky": risky,
        "benign": int(len(lab) - risky),
        "risky_pct": _pct(risky / len(lab)),
        "span_days": round((t1 - t0).total_seconds() / 86400.0, 2),
        "t_start": t0.isoformat(),
        "t_end": t1.isoformat(),
        "scenario_counts": {k: int(v) for k, v in scen.items()},
        "cohort_counts": {k: int(v) for k, v in en["cohort"].value_counts().items()},
        "unknown_cohort_events": int(len(unknown)),
        "unknown_cohort_risky_pct": _pct(unk_risky / len(unknown)) if len(unknown) else 0.0,
        "n_principals": int(en["principal_id"].nunique()),
        "n_resources": int(en["resource_id"].replace("", np.nan).nunique()),
        "n_namespaces": int(en["namespace"].replace("", np.nan).nunique()),
        "n_campaigns": int(lab["campaign_id"].nunique()),
    }


def confusability_section(a) -> dict:
    en = a["enriched"].join(a["labels"][["scenario_type"]], on="record_id")
    crypto = en[en["scenario_type"] == "crypto_burst"]
    legit = en[en["scenario_type"] == "legit_autoscale"]
    edges = list(range(0, 42, 2))

    def hist(s):
        c, _ = np.histogram(s.fillna(0).to_numpy(), bins=edges, density=True)
        return [round(float(v), 5) for v in c]

    def ctx(g):
        return {
            "tag_completeness": round(float(g["tag_completeness"].mean()), 2),
            "off_hours_rate": round(float(g["off_hours_flag"].mean()), 2),
            "untagged_spot_rate": round(float((g["is_spot"] == True).mean()), 2),  # noqa: E712
            "no_controller_owner_rate": round(float(g["controller_owner"].isna().mean()), 2),
        }

    return {
        "n_legit": int(len(legit)),
        "n_crypto": int(len(crypto)),
        "burst_rate_mean_legit": round(float(legit["burst_rate"].mean()), 1),
        "burst_rate_mean_crypto": round(float(crypto["burst_rate"].mean()), 1),
        "hist_edges": edges,
        "hist_legit": hist(legit["burst_rate"]),
        "hist_crypto": hist(crypto["burst_rate"]),
        "context_legit": ctx(legit),
        "context_crypto": ctx(crypto),
    }


def detection_section(a) -> dict:
    det, lab = a["det"], a["labels"]
    y = lab.loc[det["record_id"], "is_risky"].astype(int).to_numpy()
    n = len(det)
    trip = det["tripwire_hit"].astype(bool).to_numpy()
    cand = det["is_candidate"].astype(bool).to_numpy()
    pred = det["predicted_risky"].astype(bool).to_numpy()
    rules = {
        "NodePort open to 0.0.0.0/0": (det["public_exposure_flag"].fillna(0) >= 1.0),
        "Bare privileged pod": det["controller_owner"].isna() & det["privileged"].fillna(False).astype(bool),
        "Burst > 10 resources / 5 min": det["burst_rate"].fillna(0) > 10,
        "Broad RBAC grant": det["broad_rbac"].fillna(False).astype(bool),
        "Unknown cohort": det["cohort"].eq("unknown"),
    }
    rule_rows = []
    for name, m in rules.items():
        m = m.to_numpy()
        rule_rows.append({"rule": name, "hits": int(m.sum()),
                          "precision": _pct(y[m].mean()) if m.sum() else 0.0})
    # ensemble score distribution, benign vs risky (for the score-separation figure)
    edges = np.linspace(0, 1, 21)
    hb, _ = np.histogram(det.loc[y == 0, "ensemble_score"], bins=edges)
    hr, _ = np.histogram(det.loc[y == 1, "ensemble_score"], bins=edges)
    thr = float(det["ensemble_score"].quantile(0.65))
    return {
        "tripwire_hits": int(trip.sum()),
        "ensemble_candidates": int(cand.sum()),
        "flagged_union": int((trip | cand).sum()),
        "after_suppression": int(pred.sum()),
        "suppressed": int(((trip | cand) & ~pred).sum()),
        "candidate_threshold": round(thr, 3),
        "tripwire_rules": rule_rows,
        "score_hist_edges": [round(float(e), 2) for e in edges],
        "score_hist_benign": [int(v) for v in hb],
        "score_hist_risky": [int(v) for v in hr],
        "n_events": n,
    }


def ablation_section(a) -> list[dict]:
    det, lab, evinc, inc = a["det"], a["labels"], a["evinc"], a["inc"]
    y = lab.loc[det["record_id"], "is_risky"].astype(int).to_numpy()
    n = len(det)
    trip = det["tripwire_hit"].astype(bool).to_numpy().astype(int)
    union = (det["tripwire_hit"] | det["is_candidate"]).astype(int).to_numpy()
    pred = det["predicted_risky"].astype(int).to_numpy()
    member = det["record_id"].isin(evinc.dropna(subset=["incident_id"])["record_id"]).astype(int).to_numpy()
    raw_flagged = int(union.sum())
    n_inc = len(inc)

    rows = []
    for name, yhat in [("Tripwires only", trip), ("+ Stage-1 anomaly ensemble", union),
                       ("+ Stage-2 cohort suppression", pred), ("+ Graph correlation", member)]:
        p, r = _prf(y, yhat)
        alerts = int(yhat.sum()) if name != "+ Graph correlation" else n_inc
        # alert reduction is measured against the raw flag set (tripwires OR ensemble candidates),
        # the same denominator the stage evaluators use (modules/detection/evaluate.py).
        red = 1 - alerts / raw_flagged
        rows.append({"configuration": name, "level": "event", "precision": _pct(p), "recall": _pct(r),
                     "alerts": alerts, "alert_reduction": _pct(red, 0)})
    rk = risk_core(a)
    op = rk["operating_point"]
    rows.append({"configuration": "+ Risk fusion (band >= HIGH)", "level": "incident",
                 "precision": op["precision"], "recall": op["recall"],
                 "alerts": op["n_incidents"], "alert_reduction": rows[-1]["alert_reduction"]})
    rows.append({"configuration": "Ranked queue (precision@50)", "level": "queue",
                 "precision": rk["at_k"]["50"]["precision"], "recall": None,
                 "alerts": n_inc, "alert_reduction": rows[-1]["alert_reduction"]})
    return rows


_RISK_CACHE: dict[int, dict] = {}


def risk_core(a) -> dict:
    key = id(a)
    if key in _RISK_CACHE:
        return _RISK_CACHE[key]
    inc, evinc, lab = a["inc"], a["evinc"], a["labels"]
    m = evinc.dropna(subset=["incident_id"]).copy()
    m["is_risky"] = lab.loc[m["record_id"], "is_risky"].to_numpy()
    m["sev"] = lab.loc[m["record_id"], "severity"].map(SEV_ORD).fillna(0).astype(int).to_numpy()
    gt = m[m["is_risky"] == 1].groupby("incident_id")["sev"].max()
    relevant = set(gt[gt >= SEV_ORD["high"]].index)
    order = inc.sort_values("risk_rank")["incident_id"].tolist()
    curve = []
    hits = 0
    for k, iid in enumerate(order, start=1):
        hits += iid in relevant
        if k <= 200:
            curve.append({"k": k, "precision": round(hits / k, 4), "recall": round(hits / len(relevant), 4)})
    at_k = {}
    for k in (10, 20, 50, 100):
        h = sum(i in relevant for i in order[:k])
        at_k[str(k)] = {"precision": _pct(h / k), "recall": _pct(h / len(relevant))}
    pred = set(inc.loc[inc["risk_band"].isin(["CRITICAL", "HIGH"]), "incident_id"])
    tp = len(pred & relevant)
    out = {
        "n_incidents": len(inc),
        "n_relevant": len(relevant),
        "at_k": at_k,
        "curve": curve,
        "operating_point": {"n_incidents": len(pred), "precision": _pct(tp / len(pred)),
                            "recall": _pct(tp / len(relevant))},
        "band_counts": {k: int(v) for k, v in inc["risk_band"].value_counts().items()},
        "relevant_ids": relevant,
    }
    # risk-score separation (relevant vs not) for the queue figure
    inc2 = inc.assign(relevant=inc["incident_id"].isin(relevant))
    edges = np.linspace(0, 1, 21)
    out["score_hist_edges"] = [round(float(e), 2) for e in edges]
    out["score_hist_relevant"] = [int(v) for v in np.histogram(inc2.loc[inc2.relevant, "risk_score"], bins=edges)[0]]
    out["score_hist_other"] = [int(v) for v in np.histogram(inc2.loc[~inc2.relevant, "risk_score"], bins=edges)[0]]
    _RISK_CACHE[key] = out
    return out


def calibration_section(a) -> dict:
    ev = a["escored"].copy()
    ev["is_risky"] = a["labels"].loc[ev["record_id"], "is_risky"].astype(int).to_numpy()
    ev["bin"] = pd.qcut(ev["p_event"], 10, duplicates="drop")
    rel = ev.groupby("bin", observed=True).agg(predicted=("p_event", "mean"),
                                               observed=("is_risky", "mean"), n=("is_risky", "size"))
    bins = [{"predicted": round(float(r.predicted), 4), "observed": round(float(r.observed), 4), "n": int(r.n)}
            for r in rel.itertuples()]
    dev = [abs(b["predicted"] - b["observed"]) for b in bins]
    ece = sum(abs(b["predicted"] - b["observed"]) * b["n"] for b in bins) / sum(b["n"] for b in bins)
    # Brier score of calibrated vs. raw (min-max) score
    det = a["det"].merge(ev[["record_id", "p_event", "is_risky"]], on="record_id")
    from modules.risk_fusion.fuse.score import add_raw_risk
    raw = add_raw_risk(a["det"])[["record_id", "raw_risk"]].merge(ev[["record_id", "is_risky"]], on="record_id")
    brier_cal = float(((det["p_event"] - det["is_risky"]) ** 2).mean())
    brier_raw = float(((raw["raw_risk"] - raw["is_risky"]) ** 2).mean())
    return {"n_bins": len(bins), "bins": bins, "max_abs_dev": round(max(dev), 3), "ece": round(ece, 4),
            "brier_calibrated": round(brier_cal, 4), "brier_raw": round(brier_raw, 4), "n_events": int(len(ev))}


def correlation_section(a) -> dict:
    evinc, lab, inc, det = a["evinc"], a["labels"], a["inc"], a["det"]
    m = evinc.dropna(subset=["incident_id"]).copy()
    m["campaign_id"] = lab.loc[m["record_id"], "campaign_id"].to_numpy()
    s = m.dropna(subset=["campaign_id"])
    h, c, v = homogeneity_completeness_v_measure(s["campaign_id"].to_numpy(), s["incident_id"].to_numpy())
    m["true_incident_id"] = lab.loc[m["record_id"], "true_incident_id"].to_numpy()
    canonical = []
    inc_by = inc.set_index("incident_id")
    tri = a["triaged"].set_index("incident_id")
    for tid, name in CANONICAL.items():
        rows = m[m["true_incident_id"] == tid]
        iids = sorted(rows["incident_id"].unique().tolist())
        mitre = sorted({t for i in iids if i in tri.index for t in list(tri.loc[i, "mitre"])})
        canonical.append({
            "id": tid, "name": name, "events": int(len(rows)), "incidents": len(iids),
            "incident_ids": iids,
            "bands": [str(inc_by.loc[i, "risk_band"]) for i in iids],
            "mitre": mitre,
        })
    union = int((det["tripwire_hit"] | det["is_candidate"]).sum())
    sizes = inc["event_count"].to_numpy()
    multi_src = int(((inc[["source_cloudtrail_count", "source_k8s_count", "source_idp_count"]] > 0).sum(axis=1) >= 2).sum())
    etypes = Counter(t for arr in inc["edge_types"] for t in list(arr))
    return {
        "raw_flags": union, "n_incidents": int(len(inc)),
        "alert_reduction_pct": _pct(1 - len(inc) / union),
        "homogeneity": round(float(h), 2), "completeness": round(float(c), 2), "v_measure": round(float(v), 2),
        "canonical": canonical,
        "incident_size": {"mean": round(float(sizes.mean()), 2), "median": float(np.median(sizes)),
                          "max": int(sizes.max()), "singletons": int((sizes == 1).sum())},
        "multi_source_incidents": multi_src,
        "edge_type_counts": dict(etypes),
        "bridge_events": int(inc["n_bridge"].sum()),
    }


def incident_graph(a, incident_id: str = "INC-0002") -> dict:
    """Nodes + typed edges of one incident, rebuilt with the production graph builder."""
    from modules.correlation.graph.build_graph import build_graph
    inc = a["inc"].set_index("incident_id")
    members = list(inc.loc[incident_id, "member_record_ids"])
    sub = a["det"][a["det"]["record_id"].isin(members)].copy()
    sub["is_seed"] = sub["predicted_risky"].astype(bool)
    g = build_graph(sub)
    by = sub.set_index("record_id")
    nodes = [{"id": r, "source": by.loc[r, "source"], "action": by.loc[r, "action"],
              "time": by.loc[r, "event_time"].strftime("%H:%M:%S"),
              "principal": str(by.loc[r, "principal_id"])} for r in members]
    edges = [{"source": u, "target": v, "type": d["etype"]} for u, v, d in g.edges(data=True)]
    row = inc.loc[incident_id]
    return {"incident_id": incident_id, "risk_band": row["risk_band"], "risk_score": round(float(row["risk_score"]), 2),
            "nodes": nodes, "edges": edges}


def latency_section(a) -> dict:
    """Detection lead time over a daily (00:00 UTC) inventory scan for CRITICAL/HIGH incidents."""
    inc = a["inc"][a["inc"]["risk_band"].isin(["CRITICAL", "HIGH"])].copy()
    form = pd.to_datetime(inc["end_time"], utc=True)
    nxt = form.dt.normalize() + pd.Timedelta(days=1)
    lag = (nxt - form).dt.total_seconds() / 3600.0
    life_min = inc["window_s"] / 60.0
    vanished = (pd.to_datetime(inc["end_time"], utc=True) < nxt).mean()
    crit = a["inc"][a["inc"]["risk_band"] == "CRITICAL"]
    demo = crit.loc[crit["event_count"].idxmax()]
    dform = pd.Timestamp(demo["end_time"]).tz_convert("UTC")
    dlag = ((dform.normalize() + timedelta(days=1)) - dform).total_seconds() / 3600.0
    hist, edges = np.histogram(lag, bins=np.arange(0, 25, 2))
    return {
        "n_incidents": int(len(inc)),
        "lead_hours_mean": round(float(lag.mean()), 1),
        "lead_hours_median": round(float(lag.median()), 1),
        "lead_hours_max": round(float(lag.max()), 1),
        "lead_hist_edges": [int(e) for e in edges], "lead_hist": [int(v) for v in hist],
        "incident_lifetime_min_median": round(float(life_min.median()), 1),
        "pct_gone_before_scan": _pct(vanished),
        "demo_incident": demo["incident_id"], "demo_events": int(demo["event_count"]),
        "demo_detected_at": dform.isoformat(), "demo_lead_hours": round(dlag, 1),
    }


def triage_section(a) -> dict:
    from modules.llm_triage.triage.schema import validate_triage
    t = a["triaged"]
    valid = 0
    for r in t.to_dict("records"):
        obj = {k: (list(v) if isinstance(v, np.ndarray) else v) for k, v in r.items()
               if k in ("likely_intent", "confidence", "mitre", "key_evidence", "disambiguation", "recommended_guardrails")}
        try:
            validate_triage(obj)
            valid += 1
        except Exception:
            pass
    mitre = Counter(str(c) for arr in t["mitre"] for c in list(arr))
    src = t["triage_source"].value_counts().to_dict()
    conf_edges = np.linspace(0, 1, 11)
    ch, _ = np.histogram(t["confidence"], bins=conf_edges)
    return {
        "n_triaged": int(len(t)), "schema_valid_pct": _pct(valid / len(t)) if len(t) else 0.0,
        "mitre_coverage_pct": _pct((t["mitre"].apply(len) > 0).mean()),
        "mean_confidence": round(float(t["confidence"].mean()), 3),
        "source_counts": {str(k): int(v) for k, v in src.items()},
        "mitre_frequency": [{"code": c, "name": MITRE_NAMES.get(c, c), "count": int(n)} for c, n in mitre.most_common(10)],
        "confidence_hist": [int(v) for v in ch],
    }


def runtime_section(repeat: bool) -> dict:
    """Optionally re-run stages 1-4 in memory and time them (paper: 'runs on a laptop CPU')."""
    if not repeat:
        prev = PROC / "paper_metrics.json"
        if prev.exists():
            try:
                return json.loads(prev.read_text())["runtime"]
            except Exception:
                pass
        return {}
    from modules.correlation.pipeline import correlate
    from modules.detection.pipeline import run_detection
    from modules.ingest_enrich.pipeline import build_enriched
    from modules.risk_fusion.pipeline import fuse
    t = {}
    s = time.perf_counter(); en = build_enriched(out_path=None); t["ingest_enrich_s"] = time.perf_counter() - s
    s = time.perf_counter(); det = run_detection(en, out_path=None); t["detection_s"] = time.perf_counter() - s
    s = time.perf_counter(); inc, _ = correlate(det); t["correlation_s"] = time.perf_counter() - s
    s = time.perf_counter(); fuse(det, inc); t["risk_fusion_s"] = time.perf_counter() - s
    t = {k: round(v, 2) for k, v in t.items()}
    t["total_s"] = round(sum(t.values()), 2)
    t["events_per_s"] = int(len(en) / t["total_s"])
    return t


def compute_all(time_stages: bool = False) -> dict[str, Any]:
    a = load_artifacts()
    rk = risk_core(a)
    corr = correlation_section(a)
    det = detection_section(a)
    out = {
        "dataset": dataset_section(a),
        "confusability": confusability_section(a),
        "detection": det,
        "ablation": ablation_section(a),
        "funnel": [
            {"stage": "Raw events", "value": int(len(a["det"]))},
            {"stage": "Flagged (tripwires + ensemble)", "value": det["flagged_union"]},
            {"stage": "After cohort suppression", "value": det["after_suppression"]},
            {"stage": "Correlated incidents", "value": corr["n_incidents"]},
            {"stage": "Triaged (CRITICAL/HIGH)", "value": int(len(a["triaged"]))},
        ],
        "risk": {k: v for k, v in rk.items() if k != "relevant_ids"},
        "calibration": calibration_section(a),
        "correlation": corr,
        "incident_graph": incident_graph(a),
        "latency": latency_section(a),
        "triage": triage_section(a),
        "runtime": runtime_section(time_stages),
    }
    return out
