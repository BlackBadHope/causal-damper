import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAuthor, isBotUser, analyzeRepo } from '../analyze_repo.mjs';

test('CD3: human logins containing bot/agent substrings are NEVER classified as bots', () => {
  const humanLogins = [
    'devinsmith',
    'claudemir',
    'copilot_fan',
    'codex_author',
    'cursorian',
    'botanist',
    'swe_engineer',
    'claude_dev',
    'alice-bot',
    'kodiak_bear',
    'bors_dev',
    'renovate_home',
    'roboclaw-bot-fan',
    'dependabot-fan',
  ];
  for (const login of humanLogins) {
    const user = { login, type: 'User' };
    assert.equal(isBotUser(user), false, `isBotUser should be false for human login "${login}"`);
    const cls = classifyAuthor({ user, head: { ref: 'feat/profile' }, body: '' }, 'acme/app');
    assert.equal(
      cls.kind,
      'human_or_untagged',
      `Expected human_or_untagged for human login "${login}", got ${cls.kind} (${cls.signal})`,
    );
  }
});

test('CD3: real bots are detected via user.type Bot, [bot] suffix, or exact allowlist only', () => {
  const depBots = [
    { login: 'dependabot[bot]', type: 'Bot' },
    { login: 'renovate[bot]', type: 'Bot' },
    { login: 'copyberry[bot]', type: 'Bot' },
    { login: 'mergify[bot]', type: 'Bot' },
    { login: 'release-please[bot]', type: 'Bot' },
  ];
  for (const user of depBots) {
    assert.equal(isBotUser(user), true, `Expected isBotUser=true for ${user.login}`);
    const cls = classifyAuthor({ user, head: { ref: 'chore/sync' }, body: '' }, 'acme/app');
    assert.equal(cls.kind, 'dep_or_mirror_bot', `Expected dep_or_mirror_bot for ${user.login}`);
  }

  const codingBots = [
    { login: 'devin-ai-integration[bot]', type: 'Bot' },
    { login: 'copilot-swe-agent[bot]', type: 'Bot' },
    { login: 'custom-org-helper', type: 'Bot' },
    { login: 'my-custom-agent[bot]', type: 'User' },
    { login: 'roboclaw-bot', type: 'User' },
    { login: 'coderabbitai', type: 'User' },
    { login: 'openhands-agent', type: 'User' },
  ];
  for (const user of codingBots) {
    assert.equal(isBotUser(user), true, `Expected isBotUser=true for ${user.login}`);
    const cls = classifyAuthor({ user, head: { ref: 'feat/fix' }, body: '' }, 'acme/app');
    assert.equal(cls.kind, 'coding_agent_bot', `Expected coding_agent_bot for ${user.login}`);
  }
});

test('CD3: human reviewers named devinsmith/claudemir count as human approvals in analyzeRepo', async () => {
  const prs = [
    {
      number: 1,
      title: 'feat: improve docs',
      html_url: 'https://github.com/acme/demo/pull/1',
      user: { login: 'claudemir', type: 'User' },
      head: { ref: 'feat/docs', sha: 'sha1' },
      base: { sha: 'base1' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T10:00:00Z',
      merged_at: '2026-11-20T12:00:00Z',
      updated_at: '2026-11-20T12:00:00Z',
    },
    {
      number: 2,
      title: 'feat: add validator',
      html_url: 'https://github.com/acme/demo/pull/2',
      user: { login: 'copilot_fan', type: 'User' },
      head: { ref: 'feat/validator', sha: 'sha2' },
      base: { sha: 'base2' },
      body: '',
      state: 'closed',
      created_at: '2026-11-21T10:00:00Z',
      merged_at: '2026-11-21T12:00:00Z',
      updated_at: '2026-11-21T12:00:00Z',
    },
  ];
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 50 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/a.js', additions: 3, deletions: 1, patch: '@@ -1,2 +1,4 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
      if (endpoint.includes('/pulls/1/reviews')) {
        return { data: [{ user: { login: 'devinsmith', type: 'User' }, state: 'APPROVED' }], headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls/2/reviews')) {
        return {
          data: [{ user: { login: 'coderabbitai[bot]', type: 'Bot' }, state: 'APPROVED' }],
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

  const rep = await analyzeRepo('acme/demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  assert.equal(rep.agent_footprint.coding_agent_bot_prs, 0);
  assert.equal(rep.agent_footprint.agent_or_bot_prs, 0);
  // PR #1 approved by human devinsmith -> NOT unreviewed; PR #2 approved only by bot -> unreviewed
  assert.equal(rep.causal_damper_metrics.zombie_green_unreviewed_merged, 1);
  assert.equal(rep.causal_damper_metrics.zombie_green_sample_size, 2);
});
