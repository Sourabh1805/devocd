/**
 * One glob dialect for every caller: translate a small glob into an anchored RegExp.
 *
 * Supports `*` (within one folder), `?`, `**` (across folders), `**\/` (zero or more whole
 * folders), a trailing `/**` that also matches the folder itself, and `{a,b}` alternatives, the
 * dialect `trace` has always used. Input backslashes become `/` first, so one Windows pattern
 * means the same thing as its forward-slash spelling.
 *
 * The result is anchored and must match the whole path. Case-sensitive unless `ignoreCase`.
 * @param {string} glob
 * @param {{ ignoreCase?: boolean }} [options]
 * @returns {RegExp}
 */
export function globToRegExp(glob, { ignoreCase = false } = {}) {
  const g = String(glob).replace(/\\/g, '/');
  let out = '';
  let depth = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; out += '(?:.*/)?'; }
        // A trailing `/**` also matches the folder itself, so tracing `src/billing` finds `src/billing/**`.
        else if (i === g.length - 1 && out.endsWith('/')) out = `${out.slice(0, -1)}(?:/.*)?`;
        else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { depth++; out += '(?:'; }
    else if (c === '}' && depth > 0) { depth--; out += ')'; }
    else if (c === ',' && depth > 0) out += '|';
    else out += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  // An unclosed brace is closed at the end, keeping the dialect `trace` has always used.
  while (depth-- > 0) out += ')';
  return new RegExp(`^${out}$`, ignoreCase ? 'i' : '');
}
