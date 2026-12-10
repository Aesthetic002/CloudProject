"""The numbers quoted in docs/paper/main.tex must match what the project computes.

If a pipeline change moves any headline metric, this test fails, prompting an update of the paper
(and of the dashboard's Research Evidence page, which reads the same payload).
"""
from __future__ import annotations

import pathlib

import pytest

from modules.paper_evidence.metrics import compute_all

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAPER = ROOT / "docs" / "paper" / "main.tex"


@pytest.fixture(scope="module")
def m():
    return compute_all(time_stages=False)


def test_dataset_matches_paper(m):
    d = m["dataset"]
    assert d["total_events"] == 9857
    assert d["by_source"] == {"cloudtrail": 4000, "k8s_audit": 4357, "idp_session": 1500}
    assert d["risky"] == 1710 and d["benign"] == 8147
    assert d["unknown_cohort_events"] == 629 and d["unknown_cohort_risky_pct"] == 100.0


def test_confusability_matches_paper(m):
    c = m["confusability"]
    assert (c["n_legit"], c["n_crypto"]) == (2691, 692)
    assert (c["burst_rate_mean_legit"], c["burst_rate_mean_crypto"]) == (13.9, 10.8)
    assert c["context_legit"]["tag_completeness"] == 0.54
    assert c["context_crypto"]["off_hours_rate"] == 0.83


def test_ablation_matches_paper(m):
    rows = {r["configuration"]: r for r in m["ablation"]}
    assert rows["Tripwires only"]["recall"] == pytest.approx(72.51, abs=0.01)
    assert rows["+ Stage-1 anomaly ensemble"]["recall"] == pytest.approx(84.21, abs=0.01)
    assert rows["+ Graph correlation"]["recall"] == 100.0
    assert rows["+ Risk fusion (band >= HIGH)"]["precision"] == pytest.approx(68.44, abs=0.01)


def test_funnel_and_correlation_match_paper(m):
    assert [s["value"] for s in m["funnel"]] == [9857, 4638, 4288, 529, 263]
    c = m["correlation"]
    assert c["alert_reduction_pct"] == pytest.approx(88.59, abs=0.01)
    assert (c["homogeneity"], c["completeness"], c["v_measure"]) == (0.88, 0.99, 0.93)


def test_queue_calibration_latency_triage_match_paper(m):
    assert m["risk"]["at_k"]["50"]["precision"] == 96.0
    assert m["risk"]["at_k"]["10"]["precision"] == 90.0
    assert m["calibration"]["max_abs_dev"] == pytest.approx(0.016, abs=0.0005)
    assert m["latency"]["demo_incident"] == "INC-0230"
    assert m["latency"]["demo_lead_hours"] == 17.9
    assert m["triage"]["n_triaged"] == 263
    assert m["triage"]["schema_valid_pct"] == 100.0


@pytest.mark.skipif(not PAPER.exists(), reason="paper source not present")
def test_paper_quotes_computed_numbers(m):
    tex = PAPER.read_text(encoding="utf-8")
    for token in ["9{,}857", "4{,}638", "529", "96\\%", "0.93", "0.016", "17.9"]:
        assert token in tex, f"paper no longer quotes {token}"
