// Rebuilds evidence/rag-eval-<model>.json from the committed recordings, without a model (docs/rag-eval.md).
//   npm run rag:eval:report
// Use it when the scoring changes: the replay is exact, so the reports change only where the scoring did.
import { writeFileSync, readdirSync } from 'node:fs';
import {
  loadRagRecording,
  RAG_EVAL_DIR,
  ragReport,
  replayingProvider,
  reportFile,
  runRagEval,
  score,
  topSourceBaseline,
} from './rag-eval.ts';

const scoreAll = (run: Awaited<ReturnType<typeof runRagEval>>) =>
  run.results.map(r =>
    score(
      r,
      run.queries.find(q => q.id === r.id)!,
    ),
  );
const baseline = scoreAll(await runRagEval(() => topSourceBaseline, 55446));
for (const file of readdirSync(RAG_EVAL_DIR).filter(f => f.startsWith('recording-') && f.endsWith('.json'))) {
  const recording = loadRagRecording(`${RAG_EVAL_DIR}/${file}`)!;
  const scored = scoreAll(await runRagEval(current => replayingProvider(recording, current), 55446));
  const report = ragReport(scored, recording.manifest, baseline);
  writeFileSync(
    reportFile(recording.manifest.model, recording.manifest.variant),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log(
    `${recording.manifest.model}${recording.manifest.variant ? ' ' + recording.manifest.variant : ''}: ${report.overall.correct}/${report.overall.questions} correct`,
  );
}
