// T54: the shared text toolkit used by check, trace, redundancy, block, deps, parent, pagemeta
// and the CLI table: fence masking, leading frontmatter, cached glob to RegExp translation,
// real calendar dates, and the two sanitizers (shell-inert values; markdown-safe lines).

/** @type {Map<string, RegExp>} */
const GLOB_CACHE = new Map();
const MAX_GLOB_CACHE = 2000;

/**
 * One glob dialect for every caller: translate a small glob into an anchored RegExp.
 * Supports `*` (one folder), `?`, `**`, `**\/` (zero or more folders), a trailing `/**` that also
 * matches the folder itself, and `{a,b}`. Backslashes become `/`. Results are cached by glob and
 * case flag, because impact checks compile the same scopes many times.
 * @param {string} glob
 * @param {{ ignoreCase?: boolean }} [options]
 * @returns {RegExp}
 */
export function globToRegExp(glob, { ignoreCase = false } = {}) {
  const key = `${ignoreCase ? 'i' : 's'}\0${String(glob)}`;
  const cached = GLOB_CACHE.get(key);
  if (cached) return cached;
  const g = String(glob).replace(/\\/g, '/');
  let out = '';
  let depth = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; out += '(?:.*/)?'; }
        else if (i === g.length - 1 && out.endsWith('/')) out = `${out.slice(0, -1)}(?:/.*)?`;
        else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { depth++; out += '(?:'; }
    else if (c === '}' && depth > 0) { depth--; out += ')'; }
    else if (c === ',' && depth > 0) out += '|';
    else out += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  while (depth-- > 0) out += ')';
  const re = new RegExp(`^${out}$`, ignoreCase ? 'i' : '');
  if (GLOB_CACHE.size >= MAX_GLOB_CACHE) GLOB_CACHE.clear();
  GLOB_CACHE.set(key, re);
  return re;
}

/** @returns {boolean[]} per line: true when the line is part of a fenced code block (fence lines included) */
export function fencedLines(/** @type {string} */ text) {
  let fence = '';
  return text.split('\n').map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      // A closing fence is only the same character, at least as long, then whitespace.
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^[ \t\r]*$/.test(m[2])) fence = '';
      return true;
    }
    if (m) { fence = m[1]; return true; }
    return false;
  });
}

/** Blank out fenced code and inline code spans, keeping line count and length. */
export function maskCode(/** @type {string} */ text) {
  const fenced = fencedLines(text);
  return text.split('\n').map((line, i) => (fenced[i]
    ? line.replace(/[^\r]/g, ' ')
    : line.replace(/(`+)[^`]*?\1/g, (s) => s.replace(/[^\r]/g, ' ')))).join('\n');
}

/**
 * The leading YAML frontmatter block of `text`, with its full matched text and inner body, or
 * null when there is none (the opening line must be `---` at the start).
 * @param {string} text
 * @returns {{ raw: string, body: string } | null}
 */
export function frontmatter(/** @type {string} */ text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { raw: m[0], body: m[1] } : null;
}

/** @returns {boolean} true for a real calendar date written YYYY-MM-DD */
export function realDate(/** @type {string} */ d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, da));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === da;
}

/** Printable, shell-inert text: credentials, quotes, backticks and expansion characters are removed. */
export function sanitize(/** @type {unknown} */ value) {
  return String(value)
    .replace(/\/\/[^@/\s]+@/, '//')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/["'`$\\;|&<>(){}]/g, '')
    .trim().slice(0, 200);
}

/**
 * One safe line for a Markdown guidance file: no HTML comments, managed-block markers, links,
 * brackets, control characters or newlines. Capped at max characters with an ellipsis.
 * @param {unknown} input
 * @param {number} max
 * @param {boolean} [keepAt] keep an @ at the start of a token (used for paths); otherwise it is
 *   removed, so nothing can read as an @import
 */
export function sanitizeLine(input, max, keepAt = false) {
  let s = String(input ?? '');
  for (let prev = ''; prev !== s;) {
    prev = s;
    s = s
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<!--[\s\S]*$/, ' ')
      .replace(/devocd\s*:\s*(begin|end)/gi, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`<>]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[#>*+\-\s]+/, '');
    if (!keepAt) s = s.replace(/(^|\s)@+/g, '$1').replace(/^\s+/, '');
  }
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max - 1).join('').trimEnd() + '…' : s;
}
