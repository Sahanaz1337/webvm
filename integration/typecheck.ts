// In a consuming project, import the same public API from 'webvm'.
import {
  injectTags, pack, planBuild, verifyManifest,
  type BuildEntry, type BuildOptions, type BuildPlan, type BuildSummary, type VerifyResult
} from '../src/packer/index.js';

const options: BuildOptions = {
  input: 'dist',
  output: 'dist-protected',
  config: { strength: 'standard' },
  strict: true,
  maxBytes: 4 * 1024 * 1024
};

export function buildExample() {
  const plan: BuildPlan = planBuild(options);
  const labels: Record<BuildEntry['action'], string> = {
    copy: 'Copy', keep: 'Keep', javascript: 'Process JS', html: 'Process HTML'
  };
  const preview: string[] = plan.entries.map(entry => labels[entry.action] + ' ' + entry.path);
  const summary: BuildSummary = pack(options);
  const growth: number = summary.outputBytes - plan.inputBytes;
  const hash: string | undefined = summary.manifest['index.html'];
  const report: VerifyResult = verifyManifest(plan.output, { strict: true });
  const differences: string[] = [...report.missing, ...report.changed, ...report.extra];
  const page: string = injectTags('<head></head>', '<script src="app.js"></script>');
  return { preview, growth, hash, differences, page };
}

// Compile-only assertions. Never execute invalid calls.
function rejectedCalls(plan: BuildPlan) {
  // @ts-expect-error A build requires an output path.
  pack({ input: 'dist' });
  // @ts-expect-error Size budgets use byte counts.
  planBuild({ ...options, maxBytes: '4 MB' });
  // @ts-expect-error Verification expects a boolean strict flag.
  verifyManifest(plan.output, { strict: 'true' });
  // @ts-expect-error Tags must be a single HTML string.
  injectTags('<head></head>', ['<script></script>']);
  // @ts-expect-error A plan has no measured output size.
  plan.outputBytes;
}
