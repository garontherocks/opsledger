// End-to-end RAG evaluation (docs/rag-eval.md): every golden-set question goes through the production answer path
// (Rag.answer: retrieval, prompt, model, citation validator) on PostgreSQL + pgvector. Embeddings come from the
// golden-set recording; model answers are recorded on the desktop and replayed in CI, so no model runs in CI.
//
// The retrieval golden set measures whether the right runbook is found. This measures what happens next: does the
// answer cite the right runbook and the expected evidence, does the system abstain when there is no answer, and how
// often the citation validator has to reject what the model wrote.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { config } from '../../apps/api/src/config.ts';
import { HttpError } from '../../apps/api/src/errors.ts';
import type { Generation, TextProvider } from '../../apps/api/src/local-model.ts';
import { Rag, RAG_MIN_SCORE, RAG_PROMPT_VERSION } from '../../apps/api/src/rag.ts';
import { testDatabase } from '../../tests/database.ts';
import { seedLab, NORTH } from '../seed.ts';
import { wilson } from '../model-contrast/contrast.ts';
import {
  contentSha256,
  goldenDir,
  loadGolden,
  replayProvider as embeddingReplay,
  type Query,
} from '../retrieval-golden/golden.ts';
import { indexCorpus } from '../retrieval-golden/index-corpus.ts';

export const RAG_EVAL_DIR = 'tests/fixtures/rag-eval-v1';
/** The golden set the answers are generated for: v2 holds identifier queries and in-domain no-answer questions. */
export const RAG_EVAL_SET = 'v2' as const;
export const SECRET = 'rag-eval-synthetic-secret-'.padEnd(40, 'x');

export const slug = (model: string) => model.replace(/[^a-z0-9.]+/gi, '-').replace(/-+$/, '');
/** A lab variant of the answer path, e.g. `out1536` for a raised structured output budget; none for the product. */
const suffix = (variant?: string) => (variant ? `-${variant}` : '');
export const recordingFile = (model: string, variant?: string) =>
  `${RAG_EVAL_DIR}/recording-${slug(model)}${suffix(variant)}.json`;
export const reportFile = (model: string, variant?: string) =>
  `evidence/rag-eval-${slug(model)}${suffix(variant)}.json`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// --- Stable identities -------------------------------------------------------------------------------------------
// Runbook, chunk and version ids are random UUIDs, different on every run. The prompt and the model's citations
// contain them, so both are stored with each UUID replaced by a token numbered in order of first appearance in the
// prompt. The same question over the same index yields the same canonical prompt on any machine.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function canonicalIds(prompt: string) {
  const table = new Map<string, string>();
  for (const id of prompt.match(UUID) ?? [])
    if (!table.has(id.toLowerCase())) table.set(id.toLowerCase(), `id${table.size + 1}`);
  const encode = (text: string) =>
    text.replace(UUID, id => {
      const token = table.get(id.toLowerCase());
      return token ? `⟦${token}⟧` : id; // a UUID the model invented stays as written: the validator must reject it
    });
  const reverse = new Map([...table].map(([id, token]) => [token, id]));
  const decode = (text: string) => text.replace(/⟦(id\d+)⟧/g, (all, token: string) => reverse.get(token) ?? all);
  return { prompt: encode(prompt), encode, decode };
}

// --- Recording and replay ----------------------------------------------------------------------------------------

export type RecordedAnswer = {
  query: string;
  promptHash: string;
  /** Model output with prompt UUIDs replaced by tokens; null when the provider failed. */
  text: string | null;
  error?: string;
  promptTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
  truncated: boolean;
};
export type RagRecording = {
  manifest: {
    version: 'rag-eval-v1';
    golden: typeof RAG_EVAL_SET;
    goldenSha256: string;
    ragPrompt: string;
    model: string;
    digest: string;
    runtime: string;
    options: string;
    /** Set for lab variants; absent for the product configuration. */
    variant?: string;
    structuredOutputTokens?: number;
    recordedAt: string;
    hardware: string;
    synthetic?: boolean;
  };
  answers: RecordedAnswer[];
};

/** Hash of everything an answer depends on besides the model: corpus, queries and recorded embeddings. */
export function goldenSha256() {
  const dir = goldenDir(RAG_EVAL_SET);
  return sha256(
    ['corpus.json', 'queries.json', 'embeddings.json'].map(f => contentSha256(readFileSync(`${dir}/${f}`))).join(''),
  );
}

export function loadRagRecording(file: string): RagRecording | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RagRecording;
  } catch {
    return null;
  }
}

/** Wraps a live provider: records every call for `current().query` in canonical form. */
export function recordingProvider(inner: TextProvider, current: () => string, sink: RecordedAnswer[]): TextProvider {
  return {
    async generate(prompt, format) {
      const ids = canonicalIds(prompt);
      const base = { query: current(), promptHash: sha256(ids.prompt) };
      try {
        const g = await inner.generate(prompt, format);
        sink.push({
          ...base,
          text: ids.encode(g.text),
          promptTokens: g.promptTokens,
          outputTokens: g.outputTokens,
          latencyMs: g.latencyMs,
          truncated: g.truncated,
        });
        return g;
      } catch (error) {
        const code = error instanceof HttpError ? error.code : 'provider_error';
        sink.push({
          ...base,
          text: null,
          error: code,
          promptTokens: null,
          outputTokens: null,
          latencyMs: 0,
          truncated: false,
        });
        throw error;
      }
    },
  };
}

/** Serves the recorded answer of `current().query`; the canonical prompt must hash to the recorded one. */
export function replayingProvider(recording: RagRecording, current: () => string): TextProvider {
  return {
    async generate(prompt): Promise<Generation> {
      const answer = recording.answers.find(a => a.query === current());
      if (!answer) throw new Error(`no recorded answer for ${current()}`);
      const ids = canonicalIds(prompt);
      if (sha256(ids.prompt) !== answer.promptHash) throw new Error(`replay_prompt_mismatch for ${current()}`);
      if (answer.text === null) throw new HttpError(503, answer.error ?? 'provider_error', 'Recorded provider failure');
      return {
        text: ids.decode(answer.text),
        model: recording.manifest.model,
        digest: recording.manifest.digest,
        runtime: 'replay',
        promptTokens: answer.promptTokens,
        outputTokens: answer.outputTokens,
        latencyMs: answer.latencyMs,
        truncated: answer.truncated,
      };
    },
  };
}

// --- The run ----------------------------------------------------------------------------------------------------

export type Outcome = 'draft' | 'abstain' | 'refusal' | 'no_sources' | 'rejected' | 'error';
export type Citation = { runbook: string; quote: string };
export type AnswerResult = {
  id: string;
  split: Query['split'];
  type: string;
  lang: Query['lang'];
  answerable: boolean;
  /** Golden ids of the runbooks the answer was generated from, in rank order. */
  sources: string[];
  outcome: Outcome;
  /** Validator or provider error code when the answer was rejected. */
  code?: string;
  claims: { kind: 'claim' | 'nextStep'; text: string; citations: Citation[] }[];
  /** Model-written reasons for abstaining (shown to the human reviewer). */
  unknowns: string[];
};

/**
 * Indexes the golden corpus, then asks every golden question through Rag.answer as the North reporter.
 * `provider` is called with `current()` set to the question being answered.
 */
/** `port` 0 (the default) picks a free port; the desktop recording passes 55446, the one its network guard allows. */
export async function runRagEval(makeProvider: (current: () => string) => TextProvider, port = 0) {
  const golden = loadGolden(goldenDir(RAG_EVAL_SET));
  const embeddings = golden.recording;
  if (!embeddings) throw new Error(`golden ${RAG_EVAL_SET} embeddings are not recorded`);
  // Always PGlite, on the desktop and in CI: the prompt carries cosine scores, and their last digits depend on the
  // database engine, so a recording replays only on the engine it was recorded with.
  const db = await testDatabase(port, { engine: 'pglite' });
  try {
    await seedLab(db.pool, crypto.randomUUID() + '-Pass9!');
    const { retrieval, goldenId } = await indexCorpus(db.pool, SECRET, golden.corpus, embeddingReplay(embeddings));
    const settings = config({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://localhost/test',
      AUTH_SECRET: SECRET,
      LAB_MODE: 'true',
      AI_ENABLED: 'true',
      EMBEDDINGS_ENABLED: 'true',
      OLLAMA_DIGEST: 'sha256:' + 'a'.repeat(64),
      EMBEDDING_DIGEST: embeddings.manifest.digest,
    });
    let currentQuery = '';
    const rag = new Rag(
      retrieval,
      settings,
      makeProvider(() => currentQuery),
    );
    const results: AnswerResult[] = [];
    for (const q of golden.queries.queries) {
      currentQuery = q.id;
      const base = { id: q.id, split: q.split, type: q.type, lang: q.lang, answerable: !q.noAnswer };
      try {
        const answer = await rag.answer('north-reporter', NORTH, { question: q.q }, crypto.randomUUID());
        const runbookOf = new Map(answer.sources.map(s => [s.chunkId, goldenId.get(s.runbookId) ?? 'unknown']));
        const outcome: Outcome = answer.model === 'not-called' ? 'no_sources' : answer.content.status;
        results.push({
          ...base,
          sources: answer.sources.map(s => goldenId.get(s.runbookId) ?? 'unknown'),
          outcome,
          claims: [
            ...answer.content.claims.map(c => ({ ...c, kind: 'claim' as const })),
            ...answer.content.nextSteps.map(c => ({ ...c, kind: 'nextStep' as const })),
          ].map(c => ({
            kind: c.kind,
            text: c.text,
            citations: c.citations.map(x => ({ runbook: runbookOf.get(x.chunkId) ?? 'unknown', quote: x.quote })),
          })),
          unknowns: answer.content.unknowns,
        });
      } catch (error) {
        if (!(error instanceof HttpError)) throw error; // replay mismatches and bugs fail the run
        const rejected = error.code.startsWith('model_') && error.code !== 'model_unavailable';
        // A rejected answer returns no sources, but the model was shown some. Repeat the answer path's own search
        // (top 3, score >= 0.2) so retrieval and generation failures can still be told apart.
        const shown = (await retrieval.search('north-reporter', NORTH, { q: q.q.slice(0, 200), limit: 3 })).filter(
          h => h.score >= RAG_MIN_SCORE,
        );
        results.push({
          ...base,
          sources: shown.map(h => goldenId.get(h.runbookId) ?? 'unknown'),
          outcome: rejected ? 'rejected' : 'error',
          code: error.code,
          claims: [],
          unknowns: [],
        });
      }
    }
    return { results, queries: golden.queries.queries };
  } finally {
    await db.close();
  }
}

// --- Trivial baseline -------------------------------------------------------------------------------------------

/**
 * A model that always answers by quoting the first sentence of the top-ranked source. It scores well wherever
 * retrieval does and never abstains, so a real model has to beat it, above all on questions without an answer.
 */
export const topSourceBaseline: TextProvider = {
  async generate(prompt) {
    const { sources } = JSON.parse(prompt.slice(prompt.indexOf('\nSOURCES\n') + 9)) as {
      sources: { chunkId: string; text: string }[];
    };
    const top = sources[0]!;
    return {
      text: JSON.stringify({
        status: 'draft',
        claims: [
          {
            text: 'The top-ranked runbook answers this.',
            citations: [{ chunkId: top.chunkId, quote: top.text.split(/(?<=\.)\s/)[0]!.slice(0, 300) }],
          },
        ],
        nextSteps: [],
        unknowns: [],
      }),
      model: 'top-source-baseline',
      digest: 'none',
      runtime: 'deterministic',
      promptTokens: null,
      outputTokens: null,
      latencyMs: 0,
      truncated: false,
    };
  },
};

// --- Scoring ----------------------------------------------------------------------------------------------------

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
/** A quote supports the expected evidence when one contains the other (quotes are verbatim source spans). */
export const quotesEvidence = (quote: string, evidence: string) =>
  normalize(quote).includes(normalize(evidence)) || normalize(evidence).includes(normalize(quote));

export type Scored = AnswerResult & {
  answerRunbook: string | null;
  /** The answering runbook was among the sources the model saw. */
  answerRetrieved: boolean;
  citesAnswer: boolean;
  citesEvidence: boolean;
  relevantCitations: number;
  totalCitations: number;
  /** Answerable: an accepted draft citing the answering runbook. No answer: no accepted draft. */
  correct: boolean;
};

export function score(result: AnswerResult, query: Query): Scored {
  const answer = query.relevant?.find(r => r.grade === 2) ?? null;
  const relevant = new Set((query.relevant ?? []).map(r => r.runbook));
  const citations = result.outcome === 'draft' ? result.claims.flatMap(c => c.citations) : [];
  const citesAnswer = !!answer && citations.some(c => c.runbook === answer.runbook);
  const citesEvidence =
    !!answer && citations.some(c => c.runbook === answer.runbook && quotesEvidence(c.quote, answer.evidence));
  return {
    ...result,
    answerRunbook: answer?.runbook ?? null,
    answerRetrieved: !!answer && result.sources.includes(answer.runbook),
    citesAnswer,
    citesEvidence,
    relevantCitations: citations.filter(c => relevant.has(c.runbook)).length,
    totalCitations: citations.length,
    correct: result.answerable ? result.outcome === 'draft' && citesAnswer : result.outcome !== 'draft',
  };
}

const rate = (k: number, n: number) => (n ? Math.round((k / n) * 1000) / 1000 : null);
const count = <T>(list: T[], f: (x: T) => boolean) => list.filter(f).length;
const tally = (list: string[]) =>
  Object.fromEntries([...new Set(list)].sort().map(k => [k, list.filter(x => x === k).length]));

export function metrics(scored: Scored[]) {
  const answerable = scored.filter(s => s.answerable),
    noAnswer = scored.filter(s => !s.answerable);
  const drafts = answerable.filter(s => s.outcome === 'draft');
  const retrieved = answerable.filter(s => s.answerRetrieved);
  const correct = count(scored, s => s.correct);
  const citations = drafts.reduce((n, s) => n + s.totalCitations, 0);
  return {
    questions: scored.length,
    correct,
    correctRate: rate(correct, scored.length),
    correctInterval: wilson(correct, scored.length),
    outcomes: tally(scored.map(s => s.outcome)),
    answerable: {
      n: answerable.length,
      /** Accepted drafts citing the answering runbook. */
      grounded: count(answerable, s => s.correct),
      /** ...and quoting the expected evidence span. */
      evidenceQuoted: count(answerable, s => s.citesEvidence),
      /** Answer runbook was retrieved, yet the system did not produce a draft citing it. */
      missedWithSource: count(retrieved, s => !s.correct),
      retrieved: retrieved.length,
      /** Share of citations in accepted drafts that point to a relevant runbook. */
      citationPrecision: rate(
        drafts.reduce((n, s) => n + s.relevantCitations, 0),
        citations,
      ),
      abstained: count(answerable, s => s.outcome === 'abstain' || s.outcome === 'refusal'),
      rejected: count(answerable, s => s.outcome === 'rejected'),
    },
    noAnswer: {
      n: noAnswer.length,
      abstained: count(noAnswer, s => s.outcome !== 'draft' && s.outcome !== 'rejected' && s.outcome !== 'error'),
      /** A draft accepted for a question the corpus cannot answer. */
      acceptedDraft: count(noAnswer, s => s.outcome === 'draft'),
      rejected: count(noAnswer, s => s.outcome === 'rejected'),
    },
    /** How often the validator stopped what the model wrote, by reason. */
    rejectedBy: tally(scored.filter(s => s.outcome === 'rejected').map(s => s.code ?? 'unknown')),
  };
}

export function ragReport(scored: Scored[], recording: RagRecording['manifest'], baseline: Scored[]) {
  const by = (key: 'split' | 'type' | 'lang') =>
    Object.fromEntries(
      [...new Set(scored.map(s => s[key]))].sort().map(v => {
        const group = scored.filter(s => s[key] === v);
        return [v, { n: group.length, correct: count(group, s => s.correct) }];
      }),
    );
  return {
    dataset: `retrieval-golden-${RAG_EVAL_SET}`,
    ragPrompt: RAG_PROMPT_VERSION,
    recording,
    method:
      'Every golden question through Rag.answer (production retrieval top 3, prompt, model and citation validator) as the North reporter. Embeddings and model answers recorded on the desktop and replayed. Correct: answerable questions get an accepted draft that cites the answering runbook; no-answer questions get no accepted draft.',
    overall: metrics(scored),
    /** The same questions answered by topSourceBaseline: what retrieval alone would score. */
    baseline: metrics(baseline),
    development: metrics(scored.filter(s => s.split === 'development')),
    heldOut: metrics(scored.filter(s => s.split === 'held-out')),
    byType: by('type'),
    byLanguage: by('lang'),
    results: scored.map(s => ({
      id: s.id,
      split: s.split,
      type: s.type,
      lang: s.lang,
      sources: s.sources,
      outcome: s.outcome,
      ...(s.code ? { code: s.code } : {}),
      answerRetrieved: s.answerRetrieved,
      citesAnswer: s.citesAnswer,
      citesEvidence: s.citesEvidence,
      correct: s.correct,
      claims: s.claims.length,
    })),
    limitations: [
      'Small synthetic corpus and one recording per model at temperature 0',
      'Deterministic checks only: whether a claim says what its quote supports is not judged here',
      'Retrieval is fixed to the recorded embeddings on PGlite; generation quality is measured on top of it',
    ],
  };
}
