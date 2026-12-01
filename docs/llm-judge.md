# Calibrated LLM judge: how far to trust a model that grades another model

The [RAG evaluation](rag-eval.md) checks answers deterministically: the contract, the citations, the abstentions.
Its citation validator proves that every quote exists verbatim in a source. It cannot tell whether the quote says
what the claim says, or whether the claim answers the question. In the first recording, the 8B answered `q06` from
a similar runbook with a perfectly valid quote, and a claim can quote the recovery *point* objective when the
question asked for the recovery *time* objective.

An LLM judge can grade that. Before trusting one, this measures it: two judges and one human label the same claims,
and the judges are scored against the human.

## The items (`tests/fixtures/llm-judge-v1/items.json`, `npm run judge:items`)

- **100 real items**: accepted claims and next steps from the committed RAG recordings, 50 per generating model, at
  most 3 per answer, sampled deterministically.
- **20 controls**: real claims paired with a sentence from an unrelated runbook. Their answer is known: not supported.
  They check the labeller's attention and give the judges guaranteed negatives.
- The labeller and the judges never see which model wrote an item or which items are controls.

Each item is graded twice:

| Question | Labels |
| --- | --- |
| Does the quote support the claim? | supported · partial (the claim adds a fact, number, step or condition) · unsupported |
| Does the claim answer the question? | yes · no (another topic or the wrong metric, even if true) |

## Human labels

Labelled blind on a private labelling page (one card per item, saved as each label is chosen), exported to
`tests/fixtures/llm-judge-v1/labels.json`. One labeller: agreement is measured against one person.

**Round 1 was discarded, caught by the controls.** The first pass labelled all 120 items in six minutes, about two
seconds a card, every item "supported" and "answers the question", the 20 controls included. Controls cite an
unrelated runbook, so 0 of 20 caught means the labels were not reading the quotes; they were not used. Round 2 labels
a fixed subset (`labelSubset`: 16 real items per generating model and 8 controls, 40 in all) with a note that hidden
controls exist. Judges still grade all 120 items; agreement is measured on the 40.

## Judges (`npm run judge:record`)

| Judge | Runs | Notes |
| --- | --- | --- |
| Qwen3 14B (`--judge ollama`) | Local Ollama, temperature 0, seed 42 | 2,048-token output budget for a batch of verdicts (lab only) |
| Gemini 3.5 Flash (`--judge gemini --model gemini-3.5-flash`) | Gemini API free tier (5 requests a minute, 20 a day for this model), temperature 0, `responseSchema` | Key in the desktop `.env` (`GEMINI_API_KEY`), sent only in the `x-goog-api-key` header |

Both judges get the same instruction (the labeller's criteria), the same batches of 10 items and a JSON schema that
allows exactly one verdict per item id. A reply with a missing, duplicate or unknown verdict counts as no verdict
for its batch. Gemini 503 and 500 responses (overload) are retried after 15, 30 and 60 seconds. Gemini 3.8 Flash was
the first choice; it answered 503 for two hours on the free tier, so the judge is Gemini 3.5 Flash.

The recording runs under `scripts/judge-egress.mjs`: like the eval guard it allows the local model and the lab
database, and adds exactly one remote host, the Gemini API over HTTPS. Free-tier quotas change without notice, so the
recording is resumable: each reply is saved as it arrives, a rerun only redoes calls without a reply, and a daily
quota error saves and stops.

```powershell
git pull
npm run judge:record -- --judge ollama
npm run judge:record -- --judge gemini --model gemini-3.5-flash
git add tests/fixtures/llm-judge-v1/verdicts-*.json
git commit -m "evidence: record LLM judge verdicts"
```

## Agreement (`evidence/llm-judge.json`, `npm run judge:report`)

Per judge, against the human labels (unsure labels left out):

- **Support agreement** with a Wilson interval, and **Cohen's kappa**: agreement beyond what chance alone gives.
  Binary support counts only "supported" as a pass. A three-way kappa and the full confusion matrix are included.
- **False passes**: the judge passed a claim the human failed, the error that lets a bad answer through.
- **Controls caught**: controls the judge did not mark as supported.
- **Answers-the-question** agreement and kappa.
- Every disagreement, with the judge's reason, for review.

The report also includes an **always-supported baseline**. Raw agreement can look high just because most claims are
supported; kappa is 0 for a judge that passes everything, which is why kappa is the headline number.

The human labels also measure the generators directly: how many of each model's accepted claims are supported and
answer the question. That is the faithfulness the deterministic checks cannot see.

## Tests (`tests/llm-judge.unit.test.ts`)

Kappa against worked examples, the always-supported baseline, the label mapping, the verdict contract, blind items,
the judge network guard, the Gemini client (key only in its header, per-minute retry, daily-quota stop), and, once
committed, the recorded replies and the report replaying exactly.

## Limitations

- One human labeller and 40 labelled items: a first calibration, not a benchmark.
- Judges see the cited quotes, not the whole runbook.
- The Gemini model and its free-tier behaviour can change; the recording pins the model version Gemini reports.
  A dated model id is used rather than a `-latest` alias, which could switch models between recordings.
