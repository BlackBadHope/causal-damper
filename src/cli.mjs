import fs from 'node:fs';
import path from 'node:path';
import { analyzeRepo } from './metrics.mjs';
import { buildJsonEnvelope, formatCliSummary } from './report.mjs';

export function parseCliArgs(argv) {
  const help = argv.includes('--help') || argv.includes('-h');
  const repos = [];
  let prLimit = 60;
  let detailLimit = 30;
  let outPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--prs') prLimit = Number(argv[++i]);
    else if (argv[i] === '--detail') detailLimit = Number(argv[++i]);
    else if (argv[i] === '--out') outPath = argv[++i];
    else if (!argv[i].startsWith('-')) repos.push(argv[i]);
  }
  return { help, repos, prLimit, detailLimit, outPath };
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
  if (parsed.help) {
    stdout('Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--out file.json]');
    stdout('Read-only GitHub PR forensics CLI via `gh api` (zero npm deps).');
    return 0;
  }
  if (!parsed.repos.length) {
    stderr('Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--out file.json]');
    return 1;
  }
  const reports = [];
  for (const r of parsed.repos) {
    stderr(`[CausalDamper] Scanning ${r} (prs=${parsed.prLimit}, detail=${parsed.detailLimit})...`);
    const rep = await analyzeRepoFn(r, { prLimit: parsed.prLimit, detailLimit: parsed.detailLimit });
    reports.push(rep);
    stdout(formatCliSummary(rep));
  }
  if (parsed.outPath) {
    const abs = path.resolve(cwd, parsed.outPath);
    writeFileFn(abs, JSON.stringify(buildJsonEnvelope(reports), null, 2));
    stderr(`[CausalDamper] Saved full JSON report to ${abs}`);
  }
  return 0;
}
