import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAuthor, analyzeRepo } from '../analyze_repo.mjs';

test('CD4: innocent branch names never produce ai_agent_signal or false weak branch signals', () => {
  const innocentBranches = [
    'fix-cursor-position',
    'docs/codex-format',
    'feat/devin-style',
    'fix/claude-icon',
    'chore/copilot-docs',
    'fix/cursor-blink',
    'refactor/swe-agent-docs',
    'docs/openhands-guide',
  ];
  for (const ref of innocentBranches) {
    const res = classifyAuthor(
      { user: { login: 'alice', type: 'User' }, head: { ref }, body: '' },
      'acme/app',
    );
    assert.equal(res.kind, 'human_or_untagged', `Expected human_or_untagged for branch "${ref}", got ${res.kind}`);
    assert.equal(res.weak_branch_signal, null, `Expected weak_branch_signal=null for innocent branch "${ref}"`);
  }
});

test('CD4: agent-prefixed branches are reported separately as weak_branch_signal, never confirmed ai_agent_signal', () => {
  const agentPrefixed = [
    'claude/fix-ui',
    'devin/1234-refactor',
    'copilot/add-tests',
    'codex/fix-parser',
  ];
  for (const ref of agentPrefixed) {
    const res = classifyAuthor(
      { user: { login: 'alice', type: 'User' }, head: { ref }, body: '' },
      'acme/app',
    );
    assert.equal(
      res.kind,
      'human_or_untagged',
      `Branch "${ref}" must not be conflated with confirmed ai_agent_signal`,
    );
    assert.equal(res.weak_branch_signal, `branch:${ref}`);
  }

  // Repo-name collision still excluded from weak branch signal
  const sameSlug = classifyAuthor(
    { user: { login: 'alice', type: 'User' }, head: { ref: 'codex/fix-ui' }, body: '' },
    'openai/codex',
  );
  assert.equal(sameSlug.kind, 'human_or_untagged');
  assert.equal(sameSlug.weak_branch_signal, null);
});

test('CD4: analyzeRepo keeps branch-only weak signals separate from confirmed AI/bot metrics', async () => {
  const prs = [
    {
      number: 1,
      title: 'fix: cursor position on resize',
      html_url: 'https://github.com/acme/demo/pull/1',
      user: { login: 'alice', type: 'User' },
      head: { ref: 'fix-cursor-position', sha: 'sha1' },
      base: { sha: 'base1' },
      body: '',
      state: 'closed',
      created_at: '2026-11-20T10:00:00Z',
      merged_at: null,
      updated_at: '2026-11-20T12:00:00Z',
    },
    {
      number: 2,
      title: 'docs: codex format reference',
      html_url: 'https://github.com/acme/demo/pull/2',
      user: { login: 'bob', type: 'User' },
      head: { ref: 'docs/codex-format', sha: 'sha2' },
      base: { sha: 'base2' },
      body: '',
      state: 'closed',
      created_at: '2026-11-21T10:00:00Z',
      merged_at: '2026-11-21T12:00:00Z',
      updated_at: '2026-11-21T12:00:00Z',
    },
    {
      number: 3,
      title: 'fix: button layout',
      html_url: 'https://github.com/acme/demo/pull/3',
      user: { login: 'carol', type: 'User' },
      head: { ref: 'claude/fix-ui', sha: 'sha3' },
      base: { sha: 'base3' },
      body: '',
      state: 'closed',
      created_at: '2026-11-22T10:00:00Z',
      merged_at: null,
      updated_at: '2026-11-22T12:00:00Z',
    },
    {
      number: 4,
      title: 'feat: speed up parser',
      html_url: 'https://github.com/acme/demo/pull/4',
      user: { login: 'dave', type: 'User' },
      head: { ref: 'feat/perf', sha: 'sha4' },
      base: { sha: 'base4' },
      body: 'Optimized loop.\n\nCo-Authored-By: Claude <noreply@example.com>',
      state: 'closed',
      created_at: '2026-11-23T10:00:00Z',
      merged_at: '2026-11-23T12:00:00Z',
      updated_at: '2026-11-23T12:00:00Z',
    },
  ];
  const client = {
    async requestJson(endpoint) {
      if (endpoint === 'repos/acme/demo') {
        return { data: { full_name: 'acme/demo', stargazers_count: 10 }, headers: {}, status: 200 };
      }
      if (endpoint.includes('/pulls?')) return { data: prs, headers: {}, status: 200 };
      if (endpoint.includes('/files')) {
        return {
          data: [{ filename: 'src/ui.js', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n+x' }],
          headers: {},
          status: 200,
        };
      }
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

  const rep = await analyzeRepo('acme/demo', { prLimit: 10, detailLimit: 10, apiClient: client });
  // Only PR #4 has confirmed AI attribution (body); PR #1/#2/#3 must NOT inflate agent_or_bot_prs
  assert.equal(rep.agent_footprint.agent_or_bot_prs, 1);
  assert.equal(rep.agent_footprint.ai_attributed_prs, 1);
  assert.equal(rep.agent_footprint.agent_closed_unmerged, 0);
  assert.equal(rep.agent_footprint.agent_abandon_rate, 0);
  // Weak branch signal tracked separately
  assert.equal(rep.agent_footprint.weak_branch_signal_prs, 1);
  assert.equal(rep.agent_footprint.weak_branch_signal_only_prs, 1);
});
