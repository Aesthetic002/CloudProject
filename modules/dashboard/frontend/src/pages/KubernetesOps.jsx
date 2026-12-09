import { useState } from "react";
import {
  Container, ShieldCheck, Terminal, Play, Activity, CheckCircle2, AlertTriangle, Server,
} from "lucide-react";
import { useData } from "../lib/data";
import { PageHeader, PageState } from "../components/shared";
import { Card, Badge, Button, SeverityBadge } from "../components/ui";
import { bandToLevel, fmtTime, cn } from "../lib/utils";

const K8S_TEMPLATES = {
  bare_crypto_pod: {
    label: "Bare Crypto Pod",
    payload: {
      kind: "Event",
      apiVersion: "audit.k8s.io/v1",
      auditID: "live-k8s-bare-pod-001",
      requestReceivedTimestamp: "2026-06-17T03:14:22Z",
      verb: "create",
      user: { username: "ci-override-temp", groups: ["system:authenticated"] },
      sourceIPs: ["185.220.101.45"],
      objectRef: { resource: "pods", namespace: "production", name: "xmrig-worker-9f2a" },
      requestObject: {
        kind: "Pod",
        metadata: { name: "xmrig-worker-9f2a", namespace: "production", labels: {} },
        spec: {
          hostNetwork: true,
          containers: [{ name: "runner", image: "alpine:3.19", securityContext: { privileged: true } }],
        },
      },
      responseStatus: { code: 201 },
    },
  },
  exposed_debug_service: {
    label: "Exposed Debug NodePort",
    payload: {
      kind: "Event",
      apiVersion: "audit.k8s.io/v1",
      auditID: "live-k8s-nodeport-002",
      requestReceivedTimestamp: "2026-06-17T14:08:05Z",
      verb: "create",
      user: { username: "dev-user", groups: ["system:authenticated"] },
      sourceIPs: ["10.20.4.18"],
      objectRef: { resource: "services", namespace: "staging", name: "debug-shell-svc" },
      requestObject: {
        kind: "Service",
        metadata: {
          name: "debug-shell-svc",
          namespace: "staging",
          annotations: { "sim.exposure/source-ranges": "0.0.0.0/0" },
        },
        spec: { type: "NodePort", loadBalancerSourceRanges: ["0.0.0.0/0"] },
      },
      responseStatus: { code: 201 },
    },
  },
  wildcard_rbac_binding: {
    label: "Wildcard RBAC Escalation",
    payload: {
      kind: "Event",
      apiVersion: "audit.k8s.io/v1",
      auditID: "live-k8s-rbac-003",
      requestReceivedTimestamp: "2026-06-17T03:45:10Z",
      verb: "create",
      user: { username: "system:serviceaccount:ci:ci-runner-sa", groups: ["system:serviceaccounts"] },
      sourceIPs: ["10.10.2.44"],
      objectRef: { resource: "clusterrolebindings", namespace: null, name: "ci-cluster-admin-escalation" },
      requestObject: {
        kind: "ClusterRoleBinding",
        metadata: { name: "ci-cluster-admin-escalation" },
        roleRef: { kind: "ClusterRole", name: "cluster-admin" },
      },
      responseStatus: { code: 201 },
    },
  },
  legit_hpa_pod: {
    label: "Legit HPA Autoscale Pod",
    payload: {
      kind: "Event",
      apiVersion: "audit.k8s.io/v1",
      auditID: "live-k8s-hpa-004",
      requestReceivedTimestamp: "2026-06-17T11:22:15Z",
      verb: "create",
      user: { username: "system:serviceaccount:kube-system:replicaset-controller", groups: ["system:serviceaccounts"] },
      sourceIPs: ["10.20.1.12"],
      objectRef: { resource: "pods", namespace: "web-prod", name: "api-gateway-7d8b9c-x4kp2" },
      requestObject: {
        kind: "Pod",
        metadata: {
          name: "api-gateway-7d8b9c-x4kp2",
          namespace: "web-prod",
          ownerReferences: [{ kind: "ReplicaSet", name: "api-gateway-7d8b9c", controller: true }],
          labels: { app: "api-gateway", env: "prod", owner: "platform", "cost-center": "cc-101" },
        },
        spec: { hostNetwork: false, containers: [{ name: "api", image: "ghcr.io/org/api:v2.4" }] },
      },
      responseStatus: { code: 201 },
    },
  },
};

export default function KubernetesOps() {
  const { data, loading, error } = useData();
  return (
    <PageState loading={loading} error={error}>
      {data && <K8sOpsBody />}
    </PageState>
  );
}

function K8sOpsBody() {
  const {
    backendOnline,
    clusterInfo,
    feedbackMap,
    feedbackSummary,
    remediations,
    ingestK8sAudit,
    executeRemediation,
  } = useData();

  const [selectedTpl, setSelectedTpl] = useState("bare_crypto_pod");
  const [rawJson, setRawJson] = useState(() => JSON.stringify(K8S_TEMPLATES.bare_crypto_pod.payload, null, 2));
  const [parseErr, setParseErr] = useState(null);
  const [analyzed, setAnalyzed] = useState([]);
  const [running, setRunning] = useState(false);

  function pickTemplate(key) {
    setSelectedTpl(key);
    setRawJson(JSON.stringify(K8S_TEMPLATES[key].payload, null, 2));
    setParseErr(null);
  }

  async function runAnalyze() {
    setParseErr(null);
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (e) {
      setParseErr(`Invalid JSON: ${e.message}`);
      return;
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    setRunning(true);
    try {
      const res = await ingestK8sAudit(list);
      setAnalyzed(res.events || []);
    } finally {
      setRunning(false);
    }
  }

  async function remediateAnalyzed(ev) {
    if (!ev.suggested_action) return;
    await executeRemediation({
      incidentId: ev.record_id,
      action: ev.suggested_action,
      namespace: ev.namespace || "default",
      resourceId: ev.resource_id,
      principalId: ev.principal_id,
      dryRun: !clusterInfo?.cluster_connected,
    });
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kubernetes & Live Ops"
        description="Live audit.k8s.io/v1 ingestion, automated pod/RBAC remediation, and analyst feedback loop."
        breadcrumb={["Console", "Kubernetes Ops"]}
      />

      {/* Status KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>API Backend</span>
            <Server className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 flex items-center gap-2 text-lg font-bold">
            <span className={cn("h-2.5 w-2.5 rounded-full", backendOnline ? "bg-success" : "bg-warning")} />
            {backendOnline ? "FastAPI Live" : "Static Fallback"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {backendOnline ? "Connected to /api & /ws/stream" : "Run `python -m modules.api.server`"}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Kubernetes Target</span>
            <Container className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-lg font-bold">
            {clusterInfo?.cluster_connected ? `Live (${clusterInfo.context})` : "Simulated Cluster"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Manifests ready in <code className="font-mono">deploy/k8s/</code>
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Remediations Applied</span>
            <ShieldCheck className="h-4 w-4 text-success" />
          </div>
          <div className="mt-2 text-2xl font-bold">{remediations.length}</div>
          <div className="mt-1 text-xs text-muted-foreground">Pod isolation, deletion &amp; RBAC cleanup</div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Analyst Feedback</span>
            <CheckCircle2 className="h-4 w-4 text-primary" />
          </div>
          <div className="mt-2 text-2xl font-bold">
            {feedbackSummary.total_reviewed} <span className="text-sm font-normal text-muted-foreground">reviewed</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            TP: {feedbackSummary.true_positive} · FP/Benign: {feedbackSummary.false_positive + feedbackSummary.benign_autoscale}
            {feedbackSummary.observed_precision != null && ` · Prec ${Math.round(feedbackSummary.observed_precision * 100)}%`}
          </div>
        </Card>
      </div>

      {/* Live K8s audit.k8s.io/v1 Ingestor */}
      <Card className="p-5">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-semibold">Live Kubernetes Audit Event Ingestor (<code className="font-mono text-xs">audit.k8s.io/v1</code>)</h3>
            <p className="text-xs text-muted-foreground">
              Test raw Kubernetes API server audit records through Stage-1 normalization, cohort resolution, and Stage-2 tripwires.
            </p>
          </div>
          <Button size="sm" onClick={runAnalyze} disabled={running}>
            <Play className="h-3.5 w-3.5" /> {running ? "Scoring…" : "Analyze via Pipeline"}
          </Button>
        </div>

        <div className="mb-3 flex flex-wrap gap-2">
          {Object.entries(K8S_TEMPLATES).map(([key, tpl]) => (
            <button
              key={key}
              onClick={() => pickTemplate(key)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                selectedTpl === key ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface text-muted-foreground hover:text-foreground"
              )}
            >
              {tpl.label}
            </button>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <textarea
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              spellCheck={false}
              className="h-72 w-full rounded-btn border border-border bg-surface p-3 font-mono text-xs outline-none focus:border-ring"
            />
            {parseErr && <p className="mt-1.5 text-xs text-danger">{parseErr}</p>}
          </div>

          <div className="space-y-3">
            {analyzed.length === 0 ? (
              <div className="flex h-72 flex-col items-center justify-center rounded-btn border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                <Activity className="mb-2 h-6 w-6" />
                Select a Kubernetes audit payload and click <strong>Analyze via Pipeline</strong> to inspect cohort resolution and tripwire firing.
              </div>
            ) : (
              analyzed.map((ev) => (
                <div key={ev.record_id} className="rounded-btn border border-border bg-surface p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <SeverityBadge level={bandToLevel(ev.risk_band)} />
                      <Badge variant={ev.cohort === "unknown" ? "danger" : "primary"} className="font-mono">
                        cohort: {ev.cohort}
                      </Badge>
                      {ev.tripwire_hit && <Badge variant="danger">Tripwire Hit</Badge>}
                    </div>
                    <span className="font-mono text-sm font-bold">risk {ev.risk_score.toFixed(3)}</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div><span className="text-muted-foreground">Resource:</span> <span className="font-mono">{ev.resource_id || "—"}</span></div>
                    <div><span className="text-muted-foreground">Namespace:</span> <span className="font-mono">{ev.namespace || "cluster"}</span></div>
                    <div><span className="text-muted-foreground">Owner:</span> <span className="font-mono">{ev.controller_owner || "None (bare)"}</span></div>
                    <div><span className="text-muted-foreground">Tags:</span> <span className="font-mono">{Math.round((ev.tag_completeness || 0) * 100)}%</span></div>
                  </div>

                  <div>
                    <div className="mb-1 text-xs font-semibold text-muted-foreground">Detection Signals</div>
                    <ul className="space-y-1 text-xs">
                      {(ev.reasons || []).map((r, i) => (
                        <li key={i} className="flex items-center gap-1.5">
                          <AlertTriangle className={cn("h-3 w-3 shrink-0", ev.risk_band === "LOW" ? "text-success" : "text-warning")} />
                          {r}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {ev.suggested_action && (
                    <div className="flex items-center justify-between border-t border-border pt-2.5">
                      <span className="text-xs text-muted-foreground">
                        Suggested action: <code className="font-mono text-foreground">{ev.suggested_action}</code>
                      </span>
                      <Button size="sm" onClick={() => remediateAnalyzed(ev)}>
                        <ShieldCheck className="h-3.5 w-3.5" /> Execute Remediation
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </Card>

      {/* Adaptive Suppression + Remediation Audit Trail */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="mb-1 font-semibold flex items-center gap-2">
            <Terminal className="h-4 w-4 text-primary" /> Remediation Audit Trail
          </h3>
          <p className="mb-3 text-xs text-muted-foreground">
            History of automated NetworkPolicy quarantines, pod evictions, and RBAC revocations.
          </p>
          {remediations.length === 0 ? (
            <div className="rounded-btn border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              No remediations executed yet. Trigger one from Risk Findings or the K8s Ingestor above.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-72 overflow-y-auto scrollbar-thin">
              {remediations.map((r) => (
                <div key={r.remediation_id} className="rounded-btn border border-border bg-surface p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold">{r.remediation_id} · {r.incident_id}</span>
                    <Badge variant="success">{r.status}</Badge>
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    Action: <code className="font-mono text-foreground">{r.action}</code> · Namespace: <code className="font-mono">{r.namespace}</code>
                  </div>
                  <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">{r.command}</pre>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <h3 className="mb-1 font-semibold">Analyst Feedback &amp; Adaptive Suppression</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            True-positive / false-positive verdicts refine Stage-2 cohort suppression percentiles.
          </p>
          {feedbackSummary.adaptive_suppression_recommendations?.length > 0 && (
            <div className="mb-3 rounded-btn border border-primary/20 bg-primary/5 p-3 text-xs">
              <div className="font-semibold text-primary mb-1">Adaptive Threshold Recommendations</div>
              {feedbackSummary.adaptive_suppression_recommendations.map((rec) => (
                <div key={rec.cohort} className="flex justify-between font-mono">
                  <span>cohort={rec.cohort} ({rec.false_positives} FP)</span>
                  <span>{rec.current_suppression_pct} → {rec.recommended_suppression_pct}</span>
                </div>
              ))}
            </div>
          )}
          {Object.keys(feedbackMap).length === 0 ? (
            <div className="rounded-btn border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              No analyst verdicts recorded yet. Open any finding in Risk Findings to submit feedback.
            </div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto scrollbar-thin">
              {Object.values(feedbackMap).map((f) => (
                <div key={f.incident_id} className="flex items-center justify-between rounded-btn border border-border bg-surface px-3 py-2 text-xs">
                  <span className="font-mono font-medium">{f.incident_id}</span>
                  <Badge variant={f.verdict === "true_positive" ? "danger" : "success"}>{f.verdict}</Badge>
                  <span className="text-muted-foreground">{fmtTime(f.updated_at)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
