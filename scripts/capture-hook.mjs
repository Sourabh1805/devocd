// Optional end-of-response reminder only: no transcript access, shell or model calls. The only
// write is a last-reminder timestamp in the scope's own .devocd/journal, so a scope with no edits
// since the previous reminder stays quiet.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findScope, preference } from './lib/scope.mjs';
import { lstatOrNull, readTextOrNull } from './lib/fsutil.mjs';

const MAX_JOURNAL = 256 * 1024;

/** The scope's existing `.devocd/journal` folder, or null when it is missing or not a real folder. */
function journalDir(/** @type {any} */ scope) {
  try {
    const devocd = join(scope.root, '.devocd');
    const dirStat = lstatOrNull(devocd);
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) return null;
    const dir = join(devocd, 'journal');
    const stat = lstatOrNull(dir);
    if (!stat) return { dir, create: true };
    return stat.isDirectory() && !stat.isSymbolicLink() ? { dir, create: false } : null;
  } catch { return null; }
}

/** The newest edit time in this scope's journal, or null when there are none. */
function newestEdit(/** @type {string} */ dir) {
  const text = readTextOrNull(join(dir, 'edits.jsonl'));
  if (text === null || text.length > MAX_JOURNAL) return null;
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
  const text = readTextOrNull(join(dir, 'capture-reminder.json'));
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
  const journal = journalDir(scope);
  if (!journal) return null;
  const newest = journal.create ? null : newestEdit(journal.dir);
  if (newest === null) return null;
  // Only remind when this scope was edited after the previous reminder.
  const last = journal.create ? null : lastReminder(journal.dir);
  if (last !== null && newest <= last) return null;
  try {
    if (journal.create) mkdirSync(journal.dir, { recursive: true });
    writeFileSync(join(journal.dir, 'capture-reminder.json'), `${JSON.stringify({ last: new Date().toISOString() })}\n`);
  } catch { return null; }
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
