// Records an LLM judge's verdicts on the labelling items (desktop; docs/llm-judge.md).
//   npm run judge:record -- --judge ollama                          (CONTRAST_MODEL, default qwen3:14b-q4_K_M)
//   npm run judge:record -- --judge gemini --model <id> [--rpm 5]   (GEMINI_API_KEY in .env, free tier)
// Options: --batch N items per call (default 10, the same for every judge so they are compared fairly).
// Resumable: verdicts are saved after every call, and a rerun with the same judge, model and batch only redoes the
// calls that have no reply yet. When the Gemini daily quota runs out it saves and stops; rerun the next day.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { config } from '../../apps/api/src/config.ts';
import { OllamaProvider, type TextProvider } from '../../apps/api/src/local-model.ts';
import { GeminiProvider, QuotaExhausted } from './gemini.ts';
import {
  batches,
  itemsSha256,
  JUDGE_DIR,
  JUDGE_INSTRUCTION,
  JUDGE_PROMPT_VERSION,
  judgePrompt,
  loadItems,
  parseVerdicts,
  sha256,
  verdictFile,
  verdictSchema,
  type JudgeRecording,
} from './judge.ts';

const { values } = parseArgs({
  options: {
    judge: { type: 'string' },
    model: { type: 'string' },
    batch: { type: 'string', default: '10' },
    rpm: { type: 'string', default: '5' },
  },
});
const batchSize = Number(values.batch);
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) throw new Error('--batch must be 1 to 10');
const items = loadItems();

let provider: TextProvider;
let manifestBase: Pick<JudgeRecording['manifest'], 'judge' | 'provider' | 'model' | 'modelVersion' | 'options'>;
let pauseMs = 0;
if (values.judge === 'ollama') {
  const settings = config({ ...process.env, AI_ENABLED: 'true' });
  if (settings.NODE_ENV === 'production' || settings.LAB_MODE !== 'true')
    throw new Error('Owned nonproduction AI lab only');
  const expected = process.env.OLLAMA_EXPECTED_VERSION;
  if (!expected) throw new Error('Set OLLAMA_EXPECTED_VERSION to the exact Ollama runtime you are recording with');
  const get = async (path: string) =>
    (await (await fetch(new URL(path, settings.OLLAMA_URL), { signal: AbortSignal.timeout(5000) })).json()) as unknown;
  const runtime = ((await get('/api/version')) as { version: string }).version;
  if (runtime !== expected) throw new Error(`Ollama ${runtime} is running but OLLAMA_EXPECTED_VERSION is ${expected}`);
  const name = values.model ?? process.env.CONTRAST_MODEL ?? 'qwen3:14b-q4_K_M';
  const tag = ((await get('/api/tags')) as { models: { name: string; digest: string }[] }).models.find(
    m => m.name === name,
  );
  if (!tag) throw new Error(`${name} is not installed`);
  const digest = tag.digest.startsWith('sha256:') ? tag.digest : 'sha256:' + tag.digest;
  // A batch of ten verdicts with reasons needs more than the product's 768-token structured budget.
  provider = new OllamaProvider(
    { ...settings, OLLAMA_MODEL: name as typeof settings.OLLAMA_MODEL, OLLAMA_DIGEST: digest, AI_TIMEOUT_MS: 120000 },
    { structuredOutputTokens: 2048 },
  );
  manifestBase = {
    judge: name,
    provider: 'ollama',
    model: name,
    modelVersion: digest,
    options: `Ollama ${runtime}, temperature 0, seed 42, think false, num_ctx 4096, num_predict 2048 with schema`,
  };
} else if (values.judge === 'gemini') {
  if (!values.model) throw new Error('--model is required for gemini, e.g. the id shown in AI Studio > Rate Limit');
  provider = new GeminiProvider(values.model, process.env.GEMINI_API_KEY ?? '');
  manifestBase = {
    judge: `gemini:${values.model}`,
    provider: 'gemini',
    model: values.model,
    modelVersion: '',
    options: 'Gemini API v1beta generateContent, temperature 0, responseSchema, maxOutputTokens 4096, free tier',
  };
  pauseMs = Math.ceil(60000 / Math.max(1, Number(values.rpm)));
} else throw new Error('--judge must be ollama or gemini');

const file = verdictFile(manifestBase.judge);
const manifest: JudgeRecording['manifest'] = {
  version: 'llm-judge-v1',
  ...manifestBase,
  prompt: JUDGE_PROMPT_VERSION,
  instructionSha256: sha256(JUDGE_INSTRUCTION),
  itemsSha256: itemsSha256(items),
  batch: batchSize,
  recordedAt: new Date().toISOString(),
};
let recording: JudgeRecording = { manifest, calls: [] };
if (existsSync(file)) {
  const previous = JSON.parse(readFileSync(file, 'utf8')) as JudgeRecording;
  const same = (['itemsSha256', 'instructionSha256', 'batch', 'model'] as const).every(
    k => previous.manifest[k] === manifest[k],
  );
  if (!same)
    throw new Error(`${file} was recorded with other items, prompt, batch or model; move it away to start over`);
  recording = previous;
  console.log(`resuming: ${previous.calls.filter(c => c.text !== null).length} calls already have a reply`);
}
mkdirSync(JUDGE_DIR, { recursive: true });
const save = () => writeFileSync(file, JSON.stringify(recording, null, 2) + '\n');

for (const batch of batches(items, batchSize)) {
  const ids = batch.map(i => i.id);
  const prompt = judgePrompt(batch);
  const index = recording.calls.findIndex(c => c.ids.join() === ids.join());
  if (index >= 0 && recording.calls[index]!.text !== null) continue;
  const call: JudgeRecording['calls'][number] = {
    ids,
    promptHash: sha256(prompt),
    text: null,
    inputTokens: null,
    outputTokens: null,
    latencyMs: 0,
  };
  try {
    const g = await provider.generate(prompt, verdictSchema(ids));
    Object.assign(call, {
      text: g.text,
      inputTokens: g.promptTokens,
      outputTokens: g.outputTokens,
      latencyMs: Math.round(g.latencyMs),
    });
    if (provider instanceof GeminiProvider) recording.manifest.modelVersion = provider.modelVersion;
    let status = 'ok';
    try {
      parseVerdicts(g.text, ids);
    } catch (error) {
      status = (error as Error).message.slice(0, 120);
    }
    console.log(`${manifest.judge}  ${ids[0]}…  ${call.latencyMs} ms  ${status}`);
  } catch (error) {
    if (error instanceof QuotaExhausted) {
      save();
      console.log(`Quota exhausted (${error.message}). Progress saved in ${file}; run the same command again later.`);
      process.exit(0);
    }
    call.error = (error as Error).message.split(':')[0]!.slice(0, 60);
    console.log(`${manifest.judge}  ${ids[0]}…  failed: ${call.error}`);
  }
  if (index >= 0) recording.calls[index] = call;
  else recording.calls.push(call);
  save();
  if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs));
}
const done = recording.calls.filter(c => c.text !== null).length;
console.log(`${manifest.judge}: ${done}/${batches(items, batchSize).length} calls with a reply. Saved ${file}.`);
console.log('Next: commit the verdicts file; Claude adds the agreement report once the labels are in.');
