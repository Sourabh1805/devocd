// T20: a read-only check that a capture's history record exists before a README edit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workspace } from '../helpers/workspace.mjs';
import { captureCheck } from '../../scripts/lib/capture-check.mjs';

const cli = fileURLToPath(new URL('../../scripts/devocd.mjs', import.meta.url));

/** @param {import('node:test').TestContext} t */
function fixture(t) {
  const root = workspace(t).root;
  mkdirSync(join(root, '.devocd', 'decision-history'), { recursive: true });
  return root;
}

const record = (/** @type {string} */ root, /** @type {string} */ id, /** @type {string} */ text = '# D-0003 — Title\nDate: 2026-12-01\n') =>
  writeFileSync(join(root, '.devocd', 'decision-history', `${id}.md`), text);

test('capture-check accepts a regular, non-empty history record', t => {
  const root = fixture(t);
  record(root, 'D-0003');
  const r = captureCheck(root, 'D-0003');
  assert.equal(r.id, 'D-0003');
  assert.match(r.path, /\.devocd\/decision-history\/D-0003\.md$/);
  assert.ok(r.bytes > 0);
});

test('capture-check refuses unsafe ids and missing or malformed records', t => {
  const root = fixture(t);
  for (const id of ['', '../x', 'a/b', 'a\\b', '.hidden', '-dash', 'x'.repeat(65)]) {
    assert.throws(() => captureCheck(root, id), { code: 'CAPTURE_ID' }, JSON.stringify(id));
  }
  assert.throws(() => captureCheck(root, 'D-0001'), { code: 'CAPTURE_MISSING' });
  record(root, 'empty', '');
  assert.throws(() => captureCheck(root, 'empty'), { code: 'CAPTURE_SIZE' });
  record(root, 'big', 'x'.repeat(256 * 1024 + 1));
  assert.throws(() => captureCheck(root, 'big'), { code: 'CAPTURE_SIZE' });
  writeFileSync(join(root, '.devocd', 'decision-history', 'binary.md'), Buffer.from([0xff, 0xfe, 0x00]));
  assert.throws(() => captureCheck(root, 'binary'), { code: 'CAPTURE_UNREADABLE' });
});

test('capture-check refuses a linked record', t => {
  const root = fixture(t);
  record(root, 'real');
  try { symlinkSync(join(root, '.devocd', 'decision-history', 'real.md'), join(root, '.devocd', 'decision-history', 'alias.md'), 'file'); }
  catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') return t.skip('symlink permission unavailable'); throw e; }
  assert.throws(() => captureCheck(root, 'alias'), { code: 'CAPTURE_NOT_REGULAR' });
});

test('the command prints the record and exits 1 without a stack when it is missing', t => {
  const root = fixture(t);
  record(root, 'D-0004');
  const ok = spawnSync(process.execPath, [cli, 'capture-check', root, 'D-0004'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).id, 'D-0004');

  const missing = spawnSync(process.execPath, [cli, 'capture-check', root, 'D-9999'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^error: no history record at \.devocd\/decision-history\/D-9999\.md$/m);
  assert.ok(!/\n\s+at .+:\d+:\d+/.test(missing.stderr), 'no stack trace');

  const usage = spawnSync(process.execPath, [cli, 'capture-check', root], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
});
