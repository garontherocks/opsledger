# Documentation

Start with the [README](../README.md). This folder holds the current documentation; the record of how the project
was built, milestone by milestone, is in [history](history/README.md).

## Current

| Document | What it covers |
| --- | --- |
| [portfolio/architecture.md](portfolio/architecture.md) | System and authority diagrams |
| [portfolio/evidence.md](portfolio/evidence.md) | Curated index of the strongest evidence |
| [portfolio/claims.md](portfolio/claims.md) | Every public claim and the evidence behind it |
| [portfolio/limitations.md](portfolio/limitations.md) | Negative results and rejected complexity |
| [portfolio/reproduction.md](portfolio/reproduction.md) | How to reproduce selected checks |
| [portfolio/interview.md](portfolio/interview.md) | Engineering decisions, explained |
| [portfolio/publication.md](portfolio/publication.md) | Publication safety review |
| [run-feed.md](run-feed.md) | The CI run feed behind the portfolio's Quality run, grouped by skill |
| [retrieval-golden.md](retrieval-golden.md) | Retrieval quality golden set: recorded embeddings replayed in CI, and its results |
| [rag-eval.md](rag-eval.md) | End-to-end RAG answers through the citation validator, against a trivial baseline, recorded locally and replayed in CI |
| [llm-judge.md](llm-judge.md) | Two LLM judges (Qwen3 14B and Gemini) graded against blind human labels: agreement, Cohen's kappa, false passes, controls |
| [observability.md](observability.md) | OpenTelemetry GenAI traces of agent runs, model calls, retrieval and tools |
| [model-contrast.md](model-contrast.md) | Qwen3 8B vs 14B on the same agent tasks, recorded locally and scored from OpenTelemetry spans |
| [mutation-testing.md](mutation-testing.md) | Stryker mutation testing of the agent gates, the output parser and the trajectory evaluator |
| [postgres-upgrade.md](postgres-upgrade.md) | Moving a local PostgreSQL 18 volume to 19 |
| [adr/](adr/) | Architecture decision records |
| [roadmap.md](roadmap.md) | The approved roadmap, its deferred technologies and their triggers |
| [openapi.json](openapi.json) | Generated API description (`npm run build`) |

## History

[history/README.md](history/README.md) indexes the per-phase reports, learning notes, security reviews, desktop
validations and human checkpoints of milestones M0–M6.
