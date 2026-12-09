// Read-only proof that a capture's history record exists before the approved README hunks are
// applied. Auto mode can show no permission prompt, so the capture step calls this instead of
// trusting that the record was written. Nothing here writes or follows a link.
import { join, resolve } from 'node:path';
import { codedError, lstatOrNull, readTextOrNull, toPosix } from './fsutil.mjs';

/** One safe file identifier: no separators, no leading dot/dash, bounded length. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_RECORD = 256 * 1024;

/**
 * Confirm `.devocd/decision-history/<id>.md` is a regular, non-linked, non-empty UTF-8 file.
 * Read-only: returns `{ id, path, bytes }` or throws a refusal with a code.
 * @param {string} dir owning company or project folder
 * @param {string} id the record id shown in the approved preview
 * @returns {{ id: string, path: string, bytes: number }}
 */
export function captureCheck(dir, id) {
  if (typeof id !== 'string' || !ID.test(id)) {
    throw codedError('CAPTURE_ID', 'the history record id must be 1-64 letters, digits, dots, underscores or dashes',
      'Use the id shown in the previewed record.');
  }
  const path = join(resolve(dir), '.devocd', 'decision-history', `${id}.md`);
  const shown = `.devocd/decision-history/${id}.md`;
  const stat = lstatOrNull(path);
  if (!stat) {
    throw codedError('CAPTURE_MISSING', `no history record at ${shown}`,
      'Write the approved history record first, then apply the README hunks.');
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw codedError('CAPTURE_NOT_REGULAR', `the history record ${shown} is not a regular file`,
      'Replace it with a real Markdown file; decision history is never a link.');
  }
  if (stat.size === 0 || stat.size > MAX_RECORD) {
    throw codedError('CAPTURE_SIZE', stat.size === 0 ? `the history record ${shown} is empty` : `the history record ${shown} is over 256 KiB`,
      'Write the approved record as one regular Markdown file; split large records into linked parts.');
  }
  if (readTextOrNull(path) === null) {
    throw codedError('CAPTURE_UNREADABLE', `the history record ${shown} is not UTF-8 text`,
      'Rewrite the record as UTF-8.');
  }
  return { id, path: toPosix(path), bytes: stat.size };
}
