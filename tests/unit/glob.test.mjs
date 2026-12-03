// T29: one glob dialect for trace (case-sensitive) and check (case-insensitive on Windows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globToRegExp } from '../../scripts/lib/glob.mjs';

const CASES = [
  // `*` stays in one folder.
  { glob: 'src/*.js', path: 'src/a.js', match: true },
  { glob: 'src/*.js', path: 'src/a/b.js', match: false },
  // `**/` is zero or more whole folders, never part of a folder name.
  { glob: '**/api/x', path: 'api/x', match: true },
  { glob: '**/api/x', path: 'a/b/api/x', match: true },
  { glob: '**/api/x', path: 'legacy-api/x', match: false },
  // A trailing `/**` also matches the folder itself.
  { glob: 'a/**', path: 'a', match: true },
  { glob: 'a/**', path: 'a/b/c', match: true },
  // Braces, `?`, an unclosed brace and literal regex characters.
  { glob: '{a,b}/x', path: 'b/x', match: true },
  { glob: '{a,b}/x', path: 'c/x', match: false },
  { glob: '{a/x', path: 'a/x', match: true },
  { glob: 'src/?.js', path: 'src/a.js', match: true },
  { glob: 'src/?.js', path: 'src/ab.js', match: false },
  { glob: 'a.b+c.md', path: 'a.b+c.md', match: true },
  // Backslashes become forward slashes first.
  { glob: 'src\\**', path: 'src/a/b', match: true },
  // Case only when asked.
  { glob: 'API/x', path: 'api/x', match: false },
  { glob: 'API/x', path: 'api/x', match: true, ignoreCase: true },
];

for (const c of CASES) {
  test(`glob: ${JSON.stringify(c.glob)} against ${JSON.stringify(c.path)}${c.ignoreCase ? ' (ignoreCase)' : ''}`, () => {
    assert.equal(globToRegExp(c.glob, { ignoreCase: c.ignoreCase ?? false }).test(c.path), c.match);
  });
}
