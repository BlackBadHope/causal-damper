import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeRepo,
  buildJsonEnvelope,
  formatCliSummary,
  runCli,
} from '../analyze_repo.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const recordedFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'recorded_repo.json'), 'utf8'),
);

function createFixtureClient(fixture, { failPrNum = null } = {}) {
  return {
    async requestJson(endpoint) {
      if (endpoint === `repos/${fixture.repo.full_name}`) {
        return { data: fixture.repo, headers: {}, status: 200 };
      }
      if (endpoint.startsWith(`repos/${fixture.repo.full_name}/pulls?`)) {
        return { data: fixture.pulls, headers: {}, status: 200 };
      }
      const fm = endpoint.match(/\/pulls\/(\d+)\/files/);
      if (fm) {
        if (failPrNum && Number(fm[1]) === failPrNum) {
          throw Object.assign(new Error('HTTP 500'), { errorType: 'server_error', status: 500, endpoint });
        }
        return { data: fixture.files[fm[1]] || [], headers: {}, status: 200 };
      }
      const rm = endpoint.match(/\/pulls\/(\d+)\/reviews/);
      if (rm) return { data: fixture.reviews[rm[1]] || [], headers: {}, status: 200 };
      const cm = endpoint.match(/\/commits\/([^/?]+)\/check-runs/);
      if (cm) return { data: fixture.checkRuns[cm[1]] || { total_count: 0, check_runs: [] }, headers: {}, status: 200 };
      const sm = endpoint.match(/\/commits\/([^/?]+)\/status/);
      if (sm) return { data: fixture.commitStatuses[sm[1]] || { state: 'pending', total_count: 0, statuses: [] }, headers: {}, status: 200 };
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
  };
}

test('CD8: JSON report and envelope include sample size, date range, skipped PRs, and estimate marker', async () => {
  const rep = await analyzeRepo(recordedFixture.repo.full_name, {
    prLimit: 20,
    detailLimit: 20,
    apiClient: createFixtureClient(recordedFixture),
  });

  assert.equal(rep.is_estimate, true);
  assert.match(rep.estimate_notice, /estimate/i);
  assert.equal(rep.sample.requested_prs, 20);
  assert.equal(rep.sample.total_prs_fetched, 6);
  assert.equal(rep.sample.date_range.earliest_utc, '2026-11-27T09:00:00.000Z');
  assert.equal(rep.sample.date_range.latest_utc, '2026-11-29T14:30:00.000Z');
  assert.ok(rep.sample.date_range.span_days > 2 && rep.sample.date_range.span_days < 3);
  assert.equal(rep.completeness.skipped_prs, 0);

  const envelope = buildJsonEnvelope([rep]);
  assert.equal(envelope.is_estimate, true);
  assert.match(envelope.estimate_notice, /estimate/i);
});

test('CD8: CLI text summary includes sample size, period, skipped PRs, incomplete badge, and ESTIMATE marker', async () => {
  const repComplete = await analyzeRepo(recordedFixture.repo.full_name, {
    prLimit: 20,
    detailLimit: 20,
    apiClient: createFixtureClient(recordedFixture),
  });
  const line = formatCliSummary(repComplete);
  assert.match(line, /Sample=6\/20/);
  assert.match(line, /Period=2026-11-27\.\.2026-11-29/);
  assert.match(line, /Skipped=0/);
  assert.match(line, /ESTIMATE/i);

  const repIncomplete = await analyzeRepo(recordedFixture.repo.full_name, {
    prLimit: 20,
    detailLimit: 20,
    apiClient: createFixtureClient(recordedFixture, { failPrNum: 101 }),
  });
  const incLine = formatCliSummary(repIncomplete);
  assert.match(incLine, /Skipped=1/);
  assert.match(incLine, /INCOMPLETE/);
});

test('CD8: Markdown formatter and CLI --format markdown / --format json / --md-out render complete metadata', async () => {
  const reportMod = await import('../src/report.mjs');
  assert.equal(typeof reportMod.formatMarkdownReport, 'function');

  const rep = await analyzeRepo(recordedFixture.repo.full_name, {
    prLimit: 20,
    detailLimit: 20,
    apiClient: createFixtureClient(recordedFixture),
  });

  const md = reportMod.formatMarkdownReport(rep);
  assert.match(md, /acme\/recorded-demo/);
  assert.match(md, /Estimate/i);
  assert.match(md, /2026-11-27/);
  assert.match(md, /2026-11-29/);
  assert.match(md, /Skipped PRs/i);
  assert.match(md, /Sample/i);
  assert.match(md, /Weak branch signal/i);
  assert.match(md, /Merged without review/i);

  const mdOut = [];
  let savedMd = '';
  const codeMd = await runCli(
    [recordedFixture.repo.full_name, '--format', 'markdown', '--md-out', 'report.md'],
    {
      stdout: (l) => mdOut.push(l),
      stderr: () => {},
      writeFileFn: (_p, c) => { savedMd = c; },
      analyzeRepoFn: () => Promise.resolve(rep),
    },
  );
  assert.equal(codeMd, 0);
  assert.match(mdOut.join('\n'), /Estimate/i);
  assert.match(savedMd, /acme\/recorded-demo/);

  const jsonOut = [];
  const codeJson = await runCli([recordedFixture.repo.full_name, '--format', 'json'], {
    stdout: (l) => jsonOut.push(l),
    stderr: () => {},
    analyzeRepoFn: () => Promise.resolve(rep),
  });
  assert.equal(codeJson, 0);
  const parsedJson = JSON.parse(jsonOut.join('\n'));
  assert.equal(parsedJson.is_estimate, true);
  assert.equal(parsedJson.repos[0].repo, 'acme/recorded-demo');

  const badFmtCode = await runCli([recordedFixture.repo.full_name, '--format', 'xml'], {
    stdout: () => {},
    stderr: () => {},
  });
  assert.equal(badFmtCode, 1);

  const badDetailCode = await runCli([recordedFixture.repo.full_name, '--detail', '-1'], {
    stdout: () => {},
    stderr: () => {},
  });
  assert.equal(badDetailCode, 1);

  const helpLines = [];
  const helpCode = await runCli(['--help'], {
    stdout: (l) => helpLines.push(l),
    stderr: () => {},
  });
  assert.equal(helpCode, 0);
  assert.match(helpLines.join('\n'), /--format/);
  assert.match(helpLines.join('\n'), /--md-out/);
});

test('CD8: empty PR list renders Period=n/a cleanly with zero NaN or Invalid Date', async () => {
  const emptyFixture = {
    repo: { full_name: 'acme/empty', stargazers_count: 0 },
    pulls: [],
    files: {},
    reviews: {},
    checkRuns: {},
    commitStatuses: {},
  };
  const reportMod = await import('../src/report.mjs');
  const rep = await analyzeRepo('acme/empty', {
    prLimit: 10,
    detailLimit: 10,
    apiClient: createFixtureClient(emptyFixture),
  });
  assert.deepEqual(rep.sample.date_range, {
    earliest_utc: null,
    latest_utc: null,
    span_days: 0,
  });
  const cliLine = formatCliSummary(rep);
  assert.match(cliLine, /Period=n\/a/);
  assert.doesNotMatch(cliLine, /NaN|Invalid Date/);
  const md = reportMod.formatMarkdownReport(rep);
  assert.match(md, /n\/a/);
  assert.doesNotMatch(md, /NaN|Invalid Date/);
});
