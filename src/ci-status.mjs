const FAILING_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
]);

const PASSING_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

export function evaluateCiState(checkRunsResponse, commitStatusResponse) {
  const checkRuns = Array.isArray(checkRunsResponse?.check_runs) ? checkRunsResponse.check_runs : [];
  const statuses = Array.isArray(commitStatusResponse?.statuses) ? commitStatusResponse.statuses : [];

  let checkRunsPassed = 0;
  let checkRunsNeutralOrSkipped = 0;
  let checkRunsFailed = 0;
  let checkRunsPending = 0;

  for (const cr of checkRuns) {
    if (cr?.status !== 'completed' || cr?.conclusion === null || cr?.conclusion === undefined || cr?.conclusion === 'stale') {
      checkRunsPending += 1;
    } else if (FAILING_CONCLUSIONS.has(cr.conclusion)) {
      checkRunsFailed += 1;
    } else if (cr.conclusion === 'success') {
      checkRunsPassed += 1;
    } else if (PASSING_CONCLUSIONS.has(cr.conclusion)) {
      checkRunsNeutralOrSkipped += 1;
    } else {
      checkRunsFailed += 1;
    }
  }

  let statusesPassed = 0;
  let statusesFailed = 0;
  let statusesPending = 0;

  for (const st of statuses) {
    if (st?.state === 'success') statusesPassed += 1;
    else if (st?.state === 'failure' || st?.state === 'error') statusesFailed += 1;
    else statusesPending += 1;
  }

  const totalChecks = checkRuns.length + statuses.length;
  let state = 'none';
  if (totalChecks === 0) {
    state = 'none';
  } else if (checkRunsFailed > 0 || statusesFailed > 0) {
    state = 'red';
  } else if (checkRunsPending > 0 || statusesPending > 0) {
    state = 'pending';
  } else if (checkRunsPassed > 0 || statusesPassed > 0) {
    state = 'green';
  } else {
    state = 'neutral';
  }

  return {
    state,
    check_runs_total: checkRuns.length,
    check_runs_passed: checkRunsPassed,
    check_runs_neutral_or_skipped: checkRunsNeutralOrSkipped,
    check_runs_failed: checkRunsFailed,
    check_runs_pending: checkRunsPending,
    statuses_total: statuses.length,
    statuses_passed: statusesPassed,
    statuses_failed: statusesFailed,
    statuses_pending: statusesPending,
  };
}
