# End-to-end RAG evaluation: answers, not just retrieval

The [retrieval golden set](retrieval-golden.md) measures whether search finds the right runbook. A user never sees
search results alone: they see an answer. This evaluation sends every golden question through the production answer
path, `Rag.answer`, and scores what comes out:

```text
question → retrieval (top 3, recorded embeddings) → prompt → model → JSON contract → citation validator → answer
```

Nothing is mocked except where the model's words come from. CI replays answers that Qwen3 8B and 14B wrote on the
desktop, so no model runs in CI.

## What is scored (`scripts/rag-eval/rag-eval.ts`)

Each of the 67 questions of golden set v2 (54 answerable, 13 with no answer in the workspace) ends in one outcome:
an accepted `draft`, `abstain`, `refusal`, `no_sources` (nothing ranked high enough, so the model is not called), or
`rejected` (the validator refused what the model wrote, with its reason).

| Metric | Meaning |
| --- | --- |
| **Correct** | Answerable: an accepted draft that cites the answering runbook. No answer: no accepted draft. Reported with a Wilson 95% interval. |
| **Evidence quoted** | The draft quotes the exact evidence span the golden set expects. |
| **Missed with source** | The answering runbook was among the sources the model saw, yet no draft cited it: a generation failure, not a retrieval one. |
| **Citation precision** | Share of citations in accepted drafts that point to a relevant runbook. |
| **No-answer accepted drafts** | Drafts accepted for questions the corpus cannot answer: the hallucination that got through. |
| **Rejected by** | How often the validator stopped the model, by reason (`model_grounding_invalid`, `model_schema_invalid`, …). |

Breakdowns by split (development and held-out), query type and language are included.

### The trivial baseline

`topSourceBaseline` always answers by quoting the first sentence of the top-ranked source. It never abstains and
needs no model. On golden set v2 it scores **53/67 correct** but accepts drafts for **11 of 13** questions that have
no answer. Retrieval alone gets most answerable questions right, so the real question is whether a model beats this
baseline, above all by abstaining when it should. Every report puts the model next to it.

## Record once, replay everywhere

Runbook, chunk and version ids are random UUIDs, different on every run, and both the prompt and the model's
citations contain them. The recording stores the prompt hash and the reply with each UUID replaced by a token in order
of first appearance (`⟦id1⟧`, `⟦id2⟧`, …). On replay the tokens map back to the new ids. A UUID the model made up stays
as written, so the validator rejects it on replay exactly as it did live. A test records with one database and replays
into a fresh one with different ids, and the scores must match.

If the corpus, the queries, the embeddings, the prompt or the retrieval change, a prompt hash stops matching and the
replay fails, asking for a new recording.

The evaluation always runs on PGlite, also in CI where the other integration tests use native PostgreSQL. The prompt
carries each source's cosine score, and its last digits differ between pgvector on the two engines: the first CI replay
of the desktop recording on native PostgreSQL failed on exactly that, while ranks were identical. Record and replay
therefore share one engine.

## Recording on the desktop (Windows)

Uses the same `.env` as the model contrast (`OLLAMA_MODEL`, `OLLAMA_DIGEST`, `OLLAMA_EXPECTED_VERSION`) and
`qwen3:14b-q4_K_M` as the second model (`CONTRAST_MODEL` to change it, `--only-pinned` for the 8B alone). About 10
minutes for both models on an RTX 4070 Ti SUPER.

```powershell
git pull
npm ci --ignore-scripts
npm run rag:eval:record
npm run rag:eval
git add tests/fixtures/rag-eval-v1 evidence/rag-eval-*.json
git commit -m "evidence: record end-to-end RAG answers, Qwen3 8B and 14B"
git push
```

## Results of the first recording (2026-12-01)

Ollama 0.40.3 on an RTX 4070 Ti SUPER, `qwen3:8b-q4_K_M` and `qwen3:14b-q4_K_M`, prompt `runbook-grounded-v1`.
Reports: [`evidence/rag-eval-qwen3-8b-q4-K-M.json`](../evidence/rag-eval-qwen3-8b-q4-K-M.json),
[`evidence/rag-eval-qwen3-14b-q4-K-M.json`](../evidence/rag-eval-qwen3-14b-q4-K-M.json).

| 67 questions | Top-source baseline | Qwen3 8B | Qwen3 14B |
| --- | --- | --- | --- |
| Correct (95% CI) | 53 (0.68–0.87) | 50 (0.63–0.84) | **57 (0.75–0.92)** |
| Held-out correct | — | 28 / 36 | 31 / 36 |
| Answerable: grounded draft | 51 / 54 | 37 / 54 | 44 / 54 |
| Answerable: expected evidence quoted | 6 / 54 | 36 / 54 | 42 / 54 |
| Answer runbook among the sources shown | 53 / 54 | 53 / 54 | 53 / 54 |
| Citation precision | 0.94 | 0.91 | **1.00** |
| No-answer: accepted drafts | **11 / 13** | **0 / 13** | **0 / 13** |
| Rejected by the validator | 0 | 16 (13 truncated, 3 invalid citation) | 9 (8 truncated, 1 invalid citation) |

**Finding: retrieval is rarely the bottleneck, and almost every miss is a refusal, not a wrong answer.** The
answering runbook was among the sources shown in 53 of 54 answerable questions. With the right source shown, the 8B's
16 misses were all rejections by the contract or citation validator; the 14B's 9 were 8 rejections and 1 abstention
(`q31`). The only accepted draft that did not cite the answering runbook is the 8B on `q06`, the one question where
retrieval did not show it: a hard negative, answered from the similar runbook `r10` with a valid quote. The citation
check proves a quote exists in a source, not that the source answers the question; that gap is what the next block
(a calibrated judge) is for.

**Finding: the models beat the baseline where it matters.** The baseline looks competitive on answerable questions
because retrieval is good, but it answers 11 of 13 questions that have no answer. Both models abstained on all 13,
and they quote the evidence the golden set expects (36 and 42 times against 6).

**Finding: most rejections are an output budget, not a reasoning error.** 13 of the 8B's 16 rejections and 8 of the
14B's 9 are `model_truncated`: the reply hit `num_predict` (768 tokens with a schema) before the JSON closed, and the
parser refused the partial answer. The 8B is also weak on cross-lingual questions (2 of 8, against 5 of 8 for the 14B).

**Next experiment:** raise the output budget and measure whether the truncated answers come back without new
unsupported citations, the same one-variable ablation as the agent prompts. The product keeps 768 tokens; the lab
records the variant on the desktop:

```powershell
git pull
npm run rag:eval:record -- --output-tokens 1536
npm run rag:eval
```

It writes `recording-<model>-out1536.json` and `evidence/rag-eval-<model>-out1536.json` next to the product run, and CI
replays both.

## Ablation: 1536-token output budget (2026-12-01)

Same machine, runtime, models, questions and prompt; only `num_predict` for structured output changes, 768 → 1536
(lab variant `out1536`; the product keeps 768).

| 67 questions | 8B · 768 | 8B · 1536 | 14B · 768 | 14B · 1536 |
| --- | --- | --- | --- | --- |
| Correct (95% CI) | 50 (0.63–0.84) | **63 (0.86–0.98)** | 57 (0.75–0.92) | **64 (0.88–0.99)** |
| Held-out correct | 28 / 36 | 34 / 36 | 31 / 36 | 35 / 36 |
| Rejected: truncated | 13 | **0** | 8 | **0** |
| Rejected: invalid citation | 3 | 3 | 1 | 2 |
| Cross-lingual correct | 2 / 8 | **8 / 8** | 5 / 8 | **8 / 8** |
| Citation precision | 0.91 | 0.90 | 1.00 | 0.96 |
| No-answer: accepted drafts | 0 / 13 | 0 / 13 | 0 / 13 | 0 / 13 |

**Finding: the output budget, not the model, was the main failure.** Raising it removed every truncation and moved
both models well above the trivial baseline (53). The 8B gained the most (+13), mainly on cross-lingual questions,
whose longer Spanish answers had hit the budget. With the budget fixed, the 8B is within one question of the 14B.

**What did not get worse:** both models still accepted no draft for any of the 13 questions without an answer, and
invalid citations stayed rare (3 and 2), all rejected by the validator. The 14B's citation precision fell from 1.00 to
0.96: longer answers cite a related runbook more often, which the deterministic checks cannot judge and the
[calibrated judge](llm-judge.md) is meant to.

**Decision:** recommend 1536 tokens for structured RAG answers. Changing the product default is a separate change with
its own review (latency and the 32 KiB response cap); the lab evidence is the case for it.

## Tests (`tests/rag-eval.integration.test.ts`)

- Canonical ids round-trip; invented ids survive unchanged.
- An abstaining model never produces a draft.
- A model that invents quotes has every answer rejected by the citation validator.
- The trivial baseline is grounded exactly when retrieval ranked the answer first; its recording replays into a fresh
  database with identical scores.
- A rejected answer still records the sources the model was shown.
- Each committed recording replays to its committed report. `npm run rag:eval:report` rebuilds the reports from the
  recordings when the scoring changes.

## Limitations

- 67 synthetic questions, one recording per model at temperature 0: intervals are wide.
- The checks are deterministic. Whether a claim says what its quote supports is not judged here.
- Retrieval is fixed to the recorded embeddings, so this measures generation on top of one retrieval configuration.
