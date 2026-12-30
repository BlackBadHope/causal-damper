export function formatCliSummary(rep) {
  const m = rep.causal_damper_metrics;
  const a = rep.agent_footprint;
  return (
    `${rep.repo} (${rep.stars}★) | AI/Bot PRs=${a.agent_or_bot_prs}/${rep.sample.total_prs_fetched} (${a.agent_share_pct}%) | ` +
    `AgentAbandon=${(a.agent_abandon_rate * 100).toFixed(0)}% | Reverts=${m.explicit_reverts} | ` +
    `HunkThrash48h=${m.exact_hunk_overlap_pairs_48h} | alpha=${m.endogenous_churn_alpha} | ` +
    `ZombieGreen=${m.zombie_green_unreviewed_merged}/${m.zombie_green_sample_size} (${m.zombie_green_pct}%) | ` +
    `Net/Gross=${m.net_effective_merged}/${m.gross_merged_detailed}`
  );
}

export function buildJsonEnvelope(reports) {
  return {
    generated_at_utc: new Date().toISOString(),
    repos: reports,
  };
}
