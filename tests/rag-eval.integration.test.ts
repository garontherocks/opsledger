// End-to-end RAG evaluation (docs/rag-eval.md). Scripted models check the scoring and the record/replay plumbing
// on the real answer path; committed desktop recordings are replayed and must reproduce their committed reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import type { Generation, TextProvider } from '../apps/api/src/local-model.ts';
import {
  canonicalIds,
  goldenSha256,
  loadRagRecording,
  metrics,
  ragReport,
  RAG_EVAL_DIR,
  recordingProvider,
  replayingProvider,
  reportFile,
  runRagEval,
  score,
  topSourceBaseline,
  type RecordedAnswer,
  type RagRecording,
} from '../scripts/rag-eval/rag-eval.ts';

const reply = (content: unknown): Generation => ({
  text: JSON.stringify(content),
  model: 'scripted',
  digest: 'sha256:' + 'c'.repeat(64),
  runtime: 'scripted',
  promptTokens: 100,
  outputTokens: 40,
  latencyMs: 5,
  truncated: false,
});
type Source = { chunkId: string; text: string };
const sourcesOf = (prompt: string) =>
  (JSON.parse(prompt.slice(prompt.indexOf('\nSOURCES\n') + 9)) as { sources: Source[] }).sources;
const scripted = (answer: (sources: Source[]) => unknown): TextProvider => ({
  generate: async prompt => reply(answer(sourcesOf(prompt))),
});

/** Invents a quote. */
const fabricator = scripted(([top]) => ({
  status: 'draft',
  claims: [
    { text: 'Restart everything.', citations: [{ chunkId: top!.chunkId, quote: 'Restart every service now.' }] },
  ],
  nextSteps: [],
  unknowns: [],
}));
const abstainer = scripted(() => ({ status: 'abstain', claims: [], nextSteps: [], unknowns: ['Not enough sources.'] }));

const scoreAll = (run: Awaited<ReturnType<typeof runRagEval>>) =>
  run.results.map(r =>
    score(
      r,
      run.queries.find(q => q.id === r.id)!,
    ),
  );

test('canonical ids replace prompt UUIDs in order and restore them in the reply', () => {
  const a = '11111111-1111-4111-8111-111111111111',
    b = '22222222-2222-4222-8222-222222222222',
    invented = '33333333-3333-4333-8333-333333333333';
  const ids = canonicalIds(`sources ${a} ${b} ${a.toUpperCase()}`);
  assert.equal(ids.prompt, 'sources ⟦id1⟧ ⟦id2⟧ ⟦id1⟧');
  const stored = ids.encode(`cite ${b} and ${invented}`);
  assert.equal(stored, `cite ⟦id2⟧ and ${invented}`);
  assert.equal(canonicalIds(`sources ${b} ${a}`).decode(stored), `cite ${a} and ${invented}`);
});

test('scripted models through the production answer path', async t => {
  await t.test('an abstaining model never produces a draft', async () => {
    const m = metrics(scoreAll(await runRagEval(() => abstainer, 55481)));
    assert.equal(m.answerable.grounded, 0);
    assert.equal(m.noAnswer.acceptedDraft, 0);
    assert.equal(m.noAnswer.abstained, m.noAnswer.n);
  });

  await t.test('the citation validator rejects every invented quote', async () => {
    const run = await runRagEval(() => fabricator, 55482);
    const m = metrics(scoreAll(run));
    assert.equal(m.outcomes.draft, undefined, 'no fabricated draft is accepted');
    assert.equal(m.rejectedBy.model_grounding_invalid, run.results.filter(r => r.outcome === 'rejected').length);
    assert.ok(m.rejectedBy.model_grounding_invalid > 0);
    // A rejected answer still records the sources the model was shown, so retrieval misses stay distinguishable.
    for (const r of run.results.filter(r => r.outcome === 'rejected')) assert.ok(r.sources.length > 0, r.id);
  });

  await t.test('the top-source baseline is grounded exactly when retrieval ranked the answer first', async () => {
    const sink: RecordedAnswer[] = [];
    const run = await runRagEval(current => recordingProvider(topSourceBaseline, current, sink), 55483);
    const scored = scoreAll(run);
    const topIsAnswer = scored.filter(s => s.answerable && s.sources[0] === s.answerRunbook).length;
    const m = metrics(scored);
    assert.equal(m.answerable.grounded, topIsAnswer);
    assert.ok(m.answerable.evidenceQuoted <= m.answerable.grounded);
    assert.equal(m.noAnswer.acceptedDraft + m.noAnswer.abstained + m.noAnswer.rejected, m.noAnswer.n);

    // Record/replay: a fresh database has new random ids, yet every canonical prompt matches and the replayed
    // answers score exactly the same.
    const recording: RagRecording = {
      manifest: {
        version: 'rag-eval-v1',
        golden: 'v2',
        goldenSha256: goldenSha256(),
        ragPrompt: 'runbook-grounded-v1',
        model: 'scripted',
        digest: 'sha256:' + 'c'.repeat(64),
        runtime: 'scripted',
        options: 'scripted',
        recordedAt: new Date(0).toISOString(),
        hardware: 'none',
        synthetic: true,
      },
      answers: sink,
    };
    const replayed = scoreAll(await runRagEval(current => replayingProvider(recording, current), 55484));
    assert.deepEqual(
      replayed.map(s => [s.id, s.outcome, s.correct, s.citesEvidence]),
      scored.map(s => [s.id, s.outcome, s.correct, s.citesEvidence]),
    );
  });
});

const recordings = existsSync(RAG_EVAL_DIR)
  ? readdirSync(RAG_EVAL_DIR)
      .filter(f => f.startsWith('recording-') && f.endsWith('.json'))
      .map(f => loadRagRecording(`${RAG_EVAL_DIR}/${f}`)!)
  : [];

test(
  'recorded model answers replay to their committed reports',
  { skip: !recordings.length && 'no recording yet' },
  async () => {
    let port = 55485;
    const baseline = scoreAll(await runRagEval(() => topSourceBaseline, port++));
    for (const recording of recordings) {
      assert.equal(recording.manifest.goldenSha256, goldenSha256(), 'recorded against the current golden set');
      const scored = scoreAll(await runRagEval(current => replayingProvider(recording, current), port++));
      const committed = JSON.parse(
        readFileSync(reportFile(recording.manifest.model, recording.manifest.variant), 'utf8'),
      ) as ReturnType<typeof ragReport>;
      assert.deepEqual(ragReport(scored, recording.manifest, baseline), committed, recording.manifest.model);
    }
  },
);
