import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRepo } from '../analyze_repo.mjs';

function makeMergedPr(num) {
  return {
    number: num,
    title: `feat: change ${num}`,
    html_url: `https://github.com/acme/ci-demo/pull/${num}`,
    user: { login: 'alice', type: 'User' },
    head: { ref: `feat/change-${num}`, sha: `sha${num}` },
    base: { sha: `base${num}` },
    body: '',
    state: 'closed',
    created_at: `2026-11-${String(10 + num).padStart(2, '0')}T10:00:00Z`,
    merged_at: `2026-11-${String(10 + num).padStart(2, '0')}T12:00:00Z`,
    updated_at: `2026-11-${String(10 + num).padStart(2, '0')}T12:00:00Z`,
  };
}

test('CD5: evaluateCiState distinguishes green, red, pending, neutral, and none across check runs and statuses', async () => {
  const mod = await import('../src/ci-status.mjs');
  assert.equal(typeof mod.evaluateCiState, 'function');

  // All check runs green (plus skipped)
  assert.equal(
    mod.evaluateCiState(
      {
        total_count: 2,
        check_runs: [
          { name: 'test', status: 'completed', conclusion: 'success' },
          { name: 'optional', status: 'completed', conclusion: 'skipped' },
        ],
      },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'green',
  );

  // All skipped/neutral with zero actual success -> neutral (not green)
  assert.equal(
    mod.evaluateCiState(
      { total_count: 1, check_runs: [{ name: 'skip-only', status: 'completed', conclusion: 'skipped' }] },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'neutral',
  );

  // Failing check run -> red
  assert.equal(
    mod.evaluateCiState(
      {
        total_count: 2,
        check_runs: [
          { name: 'lint', status: 'completed', conclusion: 'success' },
          { name: 'unit', status: 'completed', conclusion: 'failure' },
        ],
      },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'red',
  );

  // Timed-out or cancelled check run -> red
  assert.equal(
    mod.evaluateCiState(
      { total_count: 1, check_runs: [{ name: 'e2e', status: 'completed', conclusion: 'timed_out' }] },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'red',
  );

  // Pending check run -> pending
  assert.equal(
    mod.evaluateCiState(
      { total_count: 1, check_runs: [{ name: 'build', status: 'in_progress', conclusion: null }] },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'pending',
  );

  // No check runs and no commit statuses -> none
  assert.equal(
    mod.evaluateCiState(
      { total_count: 0, check_runs: [] },
      { state: 'pending', total_count: 0, statuses: [] },
    ).state,
    'none',
  );

  // Legacy commit status success -> green
  assert.equal(
    mod.evaluateCiState(
      { total_count: 0, check_runs: [] },
      { state: 'success', total_count: 1, statuses: [{ context: 'travis-ci', state: 'success' }] },
    ).state,
    'green',
  );

  // Green check runs + failing legacy commit status -> red
  assert.equal(
    mod.evaluateCiState(
      { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
      { state: 'failure', total_count: 1, statuses: [{ context: 'legacy-ci', state: 'failure' }] },
    ).state,
    'red',
  );
});

test('CD5: Zombie-Green counts only unreviewed merges with verified green CI and distinguishes merged_without_review', async () => {
  const prs = [1, 2, 3, 4, 5, 6].map(makeMergedPr);
  const checkRunsBySha = {
    sha1: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
    sha2: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] },
    sha3: { total_count: 1, check_runs: [{ name: 'ci', status: 'in_progress', conclusion: null }] },
    sha4: { total_count: 0, check_runs: [] },
    sha5: { total_count: 0, check_runs: [] },
    sha6: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
  };
  const statusesBySha = {
    sha1: { state: 'pending', total_count: 0, statuses: [] },
    sha2: { state: 'pending', total_count: 0, statuses: [] },
    sha3: { state: 'pending', total_count: 0, statuses: [] },
    sha4: { state: 'pending', total_count: 0, statuses: [] },
    sha5: { state: 'success', total_count: 1, statuses: [{ context: 'circleci', state: 'success' }] },
    sha6: { state: 'pending', total_count: 0, statuses: [] },
  };

  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/ci-demo') {
        return { data: { full_name: 'acme/ci-demo', stargazers_count: 77 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/app.js', additions: 3, deletions: 1, patch: '@@ -1,2 +1,4 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      const revMatch = endpoint.match(/\/pulls\/(\d+)\/reviews/);
      if (revMatch) {
        const num = Number(revMatch[1]);
        const reviews = num === 6 ? [{ user: { login: 'bob', type: 'User' }, state: 'APPROVED' }] : [];
        return { data: reviews, headers: {}, status: 200 };
      }
      const crMatch = endpoint.match(/\/commits\/([^/?]+)\/check-runs/);
      if (crMatch) return { data: checkRunsBySha[crMatch[1]], headers: {}, status: 200 };
      const stMatch = endpoint.match(/\/commits\/([^/?]+)\/status/);
      if (stMatch) return { data: statusesBySha[stMatch[1]], headers: {}, status: 200 };
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const rep = await analyzeRepo('acme/ci-demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  const m = rep.causal_damper_metrics;

  assert.equal(m.merged_without_review, 5);
  assert.equal(m.ci_green_merged_without_review, 2);
  assert.equal(m.zombie_green_unreviewed_merged, 2);
  assert.equal(m.zombie_green_sample_size, 6);
  assert.equal(m.zombie_green_pct, 33.3);
  assert.equal(m.zombie_green_ci_breakdown.green, 2);
  assert.equal(m.zombie_green_ci_breakdown.red, 1);
  assert.equal(m.zombie_green_ci_breakdown.pending, 1);
  assert.equal(m.zombie_green_ci_breakdown.none, 1);
});

test('CD5: check-runs API failure marks report incomplete and never assumes CI was green', async () => {
  const prs = [makeMergedPr(1)];
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/ci-demo') {
        return { data: { full_name: 'acme/ci-demo', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/app.js', additions: 3, deletions: 1, patch: '@@ -1,2 +1,4 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) return { data: [], headers: {}, status: 200 };
      if (endpoint.includes('/check-runs')) {
        throw Object.assign(new Error('Internal Server Error (HTTP 500)'), {
          errorType: 'server_error',
          status: 500,
          endpoint,
        });
      }
      if (endpoint.includes('/status')) {
        return { data: { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const rep = await analyzeRepo('acme/ci-demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.completeness.skipped_prs, 1);
  assert.equal(rep.causal_damper_metrics.zombie_green_unreviewed_merged, 0);
});
