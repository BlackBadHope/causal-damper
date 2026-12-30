export const EXACT_DEP_OR_MIRROR_BOT_LOGINS = new Set([
  'dependabot[bot]',
  'dependabot-preview[bot]',
  'renovate[bot]',
  'copyberry[bot]',
  'copybara[bot]',
  'copybara-service[bot]',
  'google-copybara[bot]',
  'mergify[bot]',
  'kodiak[bot]',
  'kodiak-hq[bot]',
  'bors[bot]',
  'bors',
  'release-please[bot]',
  'changeset-bot[bot]',
  'changesets[bot]',
  'pre-commit-ci[bot]',
  'allcontributors[bot]',
  'codecov[bot]',
  'imgbot[bot]',
  'greenkeeper[bot]',
  'snyk-bot',
  'github-actions[bot]',
]);

export const EXACT_CODING_AGENT_BOT_LOGINS = new Set([
  'devin-ai-integration[bot]',
  'copilot-swe-agent[bot]',
  'claude[bot]',
  'codex[bot]',
  'cursor[bot]',
  'coderabbitai[bot]',
  'coderabbitai',
  'openhands[bot]',
  'openhands-agent',
  'allhands-bot',
  'sweep-ai[bot]',
  'roboclaw-bot',
  'ellipsis-dev[bot]',
  'sourcery-ai[bot]',
  'qodo-merge-pro[bot]',
]);

export const WEAK_AGENT_BRANCH_PREFIX_RE = /^(copilot|devin|claude|codex|cursor|opencode|openhands|autofix|swe-agent)\//i;
export const AI_BODY_RE =
  /(\bco-authored-by:[^\r\n]*?\b(claude|copilot|codex|gemini|cursor|devin|opencode|anthropic|openai)\b|\b(?:generated|built)\s+(?:with|by)\s+(?:\[\s*)?(?:claude|codex|copilot|cursor|devin|opencode|gemini|ai)\b|🤖\s*generated\s+with\b)/i;
export const AI_BODY_CLAUSE_SPLIT_RE =
  /\r?\n|[.!?]+(?:\s+|$)|;|[—–]|--|\b(?:but|however|though|although|yet)\b/i;
export const AI_BODY_NEGATION_RE =
  /\b(?:not|never|no|none|neither|nor|without|zero|non|cannot|[a-z]+n['’]t)\b/i;
export const FIX_TITLE_RE = /\b(fix|hotfix|revert|rollback|ci|lint|flaky|retry|format|typecheck|build|broken|oops|followup|follow-up)\b/i;
export const REVERT_RE = /(^revert\b|\brevert\s+["'#]|\brollback\b)/i;
export const NOISE_FILE_RE = /(package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|bun\.lock$|Cargo\.lock$|poetry\.lock$|go\.sum$|\/i18n\/|translation\.json$)/i;

export function isBotUser(user) {
  if (!user || typeof user !== 'object') return false;
  const login = String(user.login || '').toLowerCase();
  if (user.type === 'Bot') return true;
  if (login.endsWith('[bot]')) return true;
  return EXACT_DEP_OR_MIRROR_BOT_LOGINS.has(login) || EXACT_CODING_AGENT_BOT_LOGINS.has(login);
}

export function isRevertTitle(title) {
  return REVERT_RE.test(title || '');
}

export function isFixLikeTitle(title) {
  return FIX_TITLE_RE.test(title || '');
}

export function isNoiseFile(filename) {
  return NOISE_FILE_RE.test(filename || '');
}

export function detectWeakBranchSignal(ref, repoName = '') {
  if (!ref || typeof ref !== 'string') return null;
  const repoSlug = (repoName.split('/')[1] || '').toLowerCase();
  const match = ref.match(WEAK_AGENT_BRANCH_PREFIX_RE);
  if (!match) return null;
  if (match[1].toLowerCase() === repoSlug) return null;
  return `branch:${ref}`;
}

export function hasAiBodySignal(body) {
  if (!body || typeof body !== 'string') return false;
  const globalRe = new RegExp(AI_BODY_RE.source, 'gi');
  for (const clause of body.split(AI_BODY_CLAUSE_SPLIT_RE)) {
    if (!clause) continue;
    globalRe.lastIndex = 0;
    let match;
    while ((match = globalRe.exec(clause)) !== null) {
      const prefix = clause.slice(0, match.index);
      if (!AI_BODY_NEGATION_RE.test(prefix)) {
        return true;
      }
    }
  }
  return false;
}

export function classifyAuthor(pr, repoName = '') {
  const login = pr.user?.login || 'unknown';
  const loginLower = login.toLowerCase();
  const ref = pr.head?.ref || '';
  const body = (pr.body || '').slice(0, 4000);
  const weakBranchSignal = detectWeakBranchSignal(ref, repoName);

  if (EXACT_DEP_OR_MIRROR_BOT_LOGINS.has(loginLower)) {
    return { kind: 'dep_or_mirror_bot', signal: `mirror_dep:${login}`, weak_branch_signal: weakBranchSignal };
  }
  if (isBotUser(pr.user)) {
    const reason =
      pr.user?.type === 'Bot'
        ? `bot_type:${login}`
        : loginLower.endsWith('[bot]')
          ? `bot_suffix:${login}`
          : `allowlist:${login}`;
    return { kind: 'coding_agent_bot', signal: reason, weak_branch_signal: weakBranchSignal };
  }
  if (hasAiBodySignal(body)) {
    return { kind: 'ai_agent_signal', signal: 'body:ai_attribution', weak_branch_signal: weakBranchSignal };
  }
  return { kind: 'human_or_untagged', signal: 'none', weak_branch_signal: weakBranchSignal };
}
