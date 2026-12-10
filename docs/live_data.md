# Live and recent data: moving beyond the static benchmark

The benchmark (`data/raw/*.jsonl`, seed 1337) is still the **measurement** dataset: it is the only
data with ground-truth labels, so every number in the paper comes from it. The **Live Monitor**
(`/app/live`) shows the same pipeline working on a rolling window of data that arrives *now*.
It runs on the simulated stream by default. Real provider feeds plug in through connectors.

## How the live engine works

```
sources (poll / push) ──► normalize_record()  (unchanged Stage-1 normalizers)
                            │
                            ▼
              rolling window (LIVE_WINDOW_MIN, default 90 min, ≤ 4,000 events)
                            │  every LIVE_TICK_SECONDS (default 5 s)
                            ▼
  add_features → run_detection → correlate → add_raw_risk → isotonic map → aggregate_incidents
                            │
                            ▼
         snapshot ──► GET /api/live/snapshot · WS /ws/live ──► Live Monitor
```

* Code: `modules/live/sources.py` (connectors), `modules/live/engine.py` (micro-batch engine),
  `modules/api/server.py` (`/api/live/*` routes and the background loop).
* Every connector emits records in the **provider's native schema**: CloudTrail `Records`,
  `audit.k8s.io/v1` Events, Okta System Log events. Live data therefore runs through exactly the
  same Stage-1 code as the benchmark.
* The isotonic calibrator is fitted once on the benchmark labels
  (`data/processed/live_calibrator.json`) and applied to live raw risk. No labels are used at
  run time.
* Incident ids (`LIVE-0001`, …) are stable across ticks. Each one is keyed by its earliest
  member record.
* The latency KPI counts from *record received* to *incident raised*, i.e. the cost of one
  pipeline pass (about 3–5 s for about 1,600 events on a 4-core VM).

Run it:

```bash
python -m modules.api.server                                     # port 8000, live loop autostarts
cd modules/dashboard/frontend && npm run dev                     # http://localhost:5173/app/live
```

| Variable | Default | Meaning |
|---|---|---|
| `LIVE_SOURCES` | `simulated` | comma list: `simulated`, `cloudtrail`, `okta` |
| `LIVE_TICK_SECONDS` | `5` | micro-batch interval |
| `LIVE_WINDOW_MIN` | `90` | rolling-window length |
| `LIVE_BACKFILL_MIN` | `30` | minutes of simulated history pre-filled at start |
| `LIVE_EVENTS_PER_MIN` | `40` | simulated benign rate |
| `LIVE_ATTACK_PROB` | `0.08` | chance per tick of an automatic attack replay |
| `LIVE_TIME_SCALE` | `1` | >1 compresses long campaigns (also inflates burst rates) |
| `LIVE_AUTOSTART` | `1` | start the loop with the server |

> **Off-hours note.** The live clock is the real UTC wall clock. Outside cohort working hours,
> cohort suppression is disabled *by design*, because off-hours activity is itself a risk signal.
> The flagged share is therefore higher at night (UTC). The Live Monitor shows a note when more
> than half of the window is off-hours.

## Connectors that are implemented

### 1. Simulated live stream (default, no credentials)
`SimulatedLiveSource` samples real benchmark campaigns, remaps their ids, and re-stamps their
timestamps to the wall clock, so new "fresh" events keep arriving. The **Inject an attack** buttons
(`POST /api/live/inject {"scenario": "crypto_burst" | "public_exposure" | "identity_anomaly"}`)
replay an attack campaign. The scenario tag is shown only as a ground-truth badge; detection never
reads it.

### 2. AWS CloudTrail (`LIVE_SOURCES=cloudtrail`)
`CloudTrailSource` polls `LookupEvents` every tick with a 10-minute overlap and de-duplicates by
`eventID`.
* Needs: `pip install boto3`, the standard AWS credential chain (env vars, profile or instance role),
  `AWS_REGION`, and the IAM permission `cloudtrail:LookupEvents`.
* Limitation: LookupEvents only returns **management events** and has an approximately 5–15 minute
  delivery lag. This matches the near-real-time claim but is not sub-minute.

### 3. Kubernetes audit webhook (always on)
Point the API server at [`deploy/k8s/audit-webhook.yaml`](../deploy/k8s/audit-webhook.yaml) together with
[`deploy/k8s/audit-policy.yaml`](../deploy/k8s/audit-policy.yaml). Batches are `POST`ed to
`/api/live/k8s-audit` as `EventList`s. Works with Minikube, Kind or kubeadm, with no polling and
no credentials.

### 4. Okta System Log (`LIVE_SOURCES=okta`)
`OktaSource` polls `GET {OKTA_ORG_URL}/api/v1/logs?since=…` with `Authorization: SSWS {OKTA_API_TOKEN}`.
A free Okta developer org is enough. Sign-ins, MFA and app-assignment events then appear as
`idp_session` records.

### 5. Generic push (`POST /api/live/ingest/{source}`)
`source ∈ {cloudtrail, k8s_audit, idp_session}`. The body is a list of native records, or a
CloudTrail `{"Records": [...]}` file. This lets any shipper forward events without writing a new
connector, e.g. an S3 → Lambda → HTTP forwarder for CloudTrail log files, Fluent Bit, or Vector.

```bash
curl -X POST localhost:8000/api/live/ingest/cloudtrail \
     -H 'content-type: application/json' --data @some-cloudtrail-file.json
```

## Further ideas (not yet implemented)

| Idea | Why it helps | Sketch |
|---|---|---|
| **EventBridge → SQS** for CloudTrail | seconds-level latency instead of LookupEvents' minutes; covers data events | EventBridge rule on `aws.*` API calls → SQS queue → a `SqsSource.poll()` that long-polls and deletes |
| **Stratus Red Team** in a sandbox account | real attacker telemetry with known technique ids (ground truth for live precision) | run `stratus detonate aws.impact.*` / `k8s.*` techniques; compare LIVE incidents with the detonation log |
| **Kind cluster + chaos workloads** | real K8s audit volume with legit HPA bursts | `kubectl apply -f deploy/k8s/demo-workloads.yaml`; scale an HPA under load, then launch a privileged debug pod |
| **Threat-intel enrichment** | context features from live reputation data | add `source_ip` reputation (AbuseIPDB / GreyNoise community API) and Tor exit-node lists as an extra Stage-1 feature |
| **Kafka / Kinesis transport** | horizontal scale, replay and back-pressure | swap the in-process deque for a consumer group; keep the engine's tick unchanged |
| **GCP / Azure adapters** | multi-cloud coverage | Cloud Audit Logs via Pub/Sub sink; Azure Activity Log via Event Hubs; map to the unified schema |
| **Public GitHub audit stream / Falco** | more identity and runtime context | GitHub org audit-log streaming; Falco runtime alerts as a fourth source joined on pod name |
| **Analyst feedback loop** | measure live precision | extend the existing `POST /api/feedback` verdicts to LIVE incidents and refit the isotonic calibrator on live labels weekly |
