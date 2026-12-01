// Builds evidence/llm-judge.json from the committed items, human labels and judge recordings (docs/llm-judge.md).
//   npm run judge:report
// No model runs: verdicts are re-parsed from the recorded replies, and every prompt must hash to the recorded one.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  agreement,
  alwaysSupported,
  fromPage,
  humanSummary,
  JUDGE_DIR,
  JUDGE_PROMPT_VERSION,
  loadItems,
  loadJudgeRecordings,
  replayVerdicts,
  type HumanLabel,
} from './judge.ts';

export const LABELS_FILE = `${JUDGE_DIR}/labels.json`;
export const REPORT_FILE = 'evidence/llm-judge.json';

export type LabelsFile = {
  source: string;
  exportedAt: string;
  labels: Record<string, { support?: string | null; answers?: string | null }>;
};

export function loadLabels(file = LABELS_FILE): Map<string, HumanLabel> | null {
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8')) as LabelsFile;
  const labels = new Map<string, HumanLabel>();
  for (const [id, l] of Object.entries(raw.labels)) {
    const label = fromPage(l);
    if (label) labels.set(id, label);
  }
  return labels;
}

export function judgeReport() {
  const items = loadItems();
  const labels = loadLabels();
  if (!labels) return null;
  const judges = loadJudgeRecordings().map(recording => {
    const { verdicts, failures, issues } = replayVerdicts(recording, items);
    return {
      judge: recording.manifest.judge,
      provider: recording.manifest.provider,
      modelVersion: recording.manifest.modelVersion,
      batch: recording.manifest.batch,
      recordedAt: recording.manifest.recordedAt,
      issues,
      noVerdict: failures,
      tokens: {
        input: recording.calls.reduce((n, c) => n + (c.inputTokens ?? 0), 0),
        output: recording.calls.reduce((n, c) => n + (c.outputTokens ?? 0), 0),
      },
      ...agreement(items, labels, verdicts),
    };
  });
  return {
    prompt: JUDGE_PROMPT_VERSION,
    items: {
      total: items.length,
      real: items.filter(i => !i.control).length,
      controls: items.filter(i => i.control).length,
    },
    method:
      'Blind human labels on accepted RAG claims (support: supported/partial/unsupported; answers the question: yes/no), compared with each judge on the same items. Binary support: only "supported" passes. Unsure human labels are left out. Controls cite an unrelated runbook, so anything but "supported" is right.',
    human: humanSummary(items, labels),
    baseline: { judge: 'always supported', ...agreement(items, labels, alwaysSupported(items)) },
    judges,
    limitations: [
      'One human labeller: agreement is with one person, not a consensus',
      '100 synthetic claims and 20 controls; intervals are wide',
      'Judges see the quotes the claim cites, not the whole runbook',
    ],
  };
}

if (import.meta.main) {
  const report = judgeReport();
  if (!report) {
    console.log(`No ${LABELS_FILE} yet: nothing to compare.`);
  } else {
    writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2) + '\n');
    for (const j of [report.baseline, ...report.judges])
      console.log(
        `${j.judge}: support agreement ${j.support.agreement}/${j.support.n}, kappa ${j.support.kappa}, false pass ${j.support.falsePass}, controls ${j.controls.caught}/${j.controls.n}`,
      );
  }
}
