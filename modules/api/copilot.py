"""Interactive AI Security Copilot with deterministic local tool execution
and optional OpenAI function-calling when OPENAI_API_KEY is configured.
"""
from __future__ import annotations

import json
import os
import re
from collections import Counter
from typing import Any, Optional

_MITRE_RE = re.compile(r"\bT\d{4}(?:\.\d{3})?\b", re.IGNORECASE)
_INC_RE = re.compile(r"\bINC-\d+\b", re.IGNORECASE)
_KNOWN_COHORTS = ("unknown", "ci_runner", "hpa_autoscaler", "human_dev", "scheduled_lambda")
_BANDS = ("CRITICAL", "HIGH", "LOW")


def tool_get_incident(incidents: list[dict], incident_id: str) -> Optional[dict]:
    target = incident_id.upper()
    for inc in incidents:
        if inc.get("incident_id", "").upper() == target:
            return inc
    return None


def tool_search_incidents(
    incidents: list[dict],
    *,
    band: Optional[str] = None,
    cohort: Optional[str] = None,
    mitre: Optional[str] = None,
    query: Optional[str] = None,
    limit: int = 5,
) -> list[dict]:
    results = []
    ql = (query or "").lower().strip()
    for inc in incidents:
        if band and inc.get("risk_band") != band:
            continue
        if cohort:
            ev_cohorts = {e.get("cohort") for e in (inc.get("top_events") or [])}
            if cohort not in ev_cohorts:
                continue
        if mitre:
            codes = [m.upper() for m in (inc.get("mitre") or [])]
            if not any(mitre.upper() in c for c in codes):
                continue
        if ql:
            hay = " ".join([
                inc.get("incident_id", ""),
                inc.get("likely_intent") or "",
                inc.get("disambiguation") or "",
                " ".join(inc.get("principal_ids") or []),
                " ".join(inc.get("namespaces") or []),
                " ".join(inc.get("resource_ids") or []),
            ]).lower()
            if ql not in hay:
                continue
        results.append(inc)
    return results[:limit]


def tool_compare_cohort_baseline(incidents: list[dict], events: list[dict], cohort: str) -> dict[str, Any]:
    coh_events = [e for e in events if e.get("cohort") == cohort]
    in_inc = [e for e in coh_events if e.get("incident_id")]
    crit_high = [e for e in coh_events if e.get("risk_band") in ("CRITICAL", "HIGH")]
    tags = [e.get("tag_completeness") for e in coh_events if e.get("tag_completeness") is not None]
    off_hrs = [e for e in coh_events if e.get("off_hours_flag")]
    avg_p = (
        sum(e.get("p_event", 0) or 0 for e in coh_events) / len(coh_events)
        if coh_events else 0.0
    )
    matching_incs = tool_search_incidents(incidents, cohort=cohort, limit=5)
    return {
        "cohort": cohort,
        "total_events": len(coh_events),
        "events_in_incidents": len(in_inc),
        "critical_or_high_events": len(crit_high),
        "avg_tag_completeness": round(sum(tags) / len(tags), 3) if tags else None,
        "off_hours_events": len(off_hrs),
        "mean_p_event": round(avg_p, 3),
        "top_incidents": [i["incident_id"] for i in matching_incs],
    }


def tool_get_blast_radius(incidents: list[dict], incident_id: str) -> dict[str, Any]:
    inc = tool_get_incident(incidents, incident_id)
    if not inc:
        return {"error": f"Incident {incident_id} not found."}
    sources = []
    if inc.get("source_cloudtrail_count"):
        sources.append(f"CloudTrail ({inc['source_cloudtrail_count']})")
    if inc.get("source_k8s_count"):
        sources.append(f"Kubernetes ({inc['source_k8s_count']})")
    if inc.get("source_idp_count"):
        sources.append(f"IdP ({inc['source_idp_count']})")
    return {
        "incident_id": inc["incident_id"],
        "risk_band": inc["risk_band"],
        "risk_score": inc["risk_score"],
        "cross_source_chain": sources,
        "principals": [p for p in (inc.get("principal_ids") or []) if p],
        "namespaces": [n for n in (inc.get("namespaces") or []) if n],
        "resources": [r for r in (inc.get("resource_ids") or []) if r],
        "edge_types": inc.get("edge_types") or [],
        "any_privileged": bool(inc.get("any_privileged")),
        "max_exposure_window_s": inc.get("max_exposure_window_s") or 0,
    }


def _format_incident_answer(inc: dict, blast: dict[str, Any], why_flagged: bool = False) -> str:
    if not inc.get("likely_intent"):
        return (
            f"**{inc['incident_id']}** is a **LOW-band** incident (fused risk score `{inc['risk_score']:.3f}`). "
            f"It correlates {inc['event_count']} events across {', '.join(blast['cross_source_chain']) or '1 source'} "
            f"with {inc['tripwire_hits']} tripwire hits and was suppressed below the triage threshold."
        )

    ev = "\n".join(f"- {e}" for e in (inc.get("key_evidence") or []))
    gr = "\n".join(f"- {g}" for g in (inc.get("recommended_guardrails") or []))
    top_ev = inc.get("top_events") or []
    cohorts = sorted({e.get("cohort", "unknown") for e in top_ev})
    owners = sorted({str(e.get("controller_owner")) for e in top_ev})
    tags = [e.get("tag_completeness") for e in top_ev if e.get("tag_completeness") is not None]
    tag_avg = f"{round(sum(tags)/len(tags)*100)}%" if tags else "N/A"

    header = (
        f"**{inc['incident_id']}** — **{inc['risk_band']}** (risk `{inc['risk_score']:.3f}`, "
        f"confidence `{round((inc.get('confidence') or 0) * 100)}%`).\n\n"
        f"**Likely intent:** {inc['likely_intent']}\n\n"
    )
    context_block = ""
    if why_flagged or inc.get("disambiguation"):
        context_block = (
            f"**Why not benign / cohort disambiguation:** {inc.get('disambiguation') or 'Context anomalies exceeded cohort baseline.'}\n"
            f"- **Cohorts observed:** `{', '.join(cohorts)}`\n"
            f"- **Controller owners:** `{', '.join(owners)}` · **Avg tag completeness:** `{tag_avg}`\n"
            f"- **Cross-source chain:** {', '.join(blast['cross_source_chain']) or 'Single source'} · **Edges:** {', '.join(blast['edge_types']) or 'temporal'}\n\n"
        )
    return (
        header
        + context_block
        + f"**MITRE ATT&CK:** {', '.join(inc.get('mitre') or [])}\n\n"
        + f"**Key evidence:**\n{ev}\n\n"
        + f"**Recommended guardrails:**\n{gr}"
    )


def answer_copilot_query(
    question: str,
    incidents: list[dict],
    events: list[dict],
    *,
    feedback: Optional[dict[str, Any]] = None,
    remediations: Optional[list[dict[str, Any]]] = None,
    use_live_llm: bool = False,
) -> dict[str, Any]:
    """Answer an analyst's question using investigative tools over the dataset."""
    q = (question or "").strip()
    ql = q.lower()
    tools_used: list[str] = []

    if not q:
        return {
            "reply": "Ask me about any incident (`INC-0002`), cohort (`unknown`, `hpa_autoscaler`), MITRE technique (`T1496`), blast radius, or remediation status.",
            "tools_used": [],
            "citation": None,
        }

    # Optional OpenAI tool-augmented path when explicitly requested and key is present
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    if use_live_llm and api_key:
        try:
            from openai import OpenAI  # type: ignore

            inc_match = _INC_RE.search(q)
            ctx_inc = tool_get_incident(incidents, inc_match.group(0)) if inc_match else (incidents[0] if incidents else None)
            client = OpenAI(api_key=api_key)
            resp = client.chat.completions.create(
                model="gpt-4o-mini",
                temperature=0.2,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "You are Sentinel AI Risk Analyst for ephemeral cloud and Kubernetes security. "
                            "Answer concisely using only the provided grounded incident/cohort telemetry."
                        ),
                    },
                    {
                        "role": "user",
                        "content": f"Question: {q}\n\nGrounded context:\n{json.dumps(ctx_inc, default=str)[:3500]}",
                    },
                ],
            )
            txt = resp.choices[0].message.content or ""
            return {
                "reply": txt,
                "tools_used": ["openai_gpt4o_mini", "get_incident_details"],
                "citation": ctx_inc,
                "mode": "live-openai",
            }
        except Exception:
            pass  # Fall through cleanly to deterministic local investigative tools

    # 1. Specific incident lookup (e.g., INC-0002)
    inc_match = _INC_RE.search(q)
    if inc_match:
        inc_id = inc_match.group(0).upper()
        tools_used.extend(["get_incident_details", "get_blast_radius"])
        inc = tool_get_incident(incidents, inc_id)
        if not inc:
            return {
                "reply": f"I could not find **{inc_id}** in the current dataset ({len(incidents)} correlated incidents).",
                "tools_used": tools_used,
                "citation": None,
                "mode": "local-tools",
            }
        blast = tool_get_blast_radius(incidents, inc_id)
        why_flagged = any(k in ql for k in ("why", "autoscale", "benign", "flag", "cohort", "blast"))
        return {
            "reply": _format_incident_answer(inc, blast, why_flagged=why_flagged),
            "tools_used": tools_used,
            "citation": inc,
            "mode": "local-tools",
        }

    # 2. Feedback / remediation status summary
    if any(k in ql for k in ("feedback", "false positive", "true positive", "remediat", "quarantine", "action taken")):
        tools_used.append("get_feedback_and_remediations")
        fb = feedback or {}
        rems = remediations or []
        counts = Counter(v.get("verdict") for v in fb.values() if isinstance(v, dict))
        rem_lines = "\n".join(
            f"- **{r.get('incident_id')}**: `{r.get('action')}` ({r.get('status')}) — `{r.get('command', '')[:72]}`"
            for r in rems[:5]
        ) or "- No remediation actions executed yet."
        return {
            "reply": (
                f"**Analyst Feedback & Remediation Summary**\n\n"
                f"- **True Positives confirmed:** {counts.get('true_positive', 0)}\n"
                f"- **False Positives flagged:** {counts.get('false_positive', 0)}\n"
                f"- **Benign Autoscale overrides:** {counts.get('benign_autoscale', 0)}\n"
                f"- **Total K8s/IAM Remediations:** {len(rems)}\n\n"
                f"**Recent Remediations:**\n{rem_lines}"
            ),
            "tools_used": tools_used,
            "citation": None,
            "mode": "local-tools",
        }

    # 3. MITRE technique search
    mitre_match = _MITRE_RE.search(q)
    if mitre_match:
        code = mitre_match.group(0).upper()
        tools_used.append("search_incidents_by_mitre")
        hits = tool_search_incidents(incidents, mitre=code, limit=6)
        if not hits:
            return {
                "reply": f"No triaged incidents matched MITRE technique **{code}**.",
                "tools_used": tools_used,
                "citation": None,
                "mode": "local-tools",
            }
        lines = "\n".join(
            f"- **{i['incident_id']}** ({i['risk_band']}, risk `{i['risk_score']:.2f}`): {i.get('likely_intent')}"
            for i in hits
        )
        return {
            "reply": f"Found **{len(hits)}+** top incidents mapped to **{code}**:\n\n{lines}",
            "tools_used": tools_used,
            "citation": hits[0],
            "mode": "local-tools",
        }

    # 4. Cohort baseline & comparison query
    matched_cohort = next((c for c in _KNOWN_COHORTS if c in ql or c.replace("_", " ") in ql), None)
    if matched_cohort or "cohort" in ql or "autoscale" in ql:
        target_cohort = matched_cohort or ("hpa_autoscaler" if "autoscale" in ql else "unknown")
        tools_used.extend(["compare_cohort_baseline", "search_incidents"])
        stats = tool_compare_cohort_baseline(incidents, events, target_cohort)
        top_inc = tool_get_incident(incidents, stats["top_incidents"][0]) if stats["top_incidents"] else None
        return {
            "reply": (
                f"**Cohort Baseline Analysis: `{target_cohort}`**\n\n"
                f"- **Total events:** {stats['total_events']:,} ({stats['events_in_incidents']:,} linked to incidents)\n"
                f"- **Critical/High events:** {stats['critical_or_high_events']:,}\n"
                f"- **Mean per-event risk (p_event):** `{stats['mean_p_event']}`\n"
                f"- **Avg tag completeness:** `{stats['avg_tag_completeness']}` · **Off-hours events:** {stats['off_hours_events']}\n"
                f"- **Top correlated incidents:** {', '.join(stats['top_incidents']) or 'None'}"
            ),
            "tools_used": tools_used,
            "citation": top_inc,
            "mode": "local-tools",
        }

    # 5. Cross-source / blast radius / severity band search
    band = next((b for b in _BANDS if b.lower() in ql), None)
    if any(k in ql for k in ("cross", "blast", "chain", "cloudtrail", "s3", "crypto", "nodeport", "debug", "critical", "high", "top")):
        tools_used.append("search_incidents")
        search_q = None
        for kw in ("crypto", "nodeport", "debug", "s3", "rbac", "spot"):
            if kw in ql:
                search_q = kw
                break
        hits = tool_search_incidents(incidents, band=band, query=search_q, limit=5)
        if not hits:
            hits = incidents[:5]
        lines = "\n".join(
            f"- **{i['incident_id']}** ({i['risk_band']}, risk `{i['risk_score']:.2f}`, {i['event_count']} events): {i.get('likely_intent') or 'Correlated anomaly cluster'}"
            for i in hits
        )
        return {
            "reply": f"**Top Matching Incidents** ({band or 'ALL bands'}):\n\n{lines}",
            "tools_used": tools_used,
            "citation": hits[0] if hits else None,
            "mode": "local-tools",
        }

    # 6. Default: highest-risk triaged incident + overview
    tools_used.extend(["get_incident_details", "get_blast_radius"])
    inc = next((i for i in incidents if i.get("likely_intent")), incidents[0] if incidents else None)
    if not inc:
        return {"reply": "No incidents loaded.", "tools_used": tools_used, "citation": None, "mode": "local-tools"}
    blast = tool_get_blast_radius(incidents, inc["incident_id"])
    return {
        "reply": _format_incident_answer(inc, blast, why_flagged=True),
        "tools_used": tools_used,
        "citation": inc,
        "mode": "local-tools",
    }
