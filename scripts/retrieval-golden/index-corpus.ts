// Loads a golden corpus into OpsLedger through the production write, publish, index and withdraw path.
// Shared by the retrieval golden set (tests/retrieval-golden.integration.test.ts) and the end-to-end RAG evaluation
// (docs/rag-eval.md), so both measure the same index.
import type { Pool } from 'pg';
import { Knowledge } from '../../apps/api/src/knowledge.ts';
import { Retrieval } from '../../apps/api/src/retrieval.ts';
import type { EmbeddingProvider } from '../../apps/api/src/embeddings.ts';
import { NORTH, SOUTH } from '../seed.ts';
import type { Corpus } from './golden.ts';

/** Returns the retrieval service over the indexed corpus and the map from OpsLedger runbook ids to golden ids. */
export async function indexCorpus(pool: Pool, secret: string, corpus: Corpus, embeddings: EmbeddingProvider) {
  const knowledge = new Knowledge(pool, secret);
  const retrieval = new Retrieval(pool, secret, embeddings);
  const goldenId = new Map<string, string>();
  for (const r of corpus.runbooks) {
    const [editor, workspace] = r.workspace === 'north' ? ['north-editor', NORTH] : ['south-editor', SOUTH];
    let v = await knowledge.write(editor, workspace, { title: r.title, body: r.body, category: r.category });
    v = await knowledge.write(editor, workspace, { expectedRevision: v.revision }, v.id, {
      action: 'publish',
      number: v.number,
    });
    await retrieval.index(editor, workspace, v.id, v.revision);
    goldenId.set(v.id, r.id);
    if (r.revision) {
      v = await knowledge.write(
        editor,
        workspace,
        { expectedRevision: v.revision, title: r.title, body: r.revision.body, category: r.category },
        v.id,
      );
      v = await knowledge.write(editor, workspace, { expectedRevision: v.revision }, v.id, {
        action: 'publish',
        number: v.number,
      });
      await retrieval.index(editor, workspace, v.id, v.revision);
    }
    if (r.status === 'withdrawn')
      await knowledge.write(editor, workspace, { expectedRevision: v.revision }, v.id, {
        action: 'withdraw',
        number: v.number,
      });
  }
  return { knowledge, retrieval, goldenId };
}
