import { workspace } from '../helpers/workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, writeFileSync, statSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, delimiter } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', '..', 'bin', 'devocd');
const cmd = join(here, '..', '..', 'bin', 'devocd.cmd');
const script = join(here, '..', '..', 'scripts', 'devocd.mjs');
import { COMMANDS as CLI_COMMANDS } from '../../scripts/lib/cli-table.mjs';
import { main } from '../../scripts/devocd.mjs';

/** @param {import('node:test').TestContext} t */
function tmp(t) {
  const root = workspace(t).root;
  return root;
}

const run = (file, args, opts = {}) =>
  spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', ...opts });

test('launcher files exist as regular files', () => {
  assert.ok(statSync(bin).isFile());
  assert.ok(statSync(cmd).isFile());
});

test('output and exit status match the script, including unknown commands', t => {
  const root = tmp(t);
  writeFileSync(join(root, 'README.md'), '# x\n');
  for (const args of [['no-such-command']]) {
    const a = run(bin, args);
    const b = run(script, args);
    assert.equal(a.status, b.status);
    assert.equal(a.stdout, b.stdout);
    assert.equal(a.stderr, b.stderr);
  }
  assert.equal(run(bin, ['no-such-command']).status, 2);
  assert.equal(run(script, ['no-such-command']).status, 2);

  // T119: a missing state and a missing register path are one clear line, exit 1, no stack.
  const noState = run(script, ['context-resolve', root, 'query.json']);
  assert.equal(noState.status, 1);
  assert.match(noState.stderr, /^error: no DevOCD state at .+; run setup$/m);
  assert.doesNotMatch(noState.stderr, /\n\s+at .+:\d+:\d+/);
  const missing = run(script, ['register', root, 'api', 'repos/missing', 'd']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^error: project path 'repos\/missing' does not exist under .+$/m);
  assert.doesNotMatch(missing.stderr, /\n\s+at .+:\d+:\d+/);
});

test('shebang and cmd shim content', () => {
  assert.equal(readFileSync(bin, 'utf8').split(/\r?\n/)[0], '#!/usr/bin/env node');
  const c = readFileSync(cmd, 'utf8');
  assert.ok(c.includes('%~dp0devocd'));
  assert.ok(c.includes('%*'));
});

test('launcher has an executable bit', { skip: process.platform === 'win32' }, () => {
  assert.ok(statSync(bin).mode & 0o111);
});

function installed(t) {
  const root = tmp(t);
  const plugin = join(root, 'installed plugin');
  const project = join(root, 'project with spaces');
  // Copy only runtime components; no dependence on the repository package.json.
  for (const component of ['bin', 'scripts']) {
    cpSync(join(here, '..', '..', component), join(plugin, component), { recursive: true });
  }
  mkdirSync(project);
  writeFileSync(join(project, 'README.md'), '# Empty project\n');
  assert.equal(existsSync(join(root, 'package.json')), false);
  assert.equal(existsSync(join(plugin, 'package.json')), false);
  // Windows environment names are case-insensitive. Avoid competing PATH/Path
  // keys when Node serializes the environment for the child process.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  const inheritedPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  env.PATH = [join(plugin, 'bin'), dirname(process.execPath), inheritedPath].join(delimiter);
  env.DEVOCD_TEST_PROJECT = project;
  return { plugin, project, env };
}

function shellRun(command, fixture) {
  const windows = process.platform === 'win32';
  return spawnSync(windows ? (process.env.ComSpec ?? 'cmd.exe') : '/bin/sh',
    windows ? ['/d', '/s', '/c', command] : ['-c', command], {
      cwd: fixture.project, env: fixture.env, encoding: 'utf8',
      windowsVerbatimArguments: windows,
    });
}

test('installed plugin runs without repository package metadata from another cwd', t => {
  const fixture = installed(t);
  const result = run(join(fixture.plugin, 'bin', 'devocd'),
    ['detect-commands', fixture.project, '--json'], { cwd: fixture.project });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.deepEqual(JSON.parse(result.stdout), { detected: [], suggestedForApproval: [] });
});

test('bare command resolves through the platform shell PATH and preserves arguments and failures', t => {
  const fixture = installed(t);
  const target = process.platform === 'win32' ? '"%DEVOCD_TEST_PROJECT%"' : '"$DEVOCD_TEST_PROJECT"';
  const result = shellRun(`devocd detect-commands ${target} --json`, fixture);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.deepEqual(JSON.parse(result.stdout), { detected: [], suggestedForApproval: [] });
  const failed = shellRun('devocd no-such-command', fixture);
  const direct = run(join(fixture.plugin, 'scripts', 'devocd.mjs'), ['no-such-command']);
  assert.equal(failed.status, 2, failed.stderr || String(failed.error));
  assert.equal(failed.stdout, direct.stdout);
  assert.equal(failed.stderr, direct.stderr);
});

test('Windows cmd shim executes from a spaced installation path', { skip: process.platform !== 'win32' }, t => {
  const fixture = installed(t);
  const result = shellRun('devocd.cmd detect-commands "%DEVOCD_TEST_PROJECT%" --json', fixture);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.deepEqual(JSON.parse(result.stdout), { detected: [], suggestedForApproval: [] });
  assert.equal(shellRun('devocd.cmd no-such-command', fixture).status, 2);
});

test('knowledge-inventory fingerprints exactly the inventory it prints', t => {
  const root = tmp(t);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/a.js'), 'export const a = 1;\n');
  writeFileSync(join(root, 'CLAUDE.local.md'), '<!-- devocd:begin -->\nStart at PROJECT.md\n<!-- devocd:end -->\n');
  const r = run(script, ['knowledge-inventory', root]);
  assert.equal(r.status, 0, r.stderr);
  const printed = JSON.parse(r.stdout);
  const { fingerprint, ...inventory } = printed;
  assert.equal(createHash('sha256').update(JSON.stringify(inventory)).digest('hex'), fingerprint, 'the hash covers the printed inventory');
  assert.ok(inventory.files.some((f) => f.path === 'src/a.js'), 'a real source is listed');
  assert.ok(!inventory.files.some((f) => f.path === 'CLAUDE.local.md'), 'the generated startup file is not a source');
});

// --- T56: one command table drives usage and dispatch ---

test('T56: every command is declared once, dispatches, and is listed in the generated usage', () => {
  const table = CLI_COMMANDS;
  assert.equal(new Set(table.map((c) => c.name)).size, table.length, 'names are unique');
  const source = readFileSync(script, 'utf8');
  assert.match(source, /cli-table\.mjs/, 'devocd.mjs reads the table');
  for (const c of table) {
    assert.ok(!source.includes(c.usage[0]), `usage text for ${c.name} is not declared again in devocd.mjs`);
  }
  for (const c of table) {
    assert.ok(c.usage[0].startsWith(`${c.name} `), `usage line for ${c.name}`);
    assert.equal(typeof c.readOnly, 'boolean', `readOnly for ${c.name}`);
    const run = spawnSync(process.execPath, [script, c.name], { encoding: 'utf8' });
    assert.doesNotMatch(run.stderr, /unknown command/, `${c.name} dispatches`);
    assert.equal(run.status, 2, `${c.name} rejects missing arguments with usage exit 2`);
  }
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' }).stderr.split('hint: ')[1];
  const listed = usage.split(/\r?\n/).slice(1)
    .filter((l) => /^ {2}\S/.test(l) && !/^ {10,}/.test(l))
    .map((l) => l.trim().split(' ')[0]);
  assert.deepEqual(listed, table.map((c) => c.name), 'usage lists the table in order');
});

test('T56: read-only skills grant only read-only commands, and every grant names a real command', () => {
  const table = new Map(CLI_COMMANDS.map((c) => [c.name, c]));
  const skillsDir = join(here, '..', '..', 'skills');
  for (const skill of ['check', 'pr-review', 'capture']) {
    const text = readFileSync(join(skillsDir, skill, 'SKILL.md'), 'utf8');
    const grants = [...text.matchAll(/Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/devocd\.mjs" (\S+) \*\)/g)].map((m) => m[1]);
    assert.ok(grants.length > 0, `${skill} grants a CLI command`);
    for (const g of grants) assert.equal(table.get(g)?.readOnly, true, `${skill} grants read-only ${g}`);
  }
  for (const dir of readdirSync(skillsDir)) {
    const text = readFileSync(join(skillsDir, dir, 'SKILL.md'), 'utf8');
    for (const m of text.matchAll(/Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/devocd\.mjs" ([^\s*]+)/g)) {
      assert.ok(table.has(m[1]), `${dir} grants known command ${m[1]}`);
    }
  }
});

test('T87: retired knowledge-scope is refused; route stays because skill references use it', () => {
  assert.ok(!CLI_COMMANDS.some((c) => c.name === 'knowledge-scope'), 'not in the command table');
  const gone = spawnSync(process.execPath, [script, 'knowledge-scope', '.', 'code'], { encoding: 'utf8' });
  assert.equal(gone.status, 2);
  assert.match(gone.stderr, /unknown command 'knowledge-scope'/);
  assert.ok(CLI_COMMANDS.some((c) => c.name === 'knowledge-route'), 'knowledge-route stays');
  const route = spawnSync(process.execPath, [script, 'knowledge-route'], { encoding: 'utf8' });
  assert.equal(route.status, 2);
  assert.doesNotMatch(route.stderr, /unknown command/);
});

// --- T89: one argument-parsing table for every CLI command; behaviour lives in library tests ---

/** One row per command in cli-table.mjs: argument shapes that must be rejected as usage (exit 2)
 * before any file is touched. Behaviour is covered by the library tests named in each test. */
const ARG_CASES = {
  'claims-check': [[], ['a', 'b']],
  'context-publish': [[], ['a', 'b']],
  'context-resolve': [[], ['a', 'b', 'c', 'd']],
  'context-impact': [[], ['a', 'b']],
  'context-refresh': [[], ['a', 'b', 'c']],
  'context-agent': [[], ['a', 'b']],
  integrate: [[], ['a'], ['a', 'b', 'c', 'd']],
  'knowledge-route': [[], ['a'], ['a', 'q', 'x']],
  'refresh-status': [[], ['a', 'b']],
  'refresh-plan': [[], ['a', 'b']],
  'refresh-complete': [[], ['a', 'b']],
  'refresh-baseline': [[], ['a', 'bad-fingerprint']],
  'discover-projects': [[], ['a', 'b']],
  'clean-draft': [[], ['a', 'b']],
  'capture-check': [[], ['a']],
  'detect-commands': [[], ['a', 'b']],
  'detect-dependencies': [[], ['a', 'b']],
  'link-projects': [[], ['a', 'b']],
  trace: [[], ['a'], ['a', ' ']],
  'hook-stats': [[], ['a', 'b']],
  'review-context': [[], ['a'], ['a', ' ']],
  'knowledge-inventory': [[], ['a', 'b']],
  knowledge: [[], ['a', 'b']],
  'knowledge-search': [[], ['a'], ['a', ' ']],
  check: [[], ['a', 'b']],
  'write-block': [[], ['a']],
  protect: [[], ['a', 'b']],
  backup: [[], ['a', 'b']],
  restore: [[], ['a', 'b', 'c', 'd']],
  settings: [[], ['a', 'op', 'v', 'x']],
  'render-parent': [[], ['a', 'b', 'c']],
  register: [[], ['a', 'b']],
  'split-team': [[], ['a', 'b', 'c']],
  'review-diff': [[]],
  preflight: [[], ['a'], ['a', '--nope']],
};

test('T89: one argument-parsing row per CLI command exits 2 before touching files', t => {
  assert.deepEqual(Object.keys(ARG_CASES).sort(), CLI_COMMANDS.map((c) => c.name).sort(), 'one row per command in cli-table.mjs');
  let stderr = '';
  t.mock.method(console, 'error', (/** @type {string} */ line) => { stderr += `${line}\n`; });
  for (const [cmd, rows] of Object.entries(ARG_CASES)) {
    for (const args of rows) {
      stderr = '';
      assert.equal(main([cmd, ...args]), 2, `${cmd} ${args.join(' ')}: ${stderr}`);
      assert.match(stderr, /^error: /m, `${cmd} ${args.join(' ')}`);
      assert.doesNotMatch(stderr, /unknown command/, `${cmd} is a real command`);
    }
  }
});

test('T89: CLI exit codes are one table: usage 2, refusal 1, environment 3', t => {
  const root = tmp(t);
  const rows = [
    { label: 'unknown command', args: ['no-such-command'], status: 2 },
    { label: 'usage', args: ['check'], status: 2 },
    { label: 'refusal', args: ['capture-check', root, 'D-9999'], status: 1 },
    { label: 'environment', args: ['check', join(root, 'missing')], status: 3 },
  ];
  for (const row of rows) {
    const r = run(script, row.args);
    assert.equal(r.status, row.status, row.label);
    assert.match(r.stderr, /^error: /m, row.label);
    assert.doesNotMatch(r.stderr, /\n\s+at .+:\d+:\d+/, `${row.label}: no stack trace`);
  }
});

