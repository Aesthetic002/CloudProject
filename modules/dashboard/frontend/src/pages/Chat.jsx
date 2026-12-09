import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Bot, Send, Sparkles, ShieldAlert, Wrench } from "lucide-react";
import { useData } from "../lib/data";
import { PageState } from "../components/shared";
import { Card, Badge, Button, SeverityBadge } from "../components/ui";
import { bandToLevel, cn } from "../lib/utils";

export default function Chat() {
  const { data, loading, error } = useData();
  return (
    <PageState loading={loading} error={error}>
      {data && <ChatBody incidents={data.incidents} />}
    </PageState>
  );
}

/* very small markdown-ish renderer: **bold**, `code`, and newlines */
function RichText({ text }) {
  return (
    <div className="space-y-1 text-sm leading-relaxed">
      {text.split("\n").map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        return (
          <p key={i}>
            {parts.map((p, j) => {
              if (p.startsWith("**") && p.endsWith("**")) return <strong key={j}>{p.slice(2, -2)}</strong>;
              if (p.startsWith("`") && p.endsWith("`")) return <code key={j} className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{p.slice(1, -1)}</code>;
              return <span key={j}>{p}</span>;
            })}
          </p>
        );
      })}
    </div>
  );
}

function ChatBody({ incidents }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { backendOnline, askCopilot } = useData();
  const topTriaged = incidents.filter((i) => i.likely_intent).slice(0, 3);

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "I'm your **Interactive AI Risk Analyst**. Ask me about any incident (`INC-0002`), compare behavioral cohorts (`unknown` vs `hpa_autoscaler`), search MITRE techniques (`T1496`), or check remediation & analyst feedback status.",
    },
  ]);
  const [input, setInput] = useState("");
  const [asking, setAsking] = useState(false);
  const scrollRef = useRef(null);

  // preseed from ?incident= (deep link from the Risk Findings drawer)
  useEffect(() => {
    const id = params.get("incident");
    if (id) {
      send(`Why was ${id} flagged instead of benign autoscaling?`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
  }, [messages]);

  async function send(text) {
    const t = (text ?? input).trim();
    if (!t || asking) return;
    setMessages((m) => [...m, { role: "user", text: t }]);
    if (!text) setInput("");
    setAsking(true);
    try {
      const res = await askCopilot(t, false);
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          text: res.reply,
          toolsUsed: res.tools_used || [],
          citation: res.citation || null,
          mode: res.mode,
        },
      ]);
    } finally {
      setAsking(false);
    }
  }

  const quickQueries = [
    ...topTriaged.map((i) => ({ label: i.incident_id, prompt: `Why was ${i.incident_id} flagged?` })),
    { label: "Cohort: unknown", prompt: "Compare cohort baseline for unknown" },
    { label: "MITRE T1496", prompt: "Which incidents map to T1496?" },
    { label: "Feedback & Remediations", prompt: "Show analyst feedback and remediation summary" },
  ];

  return (
    <div className="flex h-[calc(100vh-7rem)] flex-col">
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-btn bg-primary/10 text-primary"><Bot className="h-5 w-5" /></div>
        <div>
          <h1 className="text-lg font-bold tracking-tight">AI Security Copilot</h1>
          <p className="text-xs text-muted-foreground">
            Tool-augmented investigation over correlated incidents, cohorts, &amp; K8s telemetry
          </p>
        </div>
        <Badge variant={backendOnline ? "success" : "primary"} className="ml-auto">
          <span className={cn("h-1.5 w-1.5 rounded-full", backendOnline ? "bg-success" : "bg-primary")} />
          {backendOnline ? "FastAPI Copilot Tools" : "Offline Investigative Tools"}
        </Badge>
      </div>

      <Card className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto scrollbar-thin p-4">
          {messages.map((m, i) => (
            <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[85%] rounded-card px-3.5 py-2.5",
                m.role === "user" ? "bg-primary text-primary-foreground" : "border border-border bg-card")}>
                {m.toolsUsed && m.toolsUsed.length > 0 && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5">
                    <Wrench className="h-3 w-3 text-muted-foreground" />
                    {m.toolsUsed.map((tool) => (
                      <Badge key={tool} variant="outline" className="font-mono text-[10px]">{tool}</Badge>
                    ))}
                  </div>
                )}
                <RichText text={m.text} />
                {m.citation && (
                  <button
                    onClick={() => navigate(`/app/findings?incident=${m.citation.incident_id}`)}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2 py-0.5 text-xs hover:border-ring"
                  >
                    <ShieldAlert className="h-3 w-3" />
                    <span className="font-mono">{m.citation.incident_id}</span>
                    <SeverityBadge level={bandToLevel(m.citation.risk_band)} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* suggested prompts */}
        <div className="flex flex-wrap gap-2 border-t border-border p-3">
          {quickQueries.map((q) => (
            <button
              key={q.label}
              onClick={() => send(q.prompt)}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs hover:border-ring"
            >
              <Sparkles className="h-3 w-3 text-primary" /> {q.label}
            </button>
          ))}
        </div>

        {/* composer */}
        <div className="flex items-center gap-2 border-t border-border p-3">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder="Ask e.g. 'Why was INC-0002 flagged?', 'Compare cohort unknown', or 'Show T1496'…"
            className="h-10 flex-1 rounded-btn border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button onClick={() => send()} disabled={asking} className="h-10"><Send className="h-4 w-4" /></Button>
        </div>
      </Card>
    </div>
  );
}
