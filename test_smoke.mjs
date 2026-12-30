import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseHunkRanges, hunksOverlap, classifyAuthor } from './analyze_repo.mjs';

// 1. parseHunkRanges & hunksOverlap
const r1 = parseHunkRanges('@@ -10,4 +12,6 @@ function foo() {\n+line');
assert.deepEqual(r1, [[12, 18]]);
assert.equal(hunksOverlap([[12, 18]], [[20, 25]], 5), true);
assert.equal(hunksOverlap([[12, 18]], [[30, 35]], 5), false);
assert.deepEqual(parseHunkRanges(''), []);

// 2. classifyAuthor filters out dep/mirror bots
assert.equal(
  classifyAuthor({ user: { login: 'dependabot[bot]', type: 'Bot' }, head: { ref: 'deps' }, body: '' }, 'OpenHands/OpenHands').kind,
  'dep_or_mirror_bot',
);
assert.equal(
  classifyAuthor({ user: { login: 'copyberry[bot]', type: 'Bot' }, head: { ref: 'sync' }, body: '' }, 'openai/codex').kind,
  'dep_or_mirror_bot',
);

// 3. classifyAuthor detects real coding-agent bots & AI attribution without repo-name false positives
assert.equal(
  classifyAuthor({ user: { login: 'roboclaw-bot', type: 'User' }, head: { ref: 'fix-a' }, body: '' }, 'openclaw/openclaw').kind,
  'coding_agent_bot',
);
assert.equal(
  classifyAuthor({ user: { login: 'alice', type: 'User' }, head: { ref: 'codex/fix-ui' }, body: '' }, 'openai/codex').kind,
  'human_or_untagged',
);
const branchOnly = classifyAuthor({ user: { login: 'alice', type: 'User' }, head: { ref: 'claude/fix-ui' }, body: '' }, 'acme/app');
assert.equal(branchOnly.kind, 'human_or_untagged');
assert.equal(branchOnly.weak_branch_signal, 'branch:claude/fix-ui');
assert.equal(
  classifyAuthor({ user: { login: 'alice', type: 'User' }, head: { ref: 'main' }, body: 'Co-Authored-By: Claude <noreply@example.com>' }, 'acme/app').kind,
  'ai_agent_signal',
);

// 4. CLI --help exits 0 cleanly
const helpOut = execFileSync(process.execPath, ['analyze_repo.mjs', '--help'], {
  cwd: new URL('.', import.meta.url),
  encoding: 'utf8',
});
assert.match(helpOut, /Usage: node analyze_repo\.mjs/);

console.log('causal-damper test_smoke.mjs: ALL 8 ASSERTIONS PASS');
