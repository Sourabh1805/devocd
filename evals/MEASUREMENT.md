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
