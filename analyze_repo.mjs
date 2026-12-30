#!/usr/bin/env node
/**
 * CausalDamper CLI — zero-dependency, read-only GitHub PR forensics via `gh api`.
 *
 * Usage:
 *   node analyze_repo.mjs <owner/repo> [--prs 50] [--detail 25] [--out report.json]
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from './src/cli.mjs';

export {
  createGhClient,
  GitHubApiError,
  parseHttpResponse,
  classifyGhError,
  parseLinkHeader,
  fetchPaginatedPulls,
} from './src/github-client.mjs';
export {
  classifyAuthor,
  detectWeakBranchSignal,
  hasAiBodySignal,
  isBotUser,
  isFixLikeTitle,
  isNoiseFile,
  isRevertTitle,
} from './src/classifier.mjs';
export { evaluateCiState } from './src/ci-status.mjs';
export {
  parseHunkRanges,
  parseDetailedHunks,
  hunksOverlap,
  projectRangesForward,
  comparePrFileHunks,
} from './src/hunks.mjs';
export { analyzeRepo, computeDateRange, runWithPool } from './src/metrics.mjs';
export {
  ESTIMATE_NOTICE,
  formatDateRangeShort,
  formatCliSummary,
  formatMarkdownReport,
  buildJsonEnvelope,
} from './src/report.mjs';
export { parseCliArgs, runCli } from './src/cli.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exit(exitCode);
}
