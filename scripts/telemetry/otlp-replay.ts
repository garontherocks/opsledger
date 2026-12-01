// Replays the recorded agent runs through the production agent loop and exports their OpenTelemetry spans over
// OTLP/HTTP to any backend: Arize Phoenix, Jaeger, Grafana Tempo or a vendor (docs/observability.md).
//
// No model runs: the model replies come from the committed model-contrast recordings. The spans are the ones the
// app emits in production, with the GenAI semantic conventions and no content, so a backend that understands those
// conventions (Phoenix does) shows agent, LLM and tool spans without any vendor-specific code in OpsLedger.
//
//   npm run traces:replay                                  # all prompt versions to http://localhost:6006
//   npm run traces:replay -- --prompt qa-direct-v3 --latency-scale 0
import { parseArgs } from 'node:util';
import { context, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { PROMPT_VERSIONS, runAgent, type PromptVersion } from '../../apps/api/src/qa-agent.ts';
import type { TextProvider } from '../../apps/api/src/local-model.ts';
import {
  CONTRAST_BUDGETS,
  loadRecording,
  loadTasks,
  manifestOf,
  promptOf,
  replayProvider,
  type RecordedRun,
} from '../model-contrast/contrast.ts';

export const DEFAULT_ENDPOINT = 'http://localhost:6006/v1/traces';
/** One backend project per prompt version, so the versions can be compared side by side. */
export const projectName = (prompt: PromptVersion) => `opsledger-agent-${prompt}`;

/** Replays a recorded run, waiting the recorded model latency (scaled) so the exported timeline looks like the real run. */
export function pacedReplay(run: RecordedRun, latencyScale: number): TextProvider {
  const replay = replayProvider(run);
  let index = 0;
  return {
    generate: async (prompt, format) => {
      const wait = (run.generations[index++]?.latencyMs ?? 0) * latencyScale;
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      return replay.generate(prompt, format);
    },
  };
}

let contextReady = false;

/** Registers a global tracer provider that exports to `url`, tagged with a backend project. Returns its shutdown. */
export function otlpTracing(url: string, project: string) {
  if (!contextReady) {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    contextReady = true;
  }
  const exporter = new OTLPTraceExporter({ url, headers: { 'x-project-name': project } });
  const provider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter })] });
  trace.disable();
  trace.setGlobalTracerProvider(provider);
  return async () => {
    await provider.forceFlush();
    await provider.shutdown();
    trace.disable();
  };
}

export type ReplaySummary = { prompt: PromptVersion; project: string; runs: number };

/**
 * Replays every run of one prompt version's recording. Each run sits under a `qa-review` root span that names the
 * task, its category and the model, so a backend's trace list tells the runs apart.
 */
export async function replayToOtlp(
  prompt: PromptVersion,
  options: { url: string; latencyScale: number; project?: string; log?: (line: string) => void },
): Promise<ReplaySummary | null> {
  const recording = loadRecording(prompt);
  if (!recording) return null;
  const { tasks: set } = loadTasks();
  const project = options.project ?? projectName(prompt);
  const shutdown = otlpTracing(options.url, project);
  const tracer = trace.getTracer('opsledger-replay');
  let runs = 0;
  try {
    for (const run of recording.runs) {
      const task = set.tasks.find(t => t.id === run.task);
      if (!task) continue;
      await tracer.startActiveSpan(
        `qa-review ${task.id} · ${run.model}`,
        {
          kind: SpanKind.INTERNAL,
          attributes: {
            // The one vendor attribute, on the replay-only root: Phoenix shows it as a chain instead of "unknown".
            'openinference.span.kind': 'CHAIN',
            'opsledger.replay.source': 'model-contrast recording',
            'opsledger.replay.prompt': promptOf(recording),
            'opsledger.replay.task': task.id,
            'opsledger.replay.category': task.category,
            'opsledger.replay.model': run.model,
            'opsledger.replay.recorded_at': recording.manifest.recordedAt,
          },
        },
        async root => {
          try {
            const result = await runAgent(manifestOf(task), pacedReplay(run, options.latencyScale), CONTRAST_BUDGETS, {
              promptVersion: prompt,
              ...(task.procedure ? { procedure: task.procedure } : {}),
            });
            root.setAttributes({ 'opsledger.agent.status': result.status, 'opsledger.agent.reason': result.reason });
            if (result.status !== 'draft') root.setStatus({ code: SpanStatusCode.ERROR, message: result.reason });
            options.log?.(`${project}  ${run.model}  ${task.id}  ${result.status}/${result.reason}`);
          } finally {
            root.end();
          }
        },
      );
      runs++;
    }
  } finally {
    await shutdown();
  }
  return { prompt, project, runs };
}

async function main() {
  const { values } = parseArgs({
    options: {
      endpoint: { type: 'string', default: process.env.OTLP_TRACES_ENDPOINT ?? DEFAULT_ENDPOINT },
      prompt: { type: 'string', multiple: true },
      'latency-scale': { type: 'string', default: '1' },
    },
  });
  const prompts = (values.prompt?.length ? values.prompt : [...PROMPT_VERSIONS]) as PromptVersion[];
  for (const p of prompts) if (!PROMPT_VERSIONS.includes(p)) throw new Error(`unknown prompt version ${p}`);
  const latencyScale = Number(values['latency-scale']);
  if (!Number.isFinite(latencyScale) || latencyScale < 0) throw new Error('--latency-scale must be a number >= 0');
  const url = new URL(values.endpoint);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && process.env.OTLP_ALLOW_REMOTE !== 'true')
    throw new Error(
      `refusing to export to ${url.hostname}; set OTLP_ALLOW_REMOTE=true to send traces off this machine`,
    );
  for (const prompt of prompts) {
    const summary = await replayToOtlp(prompt, { url: url.toString(), latencyScale, log: line => console.log(line) });
    console.log(
      summary ? `exported ${summary.runs} runs to project ${summary.project}` : `${prompt}: no recording, skipped`,
    );
  }
}

if (import.meta.main) await main();
