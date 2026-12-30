import test from 'node:test';
import assert from 'node:assert/strict';
import { createGhClient, analyzeRepo, runCli } from '../analyze_repo.mjs';

function makePr(num, overrides = {}) {
  return {
    number: num,
    title: `feat: change ${num}`,
    html_url: `https://github.com/acme/demo/pull/${num}`,
    user: { login: 'alice', type: 'User' },
    head: { ref: `feat/change-${num}`, sha: `sha${num}` },
    base: { sha: `base${num}` },
    body: 'Standard change.',
    state: 'closed',
    created_at: `2026-11-${String(Math.min(28, 1 + (num % 27))).padStart(2, '0')}T10:00:00Z`,
    merged_at: `2026-11-${String(Math.min(28, 1 + (num % 27))).padStart(2, '0')}T12:00:00Z`,
    updated_at: `2026-11-${String(Math.min(28, 1 + (num % 27))).padStart(2, '0')}T12:00:00Z`,
    ...overrides,
  };
}

function makeFixtureClient(prs, { failByPr = {}, topLevelError = null, filesByPr = {} } = {}) {
  return {
    async requestJson(endpoint) {
      if (topLevelError) throw topLevelError;
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.startsWith('repos/acme/demo/pulls?')) {
        return { data: prs, headers: {}, status: 200 };
      }
      const filesMatch = endpoint.match(/\/pulls\/(\d+)\/files/);
      if (filesMatch) {
        const num = Number(filesMatch[1]);
        if (failByPr[num]) throw failByPr[num];
        return {
          data: filesByPr[num] ?? [
            { filename: `src/file_${num}.js`, additions: 4, deletions: 1, patch: '@@ -1,3 +1,6 @@\n+x' },
          ],
          headers: {},
          status: 200,
        };
      }
      const reviewsMatch = endpoint.match(/\/pulls\/(\d+)\/reviews/);
      if (reviewsMatch) {
        const num = Number(reviewsMatch[1]);
        if (failByPr[num]) throw failByPr[num];
        return {
          data: [{ user: { login: 'bob', type: 'User' }, state: 'APPROVED' }],
          headers: {},
          status: 200,
        };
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
}

test('CD1: createGhClient classifies 403 rate limit, 429, 500/502, timeout, and invalid JSON', async () => {
  // 403 rate limit
  const client403 = createGhClient({
    execFileFn: async () => {
      const e = new Error('Command failed');
      e.stderr = 'gh: API rate limit exceeded for user (HTTP 403)';
      throw e;
    },
  });
  await assert.rejects(
    () => client403.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'rate_limit' && err.status === 403,
  );

  // 429 secondary rate limit
  const client429 = createGhClient({
    execFileFn: async () => {
      const e = new Error('Command failed');
      e.stderr = 'gh: You have exceeded a secondary rate limit (HTTP 429)';
      throw e;
    },
  });
  await assert.rejects(
    () => client429.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'rate_limit' && err.status === 429,
  );

  // 500 server error
  const client500 = createGhClient({
    execFileFn: async () => {
      const e = new Error('Command failed');
      e.stderr = 'gh: Internal Server Error (HTTP 500)';
      throw e;
    },
  });
  await assert.rejects(
    () => client500.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'server_error' && err.status === 500,
  );

  // 502 bad gateway
  const client502 = createGhClient({
    execFileFn: async () => {
      const e = new Error('Command failed');
      e.stderr = 'gh: Bad Gateway (HTTP 502)';
      throw e;
    },
  });
  await assert.rejects(
    () => client502.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'server_error' && err.status === 502,
  );

  // Network timeout
  const clientTimeout = createGhClient({
    execFileFn: async () => {
      const e = new Error('Timed out');
      e.killed = true;
      e.signal = 'SIGTERM';
      throw e;
    },
  });
  await assert.rejects(
    () => clientTimeout.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'timeout',
  );

  // Invalid JSON
  const clientBadJson = createGhClient({
    execFileFn: async () => ({ stdout: 'HTTP/2.0 200 OK\r\nContent-Type: text/html\r\n\r\n<html>oops</html>' }),
  });
  await assert.rejects(
    () => clientBadJson.requestJson('repos/acme/demo'),
    (err) => err.errorType === 'invalid_json',
  );

  // Valid --include response with headers
  const clientOk = createGhClient({
    execFileFn: async () => ({
      stdout: 'HTTP/2.0 200 OK\r\nLink: <https://api.github.com/repos/acme/demo/pulls?page=2>; rel="next"\r\n\r\n[{"number":1}]',
    }),
  });
  const okRes = await clientOk.requestJson('repos/acme/demo/pulls?page=1');
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.data, [{ number: 1 }]);
  assert.match(okRes.headers.link, /rel="next"/);
});

test('CD1: partial failure <= 5% marks report incomplete with error count and exits 0', async () => {
  const prs = Array.from({ length: 20 }, (_, i) => makePr(i + 1));
  const rateLimitErr = Object.assign(new Error('API rate limit exceeded (HTTP 403)'), {
    errorType: 'rate_limit',
    status: 403,
  });
  const client = makeFixtureClient(prs, { failByPr: { 5: rateLimitErr } });

  const rep = await analyzeRepo('acme/demo', { prLimit: 20, detailLimit: 20, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.completeness.status, 'incomplete');
  assert.equal(rep.completeness.skipped_prs, 1);
  assert.equal(rep.completeness.skipped_pct, 5);
  assert.equal(rep.completeness.exceeds_skip_threshold, false);
  assert.equal(rep.completeness.api_error_count, 1);
  assert.equal(rep.completeness.api_errors[0].pr_number, 5);
  assert.equal(rep.completeness.api_errors[0].error_type, 'rate_limit');

  const outLines = [];
  const errLines = [];
  const exitCode = await runCli(['acme/demo', '--prs', '20', '--detail', '20'], {
    stdout: (l) => outLines.push(l),
    stderr: (l) => errLines.push(l),
    analyzeRepoFn: (r, opts) => analyzeRepo(r, { ...opts, apiClient: client }),
  });
  assert.equal(exitCode, 0);
  assert.equal(outLines.length, 1);
});

test('CD1: partial failures > 5% (403, 500, timeout, invalid JSON) mark incomplete and exit non-zero', async () => {
  const prs = Array.from({ length: 20 }, (_, i) => makePr(i + 1));
  const failByPr = {
    2: Object.assign(new Error('HTTP 500 Internal Server Error'), { errorType: 'server_error', status: 500 }),
    7: Object.assign(new Error('Request timed out'), { errorType: 'timeout', status: null }),
    11: Object.assign(new Error('Unexpected token < in JSON'), { errorType: 'invalid_json', status: 200 }),
  };
  const client = makeFixtureClient(prs, { failByPr });

  const rep = await analyzeRepo('acme/demo', { prLimit: 20, detailLimit: 20, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.completeness.status, 'incomplete');
  assert.equal(rep.completeness.skipped_prs, 3);
  assert.equal(rep.completeness.skipped_pct, 15);
  assert.equal(rep.completeness.exceeds_skip_threshold, true);
  assert.equal(rep.completeness.api_error_count, 3);

  const errorTypes = new Set(rep.completeness.api_errors.map((e) => e.error_type));
  assert.deepEqual(errorTypes, new Set(['server_error', 'timeout', 'invalid_json']));

  const outLines = [];
  const errLines = [];
  let written = null;
  const exitCode = await runCli(['acme/demo', '--prs', '20', '--detail', '20', '--out', 'out.json'], {
    stdout: (l) => outLines.push(l),
    stderr: (l) => errLines.push(l),
    writeFileFn: (_p, c) => { written = JSON.parse(c); },
    analyzeRepoFn: (r, opts) => analyzeRepo(r, { ...opts, apiClient: client }),
  });
  assert.notEqual(exitCode, 0, 'CLI must exit non-zero when >5% of PRs are skipped');
  assert.equal(outLines.length, 1, 'CLI should still emit diagnostic summary');
  assert.equal(written.repos[0].incomplete, true);
});

test('CD1: boundary 2/20 (10%) exceeds 5% threshold while 1/25 (4%) does not', async () => {
  const prs20 = Array.from({ length: 20 }, (_, i) => makePr(i + 1));
  const err500 = Object.assign(new Error('HTTP 500'), { errorType: 'server_error', status: 500 });
  const repOver = await analyzeRepo('acme/demo', {
    prLimit: 20,
    detailLimit: 20,
    apiClient: makeFixtureClient(prs20, { failByPr: { 1: err500, 2: err500 } }),
  });
  assert.equal(repOver.completeness.skipped_pct, 10);
  assert.equal(repOver.completeness.exceeds_skip_threshold, true);

  const prs25 = Array.from({ length: 25 }, (_, i) => makePr(i + 1));
  const repUnder = await analyzeRepo('acme/demo', {
    prLimit: 25,
    detailLimit: 25,
    apiClient: makeFixtureClient(prs25, { failByPr: { 1: err500 } }),
  });
  assert.equal(repUnder.completeness.skipped_pct, 4);
  assert.equal(repUnder.completeness.exceeds_skip_threshold, false);
  assert.equal(repUnder.incomplete, true);
});

test('CD1: lockfile-only PR with zero non-noise files is NOT counted as a skipped API error', async () => {
  const prs = [makePr(1), makePr(2)];
  const client = makeFixtureClient(prs, {
    filesByPr: {
      1: [{ filename: 'package-lock.json', additions: 50, deletions: 50, patch: '@@ -1,2 +1,2 @@\n-a\n+b' }],
    },
  });
  const rep = await analyzeRepo('acme/demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  assert.equal(rep.incomplete, false);
  assert.equal(rep.completeness.skipped_prs, 0);
  assert.equal(rep.completeness.api_error_count, 0);
  assert.equal(rep.completeness.exceeds_skip_threshold, false);
});

test('CD1: top-level API failure returns non-zero CLI exit code with clear error message', async () => {
  const topErr = Object.assign(new Error('API rate limit exceeded (HTTP 403)'), {
    errorType: 'rate_limit',
    status: 403,
  });
  const client = makeFixtureClient([], { topLevelError: topErr });
  const errLines = [];
  const exitCode = await runCli(['acme/demo'], {
    stdout: () => {},
    stderr: (l) => errLines.push(l),
    analyzeRepoFn: (r, opts) => analyzeRepo(r, { ...opts, apiClient: client }),
  });
  assert.notEqual(exitCode, 0);
  assert.ok(errLines.some((l) => /403|rate.?limit/i.test(l)));
});
