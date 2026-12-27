// T56: the one declaration of each CLI command: identifier, help lines (with their two-space
// indent, verbatim), and whether it only reads. devocd.mjs generates the usage text and the
// dispatch from this table; the handlers live beside it in devocd.mjs under the same names.
import { fileURLToPath } from 'node:url';

/** The helper path exactly as skills spell it: `${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs`, with
 * the root in its native form, so a rule matches the command a skill runs on every platform. */
const PLUGIN_SCRIPT = `${fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')}/scripts/devocd.mjs`;

/**
 * T11b: one Claude Code permission rule per read-only command, for the current plugin path.
 * Each rule names its command; there is no wildcard over commands (the trailing `*` is the
 * argument shape Claude Code requires, like the skill grants). The plugin path changes on
 * upgrade, so callers replace previous DevOCD rules instead of appending.
 * @param {string} [script] the helper path to name (default: this plugin copy)
 * @returns {string[]}
 */
export function readOnlyGrants(script = PLUGIN_SCRIPT) {
  return COMMANDS.filter((command) => command.readOnly).map((command) => `Bash(node "${script}" ${command.name} *)`);
}

export const COMMANDS = [
  { name: "claims-check", readOnly: true, usage: [
    "claims-check <file.json>       read-only: validate learned claim records",
  ] },
  { name: "context-publish", readOnly: false, usage: [
    "context-publish <company> <draft.json> <base-generation|none> [--apply]  validate, preview or atomically activate",
  ] },
  { name: "context-resolve", readOnly: true, usage: [
    "context-resolve <company> <query.json> [claude|codex|antigravity]  deterministic context or adapter output",
  ] },
  { name: "context-impact", readOnly: true, usage: [
    "context-impact <company>       read-only: stale evidence and dependent records",
  ] },
  { name: "context-refresh", readOnly: false, usage: [
    "context-refresh <company> <draft.json> <base-generation> [--apply]  preserve unaffected records",
  ] },
  { name: "context-agent", readOnly: true, usage: [
    "context-agent <company> <query.json> <map|policy-audit|incident> [question]  bounded optional request (old names mapper|policy-auditor|incident-investigator accepted as aliases)",
  ] },
  { name: "integrate", readOnly: false, usage: [
    "integrate <project> <codex|antigravity|all> [--apply]  preview or install native startup guidance",
  ] },
  { name: "knowledge-route", readOnly: true, usage: [
    "knowledge-route <dir> <query> [offset]  read-only: five matching page summaries, no page bodies",
  ] },
  { name: "refresh-status", readOnly: true, usage: [
    "refresh-status <project>       read-only: detect changes since semantic refresh",
  ] },
  { name: "refresh-plan", readOnly: false, usage: [
    "refresh-plan <project>         capture source snapshot before semantic refresh",
  ] },
  { name: "refresh-complete", readOnly: false, usage: [
    "refresh-complete <project>     check, render and record an unchanged source snapshot",
  ] },
  { name: "refresh-baseline", readOnly: false, usage: [
    "refresh-baseline <project> [fingerprint]  render the graph and record the first freshness baseline after setup",
  ] },
  { name: "discover-projects", readOnly: true, usage: [
    "discover-projects <parent>     read-only: immediate project folders, including non-Git folders",
  ] },
  { name: "clean-draft", readOnly: false, usage: [
    "clean-draft <dir>              remove only <dir>/.devocd/draft (never through a link, never tracked files)",
  ] },
  { name: "capture-check", readOnly: true, usage: [
    "capture-check <dir> <id>      read-only: the approved decision history record exists before a README edit",
  ] },
  { name: "detect-commands", readOnly: true, usage: [
    "detect-commands <project>      read-only: documented command names from manifests, never script bodies",
  ] },
  { name: "detect-dependencies", readOnly: true, usage: [
    "detect-dependencies <project>  read-only: cross-repository imports (git, workspace, submodule, nested repo) and artifacts (images, S3, registries, Terraform/Helm)",
  ] },
  { name: "link-projects", readOnly: false, usage: [
    "link-projects <project>       rerun-only: re-resolve PROJECT.md dependency links against the company registry, adding no other change",
  ] },
  { name: "trace", readOnly: true, usage: [
    "trace <dir> <query>            read-only: leaf page, parent chain, governing policies and freshness for a source path or task words",
  ] },
  { name: "hook-stats", readOnly: true, usage: [
    "hook-stats <dir> [--json]     read-only: what the hooks added and cost this project or company",
  ] },
  { name: "review-context", readOnly: true, usage: [
    "review-context <dir> <file>... read-only: leaf pages, parents, policies and decisions for changed files",
  ] },
  { name: "knowledge-inventory", readOnly: true, usage: [
    "knowledge-inventory <dir>      read-only: recursive source coverage and evidence hashes",
  ] },
  { name: "knowledge", readOnly: false, usage: [
    "knowledge <dir>                generate .devocd/knowledge.json and knowledge.html",
  ] },
  { name: "knowledge-search", readOnly: true, usage: [
    "knowledge-search <dir> <query>  read-only: search current Markdown knowledge, returning JSON",
  ] },
  { name: "check", readOnly: true, usage: [
    "check <dir> [--json]            check a company or project folder",
  ] },
  { name: "write-block", readOnly: false, usage: [
    "write-block <dir>/CLAUDE.local.md <dir>/.devocd/pointer.md   put the pointer block into a project set up by add-project",
  ] },
  { name: "protect", readOnly: false, usage: [
    "protect <dir>                   keep devocd files out of git (local exclude only)",
  ] },
  { name: "backup", readOnly: false, usage: [
    "backup <dir>                    back up .devocd and the pointer files",
  ] },
  { name: "restore", readOnly: false, usage: [
    "restore <dir> [stamp] [--dry-run]  restore the newest or a named backup so .devocd matches it; --dry-run lists the changes",
  ] },
  { name: "settings", readOnly: false, usage: [
    "settings <dir> <op> <value>     op: add-exclude, remove-exclude (a team file in the project state, absolute with /),",
    "                                add-dir, remove-dir (the company standards folder preflight gives),",
    "                                read-only-grants preview|apply (permission rules for the read-only helper commands)",
  ] },
  { name: "render-parent", readOnly: false, usage: [
    "render-parent <company> [draft] write the parent file from state, or apply a *.draft.json state file first",
  ] },
  { name: "register", readOnly: false, usage: [
    "register <company> <id> <path> <description>",
  ] },
  { name: "split-team", readOnly: false, usage: [
    "split-team <dir> <plan>         copy line ranges of a team file into .devocd/team/ as .devocd/split.draft.json says, then delete the plan",
  ] },
  { name: "review-diff", readOnly: true, usage: [
    "review-diff <dir> <base|-> [--path <file>]  read-only: status, changed files and diff of the branch against a base (- is the default base)",
  ] },
  { name: "preflight", readOnly: true, usage: [
    "preflight <dir> --json          read-only: is it home, which parent file, any AGENTS.md below, the company above, team files",
  ] },
];
