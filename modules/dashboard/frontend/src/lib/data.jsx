import { createContext, useCallback, useContext, useEffect, useState } from "react";

/**
 * Loads dashboard datasets from static JSON (`public/data/`) and automatically
 * connects to the FastAPI live backend (`/api/health`) when running locally.
 * Gracefully degrades to localStorage persistence on static hosts (e.g. Vercel).
 */
const DataCtx = createContext(null);

const FILES = ["incidents", "events", "metrics", "reports", "notifications", "replay", "paper"];
const LS_FEEDBACK = "sentinel_analyst_feedback_v1";
const LS_REMEDIATIONS = "sentinel_remediations_v1";

function readLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLS(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore quota errors
  }
}

function summarizeFeedback(feedback, incidents = []) {
  const entries = Object.values(feedback || {});
  let tp = 0, fp = 0, ba = 0;
  const fpCohorts = {};
  const incById = Object.fromEntries((incidents || []).map((i) => [i.incident_id, i]));
  for (const e of entries) {
    if (e.verdict === "true_positive") tp++;
    else if (e.verdict === "false_positive") fp++;
    else if (e.verdict === "benign_autoscale") ba++;

    if (e.verdict === "false_positive" || e.verdict === "benign_autoscale") {
      const inc = incById[e.incident_id];
      for (const ev of inc?.top_events || []) {
        if (ev.cohort) fpCohorts[ev.cohort] = (fpCohorts[ev.cohort] || 0) + 1;
      }
    }
  }
  const denom = tp + fp + ba;
  const recommendations = Object.entries(fpCohorts)
    .filter(([c]) => c !== "unknown")
    .map(([cohort, false_positives]) => ({
      cohort,
      false_positives,
      current_suppression_pct: 0.75,
      recommended_suppression_pct: Math.min(0.9, Number((0.75 + 0.03 * false_positives).toFixed(2))),
    }));
  return {
    total_reviewed: entries.length,
    true_positive: tp,
    false_positive: fp,
    benign_autoscale: ba,
    observed_precision: denom > 0 ? Number((tp / denom).toFixed(3)) : null,
    adaptive_suppression_recommendations: recommendations,
  };
}

function localAnalyzeK8s(records) {
  const KNOWN_SUBJ = {
    "system:serviceaccount:ci:ci-runner-sa": "ci_runner",
    "dev-user": "human_dev",
    "system:serviceaccount:kube-system:replicaset-controller": "hpa_autoscaler",
    "system:serviceaccount:kube-system:cluster-autoscaler": "hpa_autoscaler",
  };
  return records.map((rec) => {
    const verb = rec.verb || "create";
    const objRef = rec.objectRef || {};
    const resource = objRef.resource || "pods";
    const reqObj = rec.requestObject || {};
    const user = rec.user?.username || "unknown";
    const cohort = KNOWN_SUBJ[user] || "unknown";
    const refs = reqObj.metadata?.ownerReferences || [];
    const owner = refs.find((r) => r.controller)?.kind || refs[0]?.kind || null;
    const priv = (reqObj.spec?.containers || []).some((c) => c.securityContext?.privileged);
    const hostNet = Boolean(reqObj.spec?.hostNetwork);
    const svcType = reqObj.spec?.type || null;
    const ranges = [...(reqObj.spec?.loadBalancerSourceRanges || [])];
    if (reqObj.metadata?.annotations?.["sim.exposure/source-ranges"]) {
      ranges.push(reqObj.metadata.annotations["sim.exposure/source-ranges"]);
    }
    const exposed = reqObj.kind === "Service" && ranges.includes("0.0.0.0/0");
    const isRbac = ["roles", "clusterroles", "rolebindings", "clusterrolebindings"].includes(resource);
    const broadRbac = isRbac && (reqObj.roleRef?.name === "cluster-admin" || (reqObj.rules || []).some((r) => (r.verbs || []).includes("*") || (r.resources || []).includes("*")));
    const labels = reqObj.metadata?.labels || {};
    const expected = ["app", "env", "owner", "cost-center"];
    const tagComp = Number((expected.filter((k) => labels[k]).length / expected.length).toFixed(3));
    const ts = rec.requestReceivedTimestamp || new Date().toISOString();
    const hour = new Date(ts).getUTCHours();
    const offHours = cohort !== "hpa_autoscaler" && (hour < 6 || hour >= 22);

    const reasons = [];
    if (!owner && priv) reasons.push("Bare privileged pod (no controller ownerReferences)");
    else if (!owner && resource === "pods") reasons.push("Unowned ephemeral pod (controller_owner=None)");
    if (hostNet) reasons.push("hostNetwork=true enabled");
    if (exposed) reasons.push(`Open ${svcType || "Service"} exposure (0.0.0.0/0)`);
    if (broadRbac) reasons.push("Broad RBAC privilege escalation (cluster-admin / wildcard)");
    if (cohort === "unknown") reasons.push("Unrecognized principal (cohort=unknown)");
    if (offHours) reasons.push(`Off-hours activity (${String(hour).padStart(2, "0")}:00 UTC)`);
    if (tagComp < 0.5) reasons.push(`Sparse metadata tags (${Math.round(tagComp * 100)}% complete)`);

    const tripwire = Boolean((!owner && priv) || exposed || broadRbac || cohort === "unknown");
    let score = 0.08;
    if (cohort === "unknown") score += 0.35;
    if (!owner && priv) score += 0.42;
    else if (!owner && resource === "pods") score += 0.22;
    if (exposed) score += 0.45;
    if (broadRbac) score += 0.48;
    if (hostNet) score += 0.15;
    if (offHours) score += 0.1;
    if (tagComp < 0.5) score += 0.1;
    score = Number(Math.min(0.99, score).toFixed(3));
    const band = score >= 0.75 || (tripwire && ((!owner && priv) || exposed || broadRbac)) ? "CRITICAL" : tripwire || score >= 0.45 ? "HIGH" : "LOW";
    const suggested = band === "LOW" ? null : broadRbac ? "revoke_rbac" : (!owner && priv) || hostNet ? "delete_pod" : exposed ? "isolate_namespace" : "quarantine_pod";

    return {
      record_id: rec.auditID || `k8s-${Date.now()}`,
      event_time: ts,
      action: isRbac ? "rbac_change" : `${verb}_${resource}`.replace("create_pods", "pod_create").replace("create_services", "service_expose"),
      principal_id: user,
      namespace: objRef.namespace || null,
      resource_id: objRef.name || null,
      source_ip: rec.sourceIPs?.[0] || null,
      cohort,
      controller_owner: owner,
      privileged: priv,
      host_network: hostNet,
      exposed_open: exposed,
      broad_rbac: broadRbac,
      tag_completeness: tagComp,
      off_hours_flag: offHours ? 1 : 0,
      tripwire_hit: tripwire,
      severity_floor: tripwire ? "HIGH" : "NONE",
      risk_score: score,
      risk_band: band,
      reasons: reasons.length ? reasons : ["Normal baseline behavior for cohort"],
      suggested_action: suggested,
    };
  });
}

function localCopilotAnswer(question, incidents, events, feedback, remediations) {
  const q = (question || "").trim();
  const ql = q.toLowerCase();
  const incMatch = q.match(/\bINC-\d+\b/i);
  if (incMatch) {
    const inc = incidents.find((i) => i.incident_id.toUpperCase() === incMatch[0].toUpperCase());
    if (!inc) return { reply: `Incident **${incMatch[0].toUpperCase()}** not found.`, tools_used: ["get_incident_details"], citation: null, mode: "local-offline" };
    if (!inc.likely_intent) {
      return {
        reply: `**${inc.incident_id}** is a **LOW-band** incident (risk \`${inc.risk_score.toFixed(3)}\`) with ${inc.event_count} events and ${inc.tripwire_hits} tripwire hits.`,
        tools_used: ["get_incident_details"],
        citation: inc,
        mode: "local-offline",
      };
    }
    const ev = (inc.key_evidence || []).map((e) => `- ${e}`).join("\n");
    const gr = (inc.recommended_guardrails || []).map((g) => `- ${g}`).join("\n");
    return {
      reply:
        `**${inc.incident_id}** — **${inc.risk_band}** (confidence \`${Math.round((inc.confidence || 0) * 100)}%\`).\n\n` +
        `**Likely intent:** ${inc.likely_intent}\n\n` +
        (inc.disambiguation ? `**Why not benign:** ${inc.disambiguation}\n\n` : "") +
        `**MITRE:** ${(inc.mitre || []).join(", ")}\n\n` +
        `**Key evidence:**\n${ev}\n\n**Recommended guardrails:**\n${gr}`,
      tools_used: ["get_incident_details", "get_blast_radius"],
      citation: inc,
      mode: "local-offline",
    };
  }
  if (ql.includes("feedback") || ql.includes("remediat") || ql.includes("false positive")) {
    const sum = summarizeFeedback(feedback, incidents);
    return {
      reply:
        `**Analyst Feedback & Remediation Summary**\n\n` +
        `- **Reviewed:** ${sum.total_reviewed} (TP: ${sum.true_positive}, FP: ${sum.false_positive}, Benign Autoscale: ${sum.benign_autoscale})\n` +
        `- **K8s/IAM Remediations:** ${remediations.length}`,
      tools_used: ["get_feedback_and_remediations"],
      citation: null,
      mode: "local-offline",
    };
  }
  const mitreMatch = q.match(/\bT\d{4}(?:\.\d{3})?\b/i);
  if (mitreMatch) {
    const code = mitreMatch[0].toUpperCase();
    const hits = incidents.filter((i) => (i.mitre || []).some((m) => m.toUpperCase().includes(code))).slice(0, 5);
    return {
      reply: hits.length
        ? `Matched **${hits.length}** top incidents for **${code}**:\n\n` + hits.map((i) => `- **${i.incident_id}** (${i.risk_band}): ${i.likely_intent}`).join("\n")
        : `No incidents matched **${code}**.`,
      tools_used: ["search_incidents_by_mitre"],
      citation: hits[0] || null,
      mode: "local-offline",
    };
  }
  const cohorts = ["unknown", "ci_runner", "hpa_autoscaler", "human_dev", "scheduled_lambda"];
  const hitCohort = cohorts.find((c) => ql.includes(c) || ql.includes(c.replace("_", " ")));
  if (hitCohort || ql.includes("cohort") || ql.includes("autoscale")) {
    const target = hitCohort || (ql.includes("autoscale") ? "hpa_autoscaler" : "unknown");
    const ce = events.filter((e) => e.cohort === target);
    const ch = ce.filter((e) => e.risk_band === "CRITICAL" || e.risk_band === "HIGH");
    return {
      reply: `**Cohort Baseline: \`${target}\`**\n\n- **Events:** ${ce.length.toLocaleString()}\n- **Critical/High events:** ${ch.length.toLocaleString()}`,
      tools_used: ["compare_cohort_baseline"],
      citation: incidents.find((i) => (i.top_events || []).some((e) => e.cohort === target)) || null,
      mode: "local-offline",
    };
  }
  const fallbackInc = incidents.find((i) => i.likely_intent) || incidents[0];
  return localCopilotAnswer(fallbackInc?.incident_id || "", incidents, events, feedback, remediations);
}

export function DataProvider({ children }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [backendOnline, setBackendOnline] = useState(false);
  const [clusterInfo, setClusterInfo] = useState({ mode: "simulated-cluster", cluster_connected: false, kubectl_installed: false });
  const [feedbackMap, setFeedbackMap] = useState(() => readLS(LS_FEEDBACK, {}));
  const [remediations, setRemediations] = useState(() => readLS(LS_REMEDIATIONS, []));

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const base = import.meta.env.BASE_URL || "/";
        const results = await Promise.all(
          FILES.map((f) =>
            fetch(`${base}data/${f}.json`).then((r) => {
              if (!r.ok) throw new Error(`Failed to load ${f}.json (${r.status})`);
              return r.json();
            })
          )
        );
        if (!alive) return;
        const obj = {};
        FILES.forEach((f, i) => (obj[f] = results[i]));
        setData(obj);

        // Probe optional FastAPI live backend without blocking static Vercel mode
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 1500);
          const hRes = await fetch("/api/health", { signal: ctrl.signal });
          clearTimeout(timer);
          if (hRes.ok && alive) {
            const hJson = await hRes.json();
            setBackendOnline(true);
            if (hJson.cluster) setClusterInfo(hJson.cluster);
            const [fbRes, remRes] = await Promise.all([
              fetch("/api/feedback").then((r) => (r.ok ? r.json() : null)),
              fetch("/api/remediations").then((r) => (r.ok ? r.json() : null)),
            ]);
            if (alive && fbRes?.verdicts) setFeedbackMap(fbRes.verdicts);
            if (alive && remRes?.remediations) setRemediations(remRes.remediations);
          }
        } catch {
          // Static offline / Vercel mode — use localStorage state
        }
      } catch (e) {
        if (alive) setError(e);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const feedbackSummary = summarizeFeedback(feedbackMap, data?.incidents || []);

  const submitFeedback = useCallback(async (incidentId, verdict, note = "") => {
    const entry = {
      incident_id: incidentId,
      verdict,
      note,
      analyst: "SOC Analyst",
      updated_at: new Date().toISOString(),
    };
    if (backendOnline) {
      try {
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry),
        });
        if (res.ok) {
          const json = await res.json();
          setFeedbackMap(json.verdicts);
          writeLS(LS_FEEDBACK, json.verdicts);
          return json.saved;
        }
      } catch {
        // fallback below
      }
    }
    setFeedbackMap((prev) => {
      const next = { ...prev, [incidentId]: entry };
      writeLS(LS_FEEDBACK, next);
      return next;
    });
    return entry;
  }, [backendOnline]);

  const executeRemediation = useCallback(async ({ incidentId, action, namespace, resourceId, principalId, dryRun = true }) => {
    if (backendOnline) {
      try {
        const res = await fetch("/api/remediate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            incident_id: incidentId,
            action,
            namespace: namespace || null,
            resource_id: resourceId || null,
            principal_id: principalId || null,
            dry_run: dryRun,
          }),
        });
        if (res.ok) {
          const json = await res.json();
          setRemediations(json.remediations);
          writeLS(LS_REMEDIATIONS, json.remediations);
          return json.receipt;
        }
      } catch {
        // fallback below
      }
    }
    const ns = namespace || "default";
    const resName = (resourceId || "ephemeral-target").toLowerCase().replace(/[^a-z0-9-]/g, "-");
    const cmdMap = {
      quarantine_pod: `kubectl label pod ${resName} -n ${ns} sentinel.quarantine.target=${resName} --overwrite && kubectl apply -f -`,
      delete_pod: `kubectl delete pod ${resName} -n ${ns} --grace-period=0 --force`,
      revoke_rbac: `kubectl delete clusterrolebinding ${resName} --ignore-not-found`,
      isolate_namespace: `kubectl apply -f -  # NetworkPolicy isolate-ns-${ns}`,
      revoke_sts_session: `aws iam put-role-policy --role-name ${principalId || "role"} --policy-name SentinelRevokeSessions`,
    };
    const receipt = {
      remediation_id: `REM-${Math.random().toString(16).slice(2, 10).toUpperCase()}`,
      timestamp: new Date().toISOString(),
      status: "simulated_verified",
      cluster_mode: "simulated-cluster",
      dry_run: true,
      action,
      incident_id: incidentId,
      namespace: ns,
      resource_id: resName,
      principal_id: principalId || "unknown",
      command: cmdMap[action] || "kubectl get pods",
      output: "Dry-run verified (static console mode).",
    };
    setRemediations((prev) => {
      const next = [receipt, ...prev].slice(0, 100);
      writeLS(LS_REMEDIATIONS, next);
      return next;
    });
    return receipt;
  }, [backendOnline]);

  const askCopilot = useCallback(async (question, useLiveLlm = false) => {
    if (backendOnline) {
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question, use_live_llm: useLiveLlm }),
        });
        if (res.ok) return await res.json();
      } catch {
        // fallback below
      }
    }
    return localCopilotAnswer(question, data?.incidents || [], data?.events || [], feedbackMap, remediations);
  }, [backendOnline, data, feedbackMap, remediations]);

  const ingestK8sAudit = useCallback(async (eventsList) => {
    if (backendOnline) {
      try {
        const res = await fetch("/api/k8s/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ events: eventsList }),
        });
        if (res.ok) return await res.json();
      } catch {
        // fallback below
      }
    }
    const analyzed = localAnalyzeK8s(eventsList);
    return { count: analyzed.length, events: analyzed };
  }, [backendOnline]);

  return (
    <DataCtx.Provider
      value={{
        data,
        loading,
        error,
        backendOnline,
        clusterInfo,
        feedbackMap,
        feedbackSummary,
        remediations,
        submitFeedback,
        executeRemediation,
        askCopilot,
        ingestK8sAudit,
      }}
    >
      {children}
    </DataCtx.Provider>
  );
}

export function useData() {
  const ctx = useContext(DataCtx);
  if (!ctx) throw new Error("useData must be used within <DataProvider>");
  return ctx;
}
