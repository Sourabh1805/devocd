// T54: one table test per helper in the shared text toolkit; behaviour must match the copies
// it replaced (in check, trace, redundancy, block, deps, parent and pagemeta).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fencedLines, maskCode, frontmatter, globToRegExp, realDate, sanitize, sanitizeLine } from '../../scripts/lib/text.mjs';

test('fencedLines: fence lines and their content are marked; other lines are not', () => {
  const CASES = [
    { name: 'no fence', text: 'a\nb\n', want: [false, false, false] },
    { name: 'backtick fence', text: 'a\n```js\ncode\n```\nb', want: [false, true, true, true, false] },
    { name: 'tilde fence', text: '~~~\nx\n~~~', want: [true, true, true] },
    { name: 'info string does not close', text: '```\n```js\nx\n```', want: [true, true, true, true] },
    { name: 'shorter fence does not close', text: '~~~~\n~~~\n~~~~', want: [true, true, true] },
    { name: 'indented three spaces still opens', text: '   ```\nx\n   ```', want: [true, true, true] },
    { name: 'unclosed fence runs to the end', text: 'a\n```\nb\nc', want: [false, true, true, true] },
  ];
  for (const c of CASES) assert.deepEqual(fencedLines(c.text), c.want, c.name);
});

test('maskCode: fenced lines and inline code are blanked, length and newlines kept', () => {
  const CASES = [
    { name: 'inline span', text: 'see `code` here', want: 'see        here' },
    { name: 'fenced block', text: 'a\n```\n[x](y)\n```\nb', want: 'a\n   \n      \n   \nb' },
    { name: 'crlf kept', text: 'a\r\n`x`\r\nb', want: 'a\r\n   \r\nb' },
    { name: 'unclosed inline backtick stays', text: 'a ` b', want: 'a ` b' },
  ];
  for (const c of CASES) assert.equal(maskCode(c.text), c.want, c.name);
});

test('frontmatter: leading block only, raw and body, none otherwise', () => {
  const CASES = [
    { name: 'none', text: '# Title\n', want: null },
    { name: 'simple', text: '---\npaths: a\n---\nbody', raw: '---\npaths: a\n---\n', body: 'paths: a' },
    { name: 'crlf', text: '---\r\npaths: a\r\n---\r\nbody', raw: '---\r\npaths: a\r\n---\r\n', body: 'paths: a' },
    { name: 'trailing spaces on markers', text: '---  \npaths: a\n--- \nbody', raw: '---  \npaths: a\n--- \n', body: 'paths: a' },
    { name: 'no trailing newline', text: '---\nx: 1\n---', raw: '---\nx: 1\n---', body: 'x: 1' },
    { name: 'unclosed is not frontmatter', text: '---\nx: 1\n', want: null },
    { name: 'not at start', text: 'x\n---\nx: 1\n---\n', want: null },
  ];
  for (const c of CASES) {
    const got = frontmatter(c.text);
    if (c.want === null) assert.equal(got, null, c.name);
    else assert.deepEqual(got, { raw: c.raw, body: c.body }, c.name);
  }
});

test('globToRegExp: table of dialect cases and cached identity', () => {
  const CASES = [
    { glob: 'src/*.js', path: 'src/a.js', match: true },
    { glob: 'src/*.js', path: 'src/a/b.js', match: false },
    { glob: '**/*.js', path: 'a/b/c.js', match: true },
    { glob: 'src/**', path: 'src', match: true },
    { glob: 'src/**', path: 'src/a/b', match: true },
    { glob: 'a/{b,c}.md', path: 'a/c.md', match: true },
    { glob: 'File.MD', path: 'file.md', match: false },
    { glob: 'File.MD', path: 'file.md', match: true, ignoreCase: true },
    { glob: 'a\\b\\c', path: 'a/b/c', match: true },
  ];
  for (const c of CASES) assert.equal(globToRegExp(c.glob, { ignoreCase: c.ignoreCase }).test(c.path), c.match, `${c.glob} vs ${c.path}`);
  assert.equal(globToRegExp('src/*.js'), globToRegExp('src/*.js'), 'same glob returns the cached RegExp');
  assert.notEqual(globToRegExp('src/*.js'), globToRegExp('src/*.js', { ignoreCase: true }), 'case flag is part of the cache key');
});

test('realDate: real calendar dates only', () => {
  const CASES = [
    { d: '2026-02-28', ok: true },
    { d: '2024-02-29', ok: true },
    { d: '2026-02-29', ok: false },
    { d: '2026-13-01', ok: false },
    { d: '2026-00-10', ok: false },
    { d: '2026-4-01', ok: false },
    { d: 'today', ok: false },
  ];
  for (const c of CASES) assert.equal(realDate(c.d), c.ok, c.d);
});

test('sanitize: shell-inert values with credentials stripped and 200-char cap', () => {
  const CASES = [
    { in: 'redis:7', out: 'redis:7' },
    { in: 'git+https://user:pass@x.example/a.git', out: 'git+https://x.example/a.git' },
    { in: 'x;$(rm -rf /)`whoami`', out: 'xrm -rf /whoami' },
    { in: 'a"b\'c\\d|e&f<g>h(i)j{k}l', out: 'abcdefghijkl' },
    { in: '  a\tb\nc  ', out: 'abc' },
    { in: 'x'.repeat(300), out: 'x'.repeat(200) },
  ];
  for (const c of CASES) assert.equal(sanitize(c.in), c.out, JSON.stringify(c.in));
});

test('sanitizeLine: markdown-safe single line, optional @ and max cap', () => {
  const CASES = [
    { in: 'see [docs](https://x) now', max: 80, out: 'see docs now' },
    { in: 'a <!-- x --> b', max: 80, out: 'a b' },
    { in: 'devocd:end marker', max: 80, out: 'marker' },
    { in: '@~/.ssh/config', max: 80, out: '~/.ssh/config' },
    { in: 'see @@/etc and a@b.com', max: 80, out: 'see /etc and a@b.com' },
    { in: 'x\n@file', max: 80, out: 'x file' },
    { in: '@cmd', max: 80, keepAt: true, out: '@cmd' },
    { in: '# heading `x` <y>', max: 80, out: 'heading x y' },
    { in: 'y'.repeat(200), max: 80, out: 'y'.repeat(79) + '…' },
  ];
  for (const c of CASES) assert.equal(sanitizeLine(c.in, c.max, c.keepAt), c.out, JSON.stringify(c.in));
});
