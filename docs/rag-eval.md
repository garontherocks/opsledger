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

## Tests (`tests/rag-eval.integration.test.ts`)

- Canonical ids round-trip; invented ids survive unchanged.
- An abstaining model never produces a draft.
- A model that invents quotes has every answer rejected by the citation validator.
- The trivial baseline is grounded exactly when retrieval ranked the answer first; its recording replays into a fresh
  database with identical scores.
- Each committed recording replays to its committed report.

## Limitations

- 67 synthetic questions, one recording per model at temperature 0: intervals are wide.
- The checks are deterministic. Whether a claim says what its quote supports is not judged here.
- Retrieval is fixed to the recorded embeddings, so this measures generation on top of one retrieval configuration.
