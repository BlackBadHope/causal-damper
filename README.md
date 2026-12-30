# CausalDamper

**Zero-dependency, read-only GitHub PR forensics CLI (`gh api`) that estimates AI-attributed PR closed-unmerged rates, heuristic hunk-level thrashing, bot→human reverts, and CI-passing unreviewed merges.**

No npm installs. No tokens to configure beyond `gh auth status`. Read-only by design.

> **Interactive Web Workbench (Zero Login):** Audit any public GitHub repo live in your browser at **[prburn.pages.dev](https://prburn.pages.dev)** — powered by the open-source **[PRBurn](https://github.com/BlackBadHope/prburn)** engine (800-PR flagship benchmark + drop-in CI guardrails).


## Quickstart

Requires **Node.js >= 20** and an authenticated [GitHub CLI (`gh`)](https://cli.github.com/).

```bash
git clone https://github.com/BlackBadHope/causal-damper.git
cd causal-damper
node analyze_repo.mjs openclaw/openclaw cline/cline --prs 60 --detail 30 --out report.json
```

### CLI Options & Exit Codes

```text
Usage: node analyze_repo.mjs <owner/repo> [owner/repo2 ...] [--prs 60] [--detail 30] [--format text|markdown|json] [--out file.json] [--md-out file.md]
```

- `--prs <n>` *(default `60`)* — Number of recently updated PRs to fetch. Supports multi-page pagination for `--prs > 100` (follows GitHub `Link: rel="next"` headers with deduplication, cycle detection, and shortfall reporting).
- `--detail <n>` *(default `30`)* — Number of prioritized PRs to inspect in detail (diff files/hunks, review timelines, and commit CI check-runs + statuses for merged non-mirror PRs).
- `--format text|markdown|json` *(default `text`)* — Output format written to `stdout`.
- `--out <file.json>` — Write the full JSON report envelope (`is_estimate`, `estimate_notice`, `generated_at_utc`, `repos`) to disk.
- `--md-out <file.md>` — Write the rendered Markdown summary report to disk.
- **Exit codes:**
  - `0` — Scan completed cleanly (or `<= 5%` of PRs skipped).
  - `1` — Invalid CLI arguments or fatal repository/first-page GitHub API error.
  - `2` — Incomplete report: more than `5%` of PRs were skipped due to per-PR API errors or pagination shortfall (output includes `[INCOMPLETE]` and `completeness.exceeds_skip_threshold: true`).

### Illustrative CLI Output Format

*Synthetic example showing the current `--format text` layout (not live repository numbers):*

```text
acme/example-repo (1250★) [ESTIMATE] | Sample=60/60 (30 detailed) | Period=2026-11-20..2026-11-30 | Skipped=0 | AI/Bot PRs=12/60 (20%, weak_branch=2) | AgentAbandon=25% | Reverts=1 | HunkThrash48h=1 | alpha=0.033 | ZombieGreen=2/10 (20%, unreviewed=3) | Net/Gross=9/10
```

When API or pagination errors cause any skipped PRs, `[INCOMPLETE]` is appended immediately after `[ESTIMATE]`. All CLI text, Markdown, and JSON outputs are explicitly labeled as heuristic estimates based on the sampled PR window.

## Live Paginated Run (>100 PRs, Post-Hardening, `2026-12-30`)

Verified multi-page live scan (`pages_fetched: 2`, `--prs 120 --detail 10`) against `cli/cli` executed on `2026-12-30T20:54:43Z`:

- **Markdown report:** [`benchmarks/live_paginated_cli_2026-12-30.md`](./benchmarks/live_paginated_cli_2026-12-30.md)
- **Full JSON envelope:** [`benchmarks/live_paginated_cli_2026-12-30.json`](./benchmarks/live_paginated_cli_2026-12-30.json)

```bash
node analyze_repo.mjs cli/cli --prs 120 --detail 10 --format markdown \
  --md-out benchmarks/live_paginated_cli_2026-12-30.md \
  --out benchmarks/live_paginated_cli_2026-12-30.json
```

Rendered CLI summary line from the live JSON report:

```text
cli/cli (47925★) [ESTIMATE] | Sample=120/120 (9 detailed) | Period=2019-10-10..2026-12-30 | Skipped=0 | AI/Bot PRs=0/120 (0%, weak_branch=8) | AgentAbandon=0% | Reverts=0 | HunkThrash48h=0 | alpha=0 | ZombieGreen=0/0 (0%, unreviewed=0) | Net/Gross=0/0
```

In this 120-PR live sample (2 GitHub API pages, `0` skipped), `25` dependency/mirror bot PRs were excluded from coding-agent totals and `8` agent-prefixed branches (`weak_branch=8`) were tracked separately from confirmed `AI/Bot PRs` (`0/120`).

## Historical 300-PR Snapshot Across 5 Flagship AI Coding Repos (`2026-11-30`)

Full reproducible JSON snapshot (captured `2026-11-30T12:23:30.892Z`): [`benchmarks/live_5repo_benchmark_2026-11-30.json`](./benchmarks/live_5repo_benchmark_2026-11-30.json).

> **Historical Provenance & Caveats:** This point-in-time snapshot sampled the 60 most recently updated PRs per repository (`24–25` detailed with diffs) on `2026-11-30` **prior to CD3–CD6 hardening**. In particular, its unreviewed-merge counts reflect merged non-mirror PRs with `0` non-author human `APPROVED` reviews *before* CD5 added GitHub CI green-status verification (`check-runs` + commit `status`) and chronological review-revocation handling, and *before* CD3/CD4 exact bot allowlisting / weak-branch separation and CD6 base-aligned hunk projection. Re-run the current CLI against any repository for post-hardening estimates with date ranges and completeness metadata.

### Why naive PR churn metrics mislead (3 false-positive traps filtered out)

An unfiltered first pass reported *"OpenHands has 28 hunk oscillations (alpha=0.371)"* and *"openai/codex is 90% AI PRs"*. Manual inspection of the underlying PRs exposed three noise sources that `analyze_repo.mjs` filters out by default:

1. **Lockfile & i18n diff noise (plus dependency bots):** `NOISE_FILE_RE` excludes lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `Cargo.lock`, `poetry.lock`, `go.sum`) and localization files (`/i18n/`, `translation.json`) from hunk-overlap comparisons — **not** `package.json`, which remains visible in file-touch hotspots. Dependency bots such as `dependabot[bot]` are also separated into `dep_or_mirror_bot`.
2. **Internal mirror bots:** `43 / 60` PRs in the `openai/codex` sample were OpenAI's internal monorepo sync bot (`copyberry[bot]`), not an autonomous coding agent.
3. **Intentional stacked `feat:` PRs:** Rapid consecutive PRs by the same author on adjacent lines in `anomalyco/opencode` were planned feature stacks rather than fix/revert loops, so hunk thrashing requires the follow-up PR title to match a fix/revert pattern.

### Historical snapshot results (`2026-11-30`, de-noised)

Every cell below matches [`benchmarks/live_5repo_benchmark_2026-11-30.json`](./benchmarks/live_5repo_benchmark_2026-11-30.json) verbatim:

| Repository (`2026-11-30`) | Stars | Coding-Agent / AI PRs (of 60) | AI-PR Closed-Unmerged (`AgentAbandon`) | Overall Closed-Unmerged | Hunk-Thrash 48h (`alpha`) | Explicit Reverts | Unreviewed Merges (pre-CD5) | Net / Gross (detailed) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`openclaw/openclaw`** | 395,455 | **26 / 60 (43.3%)** | 0% | 0% | **1 (`0.042`)** | **1** (`#208979→#209195`, 4.06h) | 3 / 3 (100%) | 3 / 3 (`1.000`) |
| **`cline/cline`** | 71,998 | **10 / 60 (16.7%)** | **60%** | **45.0%** | **1 (`0.040`)** | 0 | 1 / 11 (9.1%) | 10 / 11 (`0.909`) |
| **`anomalyco/opencode`** | 230,134 | 4 / 60 (6.7%) | 0% | **45.0%** | 0 (`0.000`) | 0 | 11 / 11 (100%) | 11 / 11 (`1.000`) |
| **`OpenHands/OpenHands`** | 94,602 | 3 / 60 (5.0%) | 0% | **36.1%** | 0 (`0.000`) | 0 | 3 / 7 (42.9%) | 7 / 7 (`1.000`) |
| **`openai/codex`** | 136,860 | 1 / 60 (1.7%)* | 0% | 0% | 0 (`0.000`) | 0 | 0 / 0 (mirror)* | 0 / 0 (`1.000`)* |

*\*`openai/codex`: `43 / 60` PRs in the sample were `copyberry[bot]` internal mirror syncs (`dep_or_mirror_bot_prs: 43`) and excluded from `coding_agent_bot` and unreviewed-merge calculations.*

### Key observations from the historical snapshot

1. **Unmerged AI-Attributed PR Volume & Closed-Unmerged Rate:** Across these public repos, the largest observable overhead wasn't runaway multi-PR loops — it was **up to 60% closed-unmerged rate on AI-attributed PRs (`cline/cline`, 3 closed unmerged vs. 2 merged)** alongside **36.1%–45.0% overall closed-unmerged PR attrition** (`OpenHands/OpenHands`, `anomalyco/opencode`, `cline/cline`), consuming CI minutes and maintainer review time.
2. **Bot → Human Revert Pairs:** In `openclaw/openclaw`, **43.3%** (`26 / 60`) of sampled PRs were attributed to coding-agent bots or AI tags (`roboclaw-bot`, etc.), including an explicit **bot PR → human revert in 4.06h** (`#208979` → `#209195` on the same file) with `0` formal GitHub `APPROVED` reviews.
3. **Public vs. Private Governance:** Public repositories tend to dampen automated churn through manual maintainer gates; higher-velocity auto-push or auto-merge churn typically surfaces inside *private* repositories with permissive merge policies.

## Metrics & Methodology Reference

- **`AI/Bot PRs` (`agent_or_bot_prs`)**: Confirmed coding-agent and AI-attributed PRs using exact matching:
  - **Bot classification:** `user.type === 'Bot'`, login ending with `[bot]`, or membership in exact allowlists (`EXACT_CODING_AGENT_BOT_LOGINS` vs. `EXACT_DEP_OR_MIRROR_BOT_LOGINS`, which excludes dependency/mirror/automation bots like `dependabot[bot]`, `renovate[bot]`, `copyberry[bot]`, `copybara[bot]`, `mergify[bot]`, `release-please[bot]`, `github-actions[bot]`).
  - **Body attribution (`ai_agent_signal`):** Explicit `Co-Authored-By:` or `"Generated/Built with/by ..."` AI trailers in the PR body, evaluated per clause with negation awareness so disclaimers such as `"not generated with AI"`, `"never generated with Cursor"`, or `"without AI assistance"` stay `human_or_untagged` while cross-clause attribution (e.g. `"Not tested on Windows, but generated with Claude Code."`) is preserved.
  - **Weak branch signals (strictly separated):** Agent-style branch prefixes (`copilot/`, `devin/`, `claude/`, `codex/`, `cursor/`, `opencode/`, `openhands/`, `autofix/`, `swe-agent/`, excluding prefixes matching the repo name) are tracked separately in `weak_branch_signal_only_prs` (`weak_branch=` in CLI) and **never** inflate confirmed `AI/Bot PRs`.
- **`AgentAbandon` (`agent_abandon_rate`)**: Closed-unmerged rate for confirmed AI/coding-agent PRs: `agent_closed_unmerged / (agent_merged + agent_closed_unmerged)` (open PRs excluded).
- **`HunkThrash48h` / `alpha` (`exact_hunk_overlap_pairs_48h`, `endogenous_churn_alpha`)**: Heuristic estimate of diff-inspected PRs (`churnedPrNums.size / detailed_prs_with_diffs`) where a `fix`-like or `revert` PR overlaps diff hunks (`±5` lines padding, excluding lockfiles and i18n files via `NOISE_FILE_RE`) within 48 hours of an earlier PR.
  - **Base-aligned line-offset projection:** PRs sharing the same `base_sha` compare `oldRange` directly. PRs on different bases project the earlier PR's `newRange` forward through merged intervening PRs in the sampled `--detail` set before comparing against the later PR's `oldRange`.
  - **Documented bounds:** Line-offset projection only observes merged PRs inside the `--detail` sample (direct commits or unsampled PRs can shift line numbers), GitHub omits `patch` text for very large diffs (counted in `methodology.hunk_overlap.truncated_patch_files_count`), file renames and AST equivalence are not tracked, and `±5`-line proximity is a heuristic rather than exact `git blame` lineage.
- **CI-Passing Unreviewed Merges (`ci_green_merged_without_review` / backward-compatible `zombie_green_unreviewed_merged`, CLI `ZombieGreen`)**: Merged non-mirror detailed PRs with **both**:
  1. **Verified green GitHub CI** from `commits/{sha}/check-runs` and `commits/{sha}/status` (at least one passing check/status, zero failed/errored/cancelled/timed-out checks, zero pending/stale checks; per-state counts exposed in `zombie_green_ci_breakdown`), **and**
  2. **`0` active non-author human `APPROVED` reviews** (bot reviewers excluded; decisive human review events `APPROVED`, `CHANGES_REQUESTED`, and `DISMISSED` are sorted chronologically per reviewer so later `CHANGES_REQUESTED` or `DISMISSED` revokes an earlier approval).
  - Unreviewed merges regardless of CI status are reported separately as `merged_without_review` / `merged_without_review_pct` (CLI `unreviewed=...`).
- **`Net/Gross` (`net_effective_merged / gross_merged_detailed`)**: Uses the set union `is_revert || churned` (`gross_merged_detailed - count(detailedMerged where is_revert || churned)`) over `gross_merged_detailed`, preventing double-counting when a merged PR is both an explicit revert and part of a 48h hunk-overlap pair.

## Tests & CI

Zero external test dependencies — runs on Node.js's built-in test runner:

```bash
npm test            # Unit & recorded-fixture test suite (node --test)
npm run test:smoke  # End-to-end smoke assertions (node test_smoke.mjs)
npm run test:coverage  # Enforces >= 90% line coverage across src/ + analyze_repo.mjs
```

GitHub Actions (`.github/workflows/ci.yml`) runs `npm test`, `npm run test:smoke`, and `npm run test:coverage` (`>= 90%` line coverage enforced) across a 4-job matrix: **Ubuntu & Windows** (`ubuntu-latest`, `windows-latest`) on **Node.js 20 & 22**.

## License

MIT
