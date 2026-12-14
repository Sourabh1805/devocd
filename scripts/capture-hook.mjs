// Optional end-of-response reminder only: no transcript access, shell or model calls. The only
// write is a last-reminder timestamp in the scope's own .devocd/journal, so a scope with no edits
// since the previous reminder stays quiet.
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findScope, preference } from './lib/scope.mjs';
import { lstatOrNull, readTextOrNull } from './lib/fsutil.mjs';

// The edit hook keeps up to 1000 lines; with long paths that passes 256 KiB, so read up to 1 MiB.
const MAX_JOURNAL = 1024 * 1024;
const MAX_MARKER = 64 * 1024;

/** Regular, non-linked file read of at most `max` bytes; null on anything else (bounded before read). */
function readSmall(/** @type {string} */ path, /** @type {number} */ max) {
  const stat = lstatOrNull(path);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > max) return null;
  return readTextOrNull(path);
}

/** The scope's existing `.devocd/journal` folder, or null when it is missing or not a real folder. */
function journalDir(/** @type {any} */ scope) {
  try {
    const devocd = join(scope.root, '.devocd');
    const dirStat = lstatOrNull(devocd);
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) return null;
    const dir = join(devocd, 'journal');
    const stat = lstatOrNull(dir);
    return stat?.isDirectory() && !stat.isSymbolicLink() ? dir : null;
  } catch { return null; }
}

/** The newest edit time in this scope's journal, or null when there are none. */
function newestEdit(/** @type {string} */ dir) {
  const text = readSmall(join(dir, 'edits.jsonl'), MAX_JOURNAL);
  if (text === null) return null;
  let newest = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const t = Date.parse(JSON.parse(line).t);
      if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
    } catch { /* a damaged line never blocks the rest */ }
  }
  return newest;
}

/** When this scope was last reminded, in epoch ms, or null. */
function lastReminder(/** @type {string} */ dir) {
  const text = readSmall(join(dir, 'capture-reminder.json'), MAX_MARKER);
  if (text === null) return null;
  try {
    const t = Date.parse(JSON.parse(text).last);
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
}

export function captureCheckpoint(input) {
  if (input?.hook_event_name !== 'Stop' || input.stop_hook_active !== false) return null;
  const scope = findScope(input.cwd);
  if (!scope || preference(scope, 'decisionCapture', false) !== true) return null;
  // No journal folder means no edits yet, so nothing to remind about.
  const dir = journalDir(scope);
  if (!dir) return null;
  const newest = newestEdit(dir);
  if (newest === null) return null;
  // Only remind when this scope was edited after the previous reminder.
  const last = lastReminder(dir);
  if (last !== null && newest <= last) return null;
  const marker = join(dir, 'capture-reminder.json');
  const markerStat = lstatOrNull(marker);
  if (markerStat && (!markerStat.isFile() || markerStat.isSymbolicLink())) return null;
  try { writeFileSync(marker, `${JSON.stringify({ last: new Date().toISOString() })}\n`); } catch { return null; }
  return { hookSpecificOutput: { hookEventName: 'Stop', additionalContext:
    'DevOCD end-of-response reminder (not proof of task completion): if this task established an approved architectural decision or verified missing/stale README information, invoke devocd:capture for the owning scope. Supply only relevant task context and evidence to its read-only decision-keeper. Skip if already handled, declined, awaiting approval, or nothing durable changed. Do not rescan projects. Documentation writes require explicit approval of the exact patch; preserve history. Never infer approval from this reminder.' } };
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.stdin.setEncoding('utf8');
    let data = '';
    for await (const chunk of process.stdin) {
      data += chunk;
      if (Buffer.byteLength(data) > 256 * 1024) process.exit(0);
    }
    const result = captureCheckpoint(JSON.parse(data));
    if (result) process.stdout.write(JSON.stringify(result));
  } catch { /* Optional reminder: malformed input must not interrupt work. */ }
}
