import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRepo } from '../analyze_repo.mjs';

test('CD6: comparePrFileHunks handles line shifts within PR B (eliminates false negatives & false positives)', async () => {
  const hunksMod = await import('../src/hunks.mjs');
  assert.equal(typeof hunksMod.parseDetailedHunks, 'function');
  assert.equal(typeof hunksMod.comparePrFileHunks, 'function');

  const patchA = '@@ -50,5 +50,5 @@\n-old\n+new';
  const patchB = '@@ -1,2 +1,32 @@\n+imports\n@@ -50,5 +80,5 @@\n-new\n+fixed';
  // True overlap: PR B modifies old lines 50..55 (which moved to +80..85 only because of PR B's own +30 lines at top)
  assert.equal(
    hunksMod.comparePrFileHunks(
      hunksMod.parseDetailedHunks(patchA),
      hunksMod.parseDetailedHunks(patchB),
      [],
      { pad: 5 },
    ),
    true,
  );

  // False positive check: PR A edited lines 80..85, PR B added 30 lines at top and edited unrelated old lines 50..55
  const patchAUnrelated = '@@ -80,5 +80,5 @@\n-x\n+y';
  assert.equal(
    hunksMod.comparePrFileHunks(
      hunksMod.parseDetailedHunks(patchAUnrelated),
      hunksMod.parseDetailedHunks(patchB),
      [],
      { pad: 5 },
    ),
    false,
  );
});

test('CD6: projectRangesForward maps coordinates through intervening merged PR additions and deletions', async () => {
  const hunksMod = await import('../src/hunks.mjs');
  const hunksA = hunksMod.parseDetailedHunks('@@ -50,5 +50,5 @@\n-a\n+b');
  const hunksMidInsert = hunksMod.parseDetailedHunks('@@ -1,2 +1,42 @@\n+40 lines');

  // PR B touches lines 90..95 (shifted from 50..55 by +40) -> true overlap
  const hunksBShiftedHit = hunksMod.parseDetailedHunks('@@ -90,5 +90,5 @@\n-b\n+c');
  assert.equal(
    hunksMod.comparePrFileHunks(hunksA, hunksBShiftedHit, [hunksMidInsert], { pad: 5 }),
    true,
  );

  // PR B touches lines 50..55 in new revision (originally lines 10..15!) -> false (not an overlap)
  const hunksBUnrelated = hunksMod.parseDetailedHunks('@@ -50,5 +50,5 @@\n-u\n+v');
  assert.equal(
    hunksMod.comparePrFileHunks(hunksA, hunksBUnrelated, [hunksMidInsert], { pad: 5 }),
    false,
  );

  // Negative shift (deletion of 30 lines at line 10): PR A at 80..85 shifts to 50..55
  const hunksADown = hunksMod.parseDetailedHunks('@@ -80,5 +80,5 @@\n-a\n+b');
  const hunksMidDelete = hunksMod.parseDetailedHunks('@@ -10,32 +10,2 @@\n-deleted');
  const hunksBAfterDelete = hunksMod.parseDetailedHunks('@@ -50,5 +50,5 @@\n-b\n+c');
  assert.equal(
    hunksMod.comparePrFileHunks(hunksADown, hunksBAfterDelete, [hunksMidDelete], { pad: 5 }),
    true,
  );
});

test('CD6: concurrent PRs sharing the same base_sha compare old-file coordinates directly', async () => {
  const hunksMod = await import('../src/hunks.mjs');
  const hunksA = hunksMod.parseDetailedHunks('@@ -1,2 +1,27 @@\n+header\n@@ -40,4 +65,4 @@\n-a\n+b');
  const hunksB = hunksMod.parseDetailedHunks('@@ -40,4 +40,4 @@\n-a\n+c');
  assert.equal(
    hunksMod.comparePrFileHunks(hunksA, hunksB, [], { sameBaseSha: true, pad: 5 }),
    true,
  );
});

test('CD6: analyzeRepo uses base-aligned hunk projection and discloses heuristic limitations', async () => {
  const prs = [
    {
      number: 1,
      title: 'feat: add engine loop',
      html_url: 'https://github.com/acme/shift/pull/1',
      user: { login: 'alice', type: 'User' },
      head: { ref: 'feat/loop', sha: 'sha1' },
      base: { sha: 'base0' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T10:00:00Z',
      merged_at: '2026-11-20T10:00:00Z',
      updated_at: '2026-11-20T10:00:00Z',
    },
    {
      number: 2,
      title: 'feat: add top-of-file helpers',
      html_url: 'https://github.com/acme/shift/pull/2',
      user: { login: 'bob', type: 'User' },
      head: { ref: 'feat/helpers', sha: 'sha2' },
      base: { sha: 'sha1' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T11:00:00Z',
      merged_at: '2026-11-20T11:00:00Z',
      updated_at: '2026-11-20T11:00:00Z',
    },
    {
      number: 3,
      title: 'fix: repair engine loop',
      html_url: 'https://github.com/acme/shift/pull/3',
      user: { login: 'carol', type: 'User' },
      head: { ref: 'fix/loop', sha: 'sha3' },
      base: { sha: 'sha2' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T12:00:00Z',
      merged_at: '2026-11-20T12:00:00Z',
      updated_at: '2026-11-20T12:00:00Z',
    },
    {
      number: 4,
      title: 'fix: tweak unrelated helper section',
      html_url: 'https://github.com/acme/shift/pull/4',
      user: { login: 'dave', type: 'User' },
      head: { ref: 'fix/helper-section', sha: 'sha4' },
      base: { sha: 'sha3' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T13:00:00Z',
      merged_at: '2026-11-20T13:00:00Z',
      updated_at: '2026-11-20T13:00:00Z',
    },
  ];
  const filesByPr = {
    1: [{ filename: 'src/engine.js', additions: 5, deletions: 5, patch: '@@ -50,5 +50,5 @@\n-old\n+new' }],
    2: [{ filename: 'src/engine.js', additions: 40, deletions: 0, patch: '@@ -1,2 +1,42 @@\n+helpers' }],
    3: [{ filename: 'src/engine.js', additions: 5, deletions: 5, patch: '@@ -90,5 +90,5 @@\n-new\n+fixed' }],
    4: [{ filename: 'src/engine.js', additions: 2, deletions: 2, patch: '@@ -50,5 +50,5 @@\n-h1\n+h2' }],
  };
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/shift') {
        return { data: { full_name: 'acme/shift', stargazers_count: 12 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      const fm = endpoint.match(/\/pulls\/(\d+)\/files/);
      if (fm) return { data: filesByPr[fm[1]], headers: {}, status: 200 };
      if (endpoint.includes('/reviews')) {
        return { data: [{ user: { login: 'eve', type: 'User' }, state: 'APPROVED' }], headers: {}, status: 200 };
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

  const rep = await analyzeRepo('acme/shift', { prLimit: 10, detailLimit: 10, apiClient: client });
  const pairs = rep.top_hunk_oscillations.map((o) => `${o.pr_a}->${o.pr_b}`);
  assert.ok(pairs.includes('1->3'), `Expected shifted-line oscillation 1->3, got ${JSON.stringify(pairs)}`);
  assert.ok(!pairs.includes('1->4'), `Expected NO false-positive oscillation 1->4, got ${JSON.stringify(pairs)}`);

  assert.equal(rep.methodology?.hunk_overlap?.is_heuristic, true);
  assert.ok(typeof rep.methodology?.hunk_overlap?.method === 'string');
  assert.ok(Array.isArray(rep.methodology?.hunk_overlap?.limitations));
  assert.ok(rep.methodology.hunk_overlap.limitations.length >= 2);
});
