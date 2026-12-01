// The OTLP export path (scripts/telemetry/otlp-replay.ts, docs/observability.md): recorded agent runs replayed
// through the production loop reach an OTLP/HTTP endpoint as protobuf, tagged with one project per prompt version,
// carrying the GenAI semantic conventions and none of the source text. A local capture server stands in for the
// backend; tests/phoenix-interop.integration.test.ts checks a real Arize Phoenix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadRecording, loadTasks } from '../scripts/model-contrast/contrast.ts';
import { projectName, replayToOtlp } from '../scripts/telemetry/otlp-replay.ts';

type Received = { headers: IncomingHttpHeaders; body: Buffer };

async function captureServer() {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1/traces`,
    received,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

test('recorded v3 runs export over OTLP/HTTP protobuf with GenAI attributes and no source text', async () => {
  const recording = loadRecording('qa-direct-v3');
  if (!recording) return; // the v3 recording is committed; without it there is nothing to export
  const capture = await captureServer();
  try {
    const summary = await replayToOtlp('qa-direct-v3', { url: capture.url, latencyScale: 0 });
    assert.equal(summary?.runs, recording.runs.length);
    assert.ok(capture.received.length > 0, 'the exporter sent at least one request');
    for (const r of capture.received) {
      assert.equal(r.headers['content-type'], 'application/x-protobuf');
      assert.equal(r.headers['x-project-name'], projectName('qa-direct-v3'));
    }
    // Protobuf keeps strings as UTF-8 bytes, so names and attribute keys can be checked without decoding.
    const body = Buffer.concat(capture.received.map(r => r.body)).toString('utf8');
    for (const expected of [
      'gen_ai.operation.name',
      'invoke_agent',
      'text_completion',
      'execute_tool',
      'gen_ai.usage.input_tokens',
      'opsledger.replay.task',
    ])
      assert.ok(body.includes(expected), `export contains ${expected}`);
    for (const task of loadTasks().tasks.tasks) {
      assert.ok(body.includes(`qa-review ${task.id}`), `a root span names ${task.id}`);
      for (const source of task.manifest.sources)
        assert.ok(!body.includes(source.text.slice(0, 60)), `${task.id}/${source.id} text is never exported`);
    }
  } finally {
    await capture.close();
  }
});

test('the replay refuses a non-local endpoint unless explicitly allowed', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      'scripts/telemetry/otlp-replay.ts',
      '--endpoint',
      'https://collector.example.com/v1/traces',
      '--latency-scale',
      '0',
    ],
    { encoding: 'utf8', env: { ...process.env, OTLP_ALLOW_REMOTE: '' } },
  );
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /refusing to export to collector\.example\.com/);
});
