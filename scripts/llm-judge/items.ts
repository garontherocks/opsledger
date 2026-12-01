// Builds the labelling set for the calibrated LLM judge (docs/llm-judge.md) from the committed RAG recordings.
//   npm run judge:items
// Each item is one accepted claim or next step: the question, the claim and the verbatim quotes it cites. The citation
// validator already proved every quote exists in a source; the judge and the human decide whether the quotes SUPPORT
// the claim. Controls pair a real claim with a quote from an unrelated runbook, so their answer is known.
// Writes tests/fixtures/llm-judge-v1/items.json. Deterministic: same recordings, same items.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadGolden, goldenDir } from '../retrieval-golden/golden.ts';
import { loadRagRecording, RAG_EVAL_SET, recordingFile, replayingProvider, runRagEval } from '../rag-eval/rag-eval.ts';

export const JUDGE_DIR = 'tests/fixtures/llm-judge-v1';
const MODELS = ['qwen3:8b-q4_K_M', 'qwen3:14b-q4_K_M'];
const PER_MODEL = 50;
const PER_ANSWER = 3;
const CONTROLS = 20;

export type Item = {
  id: string;
  question: string;
  lang: 'en' | 'es';
  kind: 'claim' | 'nextStep';
  claim: string;
  quotes: { runbook: string; title: string; quote: string }[];
  /** Hidden from the labeller. */
  model: string;
  queryId: string;
  /** A control pairs the claim with a quote from an unrelated runbook: its answer is "not supported". */
  control: boolean;
};

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** Deterministic order: sort by a salted hash. */
const shuffled = <T>(list: T[], key: (x: T) => string, salt: string) =>
  [...list].sort((a, b) => sha(salt + key(a)).localeCompare(sha(salt + key(b))));

async function main() {
  const golden = loadGolden(goldenDir(RAG_EVAL_SET));
  const title = new Map(golden.corpus.runbooks.map(r => [r.id, r.title]));
  const query = new Map(golden.queries.queries.map(q => [q.id, q]));
  const candidates: Item[] = [];
  const port = 55446; // the lab database port; runs are sequential
  for (const model of MODELS) {
    const recording = loadRagRecording(recordingFile(model));
    if (!recording) throw new Error(`no RAG recording for ${model}`);
    const { results } = await runRagEval(current => replayingProvider(recording, current), port);
    for (const r of results.filter(r => r.outcome === 'draft'))
      for (const [i, c] of r.claims.entries()) {
        const q = query.get(r.id)!;
        candidates.push({
          id: '',
          question: q.q,
          lang: q.lang,
          kind: c.kind,
          claim: c.text,
          quotes: c.citations.map(x => ({
            runbook: x.runbook,
            title: title.get(x.runbook) ?? x.runbook,
            quote: x.quote,
          })),
          model,
          queryId: r.id,
          control: false,
        });
        candidates.at(-1)!.id = sha(`${model}/${r.id}/${i}`).slice(0, 12);
      }
  }
  const sample: Item[] = [];
  for (const model of MODELS) {
    const perAnswer = new Map<string, number>();
    for (const item of shuffled(
      candidates.filter(c => c.model === model),
      c => c.id,
      'sample-v1',
    )) {
      if (sample.filter(s => s.model === model).length === PER_MODEL) break;
      const used = perAnswer.get(item.queryId) ?? 0;
      if (used >= PER_ANSWER) continue;
      perAnswer.set(item.queryId, used + 1);
      sample.push(item);
    }
  }

  // Controls: a sampled claim with the first sentence of a runbook that no source of its answer came from.
  const north = golden.corpus.runbooks.filter(r => r.workspace === 'north' && r.status !== 'withdrawn');
  const controls = shuffled(sample, s => s.id, 'controls-v1')
    .slice(0, CONTROLS)
    .map(base => {
      const cited = new Set(
        candidates.filter(c => c.queryId === base.queryId).flatMap(c => c.quotes.map(q => q.runbook)),
      );
      const relevant = new Set((query.get(base.queryId)!.relevant ?? []).map(r => r.runbook));
      const other = shuffled(
        north.filter(r => !cited.has(r.id) && !relevant.has(r.id)),
        r => r.id,
        'control-' + base.id,
      )[0]!;
      const body = other.revision?.body ?? other.body;
      // The first full sentence of the body, after the heading line.
      const text = body
        .split('\n')
        .filter(line => !line.startsWith('#'))
        .join(' ');
      const quote = text
        .split(/(?<=\.)\s/)
        .find(s => s.trim().length >= 20)!
        .trim();
      return {
        ...base,
        id: sha(`control/${base.id}`).slice(0, 12),
        quotes: [{ runbook: other.id, title: other.title, quote }],
        control: true,
      };
    });

  const items = shuffled([...sample, ...controls], i => i.id, 'order-v1');
  mkdirSync(JUDGE_DIR, { recursive: true });
  writeFileSync(
    `${JUDGE_DIR}/items.json`,
    JSON.stringify(
      {
        version: 'llm-judge-items-v1',
        source: MODELS.map(m => recordingFile(m)),
        note: 'Accepted RAG claims and next steps sampled per model, plus controls that cite an unrelated runbook.',
        items,
      },
      null,
      2,
    ) + '\n',
  );
  const count = (f: (i: Item) => boolean) => items.filter(f).length;
  console.log(
    `${items.length} items: ${count(i => !i.control)} real (${MODELS.map(m => `${m} ${count(i => !i.control && i.model === m)}`).join(', ')}), ` +
      `${count(i => i.control)} controls, ${count(i => i.kind === 'nextStep')} next steps, ${count(i => i.lang === 'es')} Spanish questions, ` +
      `from ${candidates.length} candidates`,
  );
}

if (import.meta.main) await main();
