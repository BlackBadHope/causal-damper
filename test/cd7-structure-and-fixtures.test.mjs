import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createFixtureClient(fixture) {
  return {
    async requestJson(endpoint) {
      if (endpoint === `repos/${fixture.repo.full_name}`) {
        return { data: fixture.repo, headers: {}, status: 200 };
      }
      if (endpoint.startsWith(`repos/${fixture.repo.full_name}/pulls?`)) {
        return { data: fixture.pulls, headers: {}, status: 200 };
      }
      const filesMatch = endpoint.match(/\/pulls\/(\d+)\/files/);
      if (filesMatch) {
        return { data: fixture.files[filesMatch[1]] || [], headers: {}, status: 200 };
      }
      const reviewsMatch = endpoint.match(/\/pulls\/(\d+)\/reviews/);
      if (reviewsMatch) {
        return { data: fixture.reviews[reviewsMatch[1]] || [], headers: {}, status: 200 };
      }
      const checkRunsMatch = endpoint.match(/\/commits\/([^/?]+)\/check-runs/);
      if (checkRunsMatch) {
        return {
          data: fixture.checkRuns[checkRunsMatch[1]] || { total_count: 0, check_runs: [] },
          headers: {},
          status: 200,
        };
      }
      const statusMatch = endpoint.match(/\/commits\/([^/?]+)\/status/);
      if (statusMatch) {
        return {
          data: fixture.commitStatuses[statusMatch[1]] || { state: 'pending', total_count: 0, statuses: [] },
          headers: {},
          status: 200,
        };
      }
      throw new Error(`Unexpected fixture endpoint: ${endpoint}`);
    },
  };
}

test('CD7: repository is split into clean src/ modules', async () => {
  const expectedModules = [
    'src/github-client.mjs',
    'src/classifier.mjs',
    'src/hunks.mjs',
    'src/metrics.mjs',
    'src/report.mjs',
    'src/cli.mjs',
  ];
  for (const rel of expectedModules) {
    const abs = path.join(repoRoot, rel);
    assert.equal(fs.existsSync(abs), true, `Expected module ${rel} to exist`);
  }

  const ghMod = await import('../src/github-client.mjs');
  const clsMod = await import('../src/classifier.mjs');
  const hunksMod = await import('../src/hunks.mjs');
  const metricsMod = await import('../src/metrics.mjs');
  const reportMod = await import('../src/report.mjs');
  const cliMod = await import('../src/cli.mjs');

  assert.equal(typeof ghMod.createGhClient, 'function');
  assert.equal(typeof clsMod.classifyAuthor, 'function');
  assert.equal(typeof hunksMod.parseHunkRanges, 'function');
  assert.equal(typeof hunksMod.hunksOverlap, 'function');
  assert.equal(typeof metricsMod.analyzeRepo, 'function');
  assert.equal(typeof reportMod.formatCliSummary, 'function');
  assert.equal(typeof cliMod.runCli, 'function');
});

test('CD7: metrics are computed accurately on recorded API responses without live network', async () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'recorded_repo.json'), 'utf8'),
  );
  const { analyzeRepo } = await import('../src/metrics.mjs');
  const report = await analyzeRepo(fixture.repo.full_name, {
    prLimit: 20,
    detailLimit: 20,
    apiClient: createFixtureClient(fixture),
  });

  assert.equal(report.repo, 'acme/recorded-demo');
  assert.equal(report.stars, 420);
  assert.equal(report.sample.total_prs_fetched, 6);
  assert.equal(report.sample.merged_in_sample, 5);
  assert.equal(report.sample.closed_unmerged_in_sample, 1);

  assert.equal(report.agent_footprint.coding_agent_bot_prs, 2);
  assert.equal(report.agent_footprint.ai_attributed_prs, 1);
  assert.equal(report.agent_footprint.dep_or_mirror_bot_prs, 1);
  assert.equal(report.agent_footprint.agent_or_bot_prs, 3);
  assert.equal(report.agent_footprint.agent_merged, 2);
  assert.equal(report.agent_footprint.agent_closed_unmerged, 1);
  assert.equal(report.agent_footprint.agent_abandon_rate, 0.333);

  assert.equal(report.causal_damper_metrics.explicit_reverts, 1);
  assert.equal(report.causal_damper_metrics.exact_hunk_overlap_pairs_48h, 1);
  assert.equal(report.causal_damper_metrics.zombie_green_unreviewed_merged, 2);
  assert.equal(report.causal_damper_metrics.zombie_green_sample_size, 4);
  assert.equal(report.causal_damper_metrics.zombie_green_pct, 50);
  assert.equal(report.causal_damper_metrics.agent_zombie_green, '1/2');
  assert.equal(report.causal_damper_metrics.gross_merged_detailed, 4);
  assert.equal(report.causal_damper_metrics.net_effective_merged, 3);
});

test('CD7: GitHub Actions CI matrix (Ubuntu + Windows, Node 20 + 22) and coverage gate exist', () => {
  const workflowPath = path.join(repoRoot, '.github', 'workflows', 'ci.yml');
  assert.equal(fs.existsSync(workflowPath), true, 'Expected .github/workflows/ci.yml to exist');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  assert.match(workflow, /ubuntu-latest/);
  assert.match(workflow, /windows-latest/);
  assert.match(workflow, /\b20\b/);
  assert.match(workflow, /\b22\b/);
  assert.match(workflow, /coverage/i);

  const covScript = path.join(repoRoot, 'scripts', 'check-coverage.mjs');
  assert.equal(fs.existsSync(covScript), true, 'Expected scripts/check-coverage.mjs to exist');

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts?.['test:coverage'], 'Expected npm script test:coverage');
});
