import { useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine,
} from "recharts";
import { Play, Pause, RotateCcw, Radio, Clock, ShieldAlert, ScanLine, Wifi } from "lucide-react";
import ReplayEngine from "../lib/ReplayEngine";
import { useData } from "../lib/data";
import { Badge } from "./ui";
import { CHART, SOURCE_COLOR, axisProps, ChartTooltip } from "./charts";
import { cn, fmtTime } from "../lib/utils";

const SPEEDS = [0.5, 1, 2, 4];

function hhmm(iso) {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
}

export default function ReplayPanel({ replay }) {
  const { backendOnline } = useData();
  const [engine] = useState(() => new ReplayEngine(replay));
  const [snap, setSnap] = useState(null);
  const [liveMode, setLiveMode] = useState(false);
  const [wsEvents, setWsEvents] = useState([]);
  const [wsStatus, setWsStatus] = useState("idle");

  useEffect(() => {
    const unsub = engine.subscribe(setSnap);
    // Autoplay from the start of the demo window on mount so the before/after
    // detection payoff is reached without a click (recorded-demo + live-link friendly).
    engine.reset();
    engine.play();
    return () => { unsub(); engine.destroy(); };
  }, [engine]);

  useEffect(() => {
    if (!liveMode) return;
    if (backendOnline) {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/stream?limit=150&delay_ms=140`);
      ws.onopen = () => setWsStatus("streaming");
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === "event") {
            setWsEvents((prev) => [msg, ...prev].slice(0, 40));
          } else if (msg.type === "complete") {
            setWsStatus("complete");
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onerror = () => setWsStatus("error");
      ws.onclose = () => setWsStatus((s) => (s === "streaming" ? "complete" : s));
      return () => ws.close();
    }
    // Offline fallback stream from replay.events
    let idx = 0;
    const sample = (replay.events || []).slice(0, 120);
    const id = setInterval(() => {
      if (idx >= sample.length) {
        setWsStatus("complete");
        clearInterval(id);
        return;
      }
      const ev = sample[idx++];
      setWsStatus("offline-stream");
      setWsEvents((prev) => [
        { seq: idx, ...ev },
        ...prev,
      ].slice(0, 40));
    }, 160);
    return () => clearInterval(id);
  }, [liveMode, backendOnline, replay]);

  const range = snap?.range || "demo";

  // active-range bins; reveal each source value only once the clock passes the bin
  const chartData = useMemo(() => {
    if (!snap) return [];
    const start = range === "demo" ? Date.parse(replay.meta.demo_window.t_start) : Date.parse(replay.meta.t_start);
    const end = range === "demo" ? Date.parse(replay.meta.demo_window.t_end) : Date.parse(replay.meta.t_end);
    return replay.timeline_bins
      .filter((b) => { const ms = Date.parse(b.t); return ms >= start && ms <= end; })
      .map((b) => {
        const ms = Date.parse(b.t);
        const shown = ms <= snap.clockMs;
        return {
          t: b.t, label: hhmm(b.t),
          cloudtrail: shown ? b.cloudtrail : null,
          k8s: shown ? b.k8s : null,
          idp: shown ? b.idp : null,
        };
      });
  }, [snap, range, replay]);

  // the demo incident's formation + traditional-scan contrast
  const demoIncId = replay.meta.demo_window.incident_id;
  const demoInc = replay.incidents.find((i) => i.incident_id === demoIncId);
  const formationLabel = demoInc ? hhmm(demoInc.formation_time) : null;
  const formationCrossed = snap && demoInc && snap.clockMs >= Date.parse(demoInc.formation_time);

  const formed = snap?.formedIncidents || [];
  const critFormed = formed.filter((i) => i.risk_band === "CRITICAL").length;

  return (
    <div data-tour="replay" className="rounded-card border border-border bg-card shadow-sm">
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-btn bg-primary/10 text-primary">
            <Radio className="h-[18px] w-[18px]" />
          </div>
          <div>
            <h3 className="font-semibold leading-tight tracking-tight">Live Replay Simulation</h3>
            <p className="text-xs text-muted-foreground">
              {range === "demo" ? replay.meta.demo_window.label : "Full 5-day telemetry timeline"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 rounded-btn border border-border bg-surface p-1 text-xs">
          {["demo", "full"].map((r) => (
            <button
              key={r}
              onClick={() => { setLiveMode(false); setWsStatus("idle"); engine.setRange(r); }}
              className={cn("rounded-[6px] px-2.5 py-1 font-medium transition-all",
                !liveMode && range === r ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {r === "demo" ? "Demo Window" : "Full Timeline"}
            </button>
          ))}
          <button
            onClick={() => { setWsEvents([]); setWsStatus(backendOnline ? "connecting" : "offline-stream"); setLiveMode(true); }}
            className={cn("inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 font-medium transition-all",
              liveMode ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground")}
          >
            <Wifi className="h-3.5 w-3.5" />
            Live WS Stream
          </button>
        </div>
      </div>

      <div className="p-4">
        {liveMode ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-btn border border-border bg-surface px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className={cn("h-2 w-2 rounded-full", wsStatus === "streaming" || wsStatus === "offline-stream" ? "bg-success animate-pulse" : "bg-primary")} />
                <span className="font-medium">
                  {backendOnline ? "Connected to FastAPI WebSocket (/ws/stream)" : "Offline Replay Stream (start FastAPI backend for live /ws/stream)"}
                </span>
              </div>
              <Badge variant={backendOnline ? "success" : "outline"}>{wsStatus}</Badge>
            </div>
            <div className="max-h-72 overflow-y-auto scrollbar-thin rounded-btn border border-border divide-y divide-border">
              {wsEvents.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">Waiting for normalized telemetry events…</div>
              ) : (
                wsEvents.map((ev, idx) => (
                  <div key={`${ev.record_id}-${idx}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs hover:bg-muted/40">
                    <span className="font-mono text-muted-foreground w-10">#{ev.seq ?? idx}</span>
                    <Badge variant="outline" className="font-mono">{ev.source}</Badge>
                    <span className="font-mono font-medium">{ev.action}</span>
                    <span className="text-muted-foreground truncate max-w-[180px]">{ev.principal_id || "—"}</span>
                    <Badge variant={ev.cohort === "unknown" ? "danger" : "primary"}>{ev.cohort}</Badge>
                    {ev.privileged && <Badge variant="danger">privileged</Badge>}
                    {ev.exposed_open && <Badge variant="danger">0.0.0.0/0</Badge>}
                    {ev.broad_rbac && <Badge variant="danger">broad-rbac</Badge>}
                    <span className="ml-auto font-mono text-muted-foreground">{fmtTime(ev.event_time)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : (
          <>
        {/* live counters */}
        <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Counter icon={Clock} label="Virtual clock" value={snap ? fmtTime(snap.clockTime) : "—"} mono />
          <Counter icon={ScanLine} label="Events seen" value={snap ? snap.eventsSeen.toLocaleString() : "0"} />
          <Counter icon={ShieldAlert} label="Incidents formed" value={formed.length} />
          <Counter icon={ShieldAlert} label="Critical formed" value={critFormed} danger />
        </div>

        {/* timeline chart */}
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                {Object.entries(SOURCE_COLOR).map(([k, c]) => (
                  <linearGradient key={k} id={`g-${k}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={c} stopOpacity={0.5} />
                    <stop offset="95%" stopColor={c} stopOpacity={0.05} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
              <XAxis dataKey="label" {...axisProps} minTickGap={24} />
              <YAxis {...axisProps} allowDecimals={false} width={50} />
              <Tooltip content={<ChartTooltip />} />
              {formationCrossed && formationLabel && (
                <ReferenceLine x={formationLabel} stroke={CHART.danger} strokeDasharray="4 2"
                  label={{ value: "incident formed", fontSize: 10, fill: CHART.danger, position: "insideTopRight" }} />
              )}
              <Area type="monotone" dataKey="cloudtrail" name="CloudTrail" stackId="1" stroke={SOURCE_COLOR.cloudtrail} fill="url(#g-cloudtrail)" isAnimationActive={false} connectNulls={false} />
              <Area type="monotone" dataKey="k8s" name="K8s audit" stackId="1" stroke={SOURCE_COLOR.k8s} fill="url(#g-k8s)" isAnimationActive={false} connectNulls={false} />
              <Area type="monotone" dataKey="idp" name="IdP session" stackId="1" stroke={SOURCE_COLOR.idp} fill="url(#g-idp)" isAnimationActive={false} connectNulls={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* controls */}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            onClick={() => engine.toggle()}
            className="flex h-9 items-center gap-2 rounded-btn bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm hover:opacity-90"
          >
            {snap?.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {snap?.playing ? "Pause" : "Play"}
          </button>
          <button onClick={() => engine.reset()} className="flex h-9 w-9 items-center justify-center rounded-btn border border-border text-muted-foreground hover:bg-muted" title="Reset">
            <RotateCcw className="h-4 w-4" />
          </button>
          <input
            type="range" min={0} max={1} step={0.001}
            value={snap?.progress || 0}
            onChange={(e) => engine.seekFraction(parseFloat(e.target.value))}
            className="h-1.5 flex-1 min-w-[140px] cursor-pointer appearance-none rounded-full bg-muted accent-primary"
          />
          <div className="flex items-center gap-1 rounded-btn border border-border bg-surface p-1">
            {SPEEDS.map((s) => (
              <button
                key={s}
                onClick={() => engine.setSpeed(s)}
                className={cn("rounded-[6px] px-2 py-1 text-xs font-medium transition-all",
                  (snap?.speed || 1) === s ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {s}×
              </button>
            ))}
          </div>
        </div>

        {/* before/after annotation */}
        {demoInc && (
          <div className="mt-4 flex flex-col gap-3 rounded-btn border border-border bg-surface p-3 sm:flex-row sm:items-center">
            <Badge variant="danger" className="shrink-0">
              <span className="h-1.5 w-1.5 rounded-full bg-danger" /> {demoInc.incident_id}
            </Badge>
            <div className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-1 text-xs">
              <span className="text-muted-foreground">Pipeline detected at <span className="font-mono text-foreground">{fmtTime(demoInc.formation_time)}</span></span>
              <span className="text-muted-foreground">Traditional daily scan: <span className="font-mono text-foreground">{fmtTime(demoInc.traditional_detect_time)}</span></span>
            </div>
            <div className="shrink-0 rounded-btn bg-danger/10 px-3 py-1.5 text-xs font-semibold text-danger">
              Traditional scan misses this for {demoInc.detection_lag_hours}h
            </div>
          </div>
        )}
          </>
        )}
      </div>
    </div>
  );
}

function Counter({ icon: Icon, label, value, mono, danger }) {
  return (
    <div className="rounded-btn border border-border bg-surface p-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Icon className="h-3.5 w-3.5" /> {label}
      </div>
      <div className={cn("mt-0.5 text-lg font-bold", mono && "font-mono text-base", danger && "text-danger")}>{value}</div>
    </div>
  );
}
