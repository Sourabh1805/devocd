import { workspace, companyState, projectState } from '../helpers/workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { applyDraft } from '../../scripts/lib/parent.mjs';
import { stateProblem } from '../../scripts/lib/check.mjs';
import { captureCheckpoint } from '../../scripts/capture-hook.mjs';

const plugin = fileURLToPath(new URL('../../', import.meta.url));
const read = p => readFileSync(join(plugin, p), 'utf8');
function bare(t, state = companyState({ decisionCapture: true })) {
  return workspace(t, { files: { '.devocd/state.json': JSON.stringify(state) } }).root;
}
/** An installed scope with one prior edit, so the journal-gated reminder can fire. */
function fixture(t, state = companyState({ decisionCapture: true })) {
  const root = bare(t, state);
  editsAt(root, [new Date(Date.now() - 60_000).toISOString()]);
  return root;
}
const event = cwd => ({ cwd, hook_event_name: 'Stop', stop_hook_active: false });
const journalDir = root => join(root, '.devocd', 'journal');
const now = (offset = 0) => new Date(Date.now() + offset).toISOString();
/** A scope's edit log, newest last, so the reminder gate has something to see. */
function editsAt(root, times) {
  mkdirSync(journalDir(root), { recursive: true });
  writeFileSync(join(journalDir(root), 'edits.jsonl'), times.map(t => JSON.stringify({ t, path: 'src/a.js' })).join('\n') + '\n');
}

test('host cwd aliases resolve without weakening knowledge link checks', t => {
  const root = fixture(t);
  const container = fixture(t);
  const alias = join(container, 'scope-alias');
  try { symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('symlink permission unavailable'); throw error; }
  const first = captureCheckpoint(event(alias));
  assert.ok(first);
  rmSync(join(journalDir(root), 'capture-reminder.json'));
  assert.deepEqual(captureCheckpoint(event(root)), first, 'the alias and the real folder are the same scope');
  assert.equal(captureCheckpoint(event(join(root, '.devocd/state.json'))), null);
});

test('checkpoint finds the nearest company from a nested cwd and records the reminder', t => {
  const root = fixture(t);
  mkdirSync(join(root, 'src'));
  editsAt(root, [now(-60_000)]);
  const result = captureCheckpoint(event(join(root, 'src')));
  assert.equal(result.hookSpecificOutput.hookEventName, 'Stop');
  assert.match(result.hookSpecificOutput.additionalContext, /devocd:capture/);
  assert.ok(existsSync(join(journalDir(root), 'capture-reminder.json')), 'the reminder is recorded');
});

test('the reminder needs an edit in scope since the last reminder', t => {
  const root = bare(t);
  assert.equal(captureCheckpoint(event(root)), null, 'no edit log, no reminder');
  editsAt(root, [now(-60_000)]);
  assert.ok(captureCheckpoint(event(root)), 'an edit in scope reminds');
  assert.equal(captureCheckpoint(event(root)), null, 'the same edits do not remind twice');
  editsAt(root, [now(-60_000), now(1000)]);
  assert.ok(captureCheckpoint(event(root)), 'a newer edit reminds again');
});

test('a full-size edit log still reminds', t => {
  const root = bare(t);
  const long = `src/${'deep/'.repeat(50)}file.js`;
  const lines = Array.from({ length: 1000 }, (_, i) => JSON.stringify({ t: now(i - 2000), path: long }));
  mkdirSync(journalDir(root), { recursive: true });
  writeFileSync(join(journalDir(root), 'edits.jsonl'), `${lines.join('\n')}\n`);
  assert.ok(lines.join('\n').length > 256 * 1024, 'the log is past the old read cap');
  assert.ok(captureCheckpoint(event(root)));
});

test('a linked reminder marker is never written through', t => {
  const root = fixture(t);
  const outside = join(root, 'outside.json');
  writeFileSync(outside, 'keep');
  try { symlinkSync(outside, join(journalDir(root), 'capture-reminder.json'), 'file'); }
  catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') return t.skip('symlink permission unavailable'); throw e; }
  assert.equal(captureCheckpoint(event(root)), null);
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
});

test('a damaged edit log and an opt-out stay quiet', t => {
  const root = fixture(t);
  mkdirSync(journalDir(root), { recursive: true });
  writeFileSync(join(journalDir(root), 'edits.jsonl'), '{ nope\n{"t":"not a date"}\n');
  assert.equal(captureCheckpoint(event(root)), null, 'no valid edit');
  editsAt(root, [now(-60_000)]);
  writeFileSync(join(root, '.devocd/state.json'), JSON.stringify({ kind: 'project', decisionCapture: false }));
  assert.equal(captureCheckpoint(event(root)), null, 'opted out');
});

test('T73: an oversized reminder marker is not trusted, so the edit still reminds', t => {
  const root = fixture(t);
  const marker = join(journalDir(root), 'capture-reminder.json');
  writeFileSync(marker, ' '.repeat(200 * 1024) + JSON.stringify({ last: now(1000) }));
  assert.ok(captureCheckpoint(event(root)), 'the oversized marker is ignored');
  assert.ok(readFileSync(marker, 'utf8').length < 200, 'the marker is rewritten small');
});

test('checkpoint is quiet for reentry, malformed input, non-Stop events and opt out', t => {
  const root = fixture(t);
  for (const input of [null, {}, event('.'), { ...event(root), stop_hook_active: true },
    { ...event(root), hook_event_name: 'SubagentStop' }, { ...event(root), stop_hook_active: undefined }]) {
    assert.equal(captureCheckpoint(input), null);
  }
  writeFileSync(join(root, '.devocd/state.json'), '{');
  assert.equal(captureCheckpoint(event(root)), null);
  writeFileSync(join(root, '.devocd/state.json'), JSON.stringify({ kind: 'project', decisionCapture: false }));
  assert.equal(captureCheckpoint(event(root)), null);
});

test('uninstalled scopes and oversized state are quiet', t => {
  const root = fixture(t);
  writeFileSync(join(root, '.devocd/state.json'), ' '.repeat(65537));
  assert.equal(captureCheckpoint(event(root)), null);
  rmSync(join(root, '.devocd'), { recursive: true });
  assert.equal(captureCheckpoint(event(root)), null);
});

test('linked knowledge directories are not read', t => {
  const root = fixture(t);
  const outside = fixture(t);
  rmSync(join(root, '.devocd'), { recursive: true });
  try { symlinkSync(join(outside, '.devocd'), join(root, '.devocd'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('symlink permission unavailable'); throw error; }
  assert.equal(captureCheckpoint(event(root)), null);
});

test('installed hook executes stdin protocol and never echoes input content', t => {
  const root = fixture(t);
  editsAt(root, [now(-60_000)]);
  const config = JSON.parse(read('hooks/hooks.json'));
  assert.deepEqual(Object.keys(config.hooks), ['Stop', 'UserPromptSubmit', 'PostToolUse', 'SessionStart']);
  assert.equal(config.hooks.Stop[0].hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-hook.mjs"');
  for (const input of ['{', 'x'.repeat(300000), JSON.stringify({ ...event(root), last_assistant_message: 'PRIVATE_SENTINEL' })]) {
    const run = spawnSync(process.execPath, [join(plugin, 'scripts/capture-hook.mjs')], { input, encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.equal(run.stderr, '');
    assert.doesNotMatch(run.stdout, /PRIVATE_SENTINEL/);
    if (input.startsWith('{"')) assert.equal(JSON.parse(run.stdout).hookSpecificOutput.hookEventName, 'Stop');
    else assert.equal(run.stdout, '');
  }
});

test('capture contracts constrain delegation, approval, durable history and refresh', () => {
  const agent = read('agents/decision-keeper.md');
  assert.match(agent, /tools: Read, Glob, Grep/);
  assert.match(agent, /20 relevant files/);
  const skill = read('skills/capture/SKILL.md');
  assert.doesNotMatch(skill, /^  - (Write|Edit)\b/m);
  const bashGrants = [...skill.matchAll(/^  - Bash\((.*)\)$/gm)].map((m) => m[1]);
  assert.deepEqual(bashGrants, ['node "${CLAUDE_PLUGIN_ROOT}/scripts/devocd.mjs" capture-check *'], 'only the read-only history check');
  const workflow = read('skills/capture/references/workflow.md');
  assert.match(workflow, /capture-check <owner> <id>/, 'the step runs the history check');
  for (const contract of [/Silence, rejection/, /Concurrent changes require/, /history record\n   first/,
    /including removed text/, /Old entries remain intact/, /Never mark a refresh baseline current/,
    /refuse symlinks/, /Never\n   overwrite an existing history record/]) assert.match(workflow, contract);
  assert.match(read('skills/refresh/SKILL.md'), /Preserve decisions.md and decision-history\/ unchanged/);
  assert.match(read('skills/add-project/references/knowledge-contract.md'), /Never replace or delete/);
  assert.match(read('scripts/lib/integrations.mjs'), /## Decision capture/);
  assert.doesNotMatch(read('scripts/lib/parent.mjs'), /devocd:capture/, 'T15: capture is routed by the project pointer and hooks, not the parent');
  assert.match(read('skills/add-project/references/project-template.md'), /devocd:capture/);
});

/**
 * A company folder with a registered project, written straight to state: the Stop hook reads
 * these two files and nothing else, so building the parent and re-rendering it would only add
 * work to every row of the matrix.
 */
function installed(t, companyPreference, projectPreference) {
  const state = companyState({ projects: [{ id: 'api', path: 'api', description: '' }] });
  if (companyPreference !== undefined) state.decisionCapture = companyPreference;
  const root = fixture(t, state);
  const project = join(root, 'api');
  mkdirSync(join(project, '.devocd'), { recursive: true });
  const ps = projectState();
  if (projectPreference !== undefined) ps.decisionCapture = projectPreference;
  writeFileSync(join(project, '.devocd/state.json'), JSON.stringify(ps));
  mkdirSync(journalDir(project), { recursive: true });
  writeFileSync(join(journalDir(project), 'edits.jsonl'), `${JSON.stringify({ t: new Date(Date.now() - 60_000).toISOString(), path: 'src/a.js' })}\n`);
  return { root, project };
}
function runHook(cwd, overrides = {}) {
  return captureCheckpoint({ ...event(cwd), ...overrides });
}
/** The real child process, kept only where the installed wiring itself is under test. */
function runHookProcess(cwd, script = join(plugin, 'scripts/capture-hook.mjs'), overrides = {}) {
  const run = spawnSync(process.execPath, [script], { input: JSON.stringify({ ...event(cwd), ...overrides }), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  return run.stdout;
}
test('installed default workspace: ten ordinary Stop events produce zero continuation output', t => {
  const { project } = installed(t);
  for (let i = 0; i < 10; i++) assert.equal(runHook(project), null);
});
test('registered scope tri-state matrix', t => {
  for (const company of [undefined, false, true]) {
    for (const projectPref of [undefined, false, true]) {
      const { project } = installed(t, company, projectPref);
      assert.equal(Boolean(runHook(project)), (projectPref ?? company ?? false));
      assert.equal(runHook(project, { stop_hook_active: true }), null);
    }
  }
});
test('invalid state and broken registration cannot enable or fall through', t => {
  for (const patch of [{ decisionCapture: 'true' }, { decisionCapture: null }, { companyRel: '../missing' }, { companyRel: '.' }, { id: 'unknown' }, { version: 2 }]) {
    const { project } = installed(t, true);
    writeFileSync(join(project, '.devocd/state.json'), JSON.stringify(projectState(patch)));
    assert.equal(runHook(project), null);
  }
  const { root, project } = installed(t, true);
  rmSync(join(project, '.devocd/state.json'));
  assert.equal(runHook(project), null);
  rmSync(join(project, '.devocd'), { recursive: true });
  mkdirSync(join(project, '.git'));
  assert.equal(runHook(project), null);
  writeFileSync(join(root, '.devocd/state.json'), '{');
  assert.equal(runHook(root), null);
  assert.equal(stateProblem(companyState({ decisionCapture: 1 })), null);
});
test('company install reruns preserve explicit true and false', t => {
  for (const preference of [true, false]) {
    const { root } = installed(t, preference);
    const draft = join(root, 'rerun.draft.json');
    writeFileSync(draft, JSON.stringify(companyState()));
    applyDraft(root, draft);
    assert.equal(JSON.parse(readFileSync(join(root, '.devocd/state.json'))).decisionCapture, preference);
  }
});
test('symlinked plugin invocation runs, while linked knowledge stays quiet through CLI', t => {
  const root = fixture(t);
  const alias = join(root, 'plugin-alias');
  try { symlinkSync(plugin, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('symlink permission unavailable'); throw error; }
  const script = join(alias, 'scripts/capture-hook.mjs');
  assert.ok(runHookProcess(root, script));
  const outside = fixture(t);
  rmSync(join(root, '.devocd'), { recursive: true });
  symlinkSync(join(outside, '.devocd'), join(root, '.devocd'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(runHookProcess(root, script), '');
});

test('nested project cwd inherits and malformed or linked company state fails closed', t => {
  const { root, project } = installed(t, true);
  const nested = join(project, 'src');
  mkdirSync(nested);
  assert.ok(runHook(nested));
  writeFileSync(join(root, '.devocd/state.json'), JSON.stringify(companyState({ decisionCapture: 'true' })));
  assert.equal(runHook(nested), null);
  rmSync(join(root, '.devocd'), { recursive: true });
  const outside = fixture(t, companyState({ decisionCapture: true, projects: [{ id: 'api', path: 'api', description: '' }] }));
  symlinkSync(join(outside, '.devocd'), join(root, '.devocd'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(runHook(nested), null);
});

test('explicit project preferences do not depend on company configuration', t => {
  for (const decisionCapture of [true, false]) {
    for (const companyRel of [undefined, null, '../missing', '.']) {
      const root = fixture(t, projectState({ decisionCapture, companyRel }));
      mkdirSync(join(root, 'src'));
      assert.equal(Boolean(runHook(join(root, 'src'))), decisionCapture);
    }
    const { root, project } = installed(t, !decisionCapture, decisionCapture);
    writeFileSync(join(root, '.devocd/state.json'), '{');
    assert.equal(Boolean(runHook(project)), decisionCapture);
  }
});
test('explicit capture is a discoverable skill with its workflow and agent regardless of hook preference', () => {
  const skill = read('skills/capture/SKILL.md');
  assert.match(skill, /^---\r?\nname: capture\r?\n/m);
  assert.match(skill, /argument-hint: "\[scope-path\]"/);
  assert.match(skill, /Agent\(devocd:decision-keeper\)/);
  assert.match(skill, /references\/workflow.md/);
  assert.doesNotMatch(skill, /decisionCapture/);
  assert.match(read('agents/decision-keeper.md'), /name: decision-keeper/);
  assert.match(read('skills/capture/references/workflow.md'), /approval/);
});

test('nested project discovery inherits without the installer fixture', t => {
  const company = fixture(t, companyState({ decisionCapture: true, projects: [{ id: 'api', path: 'api', description: '' }] }));
  const root = join(company, 'api');
  mkdirSync(join(root, '.devocd'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, '.devocd/state.json'), JSON.stringify(projectState()));
  mkdirSync(journalDir(root), { recursive: true });
  writeFileSync(join(journalDir(root), 'edits.jsonl'), `${JSON.stringify({ t: new Date(Date.now() - 60_000).toISOString(), path: 'src/a.js' })}\n`);
  assert.ok(captureCheckpoint(event(join(root, 'src'))));
});
