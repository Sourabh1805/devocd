// T11b: read-only permission rules — one named rule per readOnly command for the current plugin
// path, previewed before writing, written only on an explicit apply, keeping other keys/rules,
// and replacing DevOCD rules from a previous plugin path without duplicating.
import { workspace } from '../helpers/workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, readOnlyGrants } from '../../scripts/lib/cli-table.mjs';
import { readOnlySettings } from '../../scripts/lib/settings.mjs';
import { main } from '../../scripts/devocd.mjs';

const file = (/** @type {string} */ dir) => join(dir, '.claude', 'settings.local.json');
const readJson = (/** @type {string} */ dir) => JSON.parse(readFileSync(file(dir), 'utf8'));
const expectedNames = COMMANDS.filter((c) => c.readOnly).map((c) => c.name);

test('readOnlyGrants: one named rule per read-only command, no wildcard command, current path', () => {
  const script = 'C:/plugins/devocd-1.2.3/scripts/devocd.mjs';
  const rules = readOnlyGrants(script);
  assert.equal(rules.length, expectedNames.length, 'one rule per readOnly command');
  for (const name of expectedNames) {
    assert.ok(rules.includes(`Bash(node "${script}" ${name} *)`), `${name} has its own rule`);
  }
  for (const rule of rules) {
    assert.match(rule, /^Bash\(node "[^"]*\/scripts\/devocd\.mjs" [a-z0-9-]+ \*\)$/, 'path + named command + argument shape');
    assert.doesNotMatch(rule, /devocd\.mjs" \*\)$/, 'never a wildcard over commands');
  }
  for (const command of COMMANDS.filter((c) => !c.readOnly).map((c) => c.name)) {
    assert.ok(!rules.some((r) => r.includes(` ${command} *)`)), `writer ${command} is not granted`);
  }
  assert.ok(rules.every((r) => r.includes('scripts/devocd.mjs')), 'rules name the current helper path');
  assert.equal(new Set(rules).size, rules.length, 'no duplicate rules');
});

test('preview returns the rules and writes nothing', t => {
  const dir = workspace(t).root;
  const preview = readOnlySettings(dir, 'preview');
  assert.equal(preview.mode, 'preview');
  assert.equal(preview.written, false);
  assert.deepEqual(preview.rules, readOnlyGrants());
  assert.ok(!existsSync(join(dir, '.claude')), 'no .claude folder was created');
});

test('apply keeps other keys and user rules, and applying twice does not duplicate', t => {
  const dir = workspace(t).root;
  mkdirSync(join(dir, '.claude'));
  writeFileSync(file(dir), JSON.stringify({
    model: 'x',
    claudeMdExcludes: ['team.md'],
    permissions: { allow: ['Read', 'Bash(npm test *)'], deny: ['WebFetch'] },
  }, null, 2) + '\n');
  const first = readOnlySettings(dir, 'apply');
  assert.equal(first.written, true);
  const saved = readJson(dir);
  assert.equal(saved.model, 'x');
  assert.deepEqual(saved.claudeMdExcludes, ['team.md']);
  assert.deepEqual(saved.permissions.deny, ['WebFetch']);
  assert.deepEqual(saved.permissions.allow, ['Read', 'Bash(npm test *)', ...readOnlyGrants()]);
  const afterFirst = readFileSync(file(dir), 'utf8');
  const second = readOnlySettings(dir, 'apply');
  assert.equal(second.written, false, 'a second apply is a no-op');
  assert.equal(readFileSync(file(dir), 'utf8'), afterFirst, 'bytes unchanged on repeat');
  assert.equal(readJson(dir).permissions.allow.length, 2 + readOnlyGrants().length);
});

test('apply replaces DevOCD rules from an older plugin path and stale commands, keeping user rules', t => {
  const dir = workspace(t).root;
  mkdirSync(join(dir, '.claude'));
  const old = [
    'Bash(node "C:/plugins/devocd-1.0.0/scripts/devocd.mjs" check *)',
    'Bash(node "C:\\old\\devocd-0.9\\scripts\\devocd.mjs" knowledge-search *)',
    'Bash(node "C:/plugins/devocd-1.0.0/scripts/devocd.mjs" knowledge-scope *)',
    'Bash(node "/opt/other/scripts/other.mjs" run *)',
  ];
  writeFileSync(file(dir), JSON.stringify({ permissions: { allow: old } }, null, 2) + '\n');
  const result = readOnlySettings(dir, 'apply');
  assert.equal(result.removed, 3);
  const allow = readJson(dir).permissions.allow;
  for (const gone of old.slice(0, 3)) assert.ok(!allow.includes(gone), `old rule removed: ${gone}`);
  assert.ok(allow.includes(old[3]), 'user rule kept');
  for (const grant of readOnlyGrants()) assert.ok(allow.includes(grant), 'current rule present');
  assert.equal(allow.length, 1 + readOnlyGrants().length);
  assert.ok(!allow.some((r) => r.includes('knowledge-scope')));
});

test('bad modes and malformed settings are refused with nothing written', t => {
  const dir = workspace(t).root;
  assert.throws(() => readOnlySettings(dir, 'auto'), (e) => /** @type {any} */ (e).code === 'USAGE');
  assert.ok(!existsSync(join(dir, '.claude')));
  mkdirSync(join(dir, '.claude'));
  writeFileSync(file(dir), '{ broken');
  assert.throws(() => readOnlySettings(dir, 'apply'), (e) => /** @type {any} */ (e).code === 'SETTINGS_MALFORMED');
  assert.equal(readFileSync(file(dir), 'utf8'), '{ broken');
  writeFileSync(file(dir), JSON.stringify({ permissions: { allow: 'not-a-list' } }));
  assert.throws(() => readOnlySettings(dir, 'apply'), (e) => /** @type {any} */ (e).code === 'SETTINGS_MALFORMED');
});

test('the settings op previews through the CLI and writes only on apply', t => {
  const dir = workspace(t).root;
  const log = console.log, error = console.error;
  let out = '', err = '';
  console.log = (line) => { out += `${String(line)}\n`; };
  console.error = (line) => { err += `${String(line)}\n`; };
  const run = (...args) => main(['settings', dir, ...args]);
  try {
    assert.equal(run('read-only-grants', 'preview'), 0);
    const preview = JSON.parse(out);
    assert.equal(preview.mode, 'preview');
    assert.deepEqual(preview.rules, readOnlyGrants());
    assert.ok(!existsSync(join(dir, '.claude')), 'preview writes nothing');
    out = '';
    assert.equal(run('read-only-grants', 'apply'), 0);
    assert.equal(JSON.parse(out).written, true);
    assert.equal(readJson(dir).permissions.allow.length, readOnlyGrants().length);
    assert.equal(run('read-only-grants', 'always'), 2);
    assert.match(err, /needs 'preview' or 'apply'/);
  } finally { console.log = log; console.error = error; }
});
