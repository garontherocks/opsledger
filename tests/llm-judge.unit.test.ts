// Calibrated LLM judge (docs/llm-judge.md): the agreement maths, the verdict contract, the items and the
// network guard; committed judge recordings replay to the committed report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  agreement,
  alwaysSupported,
  cohenKappa,
  fromPage,
  judgePrompt,
  labelSubset,
  loadItems,
  loadJudgeRecordings,
  parseVerdicts,
  replayVerdicts,
  verdictSchema,
  type HumanLabel,
  type Verdict,
} from '../scripts/llm-judge/judge.ts';
import { toGeminiSchema } from '../scripts/llm-judge/gemini.ts';
import { judgeReport, LABELS_FILE, REPORT_FILE } from '../scripts/llm-judge/agreement.ts';

const items = loadItems();

test("Cohen's kappa matches worked examples", () => {
  const pairs = (counts: [string, string, number][]) =>
    counts.flatMap(([a, b, n]) => Array.from({ length: n }, () => [a, b] as [string, string]));
  // 2x2: 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no -> po 0.7, pe 0.5 -> kappa 0.4.
  assert.equal(
    cohenKappa(
      pairs([
        ['y', 'y', 20],
        ['y', 'n', 5],
        ['n', 'y', 10],
        ['n', 'n', 15],
      ]),
    ),
    0.4,
  );
  assert.equal(
    cohenKappa(
      pairs([
        ['y', 'y', 7],
        ['n', 'n', 3],
      ]),
    ),
    1,
  );
  // Agreement no better than chance.
  assert.equal(
    cohenKappa(
      pairs([
        ['y', 'y', 25],
        ['y', 'n', 25],
        ['n', 'y', 25],
        ['n', 'n', 25],
      ]),
    ),
    0,
  );
  assert.equal(cohenKappa([]), null);
});

test('a judge that passes everything gets high raw agreement only when most claims pass, and kappa 0', () => {
  const labels = new Map<string, HumanLabel>(
    items.map((i, n) => [i.id, { support: n % 5 === 0 ? 'unsupported' : 'supported', answers: 'yes' }]),
  );
  const a = agreement(items, labels, alwaysSupported(items));
  assert.ok(a.support.agreementRate! >= 0.79);
  assert.equal(a.support.kappa, 0);
  assert.equal(a.support.falsePass, a.support.n - a.support.agreement);
});

test('the labelling page format maps to labels; incomplete labels are dropped', () => {
  assert.deepEqual(fromPage({ support: 'partial', answers: 'no' }), { support: 'partial', answers: 'no' });
  assert.deepEqual(fromPage({ support: 'yes', answers: 'unsure' }), { support: 'supported', answers: 'unsure' });
  assert.equal(fromPage({ support: 'yes', answers: null }), null);
  assert.equal(fromPage({ support: 'maybe', answers: 'yes' }), null);
});

test('the verdict contract rejects missing, duplicate, unknown and malformed verdicts', () => {
  const ids = ['a', 'b'];
  const v = (id: string, support = 'supported', answers = 'yes') => ({ id, support, answers, reason: 'r' });
  const ok = parseVerdicts(JSON.stringify({ verdicts: [v('a'), v('b', 'partial', 'no')] }), ids);
  assert.deepEqual(
    ok.map(x => [x.id, x.support, x.answers]),
    [
      ['a', 'supported', 'yes'],
      ['b', 'partial', 'no'],
    ],
  );
  for (const bad of [
    { verdicts: [v('a')] },
    { verdicts: [v('a'), v('a')] },
    { verdicts: [v('a'), v('c')] },
    { verdicts: [v('a'), v('b', 'maybe')] },
    { verdicts: [v('a'), v('b', 'supported', 'perhaps')] },
    { result: [] },
  ])
    assert.throws(() => parseVerdicts(JSON.stringify(bad), ids), /judge_contract/);
  const schema = verdictSchema(ids);
  assert.deepEqual(schema.properties.verdicts.items.properties.id.enum, ids);
  const gemini = toGeminiSchema(schema) as {
    type: string;
    properties: { verdicts: { items: Record<string, unknown> } };
  };
  assert.equal(gemini.type, 'OBJECT');
  assert.equal('additionalProperties' in gemini.properties.verdicts.items, false);
  assert.ok(!JSON.stringify(gemini).includes('maxLength'));
});

test('the items are blind: the judge prompt never names the generating model or a control', () => {
  assert.equal(items.length, 120);
  assert.equal(new Set(items.map(i => i.id)).size, 120);
  assert.equal(items.filter(i => i.control).length, 20);
  const prompt = judgePrompt(items);
  for (const word of ['qwen', 'control', '"model"', 'queryId']) assert.ok(!prompt.includes(word), word);
  for (const i of items) assert.ok(i.quotes.length > 0 && i.quotes.every(q => q.quote.length >= 10), i.id);
});

test('the judge network guard denies everything but Ollama, the lab database and the Gemini API', () => {
  const script = `
    const out = [];
    for (const u of ['https://example.com/', 'http://generativelanguage.googleapis.com/', 'http://127.0.0.1:8080/'])
      try { await fetch(u); out.push('allowed ' + u); } catch (e) { out.push(e.message.includes('DENIED') ? 'denied' : 'error ' + e.message); }
    console.log(JSON.stringify(out));`;
  const run = spawnSync(
    process.execPath,
    ['--import', './scripts/judge-egress.mjs', '--input-type=module', '-e', script],
    {
      encoding: 'utf8',
    },
  );
  assert.deepEqual(JSON.parse(run.stdout.trim()), ['denied', 'denied', 'denied']);
});

const recordings = loadJudgeRecordings();
test(
  'recorded judge replies match the current items and prompt',
  { skip: !recordings.length && 'no judge recording yet' },
  () => {
    for (const r of recordings) {
      const { verdicts, issues } = replayVerdicts(r, items);
      assert.deepEqual(issues, [], r.manifest.judge);
      assert.ok(verdicts.size > 0, r.manifest.judge);
      for (const v of verdicts.values() as Iterable<Verdict>) assert.ok(items.some(i => i.id === v.id));
    }
  },
);

test(
  'the human labels cover exactly the fixed labelling subset',
  { skip: !existsSync(LABELS_FILE) && 'no human labels yet' },
  () => {
    const labelled = Object.keys((JSON.parse(readFileSync(LABELS_FILE, 'utf8')) as { labels: object }).labels).sort();
    assert.deepEqual(
      labelled,
      labelSubset(items)
        .map(i => i.id)
        .sort(),
    );
  },
);

test('the labelling subset has 16 real items per model and 8 controls', () => {
  const subset = labelSubset(items);
  assert.equal(subset.length, 40);
  assert.equal(subset.filter(i => i.control).length, 8);
  for (const m of new Set(items.map(i => i.model)))
    assert.equal(subset.filter(i => !i.control && i.model === m).length, 16);
});

test(
  'the agreement report replays to the committed evidence',
  { skip: !existsSync(LABELS_FILE) && 'no human labels yet' },
  () => {
    assert.deepEqual(judgeReport(), JSON.parse(readFileSync(REPORT_FILE, 'utf8')));
  },
);

test('the Gemini client sends the key only in its header, retries an overload and a per-minute limit, and stops on a daily one', async () => {
  const { GeminiProvider, QuotaExhausted } = await import('../scripts/llm-judge/gemini.ts');
  const original = globalThis.fetch;
  const seen: { url: string; key: string | null; body: string }[] = [];
  const replies: [number, unknown][] = [
    [503, { error: { message: 'The model is overloaded.' } }],
    [429, { error: { message: 'Quota exceeded per minute', details: [{ retryDelay: '0s' }] } }],
    [
      200,
      {
        candidates: [
          {
            content: { parts: [{ text: 'thinking…', thought: true }, { text: '{"verdicts":[]}' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3 },
        modelVersion: 'synthetic-001',
      },
    ],
    [429, { error: { message: 'Quota exceeded for requests per day' } }],
  ];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, key: new Headers(init.headers).get('x-goog-api-key'), body: String(init.body) });
    const [status, body] = replies.shift()!;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  try {
    const gemini = new GeminiProvider('synthetic-model', 'synthetic-key-123', 4096, 1);
    const g = await gemini.generate('Judge this.', { type: 'object' });
    assert.equal(g.text, '{"verdicts":[]}');
    assert.equal(g.digest, 'synthetic-001');
    assert.equal(seen.length, 3, 'one retry after the overload and one after the per-minute limit');
    await assert.rejects(gemini.generate('Again.'), QuotaExhausted);
    for (const s of seen) {
      assert.equal(s.key, 'synthetic-key-123');
      assert.ok(
        !s.url.includes('synthetic-key-123') && !s.body.includes('synthetic-key-123'),
        'key only in the header',
      );
      assert.match(
        s.url,
        /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/synthetic-model:generateContent$/,
      );
    }
    assert.match(seen[0]!.body, /"responseSchema":\{"type":"OBJECT"\}/);
    assert.throws(() => new GeminiProvider('../evil', 'k'));
    assert.throws(() => new GeminiProvider('ok-model', ''));
  } finally {
    globalThis.fetch = original;
  }
});
