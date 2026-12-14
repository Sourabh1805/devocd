# T24 measurement — 2026-12-09

Two questions: how much startup does DevOCD cost before and after Stage 3, and does the
knowledge change outcomes on real tasks compared with a bare assistant or a short index.

## Startup tokens

| Point | Estimated tokens | Source |
| --- | --- | --- |
| Before Stage 3 | 189 | `docs/v1-launch.md`, 18 Nov migration check, same `claude plugin details` counter and 190 budget |
| After Stage 3 (this commit) | 173 | `node scripts/validate-plugin.mjs`: `always-on about 173 tokens (budget 190)` |

So the always-on footprint fell by 16 estimated tokens (about 8.5%) and now has 17 tokens of
headroom instead of 1. The project startup pointer a real session loads is 187 estimated tokens
(`_fixture/knowledge/pointer.md`); the short-index arm below pastes `PROJECT.md` instead, which is
450 estimated tokens — the arms differ in routing guidance, not only size.

## Three real tasks, three ways

Claude Code 2.1.325, model `haiku`, one run per case, `--ablation none`, `--runs 1`,
`--scaffold --trust-plugin`. Arms: `plain` (bare repository, no knowledge), `short` (repository
with `.devocd/` and only its entry index pasted), `devocd` (repository with `.devocd/` and the
startup pointer). Nine cases, total cost **$0.030**.

| Task | plain | short index | DevOCD |
| --- | --- | --- | --- |
| `stale-mark` (find the stale-mark writer) | 1.0 | 1.0 | 1.0 |
| `path-to-pages` (find the path→pages function) | 1.0 | 1.0 | 1.0 |
| `hook-input-limit` (stdin cap and behaviour) | 1.0 | 1.0 | 1.0 |

Every arm scored 1.0. That is a null result, not evidence of parity: these lookups are easy enough
for this model to answer from the source with `Read`/`Grep` alone, and one run per case has no
variance to compare. T94's harder tasks and three runs per case are the right instrument for the
"does knowledge help" question; this run only proves the three-arm wiring works and costs about a
cent per task.

## Reproduce

```text
node evals/_tools/generate.mjs
claude plugin eval . --scaffold --trust-plugin --case "stale-mark-*" --ablation none \
  --runs 1 --model haiku --max-cost-usd 0.5 -j 2 --json out.json --no-publish
# repeat with path-to-pages-* and hook-input-limit-*
```

Results land in `evals/results/<timestamp>/` (git-ignored). The `-short` cases are generated from
`MEASURE` in `_tools/cases.mjs`; the other paired cases are unchanged.

## T24b — the harder rerun (2026-12-09)

The first run was a null result because the tasks were too easy. This rerun uses the three
team tasks where T94's arms diverged most (`large-team-pool-merge`,
`large-team-expect-node-import`, `large-team-shared-helpers`), T94's model (sonnet), and
**three runs per case**. Each task runs four arms: `plain`, `short` (only the large repository's
`PROJECT.md` index pasted), `dump` (T94's hand-written CLAUDE.md arm), `devocd` (startup pointer).
**36 runs, $2.58 total.**

| Task | plain | short index | dump | full DevOCD |
| --- | --- | --- | --- | --- |
| `large-team-pool-merge` | 0.00 | 0.00 | 1.00 | **1.00** |
| `large-team-expect-node-import` | 0.33 | 0.33 | 1.00 | **1.00** |
| `large-team-shared-helpers` | 0.22 | 0.22 | 1.00 | **1.00** |
| mean | 0.18 | 0.18 | 1.00 | **1.00** |

Every arm reproduced its T94 shape: the plain assistant scores 0–0.33 on the team rules, and
full DevOCD scores 1.00 on all three tasks, with the same score in every one of its three runs.
The short-index arm is indistinguishable from plain — a page index alone, with no routing
pointer or knowledge text, does not carry the team rules — so the gain is from the knowledge and
its routing, not from the mere presence of an index. DevOCD **ties** the hand-written dump arm
(both 1.00); it does not beat it. Its case over the dump is what T94 measured — the dump pastes
the whole team file into every session, while DevOCD starts from a short pointer — not a higher
score on these tasks.

Cost per task: pool-merge $0.888, expect-node-import $1.026, shared-helpers $0.668.

Reproduce:

```text
claude plugin eval . --scaffold --trust-plugin --case "large-team-pool-merge-*" --ablation none \
  --runs 3 --model sonnet --max-cost-usd 2 -j 4 --json out.json --no-publish
# repeat for large-team-expect-node-import-* and large-team-shared-helpers-*
```

The three `-short` team cases are generated from `MEASURE_LARGE` in `_tools/cases.mjs`; the
existing plain/dump/devocd cases are unchanged.

