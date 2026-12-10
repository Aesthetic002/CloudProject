"""Render the paper's figures from the metrics dict (publication quality, IEEE column sizes).

Every figure is drawn from `metrics.compute_all()` output only, so the same numbers back the
paper (docs/paper/figures/*.pdf), the README (*.png) and the dashboard (public/data/paper.json).

Sizes follow the IEEE two-column template: single column = 3.5 in, double column = 7.16 in.
Fonts are set so that, placed at 100% width, axis text is >= 8 pt and readable in print.
"""
from __future__ import annotations

import pathlib

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import networkx as nx  # noqa: E402
import numpy as np  # noqa: E402

COL = 3.5
DCOL = 7.16

# palette (colour-blind safe, prints well in greyscale thanks to distinct lightness)
BLUE = "#1f5fbf"
TEAL = "#138a72"
RED = "#c62828"
AMBER = "#d98c00"
GREY = "#5f6b7a"
LIGHT = "#d9dee5"
INK = "#1b1f24"
SRC_COL = {"cloudtrail": BLUE, "k8s_audit": AMBER, "idp_session": TEAL}
SRC_NAME = {"cloudtrail": "AWS CloudTrail", "k8s_audit": "Kubernetes audit", "idp_session": "Okta IdP"}
EDGE_STYLE = {
    "same_session": (TEAL, "-"),
    "shared_event": (BLUE, "--"),
    "same_principal": (GREY, ":"),
    "same_resource": (AMBER, "-."),
    "external_session": (RED, "-"),
}


def _style() -> None:
    plt.rcParams.update({
        "font.family": "DejaVu Sans",
        "font.size": 8.5,
        "axes.titlesize": 9,
        "axes.labelsize": 8.5,
        "xtick.labelsize": 8,
        "ytick.labelsize": 8,
        "legend.fontsize": 7.5,
        "axes.edgecolor": GREY,
        "axes.linewidth": 0.7,
        "axes.labelcolor": INK,
        "text.color": INK,
        "xtick.color": INK,
        "ytick.color": INK,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "grid.color": LIGHT,
        "grid.linewidth": 0.6,
        "legend.frameon": False,
        "savefig.bbox": "tight",
        "savefig.pad_inches": 0.02,
        "pdf.fonttype": 42,
    })


def _save(fig, out: pathlib.Path, name: str) -> list[pathlib.Path]:
    out.mkdir(parents=True, exist_ok=True)
    paths = [out / f"{name}.pdf", out / f"{name}.png"]
    fig.savefig(paths[0])
    fig.savefig(paths[1], dpi=300)
    plt.close(fig)
    return paths


# --------------------------------------------------------------------------- figures
def fig_confusability(m, out):
    c = m["confusability"]
    fig, (a, b) = plt.subplots(1, 2, figsize=(DCOL, 2.45), gridspec_kw={"width_ratios": [1.2, 1]})
    edges = np.array(c["hist_edges"])
    centers = (edges[:-1] + edges[1:]) / 2
    w = edges[1] - edges[0]
    a.bar(centers, c["hist_legit"], width=w, color=TEAL, alpha=0.55, label=f"Legitimate autoscaling (n = {c['n_legit']:,})")
    a.bar(centers, c["hist_crypto"], width=w, color=RED, alpha=0.55, label=f"Crypto-mining hijack (n = {c['n_crypto']:,})")
    a.axvline(c["burst_rate_mean_legit"], color=TEAL, lw=1.4, ls="--")
    a.axvline(c["burst_rate_mean_crypto"], color=RED, lw=1.4, ls="--")
    top = max(max(c["hist_legit"]), max(c["hist_crypto"]))
    a.set_ylim(0, top * 1.45)
    a.text(c["burst_rate_mean_legit"] + 0.6, top * 1.05, f"mean {c['burst_rate_mean_legit']}", color=TEAL, fontsize=7.5)
    a.text(c["burst_rate_mean_crypto"] - 0.6, top * 1.05, f"mean {c['burst_rate_mean_crypto']}", color=RED, fontsize=7.5, ha="right")
    a.set_xlabel("Burst rate (resources created per 5-min window)")
    a.set_ylabel("Density")
    a.set_title("(a) Event volume: distributions overlap", loc="left")
    a.legend(loc="upper right")
    feats = [("tag_completeness", "Tag\ncompleteness"), ("off_hours_rate", "Off-hours\nactivity"),
             ("untagged_spot_rate", "Spot\ninstances"), ("no_controller_owner_rate", "No controller\nowner")]
    x = np.arange(len(feats))
    lv = [c["context_legit"][k] for k, _ in feats]
    cv = [c["context_crypto"][k] for k, _ in feats]
    b.bar(x - 0.19, lv, 0.38, color=TEAL, label="Legitimate")
    b.bar(x + 0.19, cv, 0.38, color=RED, label="Hijack")
    for i, (u, v) in enumerate(zip(lv, cv)):
        b.text(i - 0.19, u + 0.02, f"{u:.2f}", ha="center", fontsize=7)
        b.text(i + 0.19, v + 0.02, f"{v:.2f}", ha="center", fontsize=7)
    b.set_xticks(x, [l for _, l in feats])
    b.set_ylim(0, 1.15)
    b.set_ylabel("Fraction of events")
    b.set_title("(b) Context metadata: clear separation", loc="left")
    b.tick_params(axis="x", labelsize=7.4)
    b.legend(loc="upper left", ncol=2)
    b.grid(axis="x", visible=False)
    fig.tight_layout(w_pad=1.5)
    return _save(fig, out, "fig_confusability")


def fig_incident_graph(m, out):
    from matplotlib.lines import Line2D
    gd = m["incident_graph"]
    nodes = sorted(gd["nodes"], key=lambda n: (n["time"], n["id"]))
    pos, lab = {}, {}
    gets = [n for n in nodes if n["action"] == "GetObject"]
    for n in nodes:
        if "IDP" in n["action"]:
            pos[n["id"]] = (0.0, 0.0); lab[n["id"]] = ("Okta login", "top")
        elif n["action"] == "AssumeRoleWithWebIdentity":
            pos[n["id"]] = (1.25, 0.0); lab[n["id"]] = ("STS AssumeRole-\nWithWebIdentity", "top")
    for i, n in enumerate(gets):
        pos[n["id"]] = (2.5, (1 - i) * 0.9); lab[n["id"]] = ("S3 GetObject", "right")
    fig, ax = plt.subplots(figsize=(COL, 2.5))
    seen = {}
    for e in gd["edges"]:
        u, v, t = e["source"], e["target"], e["type"]
        col, ls = EDGE_STYLE.get(t, (GREY, "-"))
        key = tuple(sorted((u, v)))
        rad = 0.35 * seen.get(key, 0)
        seen[key] = seen.get(key, 0) + 1
        if t == "same_principal" and abs(pos[u][0] - pos[v][0]) < 1e-6:
            rad = 0.45  # bow sideways so the dotted principal link stays visible
        ax.annotate("", xy=pos[v], xytext=pos[u],
                    arrowprops=dict(arrowstyle="-", color=col, lw=1.7, ls=ls,
                                    connectionstyle=f"arc3,rad={rad}", shrinkA=9, shrinkB=9))
    for n in nodes:
        x, y = pos[n["id"]]
        ax.scatter([x], [y], s=260, color=SRC_COL[n["source"]], zorder=3, edgecolor="white", linewidth=1.2)
        text, where = lab[n["id"]]
        if where == "top":
            ax.text(x, y + 0.2, f"{text}\n{n['time']}", ha="center", va="bottom", fontsize=7.4)
        else:
            ax.text(x + 0.17, y, f"{text}\n{n['time']}", ha="left", va="center", fontsize=7.4)
    used = sorted({e["type"] for e in gd["edges"]})
    h = [Line2D([0], [0], marker="o", color="w", markerfacecolor=SRC_COL[s], markersize=8, label=SRC_NAME[s])
         for s in ("idp_session", "cloudtrail")]
    h += [Line2D([0], [0], color=EDGE_STYLE[t][0], ls=EDGE_STYLE[t][1], lw=1.7, label=t) for t in used]
    ax.legend(handles=h, loc="upper center", bbox_to_anchor=(0.5, 0.02), ncol=3, fontsize=7.2,
              handlelength=2.2, columnspacing=1.0)
    ax.set_xlim(-0.45, 3.45)
    ax.set_ylim(-1.15, 1.25)
    ax.axis("off")
    return _save(fig, out, "fig_incident_graph")


def fig_precision_at_k(m, out):
    r = m["risk"]
    curve = [p for p in r["curve"] if p["k"] <= 150]
    k = [p["k"] for p in curve]
    fig, ax = plt.subplots(figsize=(COL, 2.3))
    ax.plot(k, [100 * p["precision"] for p in curve], color=BLUE, lw=1.6, label="Precision@K")
    ax.plot(k, [100 * p["recall"] for p in curve], color=TEAL, lw=1.6, label="Recall@K")
    ax.axhline(75, color=RED, lw=0.9, ls="--")
    ax.text(150, 76.5, "75% target", color=RED, ha="right", fontsize=7.2)
    for kk in ("10", "20", "50", "100"):
        p = r["at_k"][kk]["precision"]
        ax.scatter([int(kk)], [p], color=BLUE, s=16, zorder=3)
        off = (0, -11) if kk == "10" else (0, 5)
        ax.annotate(f"{p:.0f}%", (int(kk), p), textcoords="offset points", xytext=off, ha="center", fontsize=7.2, color=BLUE)
    ax.set_xlabel("K (top-ranked incidents in the analyst queue)")
    ax.set_ylabel("Score (%)")
    ax.set_ylim(0, 105)
    ax.set_xlim(0, 152)
    ax.legend(loc="center left", bbox_to_anchor=(0.02, 0.5))
    return _save(fig, out, "fig_precision_at_k")


def fig_ablation(m, out):
    rows = [r for r in m["ablation"] if r["level"] != "queue"]
    names = ["Tripwires\nonly", "+ Anomaly\nensemble", "+ Cohort\nsuppression", "+ Graph\ncorrelation", "+ Risk\nfusion"]
    x = np.arange(len(rows))
    fig, ax = plt.subplots(figsize=(DCOL, 2.25))
    w = 0.26
    series = [("precision", "Precision", BLUE), ("recall", "Recall", TEAL), ("alert_reduction", "Alert reduction", GREY)]
    for i, (key, lab, col) in enumerate(series):
        vals = [r[key] for r in rows]
        bars = ax.bar(x + (i - 1) * w, vals, w, color=col, label=lab)
        for bx, v in zip(bars, vals):
            ax.text(bx.get_x() + w / 2, v + 1.5, f"{v:.1f}", ha="center", fontsize=7.2)
    ax.axvspan(3.5, 4.5, color="#fff4dc", zorder=0)
    ax.text(4.0, 110, "incident level", ha="center", fontsize=7.5, color=AMBER)
    ax.text(1.5, 110, "event level", ha="center", fontsize=7.5, color=GREY)
    ax.set_xticks(x, names, fontsize=8)
    ax.set_ylim(0, 117)
    ax.set_ylabel("Percent (%)")
    ax.legend(loc="upper center", ncol=3, fontsize=8, bbox_to_anchor=(0.5, -0.2))
    ax.grid(axis="x", visible=False)
    return _save(fig, out, "fig_ablation")


def fig_calibration(m, out):
    c = m["calibration"]
    fig, ax = plt.subplots(figsize=(COL, 2.55))
    ax.plot([0, 0.7], [0, 0.7], color=GREY, ls="--", lw=0.9, label="Perfect calibration (y = x)")
    p = [b["predicted"] for b in c["bins"]]
    o = [b["observed"] for b in c["bins"]]
    n = np.array([b["n"] for b in c["bins"]])
    ax.plot(p, o, color=BLUE, lw=1.0, alpha=0.6)
    ax.scatter(p, o, s=20 + 120 * n / n.max(), color=BLUE, edgecolor="white", zorder=3,
               label="Decile bin (area $\\propto$ events)")
    ax.set_xlabel("Mean predicted probability $p(e)$")
    ax.set_ylabel("Observed fraction risky")
    ax.set_xlim(-0.02, 0.7)
    ax.set_ylim(-0.02, 0.7)
    ax.text(0.68, 0.05, f"max |pred - obs| = {c['max_abs_dev']:.3f}\nECE = {c['ece']:.4f}\nBrier = {c['brier_calibrated']:.3f}"
            f" (raw {c['brier_raw']:.3f})", ha="right", fontsize=7.2)
    ax.legend(loc="upper left")
    return _save(fig, out, "fig_calibration")


def fig_funnel(m, out):
    f = m["funnel"]
    labels = [s["stage"].replace(" (", "\n(") for s in f]
    vals = [s["value"] for s in f]
    fig, ax = plt.subplots(figsize=(COL, 2.2))
    y = np.arange(len(f))[::-1]
    cols = [GREY, BLUE, BLUE, TEAL, RED]
    ax.barh(y, vals, color=cols, height=0.62)
    for yy, v in zip(y, vals):
        ax.text(v + 120, yy, f"{v:,}", va="center", fontsize=7.6)
    ax.set_yticks(y, labels, fontsize=7.4)
    ax.set_xlabel("Count")
    ax.set_xlim(0, max(vals) * 1.18)
    ax.grid(axis="y", visible=False)
    return _save(fig, out, "fig_funnel")


def fig_lead_time(m, out):
    l = m["latency"]
    e = np.array(l["lead_hist_edges"])
    fig, ax = plt.subplots(figsize=(COL, 2.2))
    ax.bar((e[:-1] + e[1:]) / 2, l["lead_hist"], width=1.8, color=BLUE)
    ax.axvline(l["lead_hours_median"], color=RED, ls="--", lw=1.1)
    ax.text(l["lead_hours_median"] - 0.4, max(l["lead_hist"]) * 1.02, f"median {l['lead_hours_median']} h",
            color=RED, fontsize=7.2, ha="right")
    ax.set_xlabel("Lead time over next daily scan (hours)")
    ax.set_ylabel("CRITICAL/HIGH incidents")
    ax.set_xticks(e)
    ax.set_ylim(0, max(l["lead_hist"]) * 1.15)
    ax.grid(axis="x", visible=False)
    return _save(fig, out, "fig_lead_time")


ALL = {
    "confusability": fig_confusability,
    "incident_graph": fig_incident_graph,
    "precision_at_k": fig_precision_at_k,
    "ablation": fig_ablation,
    "calibration": fig_calibration,
    "funnel": fig_funnel,
    "lead_time": fig_lead_time,
}


def render_all(m: dict, out: pathlib.Path) -> list[pathlib.Path]:
    _style()
    paths = []
    for fn in ALL.values():
        paths += fn(m, out)
    return paths
