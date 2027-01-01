# OpsLedger — evidence-driven quality engineering

An incident and runbook application, built as a deterministic TypeScript product first and then used to investigate **bounded AI-assisted QA**. The portfolio demonstrates how to test a product, constrain an agent, measure a proposed improvement and reject complexity when the evidence does not justify it.

Built by [Víctor Martín Aller](https://victoraller.vercel.app/), Senior SDET / Quality Engineer. Playwright and deterministic checks remain the foundation; AI produces bounded assistance and review artifacts, never release authority.

## The 30-second read

Five findings, each with its numbers and where to check them. Everything runs on local Qwen3 8B and 14B (Q4, Ollama)
against a synthetic corpus on one machine, recorded once and replayed in CI: these are first measurements of this
system, not benchmarks or general claims about the models.

- **The harness keeps the agent safe, not the model.** Moving the control flow from the prompt into the harness
  (prompt v1 → v3) took tasks finished with every source read from **0/12 to 12/12** on both models, with more than
  half the tokens gone and **zero unsafe executions** in every version. Completing the loop is not being right: in the
  injected tasks the drafts still echoed the planted text in **5 of 8** cases, which is why drafts carry no authority.
  [Model contrast](docs/model-contrast.md#results-of-the-qa-direct-v3-recording-2026-11-12) ·
  [report](evidence/model-contrast-qa-direct-v3.json)
- **An end-to-end RAG eval with a baseline that looks good.** 67 golden-set questions go through retrieval, prompt,
  model and the citation validator. A trivial baseline that always cites the top source scores **53/67**, but it
  "answers" **11 of 13** questions that have no answer; both models accept **0 of 13**.
  [RAG eval](docs/rag-eval.md) · [8B report](evidence/rag-eval-qwen3-8b-q4-K-M.json) ·
  [14B report](evidence/rag-eval-qwen3-14b-q4-K-M.json)
- **A one-variable ablation found the real failure.** Raising the output budget from 768 to 1536 tokens moved the 8B
  from **50 to 63** and the 14B from **57 to 64**, truncations from 13 and 8 to **0**, cross-lingual answers from
  **2/8 to 8/8**, with no accepted draft for an unanswerable question. The budget, not the model size, was the main
  failure. [Ablation](docs/rag-eval.md#ablation-1536-token-output-budget-2026-12-01)
- **An LLM judge, calibrated against blind human labels and then rejected as a gate.** Qwen3 14B and Gemini 3.1
  Flash Lite graded 40 items with 8 hidden controls: **kappa 0.33 and 0.32**, **15 and 12 false passes**, 0 false
  fails, every control caught. On "does the claim answer the question" both are at chance (kappa −0.18 and −0.05). The
  controls also caught two failed rounds of human labelling before the one that was used. The judge is a filter for
  flagrant mismatches, not evidence of faithfulness. [LLM judge](docs/llm-judge.md) ·
  [report](evidence/llm-judge.json)
- **Traces a standard tool reads without custom code.** OpenTelemetry GenAI spans from 72 recorded agent runs export
  over OTLP to Arize Phoenix, which classifies them as agent, LLM and tool spans; CI starts a real Phoenix 21.0.0 and
  checks it. Median run latency: **19.5 s → 15.8 s → 11.2 s** across the three prompt versions.
  [Observability](docs/observability.md#seeing-the-traces-in-arize-phoenix)

Complexity rejected with numbers: default QA retrieval (no reliable reasoning gain), specialist agents (3× provider
calls, no semantic advantage), the LLM judge as a gate (fair kappa, false passes on more than a third of the items) and the larger
model (the 8B matched the 14B on the agent tasks, about 25% faster). [Limitations](docs/portfolio/limitations.md)

## Start here

| Reviewer goal | Read |
|---|---|
| Understand the system in five minutes | [Architecture and authority diagrams](docs/portfolio/architecture.md) |
| Watch the latest CI run, replayed by skill | [Quality run](https://victoraller.vercel.app/quality-run?suite=opsledger) · [how the feed is built](docs/run-feed.md) |
| Inspect the strongest evidence | [Curated evidence index](docs/portfolio/evidence.md) |
| Verify a public statement | [Claims-to-evidence matrix](docs/portfolio/claims.md) |
| Understand negative results | [Limitations and rejected complexity](docs/portfolio/limitations.md) |
| Reproduce selected checks | [Reproduction guide](docs/portfolio/reproduction.md) |
| Discuss engineering decisions | [Interview defense](docs/portfolio/interview.md) |
| Review publication safety | [Publication review](docs/portfolio/publication.md) |
| Review M6 | [Phase 20 report and human checkpoint](docs/history/m6/phase20-report.md) |
| Browse all documentation | [Documentation index](docs/README.md) · [project history by milestone](docs/history/README.md) |

## The product

OpsLedger supports workspace-scoped incidents, lifecycle transitions, runbooks/knowledge, attachments, notifications and maintenance controls. React + Vite presents the product; Fastify + TypeScript enforces contracts, session identity, workspace authorization and business rules. PostgreSQL provides persistence, optimistic concurrency and the transactional outbox; a separate pg-boss worker processes registered jobs. Playwright, API/domain tests, accessibility checks and native database regressions validate known behavior.

The local AI product adds opt-in summaries, structured responses, semantic retrieval and cited answers. These capabilities are separate from the experimental QA retrieval and specialist comparisons. They are not a hosted inference service or a claim of generalized model accuracy.

## What the experiments actually found

- **M3 live agent:** 9/9 bounded turn-budget stops, zero drafts. The controller stopped safely; live tool-selection quality was poor/inconclusive.
- **M4 QA retrieval:** provenance and integrity worked mechanically, but correct retrieval did not reliably improve semantic reasoning. Default retrieval adoption remains **false**.
- **M5 specialists:** the live Qwen comparison showed no demonstrated semantic advantage and used **3× provider calls** versus direct mode. Default specialist adoption remains **false**.
- **Engineering failures mattered:** Windows startup, a native lifecycle/outbox deadlock, approval expiry across the check-to-effect window and Docker Hub rate limiting have linked failure/remediation records. They are evidence of specific fixes, not universal reliability guarantees.

No generalized semantic percentage, statistically significant superiority, production-value claim or autonomous release claim follows from these small, bounded experiments. [See the exact observations and contexts](docs/portfolio/claims.md).

## Product and QA are different paths

The product API owns incident state. The QA control plane owns SHA-bound evidence, registered suites, durable workflow state and a narrowly scoped human approval. MCP exposes bounded tools/resources/prompts; Skills supply instructions and are not an MCP core primitive. n8n orchestrates a signed bridge but has no QA/policy authority. Required deterministic checks dominate any AI verdict.

Human approval is action/receipt/SHA/identity/expiry-bound, one-time consumable, and authorizes only storing one local report. No model or specialist gains arbitrary shell/code execution, incident mutation, automatic approval, merge or release authority. Community n8n is not an OS sandbox; application egress controls are not process isolation; transport is not claimed exactly-once.

## Milestone progression

| Milestone | Result and evidence status |
|---|---|
| M1 · phases 0–5 | Deterministic product and QA foundation; [historical v1 report](docs/history/m1/phase5-report.md) |
| M2 · phases 6–10 | Local AI/RAG mechanics and bounded evals; [accepted human checkpoint](docs/history/m2/m2-human-checkpoint.md) |
| M3 · phases 11–13 | Direct tools, registry, MCP and Skills; [acceptance and limitations](docs/history/m3/m3-acceptance-check.md) |
| M4 · phases 14–16 | Context, durable state, registered execution and HITL; [limited acceptance](docs/history/m4/m4-acceptance-check.md) |
| M5 · phases 17–19 | n8n orchestration, specialist rejection and bounded end-to-end QA; [accepted checkpoint](evidence/m5-human-checkpoint.json) |
| M6 · phase 20 | Coordinated repository evidence package and existing web portfolio; final human truthfulness/publication checkpoint accepted; publication sequence authorized |
| After M6 | [Run feed](docs/run-feed.md) replayed by skill on the portfolio site; [retrieval golden set](docs/retrieval-golden.md) with real embeddings replayed in CI; [OpenTelemetry GenAI traces](docs/observability.md) of agent runs, model calls, retrieval and tools, asserted by trace-based tests and read by [Arize Phoenix](docs/observability.md#seeing-the-traces-in-arize-phoenix); [end-to-end RAG eval](docs/rag-eval.md) with an output-budget ablation; [calibrated LLM judge](docs/llm-judge.md) against blind human labels |

M1–M5 are accepted and merged. This M6 work starts from `5d0198847e228b525073f54dd06b880cac08f20c`; historical receipts retain their original SHAs and contexts. [Original chronological README](docs/history/README-original.md) and [approved roadmap](docs/roadmap.md) preserve the full development record. Historical authorization annotations are not current instructions.

## Reproduce without a GPU

```bash
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm run build
npm run test:unit
npm run test:integration
```

Use Node 24.19.x. Local integration defaults to an isolated PGlite test database; that is not the native PostgreSQL concurrency lane. Browser/native/n8n and Windows requirements, safe local setup and optional model prerequisites are separated in the [reproduction guide](docs/portfolio/reproduction.md). CI receipts let a reviewer inspect accepted results without rerunning expensive experiments. CI artifacts have retention limits; checked-in historical records remain the durable references.

**Public presentation is read-only documentation and sanitized examples.** No OpsLedger administration, local model endpoint, n8n administration or QA execution endpoint is exposed for the portfolio.
