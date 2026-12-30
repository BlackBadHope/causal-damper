export const ESTIMATE_NOTICE =
  'Heuristic estimate based on sampled GitHub PR metadata, reviews, CI checks, and diff patches; not a complete repository audit.';

export function formatDateRangeShort(dateRange) {
  if (!dateRange?.earliest_utc || !dateRange?.latest_utc) return 'n/a';
  const start = String(dateRange.earliest_utc).slice(0, 10);
  const end = String(dateRange.latest_utc).slice(0, 10);
  return `${start}..${end}`;
}

export function formatCliSummary(rep) {
  const m = rep.causal_damper_metrics;
  const a = rep.agent_footprint;
  const s = rep.sample;
  const c = rep.completeness || { skipped_prs: 0, incomplete: false };
  const period = formatDateRangeShort(s.date_range);
  const requested = s.requested_prs ?? s.total_prs_fetched;
  const statusTag = c.incomplete ? ' [INCOMPLETE]' : '';
  return (
    `${rep.repo} (${rep.stars}★) [ESTIMATE]${statusTag} | ` +
    `Sample=${s.total_prs_fetched}/${requested} (${s.detailed_prs_with_diffs} detailed) | ` +
    `Period=${period} | Skipped=${c.skipped_prs} | ` +
    `AI/Bot PRs=${a.agent_or_bot_prs}/${s.total_prs_fetched} (${a.agent_share_pct}%, weak_branch=${a.weak_branch_signal_only_prs ?? 0}) | ` +
    `AgentAbandon=${(a.agent_abandon_rate * 100).toFixed(0)}% | Reverts=${m.explicit_reverts} | ` +
    `HunkThrash48h=${m.exact_hunk_overlap_pairs_48h} | alpha=${m.endogenous_churn_alpha} | ` +
    `ZombieGreen=${m.zombie_green_unreviewed_merged}/${m.zombie_green_sample_size} (${m.zombie_green_pct}%, unreviewed=${m.merged_without_review ?? m.zombie_green_unreviewed_merged}) | ` +
    `Net/Gross=${m.net_effective_merged}/${m.gross_merged_detailed}`
  );
}

export function formatMarkdownReport(rep) {
  const m = rep.causal_damper_metrics;
  const a = rep.agent_footprint;
  const s = rep.sample;
  const c = rep.completeness || {
    status: 'complete',
    incomplete: false,
    skipped_prs: 0,
    skipped_pct: 0,
    detail_targets: s.detailed_prs_with_diffs,
  };
  const period = formatDateRangeShort(s.date_range);
  const requested = s.requested_prs ?? s.total_prs_fetched;

  const lines = [
    `## ${rep.repo} (${rep.stars}★)`,
    '',
    `> **Estimate:** ${rep.estimate_notice || ESTIMATE_NOTICE}`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| Completeness | ${c.incomplete ? 'INCOMPLETE' : 'complete'} |`,
    `| Sample size | ${s.total_prs_fetched} fetched / ${requested} requested (${s.detailed_prs_with_diffs} detailed with diffs) |`,
    `| Period (UTC) | ${period} (${s.date_range?.span_days ?? 0} days) |`,
    `| Skipped PRs | ${c.skipped_prs} (${c.skipped_pct}%) |`,
    `| Confirmed AI/Bot PRs | ${a.agent_or_bot_prs}/${s.total_prs_fetched} (${a.agent_share_pct}%) |`,
    `| Weak branch signal only | ${a.weak_branch_signal_only_prs ?? 0} (separate from confirmed AI/bot attribution) |`,
    `| Agent abandon rate | ${(a.agent_abandon_rate * 100).toFixed(1)}% (${a.agent_closed_unmerged} closed unmerged / ${a.agent_merged + a.agent_closed_unmerged} closed) |`,
    `| Explicit reverts | ${m.explicit_reverts} |`,
    `| Hunk overlap 48h (heuristic) | ${m.exact_hunk_overlap_pairs_48h} pairs (alpha=${m.endogenous_churn_alpha}) |`,
    `| Merged without review | ${m.merged_without_review ?? m.zombie_green_unreviewed_merged}/${m.zombie_green_sample_size} (${m.merged_without_review_pct ?? m.zombie_green_pct}%) |`,
    `| CI-green merged without review (Zombie-Green) | ${m.ci_green_merged_without_review ?? m.zombie_green_unreviewed_merged}/${m.zombie_green_sample_size} (${m.zombie_green_pct}%) |`,
    `| Net / Gross merged (detailed) | ${m.net_effective_merged}/${m.gross_merged_detailed} (${m.net_to_gross_ratio}) |`,
  ];

  return lines.join('\n');
}

export function buildJsonEnvelope(reports) {
  return {
    is_estimate: true,
    estimate_notice: ESTIMATE_NOTICE,
    generated_at_utc: new Date().toISOString(),
    repos: reports,
  };
}
