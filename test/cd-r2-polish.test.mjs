import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRepo, classifyGhError, createGhClient } from '../analyze_repo.mjs';

function makePr(num, overrides = {}) {
  const day = String(1 + ((num - 1) % 28)).padStart(2, '0');
  return {
    number: num,
    title: `feat: change ${num}`,
    html_url: `https://github.com/acme/demo/pull/${num}`,
    user: { login: 'alice', type: 'User' },
    head: { ref: `feat/change-${num}`, sha: `sha${num}` },
    base: { sha: `base${num}` },
    body: '',
    state: 'closed',
    created_at: `2026-11-${day}T10:00:00Z`,
    merged_at: `2026-11-${day}T12:00:00Z`,
    updated_at: `2026-11-${day}T12:00:00Z`,
    ...overrides,
  };
}

test('R2-1 (P2 CD1): 403 permission error with gh api --include X-RateLimit-Remaining: 4999 headers is forbidden, not rate_limit', async () => {
  const permStdout =
    'HTTP/2 403 Forbidden\r\n' +
    'X-RateLimit-Limit: 5000\r\n' +
    'X-RateLimit-Remaining: 4999\r\n' +
    'X-RateLimit-Reset: 1767100000\r\n' +
    'Content-Type: application/json; charset=utf-8\r\n\r\n' +
    '{"message":"Resource not accessible by integration","documentation_url":"https://docs.github.com/rest"}';

  const permErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
      stdout: permStdout,
    }),
    'repos/acme/private',
  );
  assert.equal(permErr.status, 403);
  assert.equal(permErr.errorType, 'forbidden');

  // Same via createGhClient with proxy CONNECT + 403 permission error headers
  const proxyPermClient = createGhClient({
    execFileFn: async () => {
      throw Object.assign(new Error('Command failed'), {
        stderr: 'gh: Forbidden (HTTP 403)',
        stdout:
          'HTTP/1.1 200 Connection established\r\nProxy-Agent: corp\r\n\r\n' +
          permStdout,
      });
    },
  });
  await assert.rejects(
    () => proxyPermClient.requestJson('repos/acme/private'),
    (err) => err.status === 403 && err.errorType === 'forbidden',
  );

  // Headers-only 403 stdout (no blank-line separator) with remaining=4999 -> forbidden
  const headersOnlyForbidden = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout: 'HTTP/2 403 Forbidden\r\nX-RateLimit-Limit: 5000\r\nX-RateLimit-Remaining: 4999',
    }),
    'repos/acme/private',
  );
  assert.equal(headersOnlyForbidden.status, 403);
  assert.equal(headersOnlyForbidden.errorType, 'forbidden');

  // 403 with X-RateLimit-Remaining: 0 header IS rate_limit even with generic body
  const zeroRemainingErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout:
        'HTTP/2 403 Forbidden\r\n' +
        'X-RateLimit-Limit: 5000\r\n' +
        'X-RateLimit-Remaining: 0\r\n\r\n' +
        '{"message":"Forbidden"}',
    }),
    'repos/acme/demo',
  );
  assert.equal(zeroRemainingErr.status, 403);
  assert.equal(zeroRemainingErr.errorType, 'rate_limit');

  // 403 with Retry-After header IS rate_limit even when X-RateLimit-Remaining > 0
  const retryAfterErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout:
        'HTTP/2 403 Forbidden\r\n' +
        'X-RateLimit-Limit: 5000\r\n' +
        'X-RateLimit-Remaining: 4999\r\n' +
        'Retry-After: 60\r\n\r\n' +
        '{"message":"Please wait a few minutes before you try again."}',
    }),
    'repos/acme/demo',
  );
  assert.equal(retryAfterErr.status, 403);
  assert.equal(retryAfterErr.errorType, 'rate_limit');

  // 403 with secondary rate limit in response body IS rate_limit even when X-RateLimit-Remaining > 0
  const bodySecondaryErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout:
        'HTTP/2 403 Forbidden\r\n' +
        'X-RateLimit-Limit: 5000\r\n' +
        'X-RateLimit-Remaining: 4999\r\n\r\n' +
        '{"message":"You have exceeded a secondary rate limit."}',
    }),
    'repos/acme/demo',
  );
  assert.equal(bodySecondaryErr.status, 403);
  assert.equal(bodySecondaryErr.errorType, 'rate_limit');
});

test('R2-2 (P2 CD5): review chronological sorting is strictly transitive when timestamp-less reviews sit between timestamped reviews', async () => {
  const prs = [1, 2, 3].map((n) => makePr(n));
  const reviewsByPr = {
    // PR 1: exact non-transitive case — COMMENTED(ts=null) sits between DISMISSED@12:00 and APPROVED@10:00 -> NOT approved
    1: [
      { user: { login: 'bob', type: 'User' }, state: 'DISMISSED', submitted_at: '2026-11-10T12:00:00Z' },
      { user: { login: 'carol', type: 'User' }, state: 'COMMENTED' },
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-10T10:00:00Z' },
    ],
    // PR 2: decisive timestamp-less review (carol CHANGES_REQUESTED) between bob's DISMISSED@12:00 and APPROVED@10:00 -> NOT approved
    2: [
      { user: { login: 'bob', type: 'User' }, state: 'DISMISSED', submitted_at: '2026-11-11T12:00:00Z' },
      { user: { login: 'carol', type: 'User' }, state: 'CHANGES_REQUESTED' },
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-11T10:00:00Z' },
    ],
    // PR 3: APPROVED@10:00 before COMMENTED(ts=null) before CHANGES_REQUESTED@09:00 -> APPROVED (10:00 > 09:00)
    3: [
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-12T10:00:00Z' },
      { user: { login: 'coderabbitai[bot]', type: 'Bot' }, state: 'COMMENTED' },
      { user: { login: 'bob', type: 'User' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-12T09:00:00Z' },
    ],
  };

  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/app.js', additions: 3, deletions: 1, patch: '@@ -1,2 +1,4 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      const rm = endpoint.match(/\/pulls\/(\d+)\/reviews/);
      if (rm) return { data: reviewsByPr[Number(rm[1])], headers: {}, status: 200 };
      if (endpoint.includes('/check-runs')) {
        return {
          data: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/status')) {
        return { data: { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const rep = await analyzeRepo('acme/demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  assert.equal(
    rep.causal_damper_metrics.merged_without_review,
    2,
    'PRs 1 and 2 must be unreviewed (DISMISSED@12:00 supersedes APPROVED@10:00) while PR 3 stays approved',
  );
  assert.equal(rep.causal_damper_metrics.zombie_green_unreviewed_merged, 2);
  assert.equal(rep.causal_damper_metrics.zombie_green_sample_size, 3);
});
