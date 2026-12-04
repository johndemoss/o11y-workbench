# Weaver check

The Pipeline Prototyper's **Final result** tab has a **Check with Weaver** button. It runs the executed pipeline's final output through [Weaver](https://github.com/open-telemetry/weaver) `registry live-check` against a local OpenTelemetry semantic-convention registry and shows what Weaver reports — separately from whether the execution succeeded.

## What it shows

Weaver is run twice per check: once on the executed input (the run's retained payload) and once on the final output. Findings are grouped by signature (entity kind, advice, level, attribute key and, where Weaver reports one, the offending value) with their counts on each side, then split into:

- **Introduced** — more occurrences in the output than in the input.
- **Resolved** — fewer occurrences in the output (the pipeline fixed or removed them).
- **Unchanged** — the same count on both sides; collapsed by default.

The workbench's own synthetic telemetry already trips Weaver on every span (`span.depth` is not in the registry, `cloud.provider: o11y-workbench` is an undocumented enum value, the synthetic metrics do not exist), so the check never presents a pass or fail. Every state is text:

| Status | Meaning |
| --- | --- |
| `findings` | The final output has findings; the groups say which the pipeline introduced, resolved and left alone. |
| `no_findings` | Checked; Weaver reports nothing in the final output. |
| `no_output` | The pipeline produced nothing to check (a filter removed every record). |
| `unavailable` | Not provisioned, or the run is not eligible; the message says which. |
| `timeout` | A deadline passed before a report was read. |
| `error` | Weaver failed. Both carry the end of Weaver's output (its last 600 characters); the final output stays visible. |

`partial` with `partial_reason` says when a check did not cover everything: the first 1,000 entities per side were checked, or the run's retained capture was truncated.

Only completed synthetic runs written to the workbench's file output are checked. Imported telemetry, Remote TAP captures and runs sent to an OTLP destination are out of this version.

Weaver runs in v1 mode against a v1-format registry: span names and kinds are never matched, and the schema URL is dropped by the workbench's JSON and never validated. The card says so.

## Provisioning

`./scripts/serve.sh` provisions Weaver on first start. One download fetches the pinned Weaver release for this machine and the pinned semantic-conventions snapshot, both are checked against the SHA-256 pins in `versions/otel.env` before anything is extracted, and both are installed into the user cache (`~/.cache/o11y-workbench`, or `$XDG_CACHE_HOME/o11y-workbench`):

```
~/.cache/o11y-workbench/weaver/<version>/weaver
~/.cache/o11y-workbench/semconv/<version>/snapshot/model
```

Later starts find the pinned pair there and only export the two paths, so the check is ready on every start after the first. `make weaver` does the same install on its own. Set `O11Y_WEAVER_PROVISION=0` to skip the download; a cache that already holds the pinned versions is still used. Offline, a checksum mismatch or a machine without a Weaver release leaves the cache untouched, prints the reason and starts the server with the check `unavailable`.

The server itself downloads nothing: it verifies the two paths at start-up and logs why the check is unavailable when they are missing. To use a Weaver or registry kept somewhere else, export the two keys before starting; `./scripts/serve.sh` leaves them as set:

```bash
export O11Y_WEAVER_BIN=/abs/path/to/weaver
export O11Y_WEAVER_REGISTRY=1.30.0=/abs/path/to/semantic-conventions/model
./scripts/serve.sh
```

- `O11Y_WEAVER_BIN` — an executable file, by absolute path. `weaver --version` must print `weaver <version>`.
- `O11Y_WEAVER_REGISTRY` — `<version>=<absolute path>` to a registry's `model` directory (a local checkout or unpacked release of [semantic-conventions](https://github.com/open-telemetry/semantic-conventions/releases)). The label is what the card shows; the path must be a directory, never a URL.

`versions/otel.env` pins the pair the workbench is verified with, and the checksums the install accepts:

```
OTEL_WEAVER_VERSION=0.28.0
OTEL_SEMCONV_VERSION=1.30.0
```

A different `weaver` version or registry label leaves the check unavailable with a message naming the pin. The container image and CI do not install Weaver or a registry, so there the card reports `unavailable`.

## How a check runs

`POST /api/ottl/pipeline/weaver-check` takes the same body as execute (the pipeline YAML) with `run_id`, `signal` and `collector_version`. The server re-executes the pipeline against the run's retained payload; the browser never sends a payload. Then, for each side, it starts one `weaver registry live-check` process:

```
weaver registry live-check -r <registry> --input-source otlp \
  --otlp-grpc-address 127.0.0.1 --otlp-grpc-port 0 --admin-port 0 \
  --fail-on none --format json --output http
```

Both ports are ephemeral, so two workbench servers on one machine cannot collide. Weaver announces them on stderr before serving (with `--quiet` it prints nothing, so the check does not pass it); the check polls `GET /health`, pushes the payload over OTLP/gRPC through the workbench's own exporters, calls `POST /stop` (which returns once the report is ready), reads `GET /report`, calls `POST /shutdown` and reaps the process. The exit code is ignored; the report is what matters. One Weaver process runs per server at a time, and the two sides run one after the other.

`Server.Close` (and SIGTERM) cancels a check in flight: the process gets SIGTERM, then SIGKILL after the stop grace. Weaver's stderr is drained continuously — it prints about 45 KB of registry diagnostics on exit — and only the last two kilobytes are kept, of which the last 600 characters go into an error message.

### Limits

| Limit | Value | Why |
| --- | --- | --- |
| Start-up (process to ready `/health`) | 10 s | Weaver 0.28.0 is ready in about 0.2 s; resolving a registry from a cold cache is the rest of the budget. |
| Export, per side | 20 s | Loopback gRPC; 200 spans export in about 1 ms. |
| Stop and report, per side | 20 s | `POST /stop` has no server-side timeout, so the client's is the only bound; 200 spans with 1,800 advisories report in about 0.1 s. |
| Total, both sides | 45 s | Tighter than the steps' sum, so a slow side cannot starve the other; a step cut off by it is reported as a timeout. The card shows "Checking with Weaver…" meanwhile. |
| Sample, per side | 1,000 entities | 2,000 spans produce a 3.5 MB report; 1,000 keeps each report near 2 MB and a check near 2.5 s. Beyond it, `partial`. |
| Report read | 32 MiB | The workbench's bound for large-but-finite payloads (`defaultMaxHTTPBodyBytes`). |
| Stop grace | 2 s | After the check ends, Weaver gets SIGTERM at once and SIGKILL 2 s later if it has not exited; the same grace as the OTTL workers. |

## Testing

CI has no Weaver. `internal/weaver` runs its lifecycle against a fake Weaver (`internal/weaver/fakeweaver`, the test binary re-executed with `O11Y_FAKE_WEAVER=1`) that announces ephemeral ports, serves the admin endpoints, records what it receives and can hang, exit early or serve an oversized report; the server tests use the same fake. Report fixtures are two trimmed Weaver reports under `internal/weaver/testdata/` (the `seen_registry_*` maps removed). `scripts/provision-weaver.test.mjs` runs the installer against local fixture archives: verify then install, the cached skip, and the refusals.

To run the real check against the cache `./scripts/serve.sh` installs:

```bash
O11Y_TEST_WEAVER_BIN="$HOME/.cache/o11y-workbench/weaver/0.28.0/weaver" \
O11Y_TEST_WEAVER_REGISTRY="1.30.0=$HOME/.cache/o11y-workbench/semconv/1.30.0/snapshot/model" \
go test -run TestLiveCheck ./internal/weaver/
```

Without those variables the test skips.
