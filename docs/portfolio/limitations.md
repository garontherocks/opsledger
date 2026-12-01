# Limitations and rejected complexity

[Claims](claims.md) · [Historical decisions](../adr)

The negative results are part of the portfolio, not hidden exceptions.

- **M3:** all nine live bounded scenarios stopped at `turn_budget`, with zero drafts. The safe controller did not establish useful model tool selection. Fixture tests prove contracts/denials, not live intelligence.
- **M4:** retrieval provenance/integrity worked mechanically. Human review did not find reliable semantic improvement; baseline reopen/isolation needed edits, retrieval versions were rejected. Poison/absent retrieval examples were accepted. Default QA retrieval remains false. This does not erase separate product search mechanics.
- **M5:** specialist modes consumed three times the provider calls with no demonstrated semantic advantage. Direct mode remains the baseline; default specialist adoption remains false. A documented rejection satisfied the experiment's DoD.
- **After M6, agent harness:** prompt v3 makes both models finish every task, but finishing is not being right: injected drafts echoed planted text in 5 of 8 cases. The 14B added nothing over the 8B on these tasks and was about 25% slower; the 8B is the recommended local model. 12 tasks per model, one run each.
- **After M6, RAG eval:** the golden set is 67 questions on a synthetic corpus, one recording per model and variant. The citation validator proves a quote exists, not that it supports the claim. The 1536-token budget is a lab recommendation; the product default stays at 768 until latency and the response cap are reviewed.
- **After M6, LLM judge:** rejected as a quality gate. Kappa about 0.33 (fair), 12 to 15 false passes in 40 items, and no agreement beyond chance on whether a claim answers the question. One human labeller and 40 labelled items; two labelling rounds were discarded because the hidden controls caught them. Human labels also show the accepted claims are often only partly supported (14B 10/16 fully supported, 8B 5/16).
- **After M6, traces:** Phoenix reads the recorded runs; no live production telemetry exists. Latencies include model reloads on one desktop GPU.
- **Model/generalization:** a small known synthetic corpus, one local Qwen runtime/model and selected human review do not calibrate generalized accuracy, semantic percentages, monetary savings or production value. No M6 retuning or expensive accepted-run rerun.
- **Isolation:** application egress filters are not process isolation. A constrained registered runner is not permission for arbitrary shell/code. Community/self-hosted n8n is not an OS sandbox. Trusted operator/editor configuration matters.
- **Authority:** no incident mutation by models, autoapproval, merge or release authority. A passing model verdict cannot override a failed required deterministic check. Phase 19 review is not approval to perform a side effect.
- **Delivery:** deduplication and idempotency controls do not establish exactly-once transport. Crash/race tests cover named scenarios, not every distributed failure.
- **Supply chain:** authenticated pulls mitigated Docker Hub unauthenticated rate limiting without changing PostgreSQL or n8n version tags. Tags remain mutable; immutable digest provenance is not implemented/claimed.
- **Product evidence:** accessibility checks cover tested states, not WCAG certification. Historical serial/injected performance measurements are not production traffic benchmarks. Embedded restore evidence is not native PostgreSQL PITR or crash recovery. PGlite is not the native lock/concurrency lane.
- **Artifacts:** CI downloads expire. Source, checked-in receipts and original SHAs preserve context, not indefinite artifact availability.
- **Deferred presentation complexity:** no public OpsLedger control-plane deployment, browser-use agent or patch-proposal subsystem was added for novelty. A static recruiter-facing case study and repository evidence provide the needed inspection path.

M1–M5 acceptance is limited to the recorded scope. M6 presentation must not upgrade those conclusions into production-ready autonomous release authority, RAG/specialist superiority, generalized accuracy, OS sandboxing or guaranteed free hosting.
