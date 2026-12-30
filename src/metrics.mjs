import { classifyGhError, createGhClient, fetchPaginatedPulls } from './github-client.mjs';
import { classifyAuthor, isBotUser, isFixLikeTitle, isNoiseFile, isRevertTitle } from './classifier.mjs';
import { evaluateCiState } from './ci-status.mjs';
import { comparePrFileHunks, parseDetailedHunks } from './hunks.mjs';

import { ESTIMATE_NOTICE } from './report.mjs';

export function computeDateRange(prs) {
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const pr of prs) {
    for (const raw of [pr.created_at, pr.merged_at, pr.updated_at]) {
      if (!raw) continue;
      const ms = Date.parse(raw);
      if (Number.isFinite(ms)) {
        if (ms < minMs) minMs = ms;
        if (ms > maxMs) maxMs = ms;
      }
    }
  }
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
    return { earliest_utc: null, latest_utc: null, span_days: 0 };
  }
  return {
    earliest_utc: new Date(minMs).toISOString(),
    latest_utc: new Date(maxMs).toISOString(),
    span_days: Number(((maxMs - minMs) / (24 * 3600 * 1000)).toFixed(2)),
  };
}

export async function runWithPool(items, concurrency, fn) {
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

export async function analyzeRepo(
  repo,
  {
    prLimit = 60,
    detailLimit = 30,
    apiClient = createGhClient(),
    concurrency = 6,
    skipThresholdPct = 5,
  } = {},
) {
  const { data: repoInfo } = await apiClient.requestJson(`repos/${repo}`);
  const pagination = await fetchPaginatedPulls(apiClient, repo, prLimit);
  const prs = pagination.pulls;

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
      weak_branch_signal: auth.weak_branch_signal || null,
      branch: pr.head?.ref || '',
      head_sha: pr.head?.sha || null,
      base_sha: pr.base?.sha || null,
      state: pr.state,
      merged,
      closed_unmerged: closedUnmerged,
      created_at: pr.created_at,
      merged_at: pr.merged_at,
      updated_at: pr.updated_at,
      ts_ms: Date.parse(pr.merged_at || pr.created_at),
      is_revert: isRevertTitle(pr.title),
      is_fix_like: isFixLikeTitle(pr.title),
      files: [],
      detail_fetched: false,
      detail_failed: false,
      human_approvals: null,
      bot_reviews: null,
      ci_state: 'unknown',
    };
  });

  const detailTargets = [
    ...enriched.filter((p) => p.agent_class !== 'human_or_untagged' || p.is_revert),
    ...enriched.filter((p) => p.agent_class === 'human_or_untagged' && !p.is_revert && p.merged),
    ...enriched.filter((p) => p.agent_class === 'human_or_untagged' && !p.is_revert && !p.merged),
  ].slice(0, detailLimit);

  const apiErrors = [...pagination.errors];

  await runWithPool(detailTargets, concurrency, async (pr) => {
    const filesEndpoint = `repos/${repo}/pulls/${pr.number}/files?per_page=100`;
    const reviewsEndpoint = `repos/${repo}/pulls/${pr.number}/reviews?per_page=50`;
    const shouldCheckCi = pr.merged && pr.agent_class !== 'dep_or_mirror_bot' && Boolean(pr.head_sha);
    const checkRunsEndpoint = shouldCheckCi
      ? `repos/${repo}/commits/${pr.head_sha}/check-runs?per_page=100`
      : null;
    const statusEndpoint = shouldCheckCi
      ? `repos/${repo}/commits/${pr.head_sha}/status`
      : null;
    try {
      const requests = [
        apiClient.requestJson(filesEndpoint),
        apiClient.requestJson(reviewsEndpoint),
      ];
      if (shouldCheckCi) {
        requests.push(apiClient.requestJson(checkRunsEndpoint));
        requests.push(apiClient.requestJson(statusEndpoint));
      }
      const [filesRes, reviewsRes, checkRunsRes, statusRes] = await Promise.all(requests);
      const files = filesRes.data;
      const reviews = reviewsRes.data;
      if (!Array.isArray(files) || !Array.isArray(reviews)) {
        throw classifyGhError(
          Object.assign(new Error('Expected array payload for PR files/reviews'), {
            errorType: 'invalid_json',
            status: 200,
          }),
          filesEndpoint,
        );
      }
      pr.files = files
        .filter((f) => !isNoiseFile(f.filename))
        .map((f) => {
          const detailedHunks = parseDetailedHunks(f.patch);
          return {
            filename: f.filename,
            additions: f.additions || 0,
            deletions: f.deletions || 0,
            patch_missing: !f.patch,
            detailed_hunks: detailedHunks,
            hunks: detailedHunks.map((h) => h.newRange),
          };
        });
      const DECISIVE_REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
      const latestHumanDecision = new Map();
      const botReviewers = new Set();
      const authorLower = String(pr.author || '').toLowerCase();
      const decisiveHumanReviews = [];
      for (let index = 0; index < reviews.length; index++) {
        const review = reviews[index];
        if (!review || typeof review !== 'object') continue;
        const login = review.user?.login || '';
        if (!login) continue;
        if (isBotUser(review.user)) {
          botReviewers.add(login);
          continue;
        }
        const loginLower = login.toLowerCase();
        if (loginLower === authorLower) continue;
        const state = String(review.state || '').toUpperCase();
        if (!DECISIVE_REVIEW_STATES.has(state)) continue;
        const rawTs = review.submitted_at || review.created_at || null;
        const ts = rawTs ? Date.parse(rawTs) : NaN;
        decisiveHumanReviews.push({ loginLower, state, index, ts: Number.isFinite(ts) ? ts : null });
      }
      decisiveHumanReviews.sort((a, b) => {
        if ((a.ts === null) !== (b.ts === null)) return a.ts === null ? 1 : -1;
        if (a.ts !== null && a.ts !== b.ts) return a.ts - b.ts;
        return a.index - b.index;
      });
      for (const { loginLower, state } of decisiveHumanReviews) {
        latestHumanDecision.set(loginLower, state);
      }
      let humanApprovals = 0;
      for (const state of latestHumanDecision.values()) {
        if (state === 'APPROVED') humanApprovals += 1;
      }
      pr.human_approvals = humanApprovals;
      pr.bot_reviews = botReviewers.size;
      if (shouldCheckCi) {
        const checkRunsData = checkRunsRes?.data;
        const statusData = statusRes?.data;
        const validCheckRuns =
          checkRunsData !== null &&
          typeof checkRunsData === 'object' &&
          !Array.isArray(checkRunsData) &&
          Array.isArray(checkRunsData.check_runs);
        const validStatus =
          statusData !== null &&
          typeof statusData === 'object' &&
          !Array.isArray(statusData) &&
          Array.isArray(statusData.statuses);
        if (!validCheckRuns) {
          throw classifyGhError(
            Object.assign(new Error('Expected object payload with check_runs array for commit check-runs'), {
              errorType: 'invalid_json',
              status: checkRunsRes?.status ?? 200,
            }),
            checkRunsEndpoint,
          );
        }
        if (!validStatus) {
          throw classifyGhError(
            Object.assign(new Error('Expected object payload with statuses array for commit status'), {
              errorType: 'invalid_json',
              status: statusRes?.status ?? 200,
            }),
            statusEndpoint,
          );
        }
        pr.ci_state = evaluateCiState(checkRunsData, statusData).state;
      }
      pr.detail_fetched = true;
    } catch (err) {
      const classified = classifyGhError(err, err?.endpoint || filesEndpoint);
      pr.files = [];
      pr.ci_state = 'unknown';
      pr.detail_failed = true;
      apiErrors.push({
        pr_number: pr.number,
        endpoint: classified.endpoint || filesEndpoint,
        error_type: classified.errorType,
        status: classified.status,
        message: classified.message,
      });
    }
  });

  const failedDetailTargets = detailTargets.filter((p) => p.detail_failed);
  const hasPaginationError =
    Boolean(pagination.shortfallReason) && pagination.shortfallReason !== 'repo_exhausted';
  const paginationMissing = hasPaginationError ? Math.max(1, prLimit - prs.length) : 0;
  const skippedPrs = failedDetailTargets.length + paginationMissing;
  const detailDenominator = detailTargets.length;
  const detailExceeds =
    detailDenominator > 0 && failedDetailTargets.length * 100 > detailDenominator * skipThresholdPct;
  const paginationExceeds =
    paginationMissing > 0 && paginationMissing * 100 > prLimit * skipThresholdPct;
  const effectiveDenominator =
    paginationMissing > 0 ? Math.max(prLimit, detailDenominator) : detailDenominator;
  const combinedExceeds =
    effectiveDenominator > 0 && skippedPrs * 100 > effectiveDenominator * skipThresholdPct;
  const skippedPct =
    effectiveDenominator > 0 ? Number(((skippedPrs / effectiveDenominator) * 100).toFixed(1)) : 0;
  const exceedsSkipThreshold = detailExceeds || paginationExceeds || combinedExceeds;
  const incomplete = skippedPrs > 0 || apiErrors.length > 0;

  const detailed = detailTargets
    .filter((p) => p.detail_fetched && p.files.length > 0)
    .sort((a, b) => a.ts_ms - b.ts_ms);
  const WINDOW_MS = 48 * 3600 * 1000;

  const hunkOscillations = [];
  const fileTouchCounts = new Map();
  const churnedPrNums = new Set();

  let truncatedPatchFilesCount = 0;
  for (const pr of detailed) {
    for (const f of pr.files) {
      fileTouchCounts.set(f.filename, (fileTouchCounts.get(f.filename) || 0) + 1);
      if (f.patch_missing) truncatedPatchFilesCount += 1;
    }
  }

  const PAD_LINES = 5;
  for (let i = 0; i < detailed.length; i++) {
    const a = detailed[i];
    const mapA = new Map(a.files.map((f) => [f.filename, f.detailed_hunks]));
    for (let j = i + 1; j < detailed.length; j++) {
      const b = detailed[j];
      const dtMs = b.ts_ms - a.ts_ms;
      if (dtMs > WINDOW_MS) break;
      const sameBaseSha = Boolean(a.base_sha && b.base_sha && a.base_sha === b.base_sha);
      const overlapFiles = [];
      let hunkHit = false;
      for (const fb of b.files) {
        if (mapA.has(fb.filename)) {
          const intervening = [];
          if (!sameBaseSha) {
            for (let k = i + 1; k < j; k++) {
              const mid = detailed[k];
              if (!mid.merged) continue;
              const midFile = mid.files.find((f) => f.filename === fb.filename);
              if (midFile && midFile.detailed_hunks.length > 0) {
                intervening.push(midFile.detailed_hunks);
              }
            }
          }
          const hit = comparePrFileHunks(mapA.get(fb.filename), fb.detailed_hunks, intervening, {
            sameBaseSha,
            pad: PAD_LINES,
          });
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
  const weakBranchPrs = enriched.filter((p) => Boolean(p.weak_branch_signal));
  const weakBranchOnlyPrs = weakBranchPrs.filter((p) => p.agent_class === 'human_or_untagged');
  const reverts = enriched.filter((p) => p.is_revert);

  const detailedMerged = detailed.filter(
    (p) => p.merged && p.human_approvals !== null && p.agent_class !== 'dep_or_mirror_bot',
  );
  const mergedWithoutReview = detailedMerged.filter((p) => p.human_approvals === 0);
  const zombieGreenMerged = mergedWithoutReview.filter((p) => p.ci_state === 'green');
  const zombieGreenCiBreakdown = { green: 0, red: 0, pending: 0, none: 0, neutral: 0, unknown: 0 };
  for (const p of mergedWithoutReview) {
    const key = Object.prototype.hasOwnProperty.call(zombieGreenCiBreakdown, p.ci_state) ? p.ci_state : 'unknown';
    zombieGreenCiBreakdown[key] += 1;
  }
  const agentDetailedMerged = detailedMerged.filter(isCodingAgent);
  const agentZombieGreen = agentDetailedMerged.filter((p) => p.human_approvals === 0 && p.ci_state === 'green');

  const hunkHitPairs = hunkOscillations.filter((o) => o.hunk_overlap);
  const alphaEndogenous = detailed.length > 0 ? Number((churnedPrNums.size / detailed.length).toFixed(3)) : 0;
  const wasteRateAll =
    mergedPrs.length + closedUnmergedPrs.length > 0
      ? Number((closedUnmergedPrs.length / (mergedPrs.length + closedUnmergedPrs.length)).toFixed(3))
      : 0;
  const wasteRateAgent =
    agentMerged.length + agentAbandoned.length > 0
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

  const dateRange = computeDateRange(enriched);

  return {
    repo: repoInfo.full_name,
    stars: repoInfo.stargazers_count,
    analyzed_at_utc: new Date().toISOString(),
    is_estimate: true,
    estimate_notice: ESTIMATE_NOTICE,
    incomplete,
    completeness: {
      status: incomplete ? 'incomplete' : 'complete',
      incomplete,
      detail_targets: detailDenominator,
      detail_succeeded: detailTargets.filter((p) => p.detail_fetched).length,
      skipped_prs: skippedPrs,
      skipped_denominator: effectiveDenominator,
      skipped_pct: skippedPct,
      skip_threshold_pct: skipThresholdPct,
      exceeds_skip_threshold: exceedsSkipThreshold,
      api_error_count: apiErrors.length,
      api_errors: apiErrors,
    },
    sample: {
      requested_prs: prLimit,
      total_prs_fetched: totalPrs,
      pages_fetched: pagination.pagesFetched,
      fewer_than_requested: pagination.fewerThanRequested,
      shortfall_reason: pagination.shortfallReason,
      detailed_prs_with_diffs: detailed.length,
      date_range: dateRange,
      merged_in_sample: mergedPrs.length,
      closed_unmerged_in_sample: closedUnmergedPrs.length,
      open_in_sample: enriched.filter((p) => p.state === 'open').length,
    },
    agent_footprint: {
      agent_or_bot_prs: agentPrs.length,
      agent_share_pct: totalPrs > 0 ? Number(((agentPrs.length / totalPrs) * 100).toFixed(1)) : 0,
      coding_agent_bot_prs: enriched.filter((p) => p.agent_class === 'coding_agent_bot').length,
      ai_attributed_prs: enriched.filter((p) => p.agent_class === 'ai_agent_signal').length,
      weak_branch_signal_prs: weakBranchPrs.length,
      weak_branch_signal_only_prs: weakBranchOnlyPrs.length,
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
      merged_without_review: mergedWithoutReview.length,
      merged_without_review_pct:
        detailedMerged.length > 0
          ? Number(((mergedWithoutReview.length / detailedMerged.length) * 100).toFixed(1))
          : 0,
      ci_green_merged_without_review: zombieGreenMerged.length,
      zombie_green_unreviewed_merged: zombieGreenMerged.length,
      zombie_green_sample_size: detailedMerged.length,
      zombie_green_pct:
        detailedMerged.length > 0
          ? Number(((zombieGreenMerged.length / detailedMerged.length) * 100).toFixed(1))
          : 0,
      zombie_green_ci_breakdown: zombieGreenCiBreakdown,
      agent_zombie_green: `${agentZombieGreen.length}/${agentDetailedMerged.length}`,
      gross_merged_detailed: grossMerged,
      net_effective_merged: netEffectiveMerged,
      net_to_gross_ratio: netRatio,
    },
    methodology: {
      hunk_overlap: {
        is_heuristic: true,
        method: 'base_aligned_hunk_projection_heuristic',
        padding_lines: PAD_LINES,
        truncated_patch_files_count: truncatedPatchFilesCount,
        limitations: [
          'Line-offset projection only observes merged PRs within the sampled --detail set; direct commits or unsampled PRs touching the same file can still shift line numbers.',
          'GitHub API omits patch text for very large diffs and does not track semantic AST equivalence across file renames.',
          'Proximity padding (+/-5 lines) is a heuristic estimate rather than exact git-blame lineage.',
        ],
      },
    },
    thrashing_file_hotspots: hotspotFiles,
    top_hunk_oscillations: hunkHitPairs.slice(0, 8),
  };
}
