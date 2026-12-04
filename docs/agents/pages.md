# Page names

Load this when referring to UI in prompts or commits.

## Dashboard (`/`) — vanilla JS `@internal/server/web/`

| Name | What |
|---|---|
| Dashboard | App shell (nav, signal-eq) |
| Config Panel | Generation drawer (native `<dialog>` opened from **Generate telemetry** in the page heading): signals, scenario/seed/stop/rate, logs and metrics size, output, endpoints; topology/span/depth/service, severity, body template, metric types and attributes under Advanced. Scenario `workload` selects flat evidence grammar (`workload.span`) |
| Jobs List | Run list with filters, pause/stop |
| Run Detail | Sheet docked on the right with a job's retained telemetry; it pushes the page on a desktop and is the whole screen on a phone |
| Import Modal | OTLP JSON upload |
| Scenario Upload Modal | Custom scenario YAML/JSON |
| OTTL Validate Panel | Validate transform/filter |
| OTTL Transform Panel | Apply transform, show diff |
| OTTL Filter Panel | Apply filter, show diff |

## Pipeline Prototyper (`/pipeline/`) — Svelte `@pipeline-ui/`

Full multi-signal authoring for traces, logs, and metrics (edit/import/export/validate/execute). Remote TAP and Pipeline Evaluation remain separate surfaces.

| Name | What |
|---|---|
| Quick Tab | Single-stage transform/filter |
| Graph Builder | Multi-signal swimlane graph (traces/logs/metrics editable) |
| Pipeline Builder | Per-signal linear pipeline (signal selector) |
| Config Import | Import OTel collector YAML (all signals) |
| Stage Editor | Edit a stage’s processor config |
| Execute & Results Panel | Run + signal selector; executes against TraceData/LogData/MetricData |
