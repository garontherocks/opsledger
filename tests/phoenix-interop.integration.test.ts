// Interoperability with a real observability backend (docs/observability.md): the recorded agent runs are replayed
// into an Arize Phoenix server over OTLP, then read back through Phoenix's REST API. Phoenix must classify the
// spans from the standard GenAI attributes alone (OpsLedger has no Phoenix-specific code on its spans) and see the
// same trajectory the trajectory evaluator scores. Skipped unless PHOENIX_URL points at a running Phoenix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_VERSIONS } from '../apps/api/src/qa-agent.ts';
import { loadRecording } from '../scripts/model-contrast/contrast.ts';
import { projectName, replayToOtlp } from '../scripts/telemetry/otlp-replay.ts';

const base = process.env.PHOENIX_URL?.replace(/\/$/, '');
type PhoenixSpan = { name: string; span_kind: string; attributes: Record<string, unknown> };

const count = (list: PhoenixSpan[], kind: string) => list.filter(s => s.span_kind === kind).length;

async function spans(project: string, runs: number): Promise<PhoenixSpan[]> {
  // Phoenix ingests in the background and a run's root span ends last: poll until every root is there and the
  // span count has stopped changing.
  let previous = -1;
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await fetch(`${base}/v1/projects/${encodeURIComponent(project)}/spans?limit=1000`);
    if (res.ok) {
      const data = ((await res.json()) as { data: PhoenixSpan[] }).data;
      if (count(data, 'CHAIN') >= runs && data.length === previous) return data;
      previous = data.length;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${project}: Phoenix did not return the spans of ${runs} runs`);
}

for (const prompt of PROMPT_VERSIONS) {
  const recording = loadRecording(prompt);
  test(
    `Phoenix reads the ${prompt} agent trajectories from standard GenAI spans`,
    { skip: !base ? 'set PHOENIX_URL to a running Phoenix' : !recording ? 'no recording' : false },
    async () => {
      // A fresh project per test run, so a Phoenix that already holds earlier replays does not change the counts.
      const project = `${projectName(prompt)}-check-${Date.now()}`;
      const summary = await replayToOtlp(prompt, { url: `${base}/v1/traces`, latencyScale: 0, project });
      const runs = recording!.runs.length;
      assert.equal(summary?.runs, runs);
      const calls = recording!.runs.reduce((n, r) => n + r.generations.length, 0);
      const list = await spans(project, runs);
      assert.equal(count(list, 'CHAIN'), runs, 'one replay root per run');
      assert.equal(count(list, 'AGENT'), runs, 'invoke_agent → AGENT');
      // Every recorded model reply the agent consumed is an LLM span; a reply past the deadline never is.
      const llm = list.filter(s => s.span_kind === 'LLM');
      assert.ok(llm.length > 0 && llm.length <= calls, `LLM spans ${llm.length} of ${calls} recorded calls`);
      assert.ok(count(list, 'TOOL') > 0, 'execute_tool → TOOL');
      for (const s of llm) {
        const attributes = JSON.stringify(s.attributes);
        assert.match(attributes, /qwen3:(8|14)b/, `${s.name}: Phoenix derived the model name`);
        assert.match(attributes, /token_count/, `${s.name}: Phoenix derived token counts`);
      }
      if (prompt === 'qa-direct-v3') {
        // v3: every run reads the three sources once and finishes, in exactly four model calls.
        assert.equal(llm.length, runs * 4);
        assert.equal(count(list, 'TOOL'), runs * 3);
      }
    },
  );
}
