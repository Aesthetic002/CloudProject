import { useMemo, useState } from "react";
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, ScatterChart, Scatter, XAxis, YAxis, ZAxis,
  CartesianGrid, Tooltip, Legend, ReferenceLine, Cell, LabelList,
} from "recharts";
import {
  FileText, Download, CheckCircle2, Code2, Terminal, Database, Filter, Network, Gauge, Bot,
  LayoutDashboard, ArrowRight, BookOpen, FlaskConical, Copy, Check,
} from "lucide-react";
import { useData } from "../lib/data";
import { PageHeader, PageState } from "../components/shared";
import { Badge, Button, Card } from "../components/ui";
import { CHART, axisProps, ChartTooltip } from "../components/charts";
import { cn, fmtNum } from "../lib/utils";

const TEAL = "#138a72";
const RED = "#c62828";
const BLUE = "#1f5fbf";
const GREY = "#5f6b7a";
const AMBER = "#d98c00";

export default function ResearchEvidence() {
  const { data, loading, error } = useData();
  return (
    <PageState loading={loading} error={error}>
      {data?.paper ? <Body p={data.paper} /> : <MissingPaper />}
    </PageState>
  );
}

function MissingPaper() {
  return (
    <Card className="p-8 text-center">
      <h3 className="font-semibold">Paper evidence not exported yet</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Run <code className="font-mono">python -m modules.paper_evidence.build</code> to generate <code className="font-mono">paper.json</code>.
      </p>
    </Card>
  );
}

/* ------------------------------------------------------------------ helpers */
function useTrace(p) {
  return useMemo(() => Object.fromEntries((p.trace || []).map((t) => [t.id, t])), [p]);
}

function CopyCmd({ cmd }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard?.writeText(cmd); setOk(true); setTimeout(() => setOk(false), 1200); }}
      className="group flex w-full items-center gap-2 rounded-btn border border-border bg-surface px-2.5 py-1.5 text-left font-mono text-[11px] text-foreground hover:border-ring"
      title="Copy command"
    >
      <Terminal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate">{cmd}</span>
      {ok ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" />}
    </button>
  );
}

function Provenance({ t, children }) {
  if (!t) return null;
  return (
    <div className="space-y-3 rounded-card border border-border bg-surface/60 p-4 text-sm">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <FlaskConical className="h-3.5 w-3.5" /> How this was computed
      </div>
      <p className="leading-relaxed text-foreground/90">{t.how}</p>
      {children}
      <div>
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Code2 className="h-3.5 w-3.5" /> Source</div>
        <div className="flex flex-wrap gap-1.5">
          {t.code.map((c) => <code key={c} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{c}</code>)}
        </div>
      </div>
      <div>
        <div className="mb-1 text-xs font-medium text-muted-foreground">Reproduce</div>
        <CopyCmd cmd={t.command} />
      </div>
    </div>
  );
}

function EvidenceCard({ id, t, title, subtitle, children, aside, wide }) {
  return (
    <Card id={id} className="scroll-mt-24 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5">
        <div className="flex items-center gap-3">
          <span className="rounded-md bg-primary/10 px-2 py-1 font-mono text-xs font-semibold text-primary">{t?.paper}</span>
          <div>
            <h3 className="font-semibold leading-tight">{title}</h3>
            {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        <Badge variant="success"><CheckCircle2 className="h-3 w-3" /> Paper = project</Badge>
      </div>
      <div className={cn("grid gap-5 p-5", wide ? "xl:grid-cols-[1fr_320px]" : "lg:grid-cols-[1fr_300px]")}>
        <div className="min-w-0">{children}</div>
        <Provenance t={t}>{aside}</Provenance>
      </div>
    </Card>
  );
}

function Stat({ label, value, sub, tone = "primary" }) {
  const tones = { primary: "text-primary", success: "text-success", info: "text-info", warning: "text-warning" };
  return (
    <div className="rounded-card border border-border bg-card p-4">
      <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-2xl font-bold tabular-nums", tones[tone])}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function KV({ rows }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="text-right font-mono font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Table({ head, rows, align }) {
  return (
    <div className="overflow-x-auto rounded-card border border-border">
      <table className="w-full text-sm">
        <thead className="bg-surface text-xs uppercase tracking-wider text-muted-foreground">
          <tr>{head.map((h, i) => <th key={h} className={cn("px-3 py-2 font-semibold", align?.[i] === "r" ? "text-right" : "text-left")}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-t border-border hover:bg-muted/40">
              {r.map((c, ci) => <td key={ci} className={cn("px-3 py-2", align?.[ci] === "r" ? "text-right font-mono tabular-nums" : "")}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ body */
const SECTIONS = [
  ["confusability", "Fig. 1"], ["architecture", "Fig. 2"], ["tripwires", "Table II"], ["edges", "Table III"],
  ["incident_graph", "Fig. 3"], ["dataset", "Table IV"], ["funnel", "Fig. 4"], ["scorecard", "Table V"],
  ["ablation", "Fig. 5"], ["precision_at_k", "Fig. 6"], ["calibration", "Fig. 7"], ["lead_time", "Fig. 8"],
  ["canonical", "Table VII"], ["triage", "LLM"],
];

function Body({ p }) {
  const t = useTrace(p);
  const abl = p.ablation;
  const red = p.correlation.alert_reduction_pct;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Evidence"
        description="Every figure and table in the IEEE paper, regenerated live from the pipeline outputs — with the exact code and command that produced it."
        breadcrumb={["Console", "Research Evidence"]}
      >
        <a href="/paper.pdf" target="_blank" rel="noreferrer">
          <Button size="sm"><Download className="h-4 w-4" /> Paper (PDF)</Button>
        </a>
      </PageHeader>

      {/* hero */}
      <Card className="relative overflow-hidden p-6">
        <div className="pointer-events-none absolute inset-0 grid-bg opacity-40" />
        <div className="relative">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-primary">
            <BookOpen className="h-4 w-4" /> IEEE paper · reproducible results
          </div>
          <h2 className="mt-2 max-w-4xl text-xl font-bold leading-snug sm:text-2xl">
            Ephemeral Cloud and Kubernetes Resource Risk Detection Using Behavioral Cohorts and Time-Gated Graph Correlation
          </h2>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            The paper and this console read the same metrics file (<code className="font-mono">paper.json</code>), produced by
            <code className="mx-1 font-mono">python -m modules.paper_evidence.build</code>. A pytest suite
            (<code className="font-mono">tests/test_paper_consistency.py</code>) fails if any headline number in the paper drifts from the code.
          </p>
          <div className="mt-5 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <Stat label="Recall" value={`${abl[0].recall.toFixed(1)}→${abl[3].recall.toFixed(0)}%`} sub="tripwires → full pipeline" tone="success" />
            <Stat label="Alert reduction" value={`${red.toFixed(1)}%`} sub={`${fmtNum(p.correlation.raw_flags)} → ${p.correlation.n_incidents}`} />
            <Stat label="Precision@50" value={`${p.risk.at_k["50"].precision.toFixed(0)}%`} sub="ranked analyst queue" tone="info" />
            <Stat label="V-measure" value={p.correlation.v_measure.toFixed(2)} sub={`H ${p.correlation.homogeneity} · C ${p.correlation.completeness}`} tone="info" />
            <Stat label="Calibration" value={p.calibration.max_abs_dev.toFixed(3)} sub="max |pred − obs|" tone="success" />
            <Stat label="Lead time" value={`${p.latency.demo_lead_hours} h`} sub={`${p.latency.demo_incident} vs daily scan`} tone="warning" />
          </div>
        </div>
      </Card>

      {/* jump nav */}
      <div className="sticky top-16 z-20 -mx-1 flex gap-1.5 overflow-x-auto rounded-card border border-border bg-card/90 p-1.5 backdrop-blur scrollbar-thin">
        {SECTIONS.map(([id, lab]) => (
          <a key={id} href={`#ev-${id}`} className="whitespace-nowrap rounded-btn px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
            {lab} · {t[id]?.title || id}
          </a>
        ))}
      </div>

      <Confusability p={p} t={t.confusability} />
      <Architecture p={p} t={t.architecture} />
      <div className="grid gap-6 2xl:grid-cols-2">
        <Tripwires p={p} t={t.tripwires} />
        <Edges p={p} t={t.edges} />
      </div>
      <IncidentGraph p={p} t={t.incident_graph} />
      <Dataset p={p} t={t.dataset} />
      <Funnel p={p} t={t.funnel} />
      <Scorecard p={p} t={t.scorecard} />
      <Ablation p={p} t={t.ablation} />
      <PrecisionAtK p={p} t={t.precision_at_k} />
      <Calibration p={p} t={t.calibration} />
      <LeadTime p={p} t={t.lead_time} />
      <Canonical p={p} t={t.canonical} />
      <Triage p={p} t={t.triage} />
      <TraceMatrix p={p} />
    </div>
  );
}

/* ------------------------------------------------------------------ Fig. 1 */
function Architecture({ p, t }) {
  const f = p.funnel;
  const stages = [
    { n: 1, icon: Database, name: "Ingest + enrich", what: "Unified schema · behavioral cohorts · 8 context features", count: `${fmtNum(f[0].value)} events`, mod: "ingest_enrich" },
    { n: 2, icon: Filter, name: "Two-stage detection", what: "5 tripwires + IF/ECOD ensemble + cohort suppression", count: `${fmtNum(f[2].value)} seeds`, mod: "detection" },
    { n: 3, icon: Network, name: "Graph correlation", what: "Event-node graph, time-gated typed edges", count: `${f[3].value} incidents`, mod: "correlation" },
    { n: 4, icon: Gauge, name: "Risk fusion", what: "Weighted risk → OOF isotonic → max/mean blend", count: `${p.risk.band_counts.CRITICAL || 0} CRIT · ${p.risk.band_counts.HIGH || 0} HIGH`, mod: "risk_fusion" },
    { n: 5, icon: Bot, name: "LLM triage", what: "Strict JSON schema · MITRE regex · cache · fallback", count: `${p.triage.n_triaged} triaged`, mod: "llm_triage" },
    { n: 6, icon: LayoutDashboard, name: "SOC console", what: "Ranked queue · replay · live monitor · evidence", count: "this app", mod: "dashboard" },
  ];
  return (
    <EvidenceCard id="ev-architecture" t={t} title="Pipeline architecture" subtitle="Each stage reads the previous stage's Parquet artifact; risk is scored after clustering." wide>
      <div className="grid gap-3">
        <div className="grid grid-cols-3 gap-2">
          {["AWS CloudTrail", "Kubernetes audit (audit.k8s.io/v1)", "Okta System Log"].map((s, i) => (
            <div key={s} className="rounded-btn border border-dashed border-border bg-surface px-3 py-2 text-center text-xs font-medium">
              <span className={cn("mr-1.5 inline-block h-2 w-2 rounded-full", ["bg-[#1f5fbf]", "bg-[#d98c00]", "bg-[#138a72]"][i])} />{s}
            </div>
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {stages.map((s) => (
            <div key={s.n} className="relative rounded-card border border-border bg-card p-3.5 transition-colors hover:border-primary/40">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-btn bg-primary/10 text-primary"><s.icon className="h-4 w-4" /></div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Stage {s.n} · modules/{s.mod}</div>
                  <div className="font-semibold leading-tight">{s.name}</div>
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{s.what}</p>
              <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px]"><ArrowRight className="h-3 w-3" />{s.count}</div>
            </div>
          ))}
        </div>
      </div>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 2 */
function Confusability({ p, t }) {
  const c = p.confusability;
  const hist = c.hist_legit.map((v, i) => ({ x: `${c.hist_edges[i]}–${c.hist_edges[i + 1]}`, legit: v, crypto: c.hist_crypto[i] }));
  const ctx = [
    ["Tag compl.", "tag_completeness"], ["Off-hours", "off_hours_rate"],
    ["Untagged spot", "untagged_spot_rate"], ["No owner", "no_controller_owner_rate"],
  ].map(([n, k]) => ({ name: n, legit: c.context_legit[k], crypto: c.context_crypto[k] }));
  return (
    <EvidenceCard id="ev-confusability" t={t} title="Same burst volume, different context"
      subtitle={`Legitimate autoscaling (n = ${fmtNum(c.n_legit)}) vs crypto-mining hijack (n = ${fmtNum(c.n_crypto)})`}
      aside={<KV rows={[["Mean burst · legit", c.burst_rate_mean_legit], ["Mean burst · hijack", c.burst_rate_mean_crypto], ["Tags · legit/hijack", `${c.context_legit.tag_completeness} / ${c.context_crypto.tag_completeness}`], ["Off-hours · legit/hijack", `${c.context_legit.off_hours_rate} / ${c.context_crypto.off_hours_rate}`]]} />}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">(a) Burst rate density — overlaps</div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={hist} barGap={-14} margin={{ top: 8, right: 8, left: -4, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="x" {...axisProps} tick={{ ...axisProps.tick, fontSize: 10 }} interval={3} />
              <YAxis {...axisProps} width={44} tickFormatter={(v) => v.toFixed(2)} />
              <Tooltip content={<ChartTooltip valueFormatter={(v) => v.toFixed(4)} />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="legit" name="Legitimate autoscaling" fill={TEAL} fillOpacity={0.55} barSize={14} />
              <Bar dataKey="crypto" name="Crypto-mining hijack" fill={RED} fillOpacity={0.55} barSize={14} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">(b) Context metadata — separates</div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={ctx} margin={{ top: 16, right: 8, left: -10, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="name" {...axisProps} tick={{ ...axisProps.tick, fontSize: 11 }} interval={0} />
              <YAxis {...axisProps} domain={[0, 1]} width={44} tickFormatter={(v) => v.toFixed(2)} />
              <Tooltip content={<ChartTooltip />} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="legit" name="Legitimate" fill={TEAL} radius={[3, 3, 0, 0]}><LabelList dataKey="legit" position="top" fontSize={11} /></Bar>
              <Bar dataKey="crypto" name="Hijack" fill={RED} radius={[3, 3, 0, 0]}><LabelList dataKey="crypto" position="top" fontSize={11} /></Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Tables II, III */
function Tripwires({ p, t }) {
  return (
    <EvidenceCard id="ev-tripwires" t={t} title="Deterministic tripwires" subtitle="Non-suppressible HIGH severity floor">
      <Table head={["Rule", "Hits", "Precision"]} align={["l", "r", "r"]}
        rows={p.detection.tripwire_rules.map((r) => [r.rule, fmtNum(r.hits), `${r.precision.toFixed(1)}%`])} />
      <p className="mt-3 text-xs text-muted-foreground">
        Union of all rules: <b>{fmtNum(p.detection.tripwire_hits)}</b> events. The burst rule is deliberately broad (it also fires on legitimate autoscaling); context-based suppression and risk fusion recover precision later.
      </p>
    </EvidenceCard>
  );
}

const EDGE_SPECS = [
  ["same_principal", "principal_id + namespace", "30 min"],
  ["same_session", "session_name", "30 min"],
  ["external_session", "externalSessionId", "30 min"],
  ["shared_event", "sharedEventID", "ungated"],
  ["same_resource", "resource_id + principal", "120 min"],
];
function Edges({ p, t }) {
  const counts = p.correlation.edge_type_counts || {};
  return (
    <EvidenceCard id="ev-edges" t={t} title="Time-gated typed edges" subtitle="Incidents containing each edge type">
      <Table head={["Edge type", "Linkage key", "Window", "Incidents"]} align={["l", "l", "l", "r"]}
        rows={EDGE_SPECS.map(([e, k, w]) => [<code key={e} className="font-mono text-xs">{e}</code>, k, w, fmtNum(counts[e] || 0)])} />
      <p className="mt-3 text-xs text-muted-foreground">
        {fmtNum(p.correlation.multi_source_incidents)} incidents span two or more log sources; one-hop bridge expansion pulled in {fmtNum(p.correlation.bridge_events)} unflagged linking events.
      </p>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 3 */
function IncidentGraph({ p, t }) {
  const g = p.incident_graph;
  const nodes = [...g.nodes].sort((a, b) => a.time.localeCompare(b.time));
  const pos = {};
  const gets = nodes.filter((n) => n.action === "GetObject");
  nodes.forEach((n) => {
    if (n.action.includes("IDP")) pos[n.id] = [90, 150];
    else if (n.action === "AssumeRoleWithWebIdentity") pos[n.id] = [300, 150];
  });
  gets.forEach((n, i) => (pos[n.id] = [520, 50 + i * 100]));
  const col = { cloudtrail: BLUE, k8s_audit: AMBER, idp_session: TEAL };
  const ecol = { same_session: [TEAL, ""], shared_event: [BLUE, "8 5"], same_principal: [GREY, "2 4"], same_resource: [AMBER, "10 3 2 3"], external_session: [RED, ""] };
  const label = (n) => (n.action.includes("IDP") ? "Okta login" : n.action === "AssumeRoleWithWebIdentity" ? "STS AssumeRoleWithWebIdentity" : "S3 GetObject");
  return (
    <EvidenceCard id="ev-incident_graph" t={t} title={`Cross-source incident ${g.incident_id}`} subtitle={`${g.risk_band} · risk ${g.risk_score} · ${g.nodes.length} events · ${g.edges.length} typed edges`}
      aside={<KV rows={g.edges.map((e, i) => [`edge ${i + 1}`, e.type])} />}>
      <svg viewBox="0 0 700 300" className="h-auto w-full">
        {g.edges.map((e, i) => {
          const [x1, y1] = pos[e.source]; const [x2, y2] = pos[e.target];
          const [c, d] = ecol[e.type] || [GREY, ""];
          const bow = x1 === x2 ? 40 : 0;
          return <path key={i} d={`M${x1},${y1} Q${(x1 + x2) / 2 + bow},${(y1 + y2) / 2} ${x2},${y2}`} fill="none" stroke={c} strokeWidth="2.5" strokeDasharray={d} />;
        })}
        {nodes.map((n) => {
          const [x, y] = pos[n.id];
          return (
            <g key={n.id}>
              <circle cx={x} cy={y} r="18" fill={col[n.source]} stroke="white" strokeWidth="3" />
              <text x={n.action === "GetObject" ? x + 28 : x} y={n.action === "GetObject" ? y - 2 : y - 30} textAnchor={n.action === "GetObject" ? "start" : "middle"} className="fill-foreground" fontSize="13" fontWeight="600">{label(n)}</text>
              <text x={n.action === "GetObject" ? x + 28 : x} y={n.action === "GetObject" ? y + 15 : y + 38} textAnchor={n.action === "GetObject" ? "start" : "middle"} className="fill-muted-foreground" fontSize="12" fontFamily="JetBrains Mono, monospace">{n.time} UTC</text>
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: TEAL }} />Okta IdP</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: BLUE }} />AWS CloudTrail</span>
        {[...new Set(g.edges.map((e) => e.type))].map((e) => (
          <span key={e} className="flex items-center gap-1.5"><svg width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke={ecol[e]?.[0]} strokeWidth="2.5" strokeDasharray={ecol[e]?.[1]} /></svg><code className="font-mono">{e}</code></span>
        ))}
      </div>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Table IV */
function Dataset({ p, t }) {
  const d = p.dataset;
  const names = { cloudtrail: "AWS CloudTrail", k8s_audit: "Kubernetes audit", idp_session: "Okta IdP" };
  const schema = { cloudtrail: "CloudTrail JSON", k8s_audit: "audit.k8s.io/v1", idp_session: "Okta System Log" };
  const scen = Object.entries(d.scenario_counts).map(([k, v]) => ({ name: k, value: v, risky: ["crypto_burst", "public_exposure", "identity_anomaly"].includes(k) }));
  return (
    <EvidenceCard id="ev-dataset" t={t} title="Twin-scenario benchmark" subtitle={`Seed ${d.seed} · ${d.span_days} days · ${fmtNum(d.n_campaigns)} campaigns`}
      aside={<KV rows={[["Principals", fmtNum(d.n_principals)], ["Resources", fmtNum(d.n_resources)], ["Namespaces", d.n_namespaces], ["Unknown cohort", `${d.unknown_cohort_events} (${d.unknown_cohort_risky_pct}% risky)`]]} />}>
      <div className="grid gap-4 md:grid-cols-2">
        <Table head={["Source", "Schema", "Events"]} align={["l", "l", "r"]}
          rows={[...Object.entries(d.by_source).map(([k, v]) => [names[k], schema[k], fmtNum(v)]),
            [<b key="t">Total</b>, `${fmtNum(d.benign)} benign / ${fmtNum(d.risky)} risky`, <b key="n">{fmtNum(d.total_events)}</b>]]} />
        <ResponsiveContainer width="100%" height={210}>
          <BarChart data={scen} layout="vertical" margin={{ left: 40, right: 30 }}>
            <XAxis type="number" {...axisProps} />
            <YAxis type="category" dataKey="name" {...axisProps} width={100} tick={{ ...axisProps.tick, fontSize: 11 }} />
            <Tooltip content={<ChartTooltip />} />
            <Bar dataKey="value" name="events" radius={[0, 3, 3, 0]}>
              {scen.map((s) => <Cell key={s.name} fill={s.risky ? RED : TEAL} />)}
              <LabelList dataKey="value" position="right" fontSize={11} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 4 */
function Funnel({ p, t }) {
  const max = p.funnel[0].value;
  const cols = [GREY, BLUE, BLUE, TEAL, RED];
  return (
    <EvidenceCard id="ev-funnel" t={t} title="Alert-reduction funnel" subtitle={`${p.correlation.alert_reduction_pct}% fewer alerts: ${fmtNum(p.correlation.raw_flags)} flags → ${p.correlation.n_incidents} incidents`}>
      <div className="space-y-3">
        {p.funnel.map((s, i) => (
          <div key={s.stage}>
            <div className="mb-1 flex justify-between text-sm"><span>{s.stage}</span><span className="font-mono font-semibold tabular-nums">{fmtNum(s.value)}</span></div>
            <div className="h-3 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.max(1.5, (100 * s.value) / max)}%`, background: cols[i] }} />
            </div>
          </div>
        ))}
      </div>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Table V */
function Scorecard({ p, t }) {
  const rows = [
    ["Queue precision (precision@50)", "> 75%", `${p.risk.at_k["50"].precision.toFixed(1)}% (@10 ${p.risk.at_k["10"].precision.toFixed(0)}%, @20 ${p.risk.at_k["20"].precision.toFixed(0)}%)`],
    ["Detection coverage (recall)", "> 70%", `${p.ablation[3].recall.toFixed(1)}% after correlation`],
    ["Alert reduction", "≥ 40%", `${p.correlation.alert_reduction_pct}% (${fmtNum(p.correlation.raw_flags)} → ${p.correlation.n_incidents})`],
    ["Correlation accuracy (V-measure)", "high", `${p.correlation.v_measure} (H ${p.correlation.homogeneity}, C ${p.correlation.completeness})`],
    ["Calibration error", "low", `${p.calibration.max_abs_dev} max |pred − obs|, ECE ${p.calibration.ece}`],
    ["Detection lead time", "near real time", `${p.latency.demo_lead_hours} h ahead of daily scan (${p.latency.demo_incident})`],
    ["LLM triage", "structured", `${p.triage.n_triaged} incidents, ${p.triage.schema_valid_pct}% schema-valid, ${p.triage.mitre_coverage_pct}% MITRE`],
    ["Runtime (stages 1–4)", "CPU only", p.runtime?.total_s ? `${p.runtime.total_s} s (${fmtNum(p.runtime.events_per_s)} events/s)` : "run with --time"],
  ];
  return (
    <EvidenceCard id="ev-scorecard" t={t} title="End-to-end scorecard" subtitle="Targets from the problem brief vs. achieved values">
      <Table head={["Metric", "Target", "Achieved"]} rows={rows} />
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 5 / Table VI */
const ABL_SHORT = {
  "Tripwires only": "Tripwires", "+ Stage-1 anomaly ensemble": "+ Ensemble", "+ Stage-2 cohort suppression": "+ Suppression",
  "+ Graph correlation": "+ Graph", "+ Risk fusion (band >= HIGH)": "+ Risk fusion",
};
function Ablation({ p, t }) {
  const rows = p.ablation.filter((r) => r.level !== "queue").map((r) => ({
    name: ABL_SHORT[r.configuration] || r.configuration.replace(" (band >= HIGH)", ""), precision: r.precision, recall: r.recall, reduction: r.alert_reduction,
  }));
  return (
    <EvidenceCard id="ev-ablation" t={t} title="Stage-by-stage ablation" subtitle="Each layer earns its place" wide
      aside={<Table head={["Config", "P", "R"]} align={["l", "r", "r"]} rows={p.ablation.map((r) => [r.configuration, `${r.precision.toFixed(1)}`, r.recall == null ? "—" : r.recall.toFixed(1)])} />}>
      <ResponsiveContainer width="100%" height={420}>
        <BarChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
          <XAxis dataKey="name" {...axisProps} interval={0} tick={{ ...axisProps.tick, fontSize: 11 }} />
          <YAxis {...axisProps} domain={[0, 110]} width={40} />
          <Tooltip content={<ChartTooltip valueFormatter={(v) => `${Number(v).toFixed(1)}%`} />} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="precision" name="Precision" fill={BLUE} radius={[3, 3, 0, 0]}><LabelList dataKey="precision" position="top" fontSize={10} formatter={(v) => v.toFixed(1)} /></Bar>
          <Bar dataKey="recall" name="Recall" fill={TEAL} radius={[3, 3, 0, 0]}><LabelList dataKey="recall" position="top" fontSize={10} formatter={(v) => v.toFixed(1)} /></Bar>
          <Bar dataKey="reduction" name="Alert reduction" fill={GREY} radius={[3, 3, 0, 0]}><LabelList dataKey="reduction" position="top" fontSize={10} formatter={(v) => v.toFixed(0)} /></Bar>
        </BarChart>
      </ResponsiveContainer>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 6 */
function PrecisionAtK({ p, t }) {
  const curve = p.risk.curve.filter((c) => c.k <= 150).map((c) => ({ k: c.k, precision: +(100 * c.precision).toFixed(1), recall: +(100 * c.recall).toFixed(1) }));
  return (
    <EvidenceCard id="ev-precision_at_k" t={t} title="Queue precision / recall at K" subtitle={`${p.risk.n_relevant} of ${p.risk.n_incidents} incidents have ground-truth severity ≥ HIGH`}
      aside={<KV rows={["10", "20", "50", "100"].map((k) => [`@${k}`, `P ${p.risk.at_k[k].precision.toFixed(0)}% · R ${p.risk.at_k[k].recall.toFixed(1)}%`])} />}>
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={curve} margin={{ top: 8, right: 16, left: -10, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
          <XAxis dataKey="k" {...axisProps} type="number" domain={[1, 150]} ticks={[10, 20, 50, 100, 150]} />
          <YAxis {...axisProps} domain={[0, 100]} width={40} />
          <Tooltip content={<ChartTooltip labelFormatter={(k) => `top ${k} incidents`} valueFormatter={(v) => `${v}%`} />} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <ReferenceLine y={75} stroke={RED} strokeDasharray="5 4" label={{ value: "75% target", fill: RED, fontSize: 11, position: "insideBottomRight" }} />
          <ReferenceLine x={50} stroke={GREY} strokeDasharray="2 4" />
          <Line dataKey="precision" name="Precision@K" stroke={BLUE} dot={false} strokeWidth={2} />
          <Line dataKey="recall" name="Recall@K" stroke={TEAL} dot={false} strokeWidth={2} />
        </LineChart>
      </ResponsiveContainer>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 7 */
function Calibration({ p, t }) {
  const c = p.calibration;
  const pts = c.bins.map((b) => ({ x: b.predicted, y: b.observed, n: b.n }));
  return (
    <EvidenceCard id="ev-calibration" t={t} title="Isotonic calibration reliability" subtitle={`${c.n_bins} probability deciles · ${fmtNum(c.n_events)} events`}
      aside={<KV rows={[["max |pred − obs|", c.max_abs_dev], ["ECE", c.ece], ["Brier (calibrated)", c.brier_calibrated], ["Brier (raw score)", c.brier_raw]]} />}>
      <ResponsiveContainer width="100%" height={300}>
        <ScatterChart margin={{ top: 8, right: 16, left: -10, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} />
          <XAxis type="number" dataKey="x" name="predicted" domain={[0, 0.7]} {...axisProps} />
          <YAxis type="number" dataKey="y" name="observed" domain={[0, 0.7]} {...axisProps} width={40} />
          <ZAxis type="number" dataKey="n" range={[60, 500]} name="events" />
          <Tooltip content={<ChartTooltip valueFormatter={(v) => (typeof v === "number" ? v.toFixed(3) : v)} />} />
          <ReferenceLine segment={[{ x: 0, y: 0 }, { x: 0.7, y: 0.7 }]} stroke={GREY} strokeDasharray="5 4" />
          <Scatter data={pts} name="decile bin" fill={BLUE} fillOpacity={0.8} />
        </ScatterChart>
      </ResponsiveContainer>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Fig. 8 */
function LeadTime({ p, t }) {
  const l = p.latency;
  const data = l.lead_hist.map((v, i) => ({ bin: `${l.lead_hist_edges[i]}–${l.lead_hist_edges[i + 1]} h`, value: v }));
  return (
    <EvidenceCard id="ev-lead_time" t={t} title="Detection lead time over a daily scan" subtitle={`${l.n_incidents} CRITICAL/HIGH incidents · median lifetime ${l.incident_lifetime_min_median} min`}
      aside={<KV rows={[["Mean lead", `${l.lead_hours_mean} h`], ["Median lead", `${l.lead_hours_median} h`], ["Max lead", `${l.lead_hours_max} h`], ["Gone before scan", `${l.pct_gone_before_scan}%`], [l.demo_incident, `${l.demo_lead_hours} h`]]} />}>
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={data} margin={{ top: 16, right: 8, left: -10, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
          <XAxis dataKey="bin" {...axisProps} tick={{ ...axisProps.tick, fontSize: 10 }} interval={0} />
          <YAxis {...axisProps} width={40} />
          <Tooltip content={<ChartTooltip />} />
          <Bar dataKey="value" name="incidents" fill={BLUE} radius={[3, 3, 0, 0]}><LabelList dataKey="value" position="top" fontSize={10} /></Bar>
        </BarChart>
      </ResponsiveContainer>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ Table VII */
function Canonical({ p, t }) {
  return (
    <EvidenceCard id="ev-canonical" t={t} title="Canonical scenario recovery" subtitle="Hand-built incidents and the incidents the graph produced">
      <Table head={["ID", "Scenario", "Events", "Incidents", "Band", "MITRE (triage)"]} align={["l", "l", "r", "r", "l", "l"]}
        rows={p.correlation.canonical.map((c) => [c.id, c.name, c.events, c.incidents, c.bands.join(", "), c.mitre.join(", ")])} />
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ LLM */
function Triage({ p, t }) {
  const tr = p.triage;
  return (
    <EvidenceCard id="ev-triage" t={t} title="Schema-constrained LLM triage" subtitle={`${tr.n_triaged} CRITICAL/HIGH incidents · mean confidence ${tr.mean_confidence}`}
      aside={<KV rows={[["Schema-valid", `${tr.schema_valid_pct}%`], ["MITRE coverage", `${tr.mitre_coverage_pct}%`], ...Object.entries(tr.source_counts).map(([k, v]) => [`source: ${k}`, v])]} />}>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={tr.mitre_frequency} layout="vertical" margin={{ left: 10, right: 40 }}>
          <XAxis type="number" {...axisProps} />
          <YAxis type="category" dataKey="code" {...axisProps} width={80} />
          <Tooltip content={<ChartTooltip labelFormatter={(c) => `${c} · ${tr.mitre_frequency.find((m) => m.code === c)?.name}`} />} />
          <Bar dataKey="count" name="incidents" fill={RED} radius={[0, 3, 3, 0]}><LabelList dataKey="count" position="right" fontSize={11} /></Bar>
        </BarChart>
      </ResponsiveContainer>
    </EvidenceCard>
  );
}

/* ------------------------------------------------------------------ traceability */
function TraceMatrix({ p }) {
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2">
        <FileText className="h-4 w-4 text-primary" />
        <h3 className="font-semibold">Paper ↔ project traceability matrix</h3>
      </div>
      <Table head={["Paper", "Element", "Code", "Command"]}
        rows={p.trace.map((t) => [<b key="p">{t.paper}</b>, <a key="a" href={`#ev-${t.id}`} className="text-primary hover:underline">{t.title}</a>,
          <span key="c" className="font-mono text-[11px]">{t.code.join(", ")}</span>, <code key="m" className="font-mono text-[11px]">{t.command}</code>])} />
    </Card>
  );
}
