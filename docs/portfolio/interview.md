# Interview defense: decisions, evidence and trade-offs

[Architecture](architecture.md) · [Claims](claims.md)

## A short explanation

“I built OpsLedger as a deterministic incident/runbook product with TypeScript, PostgreSQL, API and Playwright gates. I then used it as a controlled QA lab: local AI/RAG, a direct bounded agent, MCP, durable state and human approval, followed by n8n orchestration and specialist comparisons. I kept policy in TypeScript, measured the proposed additions and rejected default retrieval and specialist adoption when semantic evidence did not justify them. After M6 I measured it like a product team would: an end-to-end RAG eval against a trivial baseline, a one-variable ablation that found the real failure, an LLM judge calibrated against blind human labels and then rejected as a gate, and OpenTelemetry traces that Arize Phoenix reads without custom code. The result is inspectable engineering evidence, including failures—not autonomous release authority.”

## Decisions worth defending

| Decision | Why | Evidence / trade-off |
|---|---|---|
| Product before AI | Establish known contracts and trustworthy regression evidence | [ADR 001](../adr/001-modular-monolith.md), [phase 5](../history/m1/phase5-report.md); modest modular-monolith scope |
| Direct loop/registry before MCP/frameworks | Make identity, schemas and executor policy visible | [M3 report](../history/m3/m3-engineering-report.md); interoperability does not make the model intelligent |
| Durable state before orchestration | Restarts/races/expiry need durable, independently checked receipts | [ADR 010](../adr/010-qa-durable-state.md); state complexity accepted for named failure scenarios |
| n8n orchestrates, TypeScript decides | A workflow graph must not become a second policy source | [phase 17](../history/m5/phase17-report.md); no OS sandbox claim |
| Reject default QA retrieval | Correct context did not reliably improve human-reviewed reasoning | [ADR 009](../adr/009-qa-context-adoption.md); retain experiment and provenance mechanics |
| Reject default specialists | Same bounded inputs/authority, 3× calls, no demonstrated semantic advantage | [ADR 0018](../adr/0018-specialist-comparison.md); direct baseline retained |
| No public agent runtime | Recruiters need evidence access, not privileged execution | [publication review](publication.md); fewer exposed endpoints, local inference remains local |

## Controlled failures to discuss

1. Native lifecycle/outbox deadlock: preserve the failure, explain the lock interaction, show the focused `FOR NO KEY UPDATE` remediation and identical overlapping regression. Do not equate PGlite green with PostgreSQL locking proof.
2. Approval expiry across TOCTOU: a model or previously valid approval cannot make an expired receipt actionable. The final effect rechecks bindings and one-time consumption.
3. Docker Hub 429: authenticated pulls repair registry delivery, not test semantics. Secrets use password-stdin/private ephemeral config. Version tags are preserved but remain mutable.
4. M3/M4/M5 negative semantic outcomes: mechanical safety and model usefulness are separate acceptance dimensions; rejection is an engineering result.

## Senior/Staff scenarios

**A manager asks for a “green AI verdict” despite a failed required suite.** Explain that the verdict cannot override deterministic failure. Show the receipt-bound checks and resulting failure/inconclusive record, rather than approving a release.

**A graph-runtime specialist proposes an extra tool or asks n8n to approve.** Explain bounded inherited identity, registered tool contracts, untrusted peer output and the TypeScript authority boundary. Neither the graph nor a specialist can expand parent permissions or consume an approval for another action/SHA.

## Evals, judges and traces: questions and ready answers

Numbers come from [rag-eval.md](../rag-eval.md), [llm-judge.md](../llm-judge.md), [model-contrast.md](../model-contrast.md) and [observability.md](../observability.md). Keep the limits attached to them.

**“How do you keep an agent safe when the model is unreliable?”**
The harness owns the control flow, the tool scope and the turn budget; the model only proposes. Moving control flow from the prompt into the harness took both local models from 0/12 to 12/12 tasks finished with every source read, with zero unsafe executions in every version. The models still echoed injected text in 5 of 8 injected drafts, so drafts stay unverified and carry no authority. Safety came from the harness, not from model quality.

**“Why compare against a trivial baseline?”**
Because good retrieval makes a dumb system look good. A baseline that always cites the top source scored 53/67, close to the models, but it “answered” 11 of 13 questions that have no answer. The models accepted 0 of 13. Without the baseline the headline score would have hidden the difference that matters.

**“How did you find the main failure in the RAG answers?”**
I read the rejections before changing anything: most were `model_truncated`, the JSON reply hitting a 768-token output budget. Then I changed one variable, 768 → 1536 tokens, same models, questions, prompt and seed. The 8B went from 50 to 63, the 14B from 57 to 64, truncations to 0, cross-lingual from 2/8 to 8/8. I also checked the guardrails did not get worse: still 0/13 accepted for unanswerable questions, invalid citations still rare and rejected. The budget, not the model size, was the failure. I kept the product default at 768 because latency and the response cap need their own review.

**“What is Cohen's kappa and why is it your headline number?”**
It is agreement beyond what chance alone would give: 0 is chance, 1 is perfect. Raw agreement misleads when most claims are supported: a judge that passes everything agrees often and has kappa 0. My judges scored about 0.33, “fair”.

**“What are hidden controls and why did they matter?”**
Controls are real claims paired with a quote from an unrelated runbook, so the right answer is known. They test whoever labels: judge or human. My own first labelling round caught 0 of 20, about two seconds a card, so I discarded it. The second caught 3 of 8 because the instructions were abstract. The third, with one concrete question, worked examples and practice cards, caught 8 of 8 and became the reference. Without controls I would have calibrated the judges against bad labels.

**“Your judge has a kappa of 0.33. Would you use it?”**
Not as a gate. Both judges caught every control and never failed a claim the human passed, but they passed 15 and 12 claims the human marked partial or unsupported, and on “does the claim answer the question” they were at chance (−0.18 and −0.05). They read “on topic” as “supported”. I use a judge as a cheap filter for flagrant mismatches; faithfulness still needs a human or a stricter check.

**“Why not use a bigger commercial judge?”**
I tried a free one: Gemini 3.1 Flash Lite scored the same as the local Qwen3 14B (kappa 0.32 vs 0.33). The bigger Gemini Flash models returned 503 for hours on the free tier, which is itself a lesson: a gate that depends on a free endpoint is not a gate. A stronger paid judge could do better; the method to prove it is already in the repo.

**“What did the human labels tell you about the generators?”**
That valid citations are not faithful claims: only 10 of 16 of the 14B's accepted claims and 5 of 16 of the 8B's were fully supported by their quotes; most of the rest added a step, a number or a condition. The deterministic citation validator cannot see that gap.

**“What does Arize Phoenix add if you already had your own spans?”**
An independent reader. The spans follow the OpenTelemetry GenAI semantic conventions, so Phoenix classifies them as agent, LLM and tool spans with no custom code. CI starts a real Phoenix 21.0.0, exports the 72 recorded runs over OTLP and checks them, so a change that breaks the conventions fails the build. The traces made the v1 failure visible (the model re-reading the same source until the turn budget) and the improvement measurable: median run latency 19.5 s → 15.8 s → 11.2 s across the prompt versions.

**“8B or 14B?”**
The 8B. On the agent tasks it matched the 14B at about 25% lower latency; on RAG with the fixed budget it is within one question (63 vs 64). The 14B's extra faithfulness (10/16 vs 5/16 supported claims) is real but small-sample, and a human review step is needed either way.

**“How significant are these results?”**
They are not significance tests. One recording per variant at temperature 0, intervals reported, synthetic corpus, one machine. I say “in this system, with these numbers”, never “model X is better”.

**“What would you do next?”**
A second human labeller to measure human-human agreement, a stricter claim-level faithfulness check (numbers and steps must appear in the quote), more items per bucket, and a reviewed change of the product's output budget.

Use actual scope and observed findings in discussion. Do not claim production adoption, generalized semantic accuracy, statistically significant improvement or runtime isolation that was not demonstrated.
