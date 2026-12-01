// Records the end-to-end RAG evaluation on the desktop (docs/rag-eval.md).
//   npm run rag:eval:record                              (product output budget, 768 tokens)
//   npm run rag:eval:record -- --output-tokens 1536      (lab ablation, recorded as variant out1536)
// Answers every question of retrieval golden set v2 through the production answer path (Rag.answer) with the pinned
// Qwen3 8B from .env, then with CONTRAST_MODEL (default qwen3:14b-q4_K_M), both through the production Ollama
// provider (temperature 0, seed 42, thinking off). Retrieval uses the committed golden embeddings, so the model is
// the only live component. Writes, per model:
//   tests/fixtures/rag-eval-v1/recording-<model>.json   canonical prompt hashes + model replies (commit it)
//   evidence/rag-eval-<model>.json                      the scored report (commit it)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { config } from '../../apps/api/src/config.ts';
import { OllamaProvider, OUTPUT_BUDGET, type TextProvider } from '../../apps/api/src/local-model.ts';
import { RAG_PROMPT_VERSION } from '../../apps/api/src/rag.ts';
import {
  goldenSha256,
  RAG_EVAL_DIR,
  RAG_EVAL_SET,
  ragReport,
  recordingFile,
  recordingProvider,
  reportFile,
  runRagEval,
  score,
  topSourceBaseline,
  type RagRecording,
  type RecordedAnswer,
} from './rag-eval.ts';

const settings = config({ ...process.env, AI_ENABLED: 'true' });
if (settings.NODE_ENV === 'production' || settings.LAB_MODE !== 'true')
  throw new Error('Owned nonproduction AI lab only');
const expected = process.env.OLLAMA_EXPECTED_VERSION;
if (!expected) throw new Error('Set OLLAMA_EXPECTED_VERSION to the exact Ollama runtime you are recording with');
const get = async (path: string) => {
  const response = await fetch(new URL(path, settings.OLLAMA_URL), {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Ollama is not reachable on the configured loopback URL');
  return response.json() as Promise<unknown>;
};
const runtime = ((await get('/api/version')) as { version: string }).version;
if (runtime !== expected) throw new Error(`Ollama ${runtime} is running but OLLAMA_EXPECTED_VERSION is ${expected}`);
const installed = ((await get('/api/tags')) as { models: { name: string; digest: string }[] }).models.map(m => ({
  name: m.name,
  digest: m.digest.startsWith('sha256:') ? m.digest : 'sha256:' + m.digest,
}));
const pinned = installed.find(m => m.name === settings.OLLAMA_MODEL);
if (!pinned || pinned.digest !== settings.OLLAMA_DIGEST)
  throw new Error(`${settings.OLLAMA_MODEL} is not installed with the OLLAMA_DIGEST pinned in .env`);
const contrastName = process.env.CONTRAST_MODEL ?? 'qwen3:14b-q4_K_M';
const contrast = installed.find(m => m.name === contrastName);
if (!contrast) throw new Error(`${contrastName} is not installed: run \`ollama pull ${contrastName}\` first`);
if (process.env.CONTRAST_DIGEST && process.env.CONTRAST_DIGEST !== contrast.digest)
  throw new Error(`${contrastName} digest ${contrast.digest} differs from CONTRAST_DIGEST`);
const only = process.argv.includes('--only-pinned');
// Lab ablation: the structured output budget (product default 768 tokens). A raised budget records as its own variant.
const budgetFlag = process.argv.indexOf('--output-tokens');
const outputTokens = budgetFlag >= 0 ? Number(process.argv[budgetFlag + 1]) : OUTPUT_BUDGET.structured;
const variant = outputTokens === OUTPUT_BUDGET.structured ? undefined : `out${outputTokens}`;
const models = only ? [pinned] : [pinned, contrast];

let hardware = 'unknown';
try {
  hardware = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], {
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 4096,
  })
    .trim()
    .split('\n')[0]!
    .trim();
} catch {
  hardware = 'no NVIDIA GPU reported';
}

const scoreAll = (run: Awaited<ReturnType<typeof runRagEval>>) =>
  run.results.map(r =>
    score(
      r,
      run.queries.find(q => q.id === r.id)!,
    ),
  );
// The eval egress guard (scripts/eval-egress.mjs) allows only Ollama and the lab's disposable database port, 55446.
// Each run starts and closes its own PGlite database on that port, one after another.
const DB_PORT = 55446;
const baseline = scoreAll(await runRagEval(() => topSourceBaseline, DB_PORT));
mkdirSync(RAG_EVAL_DIR, { recursive: true });
for (const model of models) {
  const ollama = new OllamaProvider(
    {
      ...settings,
      // Lab-only: the product's model allowlist stays at the 8B; the contrast model is pinned by digest here instead.
      OLLAMA_MODEL: model.name as typeof settings.OLLAMA_MODEL,
      OLLAMA_DIGEST: model.digest,
      AI_TIMEOUT_MS: 120000,
    },
    { structuredOutputTokens: outputTokens },
  );
  const live: TextProvider = {
    async generate(text, format) {
      const result = await ollama.generate(text, format);
      if (result.runtime !== expected) throw new Error('Runtime changed during the recording');
      return result;
    },
  };
  const answers: RecordedAnswer[] = [];
  const started = Date.now();
  const run = await runRagEval(current => {
    const recorder = recordingProvider(live, current, answers);
    return {
      async generate(text, format) {
        const result = await recorder.generate(text, format);
        console.log(`${model.name}  ${current()}  ${Math.round(result.latencyMs)} ms`);
        return result;
      },
    };
  }, DB_PORT);
  const manifest: RagRecording['manifest'] = {
    version: 'rag-eval-v1',
    golden: RAG_EVAL_SET,
    goldenSha256: goldenSha256(),
    ragPrompt: RAG_PROMPT_VERSION,
    model: model.name,
    digest: model.digest,
    runtime,
    options: `temperature 0, seed 42, think false, num_ctx 4096, num_predict ${outputTokens} with format`,
    ...(variant ? { variant, structuredOutputTokens: outputTokens } : {}),
    recordedAt: new Date().toISOString(),
    hardware,
  };
  writeFileSync(recordingFile(model.name, variant), JSON.stringify({ manifest, answers }, null, 2) + '\n');
  const report = ragReport(scoreAll(run), manifest, baseline);
  writeFileSync(reportFile(model.name, variant), JSON.stringify(report, null, 2) + '\n');
  const o = report.overall;
  console.log(
    `${model.name}${variant ? ' ' + variant : ''}: ${o.correct}/${o.questions} correct (baseline ${report.baseline.correct}), ` +
      `no-answer accepted drafts ${o.noAnswer.acceptedDraft}/${o.noAnswer.n}, rejected ${JSON.stringify(o.rejectedBy)}, ` +
      `${Math.round((Date.now() - started) / 1000)} s`,
  );
}
console.log('Next: run `npm run rag:eval`, then commit tests/fixtures/rag-eval-v1/ and evidence/rag-eval-*.json.');
