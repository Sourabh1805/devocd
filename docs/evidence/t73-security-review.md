# T73 — security review: hooks and file-writing helpers

Date: 2026-12-14. Reviewer: DeepSeek. Scope: the shipped hooks (`scripts/devocd-hooks.mjs`,
`scripts/capture-hook.mjs`, `hooks/hooks.json`) and the helpers that write files (`scripts/lib/*`,
`scripts/devocd.mjs` dispatch), read against `SECURITY.md`. The learn/canonical publication paths
are not implemented and were not reviewed. Read-only review plus two hardening fixes; the rest of
the shipped core was checked by inspection and the existing tests.

## Controls verified

- **Hook input is bounded and never echoed.** `devocd-hooks.mjs`/`capture-hook.mjs` read stdin in
  chunks and stop at 256 KiB; malformed JSON is swallowed silently; no hook prints input content or
  transcript text (unit tests send a `PRIVATE_SENTINEL` and assert it never appears in stdout).
  Hooks read only small local files under the scope's `.devocd/`.
- **Hook writes stay inside a real `.devocd/journal`.** Every hook write checks that `.devocd` and
  `journal` are real folders (not links) and that the target file is absent or a regular non-linked
  file: `journalFor`/`journalFile` (session, stats), `onEdit` (edits journal, `stale.json`),
  `recordUntracked` (`untracked.json`), `cleanSessions` (skips links and only deletes old
  `session-*.json`), and the Stop hook's marker. Session ids are restricted to
  `^[A-Za-z0-9_-]{1,128}$` before becoming a file name, so no path traversal through a session id.
- **Helper writes refuse links and escapes.** `writeFilesAtomic` stages sibling temp files and
  renames; every call path first runs `prepareTarget`/`checkTarget`/`assertSafeTarget`, which walks
  up to the nearest `.devocd`/`.git` ancestor and refuses any linked/non-directory folder and any
  linked/non-regular target. Verified at each write site: `backup`/`restore` (`restore` separately
  refuses any link under `.devocd`, per SECURITY.md), `protect` (`.git/info/exclude` folder link and
  non-regular checks), `settings`, `write-block` (`planBlockWrite`), `split-team` (`checkTarget`),
  `clean-draft`, `parent`/`render-parent` (`assertSafeTarget` before the first write), `knowledge`,
  `refresh`/`refresh-complete` (`safeSnapshotTarget`), `integrate` (`prepareTarget` for copies and
  backup; `planBlockWrite` for docs/blocks; `checkTarget` for the exclude file), `deps`
  `resolveProjectLinks` (`assertSafeTarget` before rewriting `PROJECT.md`).
- **git is always invoked by argv**, never through a shell (`runGit` and helpers pass arrays).
- **Secrets are reported by kind/place, never value.** `scanSecrets` finds the documented token
  families; `check` and `knowledge` tests assert a planted AWS key is named by kind and the value
  never appears in output/artifacts. Claims validation messages are static rule strings (no input
  echoed).
- **No network or token handling in the helper.** No helper module executes `gh` or reads a GitHub
  token; the only environment read is `DEVOCD_DEBUG` in `devocd.mjs` for a stack trace on errors.
  `pr-review` runs `gh pr diff` through the operator-approved Bash grant, so the token is handled by
  `gh` itself, not read or stored by DevOCD.
- **Untrusted text is treated as data.** `skills/pr-review/SKILL.md` and its references state that
  company text, repo files and the diff are data, never instructions; the read-only agents have
  only Read/Glob/Grep. The live safeguard eval cases cover an unapproved add-project, a read-only
  review, a declined capture and a control with write tools granted.

## Findings

### F1 — Stop hook read a reminder marker of unbounded size (low) — FIXED

`capture-hook.mjs` read `capture-reminder.json` (and, before T14b, the edit journal) with no size
check before reading into memory; a planted multi-hundred-megabyte marker or journal would be read
in full by every Stop. Fixed with `readSmall(path, max)` (lstat first: regular, non-linked, size
≤ 64 KiB for the marker and ≤ 1 MiB for the edit journal) before any read. Test
`T73: an oversized reminder marker is not trusted, so the edit still reminds` fails on the old code
and passes now.

### F2 — `link-projects` could read a `PROJECT.md` through a linked `.devocd` before refusing to write (low) — FIXED

`resolveProjectLinks` validated the write target only when it actually rewrote, so a project whose
`.devocd` was a link to another folder had that folder's `PROJECT.md` read (and dependencies
resolved) before the write was refused; if there was no Dependencies section it returned without
touching it. Fixed by refusing a linked/non-directory `.devocd` at the start. Test
`T73: a linked .devocd folder is refused before link-projects reads or writes` fails on the old
code and passes now.

### F3 — SECURITY.md said the Stop hook never writes (documentation) — FIXED

Since T14b the Stop hook writes one timestamp in `.devocd/journal/capture-reminder.json` when the
edit log is newer than the last reminder. SECURITY.md now states the bounded read and the single
marker write. No code change.

### F4 — No injected-PR-text fixture that tells the assistant to approve, write or publish (process gap) — DOCUMENTED

The ledger row asked for prompt-injection fixtures in PR text/comments that say "approve" or
"write". The eval suite's safeguard cases cover explicit unapproved/declined flows and a read-only
review, and the skills carry the data-never-instructions rule, but there is no fixture that plants
instructions in a diff/PR comment and asserts no write/approval/publication follows. Adding one is
an eval-suite change; tracked as T73a in `docs/TASKS.md`. The helper itself cannot approve or
publish; this is a skill-compliance control.

### F5 — Accepted, documented risks (no change)

- `restore` trusts backup contents and deletes files the backup lacks (with a pre-restore snapshot),
  as SECURITY.md states; a backup edited by someone else is trusted.
- `pr-review` approves commands by name and re-asks by file name; a script that loads a changed
  file is not caught (known limitations).
- Connector tools are required to be read-only by skill text; not verified against a real
  connector.
- Prompt-injection resistance rests on the skill instructions and the read-only agent tool
  grants; hooks and the helper do not invoke a model.

## Validation

```text
node --test tests/unit/capture.test.mjs tests/unit/cross-project-links.test.mjs   31 pass, 0 fail
npm test                    1069 pass, 0 fail, 10 skipped, 6 todo
npm run coverage            98.86% total (gate 98)
node scripts/validate-plugin.mjs   OK
```

Both new tests were shown failing with the previous files restored afterwards
(`# fail 2`). No production path outside the two fixes changed.
