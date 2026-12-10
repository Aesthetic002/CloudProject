import { useCallback, useEffect, useRef, useState } from "react";
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import {
  Radio, Pause, Play, Zap, Server, Cloud, Container, KeyRound, Activity, Timer, ShieldAlert,
  AlertTriangle, Plug, Cpu, WifiOff,
} from "lucide-react";
import { PageHeader } from "../components/shared";
import { Badge, Button, Card, SeverityBadge } from "../components/ui";
import { CHART, axisProps, ChartTooltip } from "../components/charts";
import { bandToLevel, cn, fmtNum } from "../lib/utils";

const ATTACKS = [
  { id: "crypto_burst", label: "Crypto-mining burst", hint: "untagged spot RunInstances" },
  { id: "public_exposure", label: "Exposed debug pod", hint: "privileged pod + NodePort 0.0.0.0/0" },
  { id: "identity_anomaly", label: "Federated PII exfiltration", hint: "Okta → AssumeRole → S3" },
];
const SRC_LABEL = { cloudtrail: "CloudTrail", k8s_audit: "K8s audit", idp_session: "Okta IdP" };

function useLive() {
  const [snap, setSnap] = useState(null);
  const [online, setOnline] = useState(null);
  const wsRef = useRef(null);

  const poll = useCallback(async () => {
    try {
      const r = await fetch("/api/live/snapshot");
      if (!r.ok) throw new Error(r.status);
      setSnap(await r.json());
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer = null;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    try {
      const ws = new WebSocket(`${proto}://${window.location.host}/ws/live`);
      wsRef.current = ws;
      ws.onmessage = (e) => { if (alive) { setSnap(JSON.parse(e.data)); setOnline(true); } };
      ws.onerror = () => { timer = timer || setInterval(poll, 3000); };
      ws.onclose = () => { timer = timer || setInterval(poll, 3000); };
    } catch {
      timer = setInterval(poll, 3000);
    }
    const first = setTimeout(poll, 0);
    return () => { alive = false; clearTimeout(first); wsRef.current?.close(); if (timer) clearInterval(timer); };
  }, [poll]);

  return { snap, online, refresh: poll };
}

async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

export default function LiveMonitor() {
  const { snap, online, refresh } = useLive();
  const [toast, setToast] = useState(null);

  const inject = async (sc) => {
    const r = await post("/api/live/inject", { scenario: sc });
    setToast(`Injected ${sc.replace("_", " ")} (${r.events} events) — watch it surface as an incident.`);
    setTimeout(() => setToast(null), 5000);
    refresh();
  };
  const toggle = async () => { await post("/api/live/control", { running: !snap?.running }); refresh(); };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Monitor"
        description="The same six-stage pipeline, re-run every few seconds over a rolling window of live events from AWS CloudTrail, Kubernetes audit webhooks and Okta — or a wall-clock simulated stream."
        breadcrumb={["Console", "Live Monitor"]}
      >
        {online && (
          <Button variant="outline" size="sm" onClick={toggle}>
            {snap?.running ? <><Pause className="h-4 w-4" /> Pause</> : <><Play className="h-4 w-4" /> Resume</>}
          </Button>
        )}
      </PageHeader>

      {online === false && <Offline />}
      {online && snap && <LiveBody snap={snap} inject={inject} toast={toast} />}
      {online === null && <div className="shimmer h-64 rounded-card bg-muted" />}
    </div>
  );
}

function Offline() {
  return (
    <Card className="p-6">
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-warning/10 text-warning"><WifiOff className="h-5 w-5" /></div>
        <div className="space-y-3 text-sm">
          <div>
            <h3 className="font-semibold">Live backend not reachable</h3>
            <p className="text-muted-foreground">This page needs the FastAPI backend (the static deployment only ships recorded data). Start it locally:</p>
          </div>
          <pre className="rounded-btn bg-surface p-3 font-mono text-xs">{`python -m modules.api.server                 # simulated live stream (no credentials)
LIVE_SOURCES=simulated,cloudtrail python -m modules.api.server   # + real AWS CloudTrail
LIVE_SOURCES=okta OKTA_ORG_URL=... OKTA_API_TOKEN=... python -m modules.api.server`}</pre>
          <p className="text-muted-foreground">Then open this page through <code className="font-mono">npm run dev</code> (the Vite proxy forwards <code className="font-mono">/api</code> and <code className="font-mono">/ws</code> to port 8000).</p>
        </div>
      </div>
    </Card>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><Icon className={cn("h-4 w-4", tone)} />{label}</div>
      <div className="mt-1.5 text-2xl font-bold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </Card>
  );
}

function LiveBody({ snap, inject, toast }) {
  const funnel = snap.funnel || [];
  const hi = (snap.bands?.CRITICAL || 0) + (snap.bands?.HIGH || 0);
  return (
    <>
      <Card className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-sm">
        <span className="flex items-center gap-2 font-medium">
          <span className={cn("h-2.5 w-2.5 rounded-full", snap.running ? "animate-pulse-dot bg-success" : "bg-muted-foreground")} />
          {snap.running ? (snap.status === "warming_up" ? "Warming up…" : "Streaming") : "Paused"}
        </span>
        <span className="text-muted-foreground">tick every <b className="text-foreground">{snap.interval_s}s</b> · last tick <b className="text-foreground">{snap.tick_ms ?? "—"} ms</b></span>
        <span className="text-muted-foreground">window <b className="text-foreground">{snap.window_min} min</b></span>
        <span className="text-muted-foreground">sources: {(snap.enabled_sources || []).map((s) => <Badge key={s} variant="primary" className="ml-1">{s}</Badge>)}</span>
        {snap.now && <span className="ml-auto font-mono text-xs text-muted-foreground">{new Date(snap.now).toLocaleTimeString()}</span>}
      </Card>

      {toast && <div className="animate-fade-in rounded-card border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm text-primary">{toast}</div>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Kpi icon={Activity} label="Events in window" value={fmtNum(snap.events_in_window)} sub={`+${snap.new_events || 0} last tick`} tone="text-info" />
        <Kpi icon={Radio} label="Flagged" value={fmtNum(funnel[1]?.value ?? 0)} sub={`${fmtNum(funnel[2]?.value ?? 0)} after suppression`} tone="text-primary" />
        <Kpi icon={ShieldAlert} label="Incidents" value={fmtNum(funnel[3]?.value ?? 0)} sub="time-gated graph components" tone="text-primary" />
        <Kpi icon={AlertTriangle} label="CRITICAL / HIGH" value={hi} sub={`${snap.bands?.CRITICAL || 0} critical`} tone="text-danger" />
        <Kpi icon={Timer} label="Median detection latency" value={snap.median_latency_s == null ? "—" : `${Math.round(snap.median_latency_s)} s`} sub={snap.median_latency_s == null ? "waiting for a newly arrived incident" : "record received → incident raised"} tone="text-success" />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="flex flex-col p-5 xl:col-span-2">
          <h3 className="font-semibold">Stream throughput</h3>
          <p className="mb-3 text-xs text-muted-foreground">Rolling-window volume, flagged events and incidents per tick.</p>
          <div className="min-h-[300px] flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={snap.timeline || []} margin={{ top: 6, right: 8, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="t" {...axisProps} minTickGap={40} />
              <YAxis {...axisProps} width={48} tickFormatter={fmtNum} />
              <Tooltip content={<ChartTooltip />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Area dataKey="events" name="events" stroke={CHART.info} fill={CHART.info} fillOpacity={0.12} isAnimationActive={false} />
              <Area dataKey="flagged" name="flagged" stroke={CHART.primary} fill={CHART.primary} fillOpacity={0.12} isAnimationActive={false} />
              <Area dataKey="incidents" name="incidents" stroke={CHART.warning} fill={CHART.warning} fillOpacity={0.25} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="flex items-center gap-2 font-semibold"><Zap className="h-4 w-4 text-primary" /> Inject an attack</h3>
          <p className="mb-3 text-xs text-muted-foreground">Replays a real benchmark attack campaign re-stamped to now. Detection never sees the scenario tag — it is shown only as ground truth.</p>
          <div className="space-y-2">
            {ATTACKS.map((a) => (
              <button key={a.id} onClick={() => inject(a.id)} disabled={!(snap.enabled_sources || []).includes("simulated")}
                className="flex w-full items-center justify-between rounded-btn border border-border px-3 py-2.5 text-left transition-colors hover:border-primary hover:bg-primary/5 disabled:opacity-50">
                <span><span className="block text-sm font-medium">{a.label}</span><span className="text-xs text-muted-foreground">{a.hint}</span></span>
                <Zap className="h-4 w-4 text-primary" />
              </button>
            ))}
          </div>
          <div className="mt-4 space-y-1.5">
            {funnel.map((f) => (
              <div key={f.stage} className="flex items-center gap-2 text-xs">
                <span className="w-28 text-muted-foreground">{f.stage}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${Math.max(1, (100 * f.value) / (funnel[0]?.value || 1))}%` }} /></div>
                <span className="w-12 text-right font-mono tabular-nums">{fmtNum(f.value)}</span>
              </div>
            ))}
          </div>
          {(snap.off_hours_share ?? 0) > 0.5 && (
            <p className="mt-3 rounded-btn bg-warning/10 px-3 py-2 text-[11px] leading-snug text-warning">
              {Math.round(100 * snap.off_hours_share)}% of the window falls outside cohort working hours (UTC), so cohort
              suppression is disabled for those events by design — off-hours activity is itself a risk signal.
            </p>
          )}
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-5">
        <Card className="overflow-hidden xl:col-span-3">
          <div className="border-b border-border px-5 py-3"><h3 className="font-semibold">Live incident queue</h3><p className="text-xs text-muted-foreground">Ranked by post-clustering calibrated risk.</p></div>
          <div className="max-h-[460px] overflow-auto scrollbar-thin">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-xs uppercase tracking-wider text-muted-foreground">
                <tr><th className="px-3 py-2 text-left">Incident</th><th className="px-3 py-2 text-left">Band</th><th className="px-3 py-2 text-right">Risk</th><th className="px-3 py-2 text-right">Events</th><th className="px-3 py-2 text-left">Activity</th><th className="px-3 py-2 text-right">Latency</th></tr>
              </thead>
              <tbody>
                {(snap.incidents || []).map((i) => (
                  <tr key={i.incident_id} className="animate-fade-in border-t border-border hover:bg-muted/40">
                    <td className="px-3 py-2">
                      <div className="font-mono text-xs font-semibold">{i.incident_id}</div>
                      {i.injected_scenario && ["crypto_burst", "public_exposure", "identity_anomaly"].includes(i.injected_scenario) &&
                        <Badge variant="danger" className="mt-0.5 text-[10px]">ground truth: {i.injected_scenario}</Badge>}
                    </td>
                    <td className="px-3 py-2"><SeverityBadge level={bandToLevel(i.risk_band)} /></td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.risk_score.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.event_count}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{i.top_actions.join(", ")}<div className="text-[10px]">{Object.entries(i.sources).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(" · ")}</div></td>
                    <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{i.detection_latency_s == null ? <span className="text-muted-foreground" title="Formed from startup history before any live record arrived — no arrival→detection latency to measure">—</span> : `${Math.round(i.detection_latency_s)} s`}</td>
                  </tr>
                ))}
                {!(snap.incidents || []).length && <tr><td colSpan={6} className="px-3 py-8 text-center text-sm text-muted-foreground">No incidents yet — inject an attack or wait for the window to fill.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="overflow-hidden xl:col-span-2">
          <div className="border-b border-border px-5 py-3"><h3 className="font-semibold">Event feed</h3><p className="text-xs text-muted-foreground">Newest normalized events; flagged ones highlighted.</p></div>
          <div className="max-h-[460px] space-y-px overflow-auto scrollbar-thin font-mono text-[11px]">
            {(snap.recent_events || []).map((e) => (
              <div key={e.record_id} className={cn("px-4 py-1.5", e.flagged ? "bg-danger/5" : "")}>
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-muted-foreground">{new Date(e.event_time).toLocaleTimeString()}</span>
                  <span className="shrink-0 text-info">{SRC_LABEL[e.source] || e.source}</span>
                  <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">{e.cohort}</span>
                  {e.tripwire && <Badge variant="danger" className="shrink-0 px-1 text-[9px]">tripwire</Badge>}
                  {e.incident && <span className="shrink-0 text-primary">{e.incident}</span>}
                </div>
                <div className="truncate pl-0.5 text-foreground" title={e.action}>{e.action}{e.namespace ? <span className="text-muted-foreground"> · {e.namespace}</span> : null}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Connectors snap={snap} />
    </>
  );
}

function Connectors({ snap }) {
  const enabled = snap.enabled_sources || [];
  const counts = snap.sources || {};
  const items = [
    { id: "simulated", icon: Cpu, name: "Simulated live stream", how: "Default. Benchmark campaigns re-stamped to wall-clock time with fresh IDs.", env: "LIVE_SOURCES=simulated" },
    { id: "cloudtrail", icon: Cloud, name: "AWS CloudTrail", how: "Polls LookupEvents every tick (IAM: cloudtrail:LookupEvents). Uses the standard AWS credential chain.", env: "LIVE_SOURCES=cloudtrail AWS_REGION=ap-south-1" },
    { id: "k8s_webhook", icon: Container, name: "Kubernetes audit webhook", how: "Point --audit-webhook-config-file at POST /api/live/k8s-audit (deploy/k8s/audit-webhook.yaml).", env: "always on" },
    { id: "okta", icon: KeyRound, name: "Okta System Log", how: "Polls /api/v1/logs?since=… with an SSWS API token.", env: "LIVE_SOURCES=okta OKTA_ORG_URL OKTA_API_TOKEN" },
  ];
  return (
    <Card className="p-5">
      <h3 className="flex items-center gap-2 font-semibold"><Plug className="h-4 w-4 text-primary" /> Data connectors</h3>
      <p className="mb-4 text-xs text-muted-foreground">Every connector emits records in the provider's native schema, so the unchanged Stage-1 normalizers ingest them.</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {items.map((c) => {
          const on = enabled.includes(c.id) || (c.id === "k8s_webhook");
          const n = counts[c.id] || 0;
          return (
            <div key={c.id} className={cn("rounded-card border p-4", on ? "border-success/40 bg-success/5" : "border-border")}>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-medium"><c.icon className="h-4 w-4" />{c.name}</span>
                <Badge variant={on ? "success" : "outline"}>{on ? "on" : "off"}</Badge>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{c.how}</p>
              <code className="mt-2 block truncate rounded bg-muted px-1.5 py-1 font-mono text-[10px]">{c.env}</code>
              <div className="mt-2 flex items-center gap-1 text-xs"><Server className="h-3 w-3" /> {fmtNum(n)} records received</div>
            </div>
          );
        })}
      </div>
      {(snap.errors || []).length > 0 && (
        <div className="mt-4 rounded-btn border border-warning/40 bg-warning/5 p-3 font-mono text-[11px] text-warning">
          {snap.errors.slice(-3).map((e, i) => <div key={i}>{e}</div>)}
        </div>
      )}
    </Card>
  );
}
