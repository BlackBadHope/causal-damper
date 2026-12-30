import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRepo, runCli } from '../analyze_repo.mjs';

function makePr(num) {
  const day = String(1 + ((num - 1) % 28)).padStart(2, '0');
  return {
    number: num,
    title: `feat: item ${num}`,
    html_url: `https://github.com/acme/big/pull/${num}`,
    user: { login: 'alice', type: 'User' },
    head: { ref: `feat/item-${num}`, sha: `sha${num}` },
    base: { sha: `base${num}` },
    body: '',
    state: 'closed',
    created_at: `2026-11-${day}T09:00:00Z`,
    merged_at: `2026-11-${day}T10:00:00Z`,
    updated_at: `2026-11-${day}T10:00:00Z`,
  };
}

function makePaginatedClient(pages, { includeLinkHeaders = true, failPage = null } = {}) {
  const requestedEndpoints = [];
  return {
    requestedEndpoints,
    async requestJson(endpoint) {
      requestedEndpoints.push(endpoint);
      if (endpoint === 'repos/acme/big') {
        return { data: { full_name: 'acme/big', stargazers_count: 99 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) {
        const url = new URL(endpoint.startsWith('http') ? endpoint : `https://api.github.com/${endpoint}`);
        const page = Number(url.searchParams.get('page') || 1);
        if (failPage === page) {
          throw Object.assign(new Error(`Internal Server Error on page ${page} (HTTP 500)`), {
            errorType: 'server_error',
            status: 500,
            endpoint,
          });
        }
        const items = pages[page - 1] || [];
        const headers = {};
        if (includeLinkHeaders && page < pages.length) {
          headers.link = `<https://api.github.com/repos/acme/big/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page + 1}>; rel="next", <https://api.github.com/repos/acme/big/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${pages.length}>; rel="last"`;
        }
        return { data: items, headers, status: 200 };
      }
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/index.js', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n+x' }],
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
}

test('CD2: --prs 250 fetches all 250 PRs across 3 pages via Link rel="next"', async () => {
  const all = Array.from({ length: 260 }, (_, i) => makePr(300 - i));
  const pages = [all.slice(0, 100), all.slice(100, 200), all.slice(200, 260)];
  const client = makePaginatedClient(pages, { includeLinkHeaders: true });

  const rep = await analyzeRepo('acme/big', { prLimit: 250, detailLimit: 2, apiClient: client });
  assert.equal(rep.sample.requested_prs, 250);
  assert.equal(rep.sample.total_prs_fetched, 250);
  assert.equal(rep.sample.pages_fetched, 3);
  assert.equal(rep.sample.fewer_than_requested, false);
  assert.equal(rep.sample.shortfall_reason, null);
  assert.equal(rep.incomplete, false);
});

test('CD2: --prs 150 on 120-PR repo explicitly reports requested vs fetched (repo_exhausted)', async () => {
  const all = Array.from({ length: 120 }, (_, i) => makePr(120 - i));
  const pages = [all.slice(0, 100), all.slice(100, 120)];
  const client = makePaginatedClient(pages, { includeLinkHeaders: true });

  const rep = await analyzeRepo('acme/big', { prLimit: 150, detailLimit: 2, apiClient: client });
  assert.equal(rep.sample.requested_prs, 150);
  assert.equal(rep.sample.total_prs_fetched, 120);
  assert.equal(rep.sample.pages_fetched, 2);
  assert.equal(rep.sample.fewer_than_requested, true);
  assert.equal(rep.sample.shortfall_reason, 'repo_exhausted');
  assert.equal(rep.incomplete, false);
});

test('CD2: --prs 200 falls back to page= increment when Link header is absent', async () => {
  const all = Array.from({ length: 200 }, (_, i) => makePr(200 - i));
  const pages = [all.slice(0, 100), all.slice(100, 200)];
  const client = makePaginatedClient(pages, { includeLinkHeaders: false });

  const rep = await analyzeRepo('acme/big', { prLimit: 200, detailLimit: 1, apiClient: client });
  assert.equal(rep.sample.requested_prs, 200);
  assert.equal(rep.sample.total_prs_fetched, 200);
  assert.equal(rep.sample.pages_fetched, 2);
  assert.equal(rep.sample.fewer_than_requested, false);
});

test('CD2: deduplicates PRs shifted between pages during pagination', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => makePr(200 - i)); // 200..101
  const page2 = [makePr(102), makePr(101), ...Array.from({ length: 25 }, (_, i) => makePr(100 - i))]; // overlap 102, 101 + 100..76
  const client = makePaginatedClient([page1, page2], { includeLinkHeaders: true });

  const rep = await analyzeRepo('acme/big', { prLimit: 120, detailLimit: 1, apiClient: client });
  assert.equal(rep.sample.requested_prs, 120);
  assert.equal(rep.sample.total_prs_fetched, 120);
  assert.equal(rep.sample.pages_fetched, 2);
});

test('CD2: mid-pagination API error marks incomplete, records shortfall_reason api_error, and exits non-zero', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => makePr(200 - i));
  const page2 = Array.from({ length: 50 }, (_, i) => makePr(100 - i));
  const client = makePaginatedClient([page1, page2], { includeLinkHeaders: true, failPage: 2 });

  const rep = await analyzeRepo('acme/big', { prLimit: 150, detailLimit: 2, apiClient: client });
  assert.equal(rep.incomplete, true);
  assert.equal(rep.sample.requested_prs, 150);
  assert.equal(rep.sample.total_prs_fetched, 100);
  assert.equal(rep.sample.fewer_than_requested, true);
  assert.equal(rep.sample.shortfall_reason, 'api_error');
  assert.equal(rep.completeness.exceeds_skip_threshold, true);
  assert.ok(rep.completeness.api_error_count >= 1);

  const exitCode = await runCli(['acme/big', '--prs', '150', '--detail', '2'], {
    stdout: () => {},
    stderr: () => {},
    analyzeRepoFn: (r, opts) => analyzeRepo(r, { ...opts, apiClient: client }),
  });
  assert.notEqual(exitCode, 0);
});

test('CD2: CLI rejects invalid --prs values (<= 0 or NaN)', async () => {
  for (const bad of ['0', '-5', 'abc']) {
    const errLines = [];
    const code = await runCli(['acme/big', '--prs', bad], {
      stdout: () => {},
      stderr: (l) => errLines.push(l),
    });
    assert.equal(code, 1, `Expected exit 1 for --prs ${bad}`);
    assert.ok(errLines.some((l) => /--prs/i.test(l)));
  }
});
