# CausalDamper

**Zero-dependency, read-only GitHub PR forensics CLI (`gh api`) that measures real AI-agent PR abandonment, hunk-level thrashing, bot→human reverts, and unreviewed ("Zombie-Green") merges.**

No npm installs. No tokens to configure beyond `gh auth status`. Read-only by design.

> **Interactive Web Workbench (Zero Login):** Audit any public GitHub repo live in your browser at **[prburn.pages.dev](https://prburn.pages.dev)** — powered by the open-source **[PRBurn](https://github.com/BlackBadHope/prburn)** engine (800-PR flagship benchmark + drop-in CI guardrails).


## Quickstart (1 command)

Requires **Node.js >= 20** and authenticated [GitHub CLI (`gh`)](https://cli.github.com/).

```bash
git clone https://github.com/BlackBadHope/causal-damper.git
cd causal-damper
node analyze_repo.mjs openclaw/openclaw cline/cline --prs 60 --detail 25 --out report.json
```

Example output:

```text
openclaw/openclaw (395455★) | AI/Bot PRs=26/60 (43.3%) | AgentAbandon=0% | Reverts=1 | HunkThrash48h=1 | alpha=0.042 | ZombieGreen=3/3 (100%) | Net/Gross=18/19
cline/cline (71998★) | AI/Bot PRs=10/60 (16.7%) | AgentAbandon=60% | Reverts=0 | HunkThrash48h=1 | alpha=0.04 | ZombieGreen=1/11 (9.1%) | Net/Gross=11/11
```

## 300-PR Live Benchmark Across 5 Flagship AI Coding Repos

Full reproducible JSON snapshot (captured `2026-11-30`): [`benchmarks/live_5repo_benchmark_2026-11-30.json`](./benchmarks/live_5repo_benchmark_2026-11-30.json).

### Why naive PR churn metrics lie (3 false-positive traps filtered out)

Our first raw pass reported *"OpenHands has 28 hunk oscillations (alpha=0.371)"* and *"openai/codex is 90% AI PRs"*. Manual inspection of the underlying PRs exposed three massive noise traps that `analyze_repo.mjs` now filters out by default:

1. **Lockfile & i18n noise:** 17 of 28 "oscillations" in `OpenHands` were `dependabot[bot]` touching `package-lock.json` / `package.json`.
2. **Internal mirror bots:** 43–44 of 60 PRs in `openai/codex` were OpenAI's internal monorepo sync bot `copyberry[bot]`, not an autonomous coding agent.
3. **Intentional stacked `feat:` PRs:** rapid consecutive PRs by the same author on adjacent lines in `opencode` were planned feature stacks, not fix/revert loops.

### Clean results after de-noising

| Repository (`2026-11-30`) | Stars | Coding-Agent / AI PRs (of 60) | AI-PR Abandonment (`AgentAbandon`) | Overall Closed-Unmerged | Hunk-Thrash 48h (`alpha`) | Explicit Reverts | Unreviewed Merges (`Zombie-Green`) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`openclaw/openclaw`** | 395,455 | **26 / 60 (43.3%)** | 0% | 5.3% | **1 (`0.042`)** | **1** (`#208979→#209195`, 4.06h) | 3 / 3 (100%) |
| **`cline/cline`** | 71,998 | **10 / 60 (16.7%)** | **60%** | **45.0%** | **1 (`0.040`)** | 0 | 1 / 11 (9.1%) |
| **`anomalyco/opencode`** | 230,134 | 4 / 60 (6.7%) | 0% | **45.0%** | 0 (`0.000`) | 0 | 11 / 11 (100%) |
| **`OpenHands/OpenHands`** | 94,602 | 3 / 60 (5.0%) | 0% | **36.1%** | 0 (`0.000`) | 0 | 3 / 7 (42.9%) |
| **`openai/codex`** | 136,860 | 1 / 60 (1.7%)* | 0% | 0% | 0 (`0.000`) | 0 | 0 / 0 (mirror)* |

*\*`openai/codex`: 43/60 PRs in sample were `copyberry[bot]` internal mirror syncs and excluded from `coding_agent_bot`.*

### What the data actually shows

1. **AI-PR Slop & Abandonment Tax:** In public repos, the dominant visible cost isn't runaway 10,000-PR loops — it's **up to 60% of closed AI-attributed PRs (`cline/cline`) getting abandoned unmerged** (and 36–45% overall closed-unmerged PR waste), burning CI minutes and maintainer review hours.
2. **Real Bot → Human Revert Loops:** In `openclaw/openclaw`, **43.3%** of recent PRs came from coding-agent bots (`roboclaw-bot`, etc.), including a real **bot PR → human revert in 4.06h** (`#208979` → `#209195` on the same file) with 0 formal GitHub `APPROVED` reviews.
3. **Private Repo Blind Spot:** Public repos absorb AI churn via manual maintainer gates; runaway CI/agent burn hides inside *private* repos with auto-push or auto-merge permissions.

## Metrics Reference

- **`AI/Bot PRs`**: PRs attributed to coding agents (bot logins, `Co-Authored-By` / AI body tags, agent branch prefixes — excluding `dependabot`, `renovate`, `copyberry`, `mergify`, `release-please`, etc.).
- **`AgentAbandon`**: `closed_unmerged / (merged + closed_unmerged)` for AI-attributed PRs.
- **`HunkThrash48h (alpha)`**: Fraction of diff-inspected PRs that are `fix`/`revert` PRs touching overlapping diff hunks (`±5` lines, excluding lockfiles/i18n) within 48 hours of an earlier PR.
- **`ZombieGreen`**: Merged non-mirror PRs with `0` non-author human `APPROVED` reviews on GitHub.
- **`Net/Gross`**: `gross_merged - (explicit_reverts + hunk_churned_merged)` over `gross_merged`.

## Run unit tests

```bash
node test_smoke.mjs
```

## License

MIT
