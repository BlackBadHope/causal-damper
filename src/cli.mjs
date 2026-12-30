import fs from 'node:fs';
import path from 'node:path';
import { analyzeRepo } from './metrics.mjs';
import { buildJsonEnvelope, formatCliSummary, formatMarkdownReport } from './report.mjs';

const VALID_FORMATS = new Set(['text', 'markdown', 'json']);

export function parseCliArgs(argv) {
  const help = argv.includes('--help') || argv.includes('-h');
  const repos = [];
  let prLimit = 60;
  let detailLimit = 30;
  let outPath = null;
  let mdOutPath = null;
  let format = 'text';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--prs') prLimit = Number(argv[++i]);
    else if (argv[i] === '--detail') detailLimit = Number(argv[++i]);
    else if (argv[i] === '--out') outPath = argv[++i];
    else if (argv[i] === '--md-out') mdOutPath = argv[++i];
    else if (argv[i] === '--format') format = String(argv[++i] || '').toLowerCase();
    else if (!argv[i].startsWith('-')) repos.push(argv[i]);
  }
  return { help, repos, prLimit, detailLimit, outPath, mdOutPath, format };
}

export async function runCli(
  argv,
  {
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
    analyzeRepoFn = analyzeRepo,
    writeFileFn = (abs, content) => {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    },
    cwd = process.cwd(),
  } = {},
) {
  const parsed = parseCliArgs(argv);
  const usage =
    'Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--format text|markdown|json] [--out file.json] [--md-out file.md]';
  if (parsed.help) {
    stdout(usage);
    stdout('Read-only GitHub PR forensics CLI via `gh api` (zero npm deps).');
    return 0;
  }
  if (!parsed.repos.length) {
    stderr(usage);
    return 1;
  }
  if (!Number.isInteger(parsed.prLimit) || parsed.prLimit <= 0) {
    stderr(`Invalid --prs value: must be a positive integer (received ${parsed.prLimit}).`);
    return 1;
  }
  if (!Number.isInteger(parsed.detailLimit) || parsed.detailLimit < 0) {
    stderr(`Invalid --detail value: must be a non-negative integer (received ${parsed.detailLimit}).`);
    return 1;
  }
  if (!VALID_FORMATS.has(parsed.format)) {
    stderr(`Invalid --format value: must be one of text, markdown, json (received "${parsed.format}").`);
    return 1;
  }

  const reports = [];
  let thresholdExceeded = false;
  for (const r of parsed.repos) {
    stderr(`[CausalDamper] Scanning ${r} (prs=${parsed.prLimit}, detail=${parsed.detailLimit})...`);
    let rep;
    try {
      rep = await analyzeRepoFn(r, { prLimit: parsed.prLimit, detailLimit: parsed.detailLimit });
    } catch (err) {
      stderr(`[CausalDamper] ERROR scanning ${r}: ${err?.message || String(err)}`);
      return 1;
    }
    reports.push(rep);
    if (parsed.format === 'text') {
      stdout(formatCliSummary(rep));
    } else if (parsed.format === 'markdown') {
      stdout(formatMarkdownReport(rep));
    }
    if (rep.completeness?.exceeds_skip_threshold) {
      thresholdExceeded = true;
      const skippedDenominator = rep.completeness.skipped_denominator ?? rep.completeness.detail_targets;
      stderr(
        `[CausalDamper] INCOMPLETE REPORT for ${r}: skipped ${rep.completeness.skipped_prs}/${skippedDenominator} PRs (${rep.completeness.skipped_pct}% > ${rep.completeness.skip_threshold_pct}% threshold).`,
      );
    }
  }
  if (parsed.format === 'json') {
    stdout(JSON.stringify(buildJsonEnvelope(reports), null, 2));
  }
  if (parsed.outPath) {
    const abs = path.resolve(cwd, parsed.outPath);
    writeFileFn(abs, JSON.stringify(buildJsonEnvelope(reports), null, 2));
    stderr(`[CausalDamper] Saved full JSON report to ${abs}`);
  }
  if (parsed.mdOutPath) {
    const abs = path.resolve(cwd, parsed.mdOutPath);
    writeFileFn(abs, reports.map(formatMarkdownReport).join('\n\n---\n\n') + '\n');
    stderr(`[CausalDamper] Saved Markdown report to ${abs}`);
  }
  return thresholdExceeded ? 2 : 0;
}
