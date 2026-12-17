#!/usr/bin/env node
/**
 * CausalDamper Live Smoke Prototype (~250 LOC, zero npm deps, read-only via `gh api`)
 * Measures real endogenous PR churn, hunk-level thrashing, self-reverts,
 * bot/AI-agent abandonment waste, and "Zombie-Green" unreviewed merges on any GitHub repo.
 *
 * Usage:
 *   node analyze_repo.mjs <owner/repo> [--prs 50] [--detail 25] [--out report.json]
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

const DEP_OR_MIRROR_BOT_RE = /(^dependabot|^renovate|^copyberry|^copybara|^mergify|^kodiak|^bors|^release-please|^changesets)/i;
const BOT_LOGIN_RE = /(\[bot\]$|-bot$|^copilot|^devin|^claude|^codex|^cursor|^coderabbit|^sweep|^openhands|^github-actions|^allhands)/i;
const AI_REF_RE = /(^|\/|-|_)(copilot|devin|claude|codex|cursor|opencode|openhands|autofix|swe-agent)(\/|-|_|$)/i;
const AI_BODY_RE = /(co-authored-by:.*(claude|copilot|codex|gemini|cursor|devin|opencode|anthropic|openai)|generated (with|by) (claude|codex|copilot|cursor|devin|opencode|ai)|🤖 generated with)/i;
const FIX_TITLE_RE = /\b(fix|hotfix|revert|rollback|ci|lint|flaky|retry|format|typecheck|build|broken|oops|followup|follow-up)\b/i;
const REVERT_RE = /(^revert\b|\brevert\s+["'#]|\brollback\b)/i;
const NOISE_FILE_RE = /(package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|bun\.lock$|Cargo\.lock$|poetry\.lock$|go\.sum$|\/i18n\/|translation\.json$)/i;

async function ghApiJson(endpoint) {
  const { stdout } = await execFileAsync('gh', ['api', endpoint], {
    maxBuffer: 20 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

export function parseHunkRanges(patch) {
  if (!patch || typeof patch !== 'string') return [];
  const ranges = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(patch)) !== null) {
    const start = Number(m[3]);
    const len = m[4] === undefined ? 1 : Number(m[4]);
    ranges.push([start, start + Math.max(1, len)]);
  }
  return ranges;
}

export function hunksOverlap(rA, rB, pad = 5) {
  for (const [s1, e1] of rA) {
    for (const [s2, e2] of rB) {
      if (s1 - pad <= e2 && s2 - pad <= e1) return true;
    }
  }
  return false;
}

export function classifyAuthor(pr, repoName = '') {
  const login = pr.user?.login || 'unknown';
  const ref = pr.head?.ref || '';
  const body = (pr.body || '').slice(0, 4000);
  if (DEP_OR_MIRROR_BOT_RE.test(login)) {
    return { kind: 'dep_or_mirror_bot', signal: `mirror_dep:${login}` };
  }
  if (pr.user?.type === 'Bot' || BOT_LOGIN_RE.test(login)) {
    return { kind: 'coding_agent_bot', signal: `login:${login}` };
  }
  if (AI_BODY_RE.test(body)) {
    return { kind: 'ai_agent_signal', signal: 'body:ai_attribution' };
  }
  // Avoid false positive when repo name itself contains agent name (e.g. openai/codex, anomalyco/opencode)
  const repoSlug = (repoName.split('/')[1] || '').toLowerCase();
  const refMatch = ref.match(AI_REF_RE);
  if (refMatch && refMatch[2].toLowerCase() !== repoSlug) {
    return { kind: 'ai_agent_signal', signal: `branch:${ref}` };
  }
  return { kind: 'human_or_untagged', signal: 'none' };
}

async function runWithPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

export async function analyzeRepo(repo, { prLimit = 60, detailLimit = 30 } = {}) {
  const repoInfo = await ghApiJson(`repos/${repo}`);
  const prs = await ghApiJson(`repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${Math.min(100, prLimit)}`);

  const enriched = prs.map((pr) => {
    const auth = classifyAuthor(pr, repo);
    const merged = Boolean(pr.merged_at);
    const closedUnmerged = pr.state === 'closed' && !merged;
    return {
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      author: pr.user?.login || 'unknown',
      author_type: pr.user?.type || 'User',
      agent_class: auth.kind,
      agent_signal: auth.signal,
      branch: pr.head?.ref || '',
      state: pr.state,
      merged,
      closed_unmerged: closedUnmerged,
      created_at: pr.created_at,
      merged_at: pr.merged_at,
      updated_at: pr.updated_at,
      ts_ms: Date.parse(pr.merged_at || pr.created_at),
      is_revert: REVERT_RE.test(pr.title || ''),
      is_fix_like: FIX_TITLE_RE.test(pr.title || ''),
      files: [],
      human_approvals: null,
      bot_reviews: null,
    };
  });

  // Prioritize detail fetch for merged + bot/agent + revert PRs up to detailLimit
  const detailTargets = [
    ...enriched.filter((p) => p.agent_class !== 'human_or_untagged' || p.is_revert),
    ...enriched.filter((p) => p.agent_class === 'human_or_untagged' && !p.is_revert && p.merged),
    ...enriched.filter((p) => p.agent_class === 'human_or_untagged' && !p.is_revert && !p.merged),
  ].slice(0, detailLimit);

  await runWithPool(detailTargets, 6, async (pr) => {
    try {
      const [files, reviews] = await Promise.all([
        ghApiJson(`repos/${repo}/pulls/${pr.number}/files?per_page=100`),
        ghApiJson(`repos/${repo}/pulls/${pr.number}/reviews?per_page=50`),
      ]);
      pr.files = (Array.isArray(files) ? files : [])
        .filter((f) => !NOISE_FILE_RE.test(f.filename || ''))
        .map((f) => ({
          filename: f.filename,
          additions: f.additions || 0,
          deletions: f.deletions || 0,
          hunks: parseHunkRanges(f.patch),
        }));
      const revList = Array.isArray(reviews) ? reviews : [];
      const humanApprovers = new Set();
      const botReviewers = new Set();
      for (const r of revList) {
        const login = r.user?.login || '';
        const isBot = r.user?.type === 'Bot' || BOT_LOGIN_RE.test(login);
        if (isBot) botReviewers.add(login);
        else if (r.state === 'APPROVED' && login !== pr.author) humanApprovers.add(login);
      }
      pr.human_approvals = humanApprovers.size;
      pr.bot_reviews = botReviewers.size;
    } catch {
      pr.files = [];
    }
  });

  // Sort detailed PRs chronologically for causal hunk-overlap & rapid-followup analysis
  const detailed = detailTargets.filter((p) => p.files.length > 0).sort((a, b) => a.ts_ms - b.ts_ms);
  const WINDOW_MS = 48 * 3600 * 1000;

  const hunkOscillations = [];
  const fileTouchCounts = new Map();
  const churnedPrNums = new Set();

  for (const pr of detailed) {
    for (const f of pr.files) {
      fileTouchCounts.set(f.filename, (fileTouchCounts.get(f.filename) || 0) + 1);
    }
  }

  for (let i = 0; i < detailed.length; i++) {
    const a = detailed[i];
    const mapA = new Map(a.files.map((f) => [f.filename, f.hunks]));
    for (let j = i + 1; j < detailed.length; j++) {
      const b = detailed[j];
      const dtMs = b.ts_ms - a.ts_ms;
      if (dtMs > WINDOW_MS) break;
      const overlapFiles = [];
      let hunkHit = false;
      for (const fb of b.files) {
        if (mapA.has(fb.filename)) {
          const hit = hunksOverlap(mapA.get(fb.filename), fb.hunks, 5);
          if (hit) hunkHit = true;
          overlapFiles.push({ file: fb.filename, hunk_overlap: hit });
        }
      }
      if (overlapFiles.length > 0 && hunkHit && (b.is_fix_like || b.is_revert)) {
        const sameAuthor = a.author === b.author;
        const involvesAgent =
          a.agent_class === 'coding_agent_bot' ||
          a.agent_class === 'ai_agent_signal' ||
          b.agent_class === 'coding_agent_bot' ||
          b.agent_class === 'ai_agent_signal';
        hunkOscillations.push({
          pr_a: a.number,
          pr_b: b.number,
          url_a: a.url,
          url_b: b.url,
          title_a: a.title,
          title_b: b.title,
          author_a: a.author,
          author_b: b.author,
          same_author: sameAuthor,
          involves_agent: involvesAgent,
          dt_hours: Number((dtMs / 3600000).toFixed(2)),
          hunk_overlap: hunkHit,
          overlapping_files: overlapFiles.slice(0, 5),
        });
        churnedPrNums.add(b.number);
      }
    }
  }

  const totalPrs = enriched.length;
  const mergedPrs = enriched.filter((p) => p.merged);
  const closedUnmergedPrs = enriched.filter((p) => p.closed_unmerged);
  const isCodingAgent = (p) => p.agent_class === 'coding_agent_bot' || p.agent_class === 'ai_agent_signal';
  const agentPrs = enriched.filter(isCodingAgent);
  const depMirrorPrs = enriched.filter((p) => p.agent_class === 'dep_or_mirror_bot');
  const agentMerged = agentPrs.filter((p) => p.merged);
  const agentAbandoned = agentPrs.filter((p) => p.closed_unmerged);
  const reverts = enriched.filter((p) => p.is_revert);

  const detailedMerged = detailed.filter((p) => p.merged && p.human_approvals !== null && p.agent_class !== 'dep_or_mirror_bot');
  const zombieGreenMerged = detailedMerged.filter((p) => p.human_approvals === 0);
  const agentDetailedMerged = detailedMerged.filter(isCodingAgent);
  const agentZombieGreen = agentDetailedMerged.filter((p) => p.human_approvals === 0);

  const hunkHitPairs = hunkOscillations.filter((o) => o.hunk_overlap);
  const alphaEndogenous = detailed.length > 0 ? Number((churnedPrNums.size / detailed.length).toFixed(3)) : 0;
  const wasteRateAll = (mergedPrs.length + closedUnmergedPrs.length) > 0
    ? Number((closedUnmergedPrs.length / (mergedPrs.length + closedUnmergedPrs.length)).toFixed(3))
    : 0;
  const wasteRateAgent = (agentMerged.length + agentAbandoned.length) > 0
    ? Number((agentAbandoned.length / (agentMerged.length + agentAbandoned.length)).toFixed(3))
    : 0;

  const grossMerged = detailedMerged.length;
  const revertOrChurnedMerged = detailedMerged.filter((p) => p.is_revert || churnedPrNums.has(p.number)).length;
  const netEffectiveMerged = Math.max(0, grossMerged - revertOrChurnedMerged);
  const netRatio = grossMerged > 0 ? Number((netEffectiveMerged / grossMerged).toFixed(3)) : 1;

  const hotspotFiles = [...fileTouchCounts.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([file, touches]) => ({ file, touches }));

  return {
    repo: repoInfo.full_name,
    stars: repoInfo.stargazers_count,
    analyzed_at_utc: new Date().toISOString(),
    sample: {
      total_prs_fetched: totalPrs,
      detailed_prs_with_diffs: detailed.length,
      merged_in_sample: mergedPrs.length,
      closed_unmerged_in_sample: closedUnmergedPrs.length,
      open_in_sample: enriched.filter((p) => p.state === 'open').length,
    },
    agent_footprint: {
      agent_or_bot_prs: agentPrs.length,
      agent_share_pct: totalPrs > 0 ? Number(((agentPrs.length / totalPrs) * 100).toFixed(1)) : 0,
      coding_agent_bot_prs: enriched.filter((p) => p.agent_class === 'coding_agent_bot').length,
      ai_attributed_prs: enriched.filter((p) => p.agent_class === 'ai_agent_signal').length,
      dep_or_mirror_bot_prs: depMirrorPrs.length,
      agent_merged: agentMerged.length,
      agent_closed_unmerged: agentAbandoned.length,
      agent_abandon_rate: wasteRateAgent,
      overall_abandon_rate: wasteRateAll,
    },
    causal_damper_metrics: {
      explicit_reverts: reverts.length,
      revert_prs: reverts.map((r) => ({ number: r.number, title: r.title, author: r.author, url: r.url })),
      oscillation_pairs_48h: hunkOscillations.length,
      exact_hunk_overlap_pairs_48h: hunkHitPairs.length,
      endogenous_churn_alpha: alphaEndogenous,
      zombie_green_unreviewed_merged: zombieGreenMerged.length,
      zombie_green_sample_size: detailedMerged.length,
      zombie_green_pct: detailedMerged.length > 0 ? Number(((zombieGreenMerged.length / detailedMerged.length) * 100).toFixed(1)) : 0,
      agent_zombie_green: `${agentZombieGreen.length}/${agentDetailedMerged.length}`,
      gross_merged_detailed: grossMerged,
      net_effective_merged: netEffectiveMerged,
      net_to_gross_ratio: netRatio,
    },
    thrashing_file_hotspots: hotspotFiles,
    top_hunk_oscillations: hunkHitPairs.slice(0, 8),
  };
}

// CLI entrypoint
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--out file.json]');
    console.log('Read-only GitHub PR forensics CLI via `gh api` (zero npm deps).');
    process.exit(0);
  }
  const repos = [];
  let prLimit = 60;
  let detailLimit = 30;
  let outPath = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--prs') prLimit = Number(args[++i]);
    else if (args[i] === '--detail') detailLimit = Number(args[++i]);
    else if (args[i] === '--out') outPath = args[++i];
    else repos.push(args[i]);
  }
  if (!repos.length) {
    console.error('Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--out file.json]');
    process.exit(1);
  }
  const reports = [];
  for (const r of repos) {
    console.error(`[CausalDamper] Scanning ${r} (prs=${prLimit}, detail=${detailLimit})...`);
    const rep = await analyzeRepo(r, { prLimit, detailLimit });
    reports.push(rep);
    const m = rep.causal_damper_metrics;
    const a = rep.agent_footprint;
    console.log(
      `${rep.repo} (${rep.stars}★) | AI/Bot PRs=${a.agent_or_bot_prs}/${rep.sample.total_prs_fetched} (${a.agent_share_pct}%) | ` +
      `AgentAbandon=${(a.agent_abandon_rate * 100).toFixed(0)}% | Reverts=${m.explicit_reverts} | ` +
      `HunkThrash48h=${m.exact_hunk_overlap_pairs_48h} | alpha=${m.endogenous_churn_alpha} | ` +
      `ZombieGreen=${m.zombie_green_unreviewed_merged}/${m.zombie_green_sample_size} (${m.zombie_green_pct}%) | ` +
      `Net/Gross=${m.net_effective_merged}/${m.gross_merged_detailed}`
    );
  }
  if (outPath) {
    const abs = path.resolve(process.cwd(), outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify({ generated_at_utc: new Date().toISOString(), repos: reports }, null, 2), 'utf8');
    console.error(`[CausalDamper] Saved full JSON report to ${abs}`);
  }
}
