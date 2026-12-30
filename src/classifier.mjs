export const DEP_OR_MIRROR_BOT_RE = /(^dependabot|^renovate|^copyberry|^copybara|^mergify|^kodiak|^bors|^release-please|^changesets)/i;
export const BOT_LOGIN_RE = /(\[bot\]$|-bot$|^copilot|^devin|^claude|^codex|^cursor|^coderabbit|^sweep|^openhands|^github-actions|^allhands)/i;
export const AI_REF_RE = /(^|\/|-|_)(copilot|devin|claude|codex|cursor|opencode|openhands|autofix|swe-agent)(\/|-|_|$)/i;
export const AI_BODY_RE = /(co-authored-by:.*(claude|copilot|codex|gemini|cursor|devin|opencode|anthropic|openai)|generated (with|by) (claude|codex|copilot|cursor|devin|opencode|ai)|🤖 generated with)/i;
export const FIX_TITLE_RE = /\b(fix|hotfix|revert|rollback|ci|lint|flaky|retry|format|typecheck|build|broken|oops|followup|follow-up)\b/i;
export const REVERT_RE = /(^revert\b|\brevert\s+["'#]|\brollback\b)/i;
export const NOISE_FILE_RE = /(package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|bun\.lock$|Cargo\.lock$|poetry\.lock$|go\.sum$|\/i18n\/|translation\.json$)/i;

export function isBotUser(user) {
  const login = user?.login || '';
  return user?.type === 'Bot' || BOT_LOGIN_RE.test(login);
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

export function classifyAuthor(pr, repoName = '') {
  const login = pr.user?.login || 'unknown';
  const ref = pr.head?.ref || '';
  const body = (pr.body || '').slice(0, 4000);
  if (DEP_OR_MIRROR_BOT_RE.test(login)) {
    return { kind: 'dep_or_mirror_bot', signal: `mirror_dep:${login}` };
  }
  if (isBotUser(pr.user)) {
    return { kind: 'coding_agent_bot', signal: `login:${login}` };
  }
  if (AI_BODY_RE.test(body)) {
    return { kind: 'ai_agent_signal', signal: 'body:ai_attribution' };
  }
  const repoSlug = (repoName.split('/')[1] || '').toLowerCase();
  const refMatch = ref.match(AI_REF_RE);
  if (refMatch && refMatch[2].toLowerCase() !== repoSlug) {
    return { kind: 'ai_agent_signal', signal: `branch:${ref}` };
  }
  return { kind: 'human_or_untagged', signal: 'none' };
}
