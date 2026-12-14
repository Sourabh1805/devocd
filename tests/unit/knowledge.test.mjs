import { workspace, companyState, gitRepo } from '../helpers/workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Script, runInNewContext } from 'node:vm';
import { makeTree } from '../helpers/tree.mjs';
import { git } from '../helpers/git.mjs';
import { toPosix } from '../../scripts/lib/fsutil.mjs';
import { buildKnowledge, scopeKnowledge, searchKnowledge, routeKnowledge, writeKnowledge } from '../../scripts/lib/knowledge.mjs';
import { renderKnowledge } from '../../scripts/lib/knowledge-view.mjs';

const cli = fileURLToPath(new URL('../../scripts/devocd.mjs', import.meta.url));
function fixture(t, files = {}) {
  return workspace(t, { files: { '.devocd/PROJECT.md': '# Project\n[Billing](code/billing.md)\n', '.devocd/code/billing.md': '# Billing\nPayments and invoices\n[Home](../PROJECT.md#stack)\n', ...files } }).root;
}

test('builds stable document nodes and directed links with provenance, excluding backups and examples', t => {
  const root = fixture(t, {
    '.devocd/.backups/old.md': '# Old',
    '.devocd/state.json': '{}',
    '.devocd/code/extra.md': '# Extra\n`[ignored](billing.md)`\n```md\n[ignored](billing.md)\n```\n[outside](../../outside.md)\n[web](https://example.com)\n[real](billing.md)\n[duplicate](billing.md)\n',
  });
  const graph = buildKnowledge(root);
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(graph.edges, [
    { source: 'PROJECT.md', target: 'code/billing.md', line: 2, type: 'links' },
    { source: 'code/billing.md', target: 'PROJECT.md', line: 3, type: 'links' },
    { source: 'code/extra.md', target: 'code/billing.md', line: 8, type: 'links' },
  ]);
  assert.deepEqual(buildKnowledge(root), graph);
  assert.match(graph.nodes[0].sha256, /^[a-f\d]{64}$/);
});

test('ranked search ranks headings first and reads updated content', t => {
  const root = fixture(t, { '.devocd/notes.md': '# Notes\nBilling payments [x]\n' });
  const hits = searchKnowledge(buildKnowledge(root), 'BILLING payments').map(r => r.id);
  assert.equal(hits[0], 'code/billing.md');
  assert.ok(hits.includes('notes.md'));
  assert.equal(searchKnowledge(buildKnowledge(root), '[x]')[0].line, 2);
  assert.deepEqual(searchKnowledge(buildKnowledge(root), '   '), []);
  assert.deepEqual(searchKnowledge(buildKnowledge(root), 'not-found'), []);
  writeKnowledge(root);
  writeFileSync(join(root, '.devocd/notes.md'), '# Updated\nnew fact');
  const run = spawnSync(process.execPath, [cli, 'knowledge-search', root, 'new fact'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout)[0].title, 'Updated');
});

test('capture history is excluded from current graph, search and route without deleting it', t => {
  const history = '# Retired instructions\n```diff\n- Use obsolete-cache for billing\n```\n';
  const root = fixture(t, {
    '.devocd/decision-history/d1.md': history,
    '.devocd/decision-history/parts/d1.md': '# Archived details\nobsolete-cache',
    '.devocd/decisions.md': '# Decisions\nUse current-cache for billing',
  });
  const graph = buildKnowledge(root);
  assert.ok(graph.nodes.some(node => node.id === 'decisions.md'));
  assert.ok(graph.nodes.every(node => !node.id.startsWith('decision-history/')));
  assert.ok(searchKnowledge(graph, 'obsolete-cache').every(r => r.id === 'decisions.md' && !/obsolete/.test(r.snippet)));
  assert.ok(routeKnowledge(graph, 'obsolete-cache').results.every(r => r.id === 'decisions.md'));
  for (const r of [...searchKnowledge(graph, 'obsolete-cache'), ...routeKnowledge(graph, 'obsolete-cache').results]) {
    assert.ok(!r.id.startsWith('decision-history/'));
    assert.ok(!/obsolete/.test(r.snippet));
  }
  assert.equal(searchKnowledge(graph, 'current-cache')[0].id, 'decisions.md');
  assert.equal(routeKnowledge(graph, 'current-cache').results[0].id, 'decisions.md');
  writeKnowledge(root);
  assert.doesNotMatch(readFileSync(join(root, '.devocd/knowledge.json'), 'utf8'), /obsolete-cache/);
  assert.equal(readFileSync(join(root, '.devocd/decision-history/d1.md'), 'utf8'), history);
});

test('nested module and runtime flow scopes preserve internal links and root membership', t => {
  const root = fixture(t, {
    '.devocd/code/apps/api/index.md': '# API\n[Billing](billing/index.md)',
    '.devocd/code/apps/api/billing/index.md': '# Billing\n[API](../index.md)',
    '.devocd/flows/runtime/checkout/index.md': '# Checkout\n[Charge](charge/index.md)',
    '.devocd/flows/runtime/checkout/charge/index.md': '# Charge',
  });
  const graph = buildKnowledge(root);
  assert.equal(graph.version, 3);
  assert.deepEqual(scopeKnowledge(graph, '.'), graph);
  const api = scopeKnowledge(graph, 'code/apps/api');
  assert.equal(api.nodes.length, 2);
  assert.equal(api.edges.length, 2);
  assert.ok(api.scopes.some(s => s.id === 'code/apps/api/billing' && s.parent === 'code/apps/api'));
  assert.equal(scopeKnowledge(graph, 'flows/runtime/checkout').nodes.length, 2);
  assert.throws(() => scopeKnowledge(graph, '../outside'), { code: 'BAD_TARGET' });
});

test('company graph exposes registry pointers without reading project trees', t => {
  const state = companyState({ name: 'Acme', projects: [{ id: 'api', path: 'repos/api', description: 'API' }] });
  const root = fixture(t, { '.devocd/state.json': JSON.stringify(state), 'repos/api/private.js': 'unread source' });
  const graph = buildKnowledge(root);
  assert.deepEqual(graph.projects, [{ id: 'api', entry: 'repos/api/.devocd/PROJECT.md' }]);
  assert.doesNotMatch(JSON.stringify(graph), /unread source/);
  state.projects[0].path = '../outside';
  writeFileSync(join(root, '.devocd/state.json'), JSON.stringify(state));
  assert.throws(() => buildKnowledge(root), { code: 'BAD_TARGET' });
});

test('writes deterministic JSON and offline HTML with safe embedded source text', t => {
  const root = fixture(t, { '.devocd/unsafe.md': '# </script><script>alert(1)</script>\n<img src=x onerror=alert(1)>' });
  const result = writeKnowledge(root);
  const before = result.files.map(p => readFileSync(p, 'utf8'));
  assert.equal(result.nodes, 3);
  assert.equal(result.skipped, 0);
  const { builder, ...saved } = JSON.parse(before[0]);
  assert.equal(typeof builder, 'string');
  assert.deepEqual(saved, buildKnowledge(root));
  assert.doesNotMatch(before[1], /<script>alert|<img src=x/);
  assert.match(before[1], /connect-src 'none'/);
  const scripts = [...before[1].matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  assert.deepEqual(JSON.parse(scripts[0][1]), buildKnowledge(root));
  assert.doesNotThrow(() => new Script(scripts[1][1]));
  writeKnowledge(root);
  assert.deepEqual(result.files.map(p => readFileSync(p, 'utf8')), before);
});

test('skips secrets, binary and oversized sources, records them, and never fails the build', t => {
  const root = fixture(t);
  const source = join(root, '.devocd/bad.md');
  for (const [text, reason] of [['# Key\nAKIA' + 'A'.repeat(16), 'secret'], ['\0', 'binary'], [Buffer.from([0xff]), 'not-utf8'], ['a'.repeat(256 * 1024 + 1), 'too-large']]) {
    writeFileSync(source, text);
    const graph = buildKnowledge(root);
    assert.deepEqual(graph.skipped, [{ id: 'bad.md', reason }]);
    assert.equal(graph.nodes.length, 2);
    assert.equal(writeKnowledge(root).skipped, 1);
  }
});

test('a secret page is left out of knowledge.json and knowledge.html; a secret filename is withheld', t => {
  const secret = 'AKIA' + 'A'.repeat(16);
  const root = fixture(t, { '.devocd/bad.md': '# Key\n' + secret, ['.devocd/' + secret + '.md']: '# x' });
  const graph = buildKnowledge(root);
  assert.equal(graph.nodes.length, 2);
  assert.deepEqual(graph.skipped.map(s => s.reason), ['secret', 'secret']);
  assert.deepEqual(graph.skipped.map(s => s.id).sort(), ['(filename withheld)', 'bad.md']);
  const result = writeKnowledge(root);
  for (const p of result.files) assert.ok(!readFileSync(p, 'utf8').includes(secret));
});

test('MAX_NODES stays fatal', t => {
  const files = {};
  for (let i = 0; i < 501; i++) files[`.devocd/n${i}.md`] = '# n';
  assert.throws(() => buildKnowledge(fixture(t, files)), { code: 'KNOWLEDGE_LIMIT' });
});

test('nodes carry kind, headings, summary, estimatedTokens and meta', t => {
  const paths = { 'code/a.md': 'module', 'flows/f.md': 'flow', 'standards/s.md': 'policy', 'decisions.md': 'decision', 'PROJECT.md': 'project', 'pointer.md': 'generated', 'coverage.md': 'generated', 'coverage/x.md': 'generated', 'TOOLS.md': 'generated', 'CAPTURE.md': 'generated', 'REFRESH.md': 'generated', 'REFRESH-APPLY.md': 'generated', 'cicd.md': 'thematic', 'history.md': 'thematic', 'guides/g.md': 'thematic', 'operations/o.md': 'thematic', 'team/t.md': 'thematic', 'misc.md': 'page' };
  const files = {};
  for (const p of Object.keys(paths)) files['.devocd/' + p] = '# T\n';
  const graph = buildKnowledge(fixture(t, files));
  for (const [p, kind] of Object.entries(paths)) assert.equal(graph.nodes.find(n => n.id === p).kind, kind, p);
  assert.equal(graph.nodes.find(n => n.id === 'misc.md').summary, '');
});

test('headings and summary ignore fences, header key lines and list items', t => {
  const text = '# Title\nParent: [P](../PROJECT.md)\nScope: src/**\nStandards: none\nUses: none\n\n- item\n```\n## fake\nfake prose\n```\n## Real\n### Deeper ##\n' + 'x'.repeat(200) + '\n';
  const node = buildKnowledge(fixture(t, { '.devocd/code/p.md': text })).nodes.find(n => n.id === 'code/p.md');
  assert.deepEqual(node.headings, ['Real', 'Deeper']);
  assert.equal(node.summary, 'x'.repeat(160));
  assert.equal(typeof node.estimatedTokens, 'number');
  assert.deepEqual(Object.keys(node.meta).sort(), ['evidence', 'problems', 'scope', 'standards', 'uses']);
  assert.deepEqual(node.meta.scope, ['src/**']);
});

test('Parent line link is one parent edge, not also a links edge', t => {
  const graph = buildKnowledge(fixture(t, { '.devocd/code/c.md': '# C\nParent: [Billing](billing.md)\n[again](extra.md)\n', '.devocd/code/extra.md': '# E' }));
  const edges = graph.edges.filter(e => e.source === 'code/c.md');
  assert.deepEqual(edges, [
    { source: 'code/c.md', target: 'code/billing.md', line: 2, type: 'parent' },
    { source: 'code/c.md', target: 'code/extra.md', line: 3, type: 'links' },
  ]);
});

test('Standards topic becomes governed-by edge when the policy exists, else an external item', t => {
  const page = '# P\nStandards: coding, security\n';
  const graph = buildKnowledge(fixture(t, { '.devocd/code/p.md': page, '.devocd/standards/coding.md': '# Coding' }));
  assert.deepEqual(graph.edges.filter(e => e.type === 'governed-by'), [{ source: 'code/p.md', target: 'standards/coding.md', line: 2, type: 'governed-by' }]);
  assert.deepEqual(graph.external.filter(e => e.type === 'governed-by'), [{ source: 'code/p.md', target: 'standards/security.md', line: 2, type: 'governed-by' }]);
});

test('links leaving .devocd are external, URLs and absolute paths are not recorded; Uses is external', t => {
  const graph = buildKnowledge(fixture(t, { '.devocd/PROJECT.md': '# P\n[c](../CLAUDE.md)\n[w](https://example.com)\n[a](/abs.md)\nUses: our-shared\n' }));
  assert.deepEqual(graph.external, [
    { source: 'PROJECT.md', target: '../CLAUDE.md', line: 2, type: 'links' },
    { source: 'PROJECT.md', target: 'our-shared', line: 5, type: 'uses' },
  ]);
});

test('Parent link leaving .devocd is an external parent item', t => {
  const graph = buildKnowledge(fixture(t, { '.devocd/PROJECT.md': '# P\nParent: [Co](../../CLAUDE.md)\n' }));
  assert.deepEqual(graph.external, [{ source: 'PROJECT.md', target: '../../CLAUDE.md', line: 2, type: 'parent' }]);
});

test('sources maps cited files to sorted unique page ids', t => {
  const ev = () => `# P\n## Evidence\n- src/a.js#L1-2 sha256:${'a'.repeat(64)} 2026-01-01\n- src/a.js#L5 sha256:${'a'.repeat(64)} 2026-01-01\n`;
  const graph = buildKnowledge(fixture(t, { '.devocd/code/z.md': ev(), '.devocd/code/b.md': ev() }));
  assert.deepEqual(graph.sources, { 'src/a.js': ['code/b.md', 'code/z.md'] });
});

test('scopeKnowledge returns external items for in-scope sources only', t => {
  const graph = buildKnowledge(fixture(t, { '.devocd/code/a.md': '# A\n[c](../../CLAUDE.md)\n', '.devocd/flows/f.md': '# F\n[c](../../X.md)\n' }));
  assert.deepEqual(scopeKnowledge(graph, 'code').external, [{ source: 'code/a.md', target: '../CLAUDE.md', line: 2, type: 'links' }]);
});

test('refuses linked destinations before changing either output', t => {
  const root = fixture(t);
  const external = join(root, 'external.html');
  writeFileSync(external, 'untouched');
  try { symlinkSync(external, join(root, '.devocd/knowledge.html')); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('symlink permission unavailable'); return; } throw error; }
  assert.throws(() => writeKnowledge(root), { code: 'NOT_REGULAR' });
  assert.equal(readFileSync(external, 'utf8'), 'untouched');
  assert.throws(() => readFileSync(join(root, '.devocd/knowledge.json')), { code: 'ENOENT' });
});

test('refuses linked knowledge directories and skips linked sources', t => {
  const root = fixture(t);
  const other = fixture(t);
  symlinkSync(join(other, '.devocd'), join(root, '.devocd/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(buildKnowledge(root).nodes.length, 2);
  const linked = join(root, 'project');
  makeTree(linked, {});
  symlinkSync(join(other, '.devocd'), join(linked, '.devocd'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => buildKnowledge(linked), { code: 'NO_DEVOCD' });
});

test('does not overwrite a tracked artifact', t => {
  const root = fixture(t, { '.devocd/knowledge.html': 'tracked' });
  for (const args of [['init', '-q'], ['add', '-f', '.devocd/knowledge.html']]) {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.throws(() => writeKnowledge(root), { code: 'ALREADY_TRACKED' });
  assert.equal(readFileSync(join(root, '.devocd/knowledge.html'), 'utf8'), 'tracked');
});

test('empty graph renders and CLI validates arguments and missing folders', t => {
  assert.match(renderKnowledge({ version: 1, nodes: [], edges: [] }), /Project knowledge graph/);
  const root = fixture(t);
  for (const args of [['knowledge'], ['knowledge', root, 'extra'], ['knowledge-search', root, ' ']]) {
    assert.equal(spawnSync(process.execPath, [cli, ...args]).status, 2);
  }
  assert.equal(spawnSync(process.execPath, [cli, 'knowledge', join(root, 'missing')]).status, 3);
});

test('viewer initializes, filters results and follows connections without interpreting document HTML', t => {
  const graph = buildKnowledge(fixture(t));
  class Element {
    children = [];
    dataset = {};
    attrs = {};
    textContent = '';
    value = '';
    listeners = {};
    append(...elements) { this.children.push(...elements); }
    replaceChildren(...elements) { this.children = elements; }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener(name, listener) { this.listeners[name] = listener; }
  }
  const elements = new Map(['data', 'search', 'results', 'status', 'graph', 'title', 'path', 'content', 'connections', 'scopes', 'pages', 'projects'].map(id => [id, new Element()]));
  elements.get('data').textContent = JSON.stringify(graph);
  const document = {
    getElementById: id => elements.get(id),
    createElement: () => new Element(),
    createElementNS: () => new Element(),
  };
  const scripts = [...renderKnowledge(graph).matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)];
  let pending = null, delay = 0;
  const timers = { setTimeout: (fn, ms) => { pending = fn; delay = ms; return 1; }, clearTimeout: () => { pending = null; } };
  runInNewContext(scripts[1][1], { document, ...timers });
  assert.equal(elements.get('results').children.length, 2);
  elements.get('scopes').children.find(b => b.textContent === 'Graph: code').onclick();
  assert.equal(elements.get('results').children.length, 1);
  assert.equal(elements.get('results').children[0].dataset.id, 'code/billing.md');
  elements.get('scopes').children.find(b => b.textContent === 'Up: .').onclick();
  assert.equal(elements.get('results').children.length, 2);
  assert.equal(elements.get('title').textContent, 'Project');
  elements.get('connections').children[0].onclick();
  assert.equal(elements.get('title').textContent, 'Billing');
  assert.equal(elements.get('content').textContent, graph.nodes[1].text);
  elements.get('search').value = 'payments';
  elements.get('search').listeners.input();
  assert.equal(delay, 150);
  assert.equal(elements.get('results').children.length, 2);
  pending();
  assert.equal(elements.get('results').children.length, 1);
  assert.equal(elements.get('results').children[0].dataset.id, 'code/billing.md');
  elements.get('search').value = 'absent';
  elements.get('search').listeners.input();
  pending();
  assert.equal(elements.get('results').children.length, 0);
  assert.match(elements.get('status').textContent, /^0 of 2/);
});

const edgesOf = (graph, source) => graph.edges.filter(e => e.source === source);

test('parent edge follows parsePageMeta only: header region, first link, safe target', t => {
  const root = fixture(t, {
    '.devocd/a.md': '# A\n', '.devocd/b.md': '# B\n', '.devocd/legacy.md': '# Legacy\n',
    '.devocd/body.md': '# Body\n## Notes\nParent: [old](legacy.md)\n',
    '.devocd/two.md': '# Two\nParent: [A](a.md), see [B](b.md)\n',
    '.devocd/bad.md': '# Bad\nParent: [x](https://example.com/a.md)\n[a](a.md)\n',
  });
  const graph = buildKnowledge(root);
  assert.ok(edgesOf(graph, 'body.md').every(e => e.type !== 'parent'));
  assert.deepEqual(edgesOf(graph, 'two.md').map(e => [e.target, e.type]), [['a.md', 'parent'], ['b.md', 'links']]);
  assert.ok(edgesOf(graph, 'bad.md').every(e => e.type !== 'parent'));
});

test('one edge per type and target; a parent target linked earlier keeps parent typing', t => {
  const root = fixture(t, {
    '.devocd/billing.md': '# Billing\n',
    '.devocd/n.md': '# [Billing](billing.md) notes\nParent: [Billing](billing.md)\n',
  });
  assert.deepEqual(edgesOf(buildKnowledge(root), 'n.md').map(e => [e.target, e.type]), [['billing.md', 'parent']]);
});

test('scopeKnowledge filters sources and skipped and moves governance to external', t => {
  const root = fixture(t, {
    '.devocd/code/p.md': '# P\nStandards: coding\n',
    '.devocd/standards/coding.md': '# Coding\nEvidence\n',
    '.devocd/other/x.md': '# X\n',
    '.devocd/other/bad.md': 'a\0b',
    '.devocd/code/bad.md': 'a\0b',
  });
  const graph = buildKnowledge(root);
  graph.sources = { 'src/a.js': ['code/p.md', 'other/x.md'], 'src/b.js': ['other/x.md'] };
  const scoped = scopeKnowledge(graph, 'code');
  assert.ok(scoped.external.some(e => e.type === 'governed-by' && e.target === 'standards/coding.md' && e.source === 'code/p.md'));
  assert.deepEqual(scoped.sources, { 'src/a.js': ['code/p.md'] });
  assert.ok(scoped.skipped.length > 0 && scoped.skipped.every(s => s.id.startsWith('code/')));
});

test('standards topics must be slugs and are de-duplicated', t => {
  const root = fixture(t, { '.devocd/standards/coding.md': '# Coding\n', '.devocd/q.md': '# Q\nStandards: ../../secrets, coding, coding\n' });
  const graph = buildKnowledge(root);
  const items = [...graph.edges, ...graph.external].filter(e => e.source === 'q.md' && e.type === 'governed-by');
  assert.deepEqual(items.map(e => e.target), ['standards/coding.md']);
});

test('secret-like external targets and Uses names are never recorded or echoed', t => {
    const root = fixture(t, { '.devocd/s.md': `# S\n[k](../%41KIA${'A'.repeat(16)}.md)\nUses: redis\n` });
  const graph = buildKnowledge(root);
  assert.deepEqual(graph.external.map(e => e.target), ['redis']);
  writeKnowledge(root);
  for (const f of ['knowledge.json', 'knowledge.html']) assert.ok(!readFileSync(join(root, '.devocd', f), 'utf8').includes('AKIA'));
});

test('viewer groups connections by type, hides null lines and lists external items as text', t => {
  const graph = {
    version: 3, scopes: [], projects: [], sources: {}, skipped: [],
    nodes: [{ id: 'a.md', title: 'A', text: 'x' }, { id: 'b.md', title: 'B', text: 'y' }],
    edges: [{ source: 'a.md', target: 'b.md', line: 2, type: 'parent' }, { source: 'a.md', target: 'b.md', line: null, type: 'governed-by' }],
    external: [{ source: 'a.md', target: 'redis', line: null, type: 'uses' }],
  };
  const html = renderKnowledge(graph);
  for (const label of ['Parent', 'Governed by', 'Links to', 'Linked from', 'External']) assert.ok(html.includes(label), label);
  assert.ok(!html.includes('(line null)'));
});

// --- T111: a page's Standards: topic resolves through the policy repo's index ---

const POLICY_ORIGIN = 'https://example.com/acme/policy';
const POLICY_INDEX = [
  '- Create or edit a PR title/body: [PR description](pr/description.md).',
  '- Edit a Jira ticket: [Jira style](jira/style.md).',
  '',
].join('\n');
const PAGE = '# Billing\nParent: [PROJECT](../../PROJECT.md)\nScope: src/**\n\nBilling summary.\n\nStandards: description, nodescope\n';

/** A company whose state records a real clone, plus an `api` project whose page names two topics. */
function policyFixture(t) {
  const base = workspace(t).root;
  const clone = gitRepo(join(base, 'clone'), { origin: POLICY_ORIGIN });
  makeTree(clone, { 'index.md': POLICY_INDEX, 'pr/description.md': '# Description\n\nUnique policy sentence.\n', 'jira/style.md': '# Jira\n' });
  git(clone, 'add', '-A');
  git(clone, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'policy');
  const head = git(clone, 'rev-parse', 'HEAD').trim();
  const ws = workspace(t, {
    company: {
      files: { '.devocd/state.json': JSON.stringify(companyState({
        projects: [{ id: 'api', path: 'api', description: '' }],
        policyRepo: { path: toPosix(clone), remote: POLICY_ORIGIN, index: 'index.md', builtAt: null },
      })) },
    },
    projects: { api: { pages: { 'PROJECT.md': '# API\n', 'pointer.md': 'p', 'code/billing/index.md': PAGE }, files: { 'src/a.js': 'x\n' } } },
  });
  return { ws, root: ws.project('api'), clone, head };
}

test('repo mode points a topic at its policy file and lists policy files without making them nodes', t => {
  const { ws, root, clone, head } = policyFixture(t);
  const graph = buildKnowledge(root);
  const governed = graph.external.filter((e) => e.source === 'code/billing/index.md' && e.type === 'governed-by');
  assert.ok(governed.some((e) => e.target === 'policy:pr/description.md'), 'resolved topic points at the repo file');
  assert.ok(governed.some((e) => e.target === 'policy-topic:nodescope'), 'an unresolved topic stays an external item');
  const sha = (/** @type {string} */ file) => createHash('sha256').update(readFileSync(join(clone, file))).digest('hex');
  assert.deepEqual(graph.policies, [
    { id: 'policy:pr/description.md', path: 'pr/description.md', sha256: sha('pr/description.md'), commit: head },
    { id: 'policy:jira/style.md', path: 'jira/style.md', sha256: sha('jira/style.md'), commit: head },
  ]);
  // Policy text never becomes a node, a source or search/viewer material.
  assert.ok(!graph.nodes.some((n) => n.id.startsWith('policy:')));
  assert.ok(!JSON.stringify(graph).includes('Unique policy sentence'));
  assert.ok(!Object.hasOwn(graph.sources, 'pr/description.md'));
  // The company is its own governing folder, so its graph sees the same policies.
  assert.deepEqual(buildKnowledge(ws.root).policies, graph.policies);
});

test('without a usable clone the graph keeps local standards and lists no policies', t => {
  const local = workspace(t, {
    company: { standards: { 'description.md': '# Description\n' } },
    projects: { api: { pages: { 'PROJECT.md': '# API\n', 'pointer.md': 'p', 'code/billing/index.md': PAGE }, files: { 'src/a.js': 'x\n' } } },
  });
  const graph = buildKnowledge(local.project('api'));
  assert.deepEqual(graph.policies, []);
  assert.ok(graph.external.some((e) => e.target === 'standards/description.md' && e.type === 'governed-by'));

  const missing = policyFixture(t);
  rmSync(missing.clone, { recursive: true, force: true });
  const fallback = buildKnowledge(missing.root);
  assert.deepEqual(fallback.policies, []);
  assert.ok(fallback.external.some((e) => e.target === 'standards/description.md' && e.type === 'governed-by'));
});

// --- T10: kinds, link types, freshness and scope paging ---

test('viewer shows page kinds, link types and freshness from the inventory', () => {
  const graph = {
    version: 3, projects: [], sources: {}, skipped: [],
    nodes: [
      { id: 'a.md', title: 'A', kind: 'module', text: 'x', meta: { evidence: [{ path: 'src/a.js', sha256: 'old' }] } },
      { id: 'b.md', title: 'B', kind: 'flow', text: 'y', meta: { evidence: [] } },
      { id: 'c.md', title: 'C', kind: 'policy', text: 'z', meta: { evidence: [{ path: 'src/c.js', sha256: 'ok' }] } },
    ],
    edges: [{ source: 'a.md', target: 'b.md', type: 'depends-on', line: 3 }],
    external: [],
    scopes: [{ id: '.', parent: null, nodes: ['a.md', 'b.md', 'c.md'] }],
  };
  const inventory = { files: [
    { path: 'src/a.js', status: 'available', sha256: 'new' },
    { path: 'src/c.js', status: 'available', sha256: 'ok' },
  ], skipped: [] };
  const html = renderKnowledge(graph, { inventory });
  assert.match(html, /"a\.md":"stale"/);
  assert.match(html, /"b\.md":"unknown"/);
  assert.match(html, /"c\.md":"current"/);
  for (const label of ['module', 'flow', 'policy', 'depends-on', 'stale', 'unknown']) assert.ok(html.includes(label), label);
  assert.ok(!renderKnowledge(graph).includes('"a.md":"stale"'), 'without an inventory nothing is called stale');
});

test('the viewer pages a large scope instead of capping the diagram at 60', () => {
  const nodes = Array.from({ length: 55 }, (_, i) => ({ id: `p${i}.md`, title: `P${i}`, kind: 'module', text: 'x', meta: { evidence: [] } }));
  const graph = { version: 3, nodes, edges: [], external: [], scopes: [{ id: '.', parent: null, nodes: nodes.map((n) => n.id) }], projects: [], sources: {}, skipped: [] };
  class Element {
    children = []; dataset = {}; attrs = {}; textContent = ''; value = ''; listeners = {};
    append(...e) { this.children.push(...e); }
    replaceChildren(...e) { this.children = e; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(n, l) { this.listeners[n] = l; }
  }
  const elements = new Map(['data', 'search', 'results', 'status', 'graph', 'title', 'path', 'content', 'connections', 'scopes', 'pages', 'projects'].map((id) => [id, new Element()]));
  elements.get('data').textContent = JSON.stringify(graph);
  const document = { getElementById: (id) => elements.get(id), createElement: () => new Element(), createElementNS: () => new Element() };
  const scripts = [...renderKnowledge(graph).matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g)];
  runInNewContext(scripts[1][1], { document, setTimeout: () => 1, clearTimeout: () => {} });
  const drawn = () => elements.get('graph').children.filter((g) => g.attrs.role === 'button').length;
  assert.match(elements.get('status').textContent, /page 1 of 2/);
  assert.equal(drawn(), 50);
  elements.get('pages').children.find((b) => b.textContent === 'Next page').onclick();
  assert.match(elements.get('status').textContent, /page 2 of 2/);
  assert.equal(drawn(), 5);
  assert.ok(!renderKnowledge(graph).includes('first 60'));
});

test('buildKnowledge reuses the saved index while page hashes still match', t => {
  const root = fixture(t);
  writeKnowledge(root);
  const savedPath = join(root, '.devocd', 'knowledge.json');
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
  saved.nodes[0].title = 'CACHED TITLE';
  writeFileSync(savedPath, JSON.stringify(saved));
  assert.equal(buildKnowledge(root).nodes[0].title, 'CACHED TITLE');
});

test('a changed or added page rebuilds instead of reusing the saved index', t => {
  const root = fixture(t);
  writeKnowledge(root);
  const savedPath = join(root, '.devocd', 'knowledge.json');
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
  saved.nodes[0].title = 'CACHED TITLE';
  writeFileSync(savedPath, JSON.stringify(saved));
  writeFileSync(join(root, '.devocd', 'PROJECT.md'), '# Project\nChanged body\n');
  assert.notEqual(buildKnowledge(root).nodes[0].title, 'CACHED TITLE', 'a changed page hash rebuilds');
  writeFileSync(savedPath, JSON.stringify(saved));
  makeTree(join(root, '.devocd'), { 'code/extra.md': '# Extra\n' });
  assert.ok(buildKnowledge(root).nodes.some((n) => n.id === 'code/extra.md'), 'a new page rebuilds');
});

test('an index saved by other builder code rebuilds', t => {
  const root = fixture(t);
  writeKnowledge(root);
  const savedPath = join(root, '.devocd', 'knowledge.json');
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
  assert.equal(typeof saved.builder, 'string', 'the saved index records its builder');
  for (const builder of ['an older builder', undefined]) {
    writeFileSync(savedPath, JSON.stringify({ ...saved, builder, nodes: saved.nodes.map((n, i) => i ? n : { ...n, title: 'STALE' }) }));
    const graph = buildKnowledge(root);
    assert.notEqual(graph.nodes[0].title, 'STALE', String(builder));
    assert.equal('builder' in graph, false);
  }
});

test('a changed project registry rebuilds a company graph', t => {
  const ws = workspace(t, { company: { projects: ['api'] }, projects: { api: {} } });
  writeKnowledge(ws.root);
  const statePath = join(ws.root, '.devocd', 'state.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.projects.push({ id: 'web', path: 'web', description: '' });
  writeFileSync(statePath, JSON.stringify(state));
  assert.ok(buildKnowledge(ws.root).projects.some((p) => p.id === 'web'));
});

// --- T5: company graph project nodes and depends-on edges ---

test('company graph adds metadata-only project nodes and registry-resolved depends-on edges', t => {
  const ws = workspace(t, {
    company: { projects: ['api', 'shared'] },
    projects: {
      api: { pages: { 'PROJECT.md': '# API\n' }, files: { 'package.json': JSON.stringify({ dependencies: { '@acme/shared': 'workspace:*', 'left-pad': '1.0.0' } }) } },
      shared: { pages: { 'PROJECT.md': '# Shared\n', 'code/secret.md': '# Project page text\n' } },
    },
  });
  const graph = buildKnowledge(ws.root);
  const api = graph.nodes.find((n) => n.id === 'project:api');
  assert.ok(api, 'the api project is a node');
  assert.equal(api.kind, 'project');
  assert.equal(api.text, '', 'project nodes carry no project page text');
  assert.ok(graph.nodes.some((n) => n.id === 'project:shared'));
  assert.ok(!graph.nodes.some((n) => n.id === 'code/secret.md'), 'a project page never enters the company graph');
  assert.deepEqual(graph.edges.filter((e) => e.type === 'depends-on'), [
    { source: 'project:api', target: 'project:shared', line: null, type: 'depends-on' },
  ]);
  assert.equal(graph.nodes.filter((n) => n.id.startsWith('project:')).length, 2, 'one node per registered project');
  assert.ok(graph.scopes.find((s) => s.id === '.').nodes.includes('project:api'));
});

test('a project pointer with no folder keeps its node but adds no depends-on edge', t => {
  const ws = workspace(t, {
    company: { projects: ['api', 'ghost'] },
    projects: { api: {} },
  });
  const graph = buildKnowledge(ws.root);
  assert.ok(graph.nodes.some((n) => n.id === 'project:ghost'));
  assert.deepEqual(graph.edges.filter((e) => e.type === 'depends-on'), []);
});

test('a changed project manifest invalidates the saved company index', t => {
  const ws = workspace(t, {
    company: { projects: ['api', 'shared'] },
    projects: { api: { pages: { 'PROJECT.md': '# API\n' } }, shared: { pages: { 'PROJECT.md': '# Shared\n' } } },
  });
  writeKnowledge(ws.root);
  assert.deepEqual(buildKnowledge(ws.root).edges.filter((e) => e.type === 'depends-on'), []);
  const savedPath = join(ws.root, '.devocd', 'knowledge.json');
  const saved = JSON.parse(readFileSync(savedPath, 'utf8'));
  saved.nodes.find((n) => n.id === 'project:api').title = 'CACHED TITLE';
  writeFileSync(savedPath, JSON.stringify(saved));
  assert.equal(buildKnowledge(ws.root).nodes.find((n) => n.id === 'project:api').title, 'CACHED TITLE', 'the matching index is reused');
  writeFileSync(join(ws.project('api'), 'package.json'), JSON.stringify({ dependencies: { '@acme/shared': 'workspace:*' } }));
  const rebuilt = buildKnowledge(ws.root);
  assert.equal(rebuilt.nodes.find((n) => n.id === 'project:api').title, 'api', 'a changed manifest rebuilds');
  assert.equal(rebuilt.edges.filter((e) => e.type === 'depends-on').length, 1);
});
