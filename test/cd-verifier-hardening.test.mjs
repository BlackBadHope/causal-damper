import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeRepo,
  classifyAuthor,
  classifyGhError,
  comparePrFileHunks,
  createGhClient,
  isBotUser,
  parseDetailedHunks,
  parseHttpResponse,
  projectRangesForward,
  runCli,
} from '../analyze_repo.mjs';
import { EXACT_CODING_AGENT_BOT_LOGINS } from '../src/classifier.mjs';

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

test('VH-1 (P1 CD1): combined pagination + detail skips exceeding 5% triggers exceeds_skip_threshold and non-zero exit', async () => {
  // 4/100 missing from pagination (4% <= 5%) AND 4/96 failed details (4.17% <= 5%) -> 8/100 = 8% > 5%
  const page1 = Array.from({ length: 96 }, (_, i) => makePr(i + 1));
  const failDetailNums = new Set([1, 2, 3, 4]);

  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 50 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) {
        const url = new URL(endpoint.startsWith('http') ? endpoint : `https://api.github.com/${endpoint}`);
        const page = Number(url.searchParams.get('page') || 1);
        if (page === 1) {
          return {
            data: page1,
            headers: {
              link: '<https://api.github.com/repos/acme/demo/pulls?state=all&sort=updated&direction=desc&per_page=100&page=2>; rel="next"',
            },
            status: 200,
          };
        }
        throw Object.assign(new Error('HTTP 500 Internal Server Error'), {
          errorType: 'server_error',
          status: 500,
          endpoint,
        });
      }
      const fm = endpoint.match(/\/pulls\/(\d+)\/files/);
      if (fm) {
        const num = Number(fm[1]);
        if (failDetailNums.has(num)) {
          throw Object.assign(new Error('HTTP 500 Internal Server Error'), {
            errorType: 'server_error',
            status: 500,
            endpoint,
          });
        }
        return {
          data: [{ filename: `src/f_${num}.js`, additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) {
        return { data: [{ user: { login: 'bob', type: 'User' }, state: 'APPROVED' }], headers: {}, status: 200 };
      }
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

  const rep = await analyzeRepo('acme/demo', { prLimit: 100, detailLimit: 100, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.completeness.skipped_prs, 8);
  assert.equal(rep.completeness.skipped_pct, 8);
  assert.equal(
    rep.completeness.exceeds_skip_threshold,
    true,
    'Combined 4 pagination + 4 detail skips out of 100 (8%) must exceed 5% threshold',
  );

  const errLines = [];
  const exitCode = await runCli(['acme/demo', '--prs', '100', '--detail', '100'], {
    stdout: () => {},
    stderr: (l) => errLines.push(l),
    analyzeRepoFn: (r, opts) => analyzeRepo(r, { ...opts, apiClient: client }),
  });
  assert.equal(exitCode, 2, 'CLI must exit non-zero (2) when combined skips exceed threshold');
});

test('VH-2 (P1 CD2): cyclic Link rel="next" and zero-progress pages terminate cleanly with incomplete error', async () => {
  // Subcase A: cyclic rel="next" (page 1 -> page 2 -> page 1)
  const page1 = Array.from({ length: 50 }, (_, i) => makePr(100 - i));
  const page2 = Array.from({ length: 20 }, (_, i) => makePr(50 - i));
  let cyclicCalls = 0;

  const cyclicClient = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/cycle') {
        return { data: { full_name: 'acme/cycle', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) {
        cyclicCalls += 1;
        if (cyclicCalls > 10) {
          throw new Error('INFINITE_LOOP_GUARD: cyclic Link rel="next" was not broken');
        }
        const url = new URL(endpoint.startsWith('http') ? endpoint : `https://api.github.com/${endpoint}`);
        const page = Number(url.searchParams.get('page') || 1);
        if (page === 1) {
          return {
            data: page1,
            headers: {
              link: '<https://api.github.com/repos/acme/cycle/pulls?state=all&sort=updated&direction=desc&per_page=100&page=2>; rel="next"',
            },
            status: 200,
          };
        }
        return {
          data: page2,
          headers: {
            link: '<https://api.github.com/repos/acme/cycle/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1>; rel="next"',
          },
          status: 200,
        };
      }
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/a.js', additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) return { data: [], headers: {}, status: 200 };
      if (endpoint.includes('/check-runs')) {
        return { data: { total_count: 0, check_runs: [] }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/status')) {
        return { data: { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const repCycle = await analyzeRepo('acme/cycle', { prLimit: 150, detailLimit: 1, apiClient: cyclicClient });
  assert.equal(cyclicCalls, 2, 'Must stop immediately when rel="next" repeats a visited endpoint');
  assert.equal(repCycle.incomplete, true);
  assert.equal(repCycle.sample.total_prs_fetched, 70);
  assert.equal(repCycle.sample.shortfall_reason, 'pagination_cycle');
  assert.ok(repCycle.completeness.api_error_count >= 1);
  assert.equal(repCycle.completeness.api_errors[0].error_type, 'pagination_cycle');

  // Subcase B: distinct rel="next" URLs returning 0 new unique PRs on page 2
  let stallCalls = 0;
  const stallClient = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/stall') {
        return { data: { full_name: 'acme/stall', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) {
        stallCalls += 1;
        if (stallCalls > 10) {
          throw new Error('INFINITE_LOOP_GUARD: zero-progress pagination was not broken');
        }
        return {
          data: page1,
          headers: {
            link: `<https://api.github.com/repos/acme/stall/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${stallCalls + 1}>; rel="next"`,
          },
          status: 200,
        };
      }
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/a.js', additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) return { data: [], headers: {}, status: 200 };
      if (endpoint.includes('/check-runs')) {
        return { data: { total_count: 0, check_runs: [] }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/status')) {
        return { data: { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const repStall = await analyzeRepo('acme/stall', { prLimit: 150, detailLimit: 1, apiClient: stallClient });
  assert.equal(stallCalls, 2, 'Must stop immediately when a non-empty page yields 0 new unique PRs');
  assert.equal(repStall.incomplete, true);
  assert.equal(repStall.sample.total_prs_fetched, 50);
  assert.equal(repStall.sample.shortfall_reason, 'pagination_cycle');
  assert.ok(repStall.completeness.api_error_count >= 1);
});

test('VH-3 (P2 CD6): pure-insertion intervening hunk (oldLen === 0) does not shift anchor line', () => {
  const pureInsertAfter10 = parseDetailedHunks('@@ -10,0 +11,30 @@\n+inserted lines');
  const pureInsertAtTop = parseDetailedHunks('@@ -0,0 +1,20 @@\n+header lines');

  // Line 10 itself stays at line 10 when 30 lines are inserted AFTER line 10
  assert.deepEqual(projectRangesForward([[10, 11]], [pureInsertAfter10]), [[10, 11]]);
  // Lines 8..10 stay at lines 8..10
  assert.deepEqual(projectRangesForward([[8, 11]], [pureInsertAfter10]), [[8, 11]]);
  // Lines 11..14 shift by +30 to 41..44
  assert.deepEqual(projectRangesForward([[11, 15]], [pureInsertAfter10]), [[41, 45]]);
  // Insertion at top (oldStart === 0) shifts line 1..4 by +20 to 21..24
  assert.deepEqual(projectRangesForward([[1, 5]], [pureInsertAtTop]), [[21, 25]]);

  const hunksALine10 = parseDetailedHunks('@@ -10,1 +10,1 @@\n-old\n+new');
  const hunksBLine10 = parseDetailedHunks('@@ -10,1 +10,1 @@\n-new\n+fixed');
  const hunksBInsertedArea = parseDetailedHunks('@@ -40,1 +40,1 @@\n-x\n+y');

  assert.equal(
    comparePrFileHunks(hunksALine10, hunksBLine10, [pureInsertAfter10], { pad: 0 }),
    true,
    'Line 10 must still match line 10 after a pure insertion at @@ -10,0 +11,30 @@',
  );
  assert.equal(
    comparePrFileHunks(hunksALine10, hunksBInsertedArea, [pureInsertAfter10], { pad: 0 }),
    false,
    'Line 10 must NOT falsely shift into newly inserted line 40',
  );
});

test('VH-4 (P2 CD1/CD8): stderr incomplete warning uses effectiveDenominator instead of detail_targets on pagination failure', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => makePr(200 - i));
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/big') {
        return { data: { full_name: 'acme/big', stargazers_count: 99 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) {
        const url = new URL(endpoint.startsWith('http') ? endpoint : `https://api.github.com/${endpoint}`);
        const page = Number(url.searchParams.get('page') || 1);
        if (page === 1) {
          return {
            data: page1,
            headers: {
              link: '<https://api.github.com/repos/acme/big/pulls?state=all&sort=updated&direction=desc&per_page=100&page=2>; rel="next"',
            },
            status: 200,
          };
        }
        throw Object.assign(new Error('HTTP 500 on page 2'), {
          errorType: 'server_error',
          status: 500,
          endpoint,
        });
      }
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/app.js', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) {
        return { data: [{ user: { login: 'bob', type: 'User' }, state: 'APPROVED' }], headers: {}, status: 200 };
      }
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

  const errLines = [];
  let capturedReport = null;
  const exitCode = await runCli(['acme/big', '--prs', '150', '--detail', '2'], {
    stdout: () => {},
    stderr: (l) => errLines.push(l),
    analyzeRepoFn: async (r, opts) => {
      capturedReport = await analyzeRepo(r, { ...opts, apiClient: client });
      return capturedReport;
    },
  });

  assert.equal(exitCode, 2);
  assert.equal(capturedReport.completeness.skipped_denominator, 150);
  const warning = errLines.find((l) => /INCOMPLETE REPORT/i.test(l)) || '';
  assert.match(warning, /skipped 50\/150 PRs/, `Expected 50/150 in stderr warning, got: ${warning}`);
  assert.doesNotMatch(warning, /skipped 50\/2 PRs/);
});

test('VH-5 (P2 CD5): superseded or dismissed human approvals are revoked chronologically per reviewer', async () => {
  const prs = [1, 2, 3, 4, 5].map((n) => makePr(n));
  const reviewsByPr = {
    // PR 1: approved then changes requested -> NOT approved
    1: [
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-10T10:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-10T11:00:00Z' },
    ],
    // PR 2: out-of-order timestamps, dismissed AFTER approval -> NOT approved
    2: [
      { user: { login: 'bob', type: 'User' }, state: 'DISMISSED', submitted_at: '2026-11-11T12:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-11T10:00:00Z' },
    ],
    // PR 3: changes requested, then approved, then commented -> still APPROVED
    3: [
      { user: { login: 'bob', type: 'User' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-12T09:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-12T10:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'COMMENTED', submitted_at: '2026-11-12T11:00:00Z' },
    ],
    // PR 4: carol approved, bob approved then revoked -> carol's approval still counts (1)
    4: [
      { user: { login: 'carol', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-13T10:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED', submitted_at: '2026-11-13T10:00:00Z' },
      { user: { login: 'bob', type: 'User' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-13T11:00:00Z' },
    ],
    // PR 5: no timestamps -> index tiebreaker: approved then dismissed -> NOT approved
    5: [
      { user: { login: 'bob', type: 'User' }, state: 'APPROVED' },
      { user: { login: 'bob', type: 'User' }, state: 'DISMISSED' },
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
  assert.equal(rep.causal_damper_metrics.merged_without_review, 3, 'PRs 1, 2, 5 have revoked/dismissed approvals');
  assert.equal(rep.causal_damper_metrics.zombie_green_unreviewed_merged, 3);
  assert.equal(rep.causal_damper_metrics.zombie_green_sample_size, 5);
});

test('VH-6 (P2 CD1): distinguishes 403 permission error from rate limit and strips multi-header proxy/redirect blocks', async () => {
  // 403 permission error (not rate limit)
  const permErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
    }),
    'repos/acme/private',
  );
  assert.equal(permErr.status, 403);
  assert.equal(permErr.errorType, 'forbidden');

  // 403 with x-ratelimit-remaining: 0 in stdout IS rate_limit
  const headerRateErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: Forbidden (HTTP 403)',
      stdout: 'HTTP/2 403 Forbidden\r\nX-RateLimit-Remaining: 0\r\n\r\n{"message":"API rate limit"}',
    }),
    'repos/acme/demo',
  );
  assert.equal(headerRateErr.status, 403);
  assert.equal(headerRateErr.errorType, 'rate_limit');

  // 403 with abuse detection IS rate_limit
  const abuseErr = classifyGhError(
    Object.assign(new Error('Command failed'), {
      stderr: 'gh: You have triggered an abuse detection mechanism (HTTP 403)',
    }),
    'repos/acme/demo',
  );
  assert.equal(abuseErr.errorType, 'rate_limit');

  // Multi-header HTTP proxy CONNECT + HTTP/2 200
  const proxyRaw =
    'HTTP/1.1 200 Connection established\r\nProxy-Agent: corp-proxy\r\n\r\n' +
    'HTTP/2 200 OK\r\nLink: <https://api.github.com/repos/acme/demo/pulls?page=2>; rel="next"\r\n\r\n' +
    '[{"number":42}]';
  const proxyParsed = parseHttpResponse(proxyRaw, 'repos/acme/demo/pulls?page=1');
  assert.equal(proxyParsed.status, 200);
  assert.deepEqual(proxyParsed.data, [{ number: 42 }]);
  assert.match(proxyParsed.headers.link, /rel="next"/);
  assert.equal(proxyParsed.headers['proxy-agent'], undefined);

  // Multi-header 301 redirect + 200 OK via createGhClient
  const redirectClient = createGhClient({
    execFileFn: async () => ({
      stdout:
        'HTTP/1.1 301 Moved Permanently\r\nLocation: https://api.github.com/repositories/9/pulls\r\n\r\n' +
        'HTTP/2 200 OK\r\nContent-Type: application/json\r\n\r\n' +
        '{"full_name":"acme/moved"}',
    }),
  });
  const redirectRes = await redirectClient.requestJson('repos/acme/old');
  assert.equal(redirectRes.status, 200);
  assert.deepEqual(redirectRes.data, { full_name: 'acme/moved' });
  assert.equal(redirectRes.headers.location, undefined);
});

test('VH-7 (P2 CD3/CD5): github-actions[bot] is not a coding agent and malformed CI payloads fail defensively', async () => {
  assert.equal(EXACT_CODING_AGENT_BOT_LOGINS.has('github-actions[bot]'), false);
  const ghaUser = { login: 'github-actions[bot]', type: 'Bot' };
  assert.equal(isBotUser(ghaUser), true);
  const ghaCls = classifyAuthor(
    { user: ghaUser, head: { ref: 'chore/auto-update' }, body: '' },
    'acme/app',
  );
  assert.notEqual(ghaCls.kind, 'coding_agent_bot');
  assert.equal(ghaCls.kind, 'dep_or_mirror_bot');

  // Malformed check-runs (missing check_runs array) and malformed status (null / array)
  const prs = [makePr(1), makePr(2), makePr(3)];
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/a.js', additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/reviews')) return { data: [], headers: {}, status: 200 };
      if (endpoint.includes('/commits/sha1/check-runs')) {
        return { data: { message: 'Not a check_runs payload' }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/commits/sha1/status')) {
        return { data: { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/commits/sha2/check-runs')) {
        return {
          data: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/commits/sha2/status')) {
        return { data: null, headers: {}, status: 200 };
      }
      if (endpoint.includes('/commits/sha3/check-runs')) {
        return {
          data: { total_count: 1, check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] },
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/commits/sha3/status')) {
        return { data: ['unexpected-array'], headers: {}, status: 200 };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };

  const rep = await analyzeRepo('acme/demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.completeness.skipped_prs, 3, 'All 3 PRs with malformed CI payloads must be marked failed/skipped');
  assert.equal(rep.completeness.api_error_count, 3);
  assert.ok(rep.completeness.api_errors.every((e) => e.error_type === 'invalid_json'));
  assert.equal(rep.causal_damper_metrics.zombie_green_unreviewed_merged, 0);
});
