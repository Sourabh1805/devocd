---
name: setup
description: Onboard.
argument-hint: "[project-path | --all] [--yes]"
allowed-tools:
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" discover-projects *)
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" integrate *)
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" refresh-status *)
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" settings *)
  - Write(.devocd/setup/**)
  - Skill(devocd:install)
  - Skill(devocd:add-project)
  - Skill(devocd:check)
  - Read(${CLAUDE_PLUGIN_ROOT}/skills/**)
---

# Set up DevOCD

Input: $ARGUMENTS

Coordinate the existing skills; do not repeat their file procedures.
Run from the intended company folder. With no path or `--all`, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" discover-projects .`.
Follow `references/orchestration.md`: one upfront AskUserQuestion round
(projects, folder kind, integration, mode), answers handoff files, one approval
per unit; `--yes` is defined there, never fabricating approval.
Immediate subfolders are candidates, non-Git included; deeper folders remain
module knowledge, not separate projects. A supplied path selects one project.
No candidates: explain and stop without writing. A personal workspace can be
the company folder; record only supplied standards, never invent policies.

Establish the folder and selected project with read-only tools before
invoking a skill. Inside a project whose company is not set up: say first setup
starts from the intended parent workspace, `/devocd:setup <project-path>` there.
Never put company rules in the home folder, move projects, initialize Git, or
change the working folder.

1. Read the company `.devocd/state.json` if present. If missing, invoke
   `devocd:install` with the handoff answers file. Existing valid company state is
   reused; invalid state must be reported, not overwritten. Respect the install
   draft and approval workflow. Stop if it fails or remains unapproved.
2. For each selected project sequentially, invoke `devocd:add-project` with its
   path and Fast-mode answers file; its knowledge-builder drafts the pages. Follow
   its argument rules, approval, backups and checks. Grant no commands.
3. Invoke `devocd:check` on the company and each selected project. Report completed,
   failed and skipped projects separately. Preserve existing registrations on rerun.
   Never run source commands merely to discover a project. Report failures and
   incomplete discovery honestly; never report setup complete while checks fail.
4. Offer the opt-in read-only permission rules (`references/orchestration.md`);
   never automatic.

Read `../add-project/references/knowledge-contract.md` for layered writing and
retrieval; startup files hold rules and routing, details in linked pages.
Report estimated startup tokens and the PROJECT.md and offline graph paths;
never promise measured savings from estimates.

Ordinary folders need no Git; the helper skips Git exclusions outside repositories,
branch/PR review still needs Git. If Git arrives later, rerun add-project before
staging to protect generated files.

Claude receives its local pointer. For Codex/Antigravity, follow
`references/integrations.md` to preview/install approved startup blocks; report
installed files separately from live verification, never claiming a tool loaded
them unobserved.

This coordinator is interactive; unattended setup uses the install/add-project
answers files separately and never fabricates approval. If Skill invocation is
unavailable, report that and the two commands instead of claiming they ran.
