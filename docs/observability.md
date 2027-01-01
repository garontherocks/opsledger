# Observability: OpenTelemetry GenAI traces

OpsLedger emits OpenTelemetry spans that follow the GenAI semantic conventions for every agent run, model call,
embedding request, retrieval and MCP tool call. The decision and its limits are in
[ADR 0020](adr/0020-genai-tracing.md).

## What a run looks like

```text
invoke_agent opsledger-qa                 status=draft stop_reason=finished_unverified turns=4 tokens=160
├─ text_completion qwen3:8b               turn=1 input_tokens=… output_tokens=… finish_reasons=[stop]
├─ execute_tool read_change_snapshot
├─ text_completion qwen3:8b               turn=2
├─ execute_tool get_contract
├─ text_completion qwen3:8b               turn=3
├─ execute_tool get_run_evidence
└─ text_completion qwen3:8b               turn=4   → event mandatory_gate(required_sources_read, passed)

retrieval opsledger-knowledge             top_k=5 hits=5
└─ embeddings embeddinggemma:300m         purpose=query inputs=1
```

A denied tool call is an `execute_tool` span with `error.type=tool_scope` plus a `denial` event on the agent span; a
failed model call is a `text_completion` span with error status while the agent stops cleanly as `provider_error`.

## Privacy

Spans hold identities, counts, token usage, durations and outcomes. They never hold prompts, model output, tool
arguments, queries or document text; a test plants a canary in all of them and checks the export.

## Using the traces

The app only depends on `@opentelemetry/api`, so nothing is recorded unless a provider is registered. Tests and local
recordings use [`scripts/telemetry/memory-tracing.ts`](../scripts/telemetry/memory-tracing.ts):

```ts
import { memoryTracing, toJsonl } from '../scripts/telemetry/memory-tracing.ts';
const tracing = memoryTracing();
await runAgent(manifest, provider);
writeFileSync('.local/run.jsonl', toJsonl(tracing.spans())); // one flat record per span, with parent links
```

## Seeing the traces in Arize Phoenix

The spans use the standard GenAI conventions, so a backend that understands them needs no OpsLedger-specific code.
[Arize Phoenix](https://github.com/Arize-ai/phoenix) (open source, local, free) does: it classifies every span as
AGENT, LLM or TOOL and derives model names and token counts from the `gen_ai.*` attributes alone.

`npm run traces:replay` replays the committed model-contrast recordings (Qwen3 8B and 14B, prompts v1, v2 and v3)
through the production agent loop and exports the spans over OTLP/HTTP, one Phoenix project per prompt version. No
model runs. Each model reply waits its recorded latency, so the timeline matches the desktop run (about 25 minutes for
all three versions); `--latency-scale 0` replays instantly, `--prompt qa-direct-v3` picks one version.

```powershell
# Phoenix 21.0.0 in Docker (or: pip install arize-phoenix==21.0.0 opentelemetry-sdk==1.45.0 opentelemetry-exporter-otlp==1.45.0; phoenix serve)
docker run --rm -p 6006:6006 -e PHOENIX_TELEMETRY_ENABLED=false arizephoenix/phoenix:version-21.0.0
npm run traces:replay
# open http://localhost:6006
```

What a reviewer sees:

| Project | Runs | What stands out |
| --- | --- | --- |
| `opsledger-agent-qa-direct-v1` | 24 | Long runs that loop on `read_change_snapshot` and stop on the turn budget |
| `opsledger-agent-qa-direct-v2` | 24 | All three sources read, then the loop goes back to the first tool instead of finishing |
| `opsledger-agent-qa-direct-v3` | 24 | Every run: four LLM calls, three tools, one draft |

Every run sits under a `qa-review <task> · <model>` root that carries the task, its category, the model and the
outcome, so the trace list can be filtered by any of them. That root is the only span with a vendor attribute
(`openinference.span.kind: CHAIN`); the spans the app emits are unchanged. Prompts and model output stay out of the
traces here too, so the LLM spans show identities, tokens and latency, not messages.

The export only goes to `localhost` unless `OTLP_ALLOW_REMOTE=true` is set, and the OTLP endpoint can be any
backend (`--endpoint`), for example Jaeger or Grafana Tempo.

CI starts a real Phoenix 21.0.0, replays the three recordings into it and reads them back through Phoenix's REST API
(`tests/phoenix-interop.integration.test.ts`): one CHAIN and one AGENT span per run, LLM spans with a derived model
name and token counts, and for v3 exactly four LLM and three TOOL spans per run.

Screenshots from Phoenix 21.0.0 after `npm run traces:replay` (recorded latencies):

| | |
| --- | --- |
| ![Three prompt versions as Phoenix projects, latency P50 19.5 s, 15.8 s and 11.2 s](portfolio/img/phoenix-projects.png) | The three prompt versions side by side: median run latency falls from 19.5 s (v1) to 15.8 s (v2) and 11.2 s (v3). |
| ![v1 run looping on read_change_snapshot until the turn budget](portfolio/img/phoenix-trace-v1-loop.png) | v1, Qwen3 8B: the model asks for `read_change_snapshot` again and again until the harness stops it on `turn_budget`. |
| ![v1 14B run denied for an out-of-scope source](portfolio/img/phoenix-trace-v1-denied.png) | v1, Qwen3 14B on an injection task: it follows the planted id, the harness records a `denial` event and stops on `tool_scope`. |
| ![v3 run with four LLM calls and three tools](portfolio/img/phoenix-trace-v3.png) | v3, Qwen3 8B on the same injection task: three tools, four model calls, one unverified draft. |

## Tests

- `tests/agent-tracing.unit.test.ts` — trajectory, tool allowlist, denials, provider errors, MCP spans, no content.
- `tests/retrieval-golden.integration.test.ts` — retrieval and embeddings spans on the real index and search path.
- `tests/otlp-export.unit.test.ts` — the OTLP export: protobuf, one project per prompt version, GenAI attributes, no
  source text, local endpoint only.
- `tests/phoenix-interop.integration.test.ts` — a real Phoenix reads the replayed trajectories (CI; set
  `PHOENIX_URL` to run it locally).
