import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { checkTarget, codedError, lstatOrNull, prepareTarget, readTextOrNull, toPosix, walkFiles, writeFilesAtomic } from './fsutil.mjs';
import { assertNotTracked, insideWorkTree } from './protect.mjs';
import { fencedLines, maskCode, stateProblem } from './check.mjs';
import { isHeaderKeyLine, parsePageMeta } from './pagemeta.mjs';
import { scanSecrets } from './secrets.mjs';
import { usablePolicyRepo } from './policyrepo.mjs';
import { resolveDependencies } from './deps.mjs';
import { renderKnowledge } from './knowledge-view.mjs';
import { inventoryKnowledge } from './inventory.mjs';
import { estimateTokens } from './tokens.mjs';
import { rankPages } from './search.mjs';
import { writeRuleStubs } from './rules.mjs';

/** @typedef {{id: string, title: string, text: string, sha256: string, kind: string, headings: string[], summary: string, estimatedTokens: number, meta: {scope: string[], standards: string[], uses: string[], evidence: import('./pagemeta.mjs').EvidenceItem[], problems: {line: number, message: string}[]}}} KnowledgeNode */
/** @typedef {{source: string, target: string, line: number|null, type: string}} KnowledgeEdge */
/** @typedef {{id: string, parent: string|null, nodes: string[]}} KnowledgeScope */
/** @typedef {{version: number, nodes: KnowledgeNode[], edges: KnowledgeEdge[], external: KnowledgeEdge[], sources: Record<string, string[]>, skipped: {id: string, reason: string}[], scopes?: KnowledgeScope[], projects?: {id: string, entry: string}[], policies?: {id: string, path: string, sha256: string|null, commit: string|null}[]}} KnowledgeGraph */
const MAX_FILE = 256 * 1024;
const MAX_TOTAL = 4 * 1024 * 1024;
const MAX_NODES = 500;
const GENERATED = new Set(['pointer.md', 'coverage.md', 'TOOLS.md', 'CAPTURE.md', 'REFRESH.md', 'REFRESH-APPLY.md']);
const THEMATIC = new Set(['cicd.md', 'history.md']);
const TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** @param {string} id */
function kindOf(id) {
  if (id.startsWith('code/')) return 'module';
  if (id.startsWith('flows/')) return 'flow';
  if (id.startsWith('standards/')) return 'policy';
  if (id === 'decisions.md') return 'decision';
  if (id === 'PROJECT.md') return 'project';
  if (GENERATED.has(id) || id.startsWith('coverage/')) return 'generated';
  if (THEMATIC.has(id) || /^(guides|operations|team)\//.test(id)) return 'thematic';
  return 'page';
}

/** @param {string} text */
function outline(lines, fenced) {
  /** @type {string[]} */
  const headings = [];
  let summary = '';
  lines.forEach((raw, i) => {
    if (fenced[i]) return;
    const line = raw.replace(/\r$/, '');
    const h = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(line);
    if (h) { if (h[1].length >= 2) headings.push(h[2]); return; }
    if (summary || !line.trim() || /^ {0,3}#{1,6}$/.test(line) || isHeaderKeyLine(line) || /^\s*([-*+]|\d+[.)])\s/.test(line)) return;
    summary = line.trim().slice(0, 160);
  });
  return { headings, summary };
}

/** First non-fenced line number (1-based) starting with `key:` or null.
 * @param {string[]} lines @param {boolean[]} fenced @param {string} key */
function keyLine(lines, fenced, key) {
  const i = lines.findIndex((line, n) => !fenced[n] && line.startsWith(`${key}:`));
  return i < 0 ? null : i + 1;
}

/** @param {string} root graph root (company or project) @returns {any | null} the company state above it */
function companyStateOf(/** @type {string} */ root) {
  try {
    const own = JSON.parse(readTextOrNull(join(root, '.devocd', 'state.json')) ?? 'null');
    const companyRoot = own?.kind === 'company' ? root : (typeof own?.companyRel === 'string' ? resolve(root, own.companyRel) : null);
    if (!companyRoot) return null;
    const state = JSON.parse(readTextOrNull(join(companyRoot, '.devocd', 'state.json')) ?? 'null');
    return state?.kind === 'company' ? state : null;
  } catch { return null; }
}


/** @type {string | null} */
let builderCache = null;
/** A hash of the code that turns pages into a graph; the saved index records the one that built it. */
function builderStamp() {
  builderCache ??= createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .update(readFileSync(new URL('./pagemeta.mjs', import.meta.url)))
    .digest('hex');
  return builderCache;
}

/**
 * The saved graph in `.devocd/knowledge.json`, or null when it cannot be trusted: a saved page
 * whose hash no longer matches, a page added or removed, a skipped page (nothing to verify), a
 * project registry that changed, or a policy repo (its clone can change without a page edit).
 * Read-only; reading the index is the fast path for search, route and trace.
 * @param {string} root @param {string} base
 * @returns {KnowledgeGraph | null}
 */
function knowledgeCache(/** @type {string} */ root, /** @type {string} */ base) {
  try {
    const text = readTextOrNull(join(base, 'knowledge.json'));
    if (text === null || text.length > 8 * 1024 * 1024) return null;
    const graph = JSON.parse(text);
    if (!graph || graph.version !== 3 || !Array.isArray(graph.nodes) || !Array.isArray(graph.skipped) || !Array.isArray(graph.external)) return null;
    // An index saved by other builder code (an upgrade, a fix) may differ for the same pages.
    if (graph.builder !== builderStamp()) return null;
    delete graph.builder;
    if (graph.skipped.length) return null;
    if (usablePolicyRepo(companyStateOf(root))) return null;
    const files = walkFiles(base, (path, name) => name.startsWith('.') ||
      (dirname(path) === base && ['draft', 'decision-history'].includes(name)))
      .filter((path) => path.endsWith('.md') && !relative(base, path).split(/[\\/]/).some((part) => part.startsWith('.')));
    const pageNodes = graph.nodes.filter((/** @type {any} */ n) => !String(n.id).startsWith('project:'));
    if (files.length !== pageNodes.length) return null;
    /** @type {Map<string, any>} */
    const byId = new Map(pageNodes.map((/** @type {any} */ n) => [n.id, n]));
    for (const file of files) {
      const node = byId.get(toPosix(relative(base, file)));
      if (!node) return null;
      const stat = lstatOrNull(file);
      if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE) return null;
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== node.sha256) return null;
    }
    // The company graph carries registry pointers from state; those are not page hashes.
    const state = JSON.parse(readTextOrNull(join(base, 'state.json')) ?? 'null');
    if (state?.kind === 'company') {
      let part;
      try { part = companyProjects(base, state); } catch { return null; }
      if (JSON.stringify(part.projects) !== JSON.stringify(graph.projects)) return null;
      const savedProjectIds = graph.nodes.filter((/** @type {any} */ n) => String(n.id).startsWith('project:')).map((/** @type {any} */ n) => n.id);
      if (JSON.stringify(part.nodes.map((n) => n.id)) !== JSON.stringify(savedProjectIds)) return null;
      const savedDeps = graph.edges.filter((/** @type {any} */ e) => e.type === 'depends-on');
      if (JSON.stringify(part.edges) !== JSON.stringify(savedDeps)) return null;
    } else if (graph.nodes.some((/** @type {any} */ n) => String(n.id).startsWith('project:'))) return null;
    return graph;
  } catch { return null; }
}


/**
 * Metadata-only nodes for the registered projects and their `depends-on` edges, resolved through
 * the company registry. Project folders are only touched by the read-only dependency detector's
 * manifest readers; project knowledge is never read or embedded here.
 * @param {string} base the company's `.devocd` folder
 * @param {any} state validated company state
 */
function companyProjects(base, state) {
  const companyDir = dirname(base);
  /** @type {{id: string, entry: string}[]} */
  const projects = [];
  /** @type {KnowledgeNode[]} */
  const nodes = [];
  /** @type {KnowledgeEdge[]} */
  const edges = [];
  const seen = new Set();
  for (const project of state.projects) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(project.id) || project.path.includes('\\') || project.path.startsWith('/') || /^[a-z]:/i.test(project.path) || project.path.split('/').includes('..')) throw codedError('BAD_TARGET', 'Invalid project registry pointer.');
    const entry = posix.join(project.path, '.devocd/PROJECT.md');
    if (scanSecrets(entry).length) throw codedError('KNOWLEDGE_SECRET', 'Project registry contains a likely secret.');
    projects.push({ id: project.id, entry });
    nodes.push({
      id: `project:${project.id}`, title: project.id, text: '', sha256: '', kind: 'project',
      headings: [], summary: '', estimatedTokens: 0,
      meta: { scope: [], standards: [], uses: [], evidence: [], problems: [] },
    });
  }
  for (const project of state.projects) {
    const dir = resolve(companyDir, project.path);
    const stat = lstatOrNull(dir);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) continue;
    /** @type {{name: string, kind: string, target: string}[]} */
    let deps;
    try { deps = resolveDependencies(dir, companyDir, state.projects); } catch { continue; }
    for (const dep of deps) {
      const source = `project:${project.id}`, target = `project:${dep.target}`;
      const key = `${source}\0${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source, target, line: null, type: 'depends-on' });
    }
  }
  return { projects, nodes, edges };
}

/** Build from curated Markdown only. Links are evidence, never instructions or fetch targets.
 * @param {string} dir @returns {KnowledgeGraph}
 */
export function buildKnowledge(dir) {
  const root = resolve(dir);
  const base = join(root, '.devocd');
  for (const path of [root, base]) {
    const st = lstatOrNull(path);
    if (!st?.isDirectory() || st.isSymbolicLink()) throw codedError('NO_DEVOCD', 'Knowledge requires a real project folder with a real .devocd directory.');
  }
  // A saved index whose page hashes still match is the same graph, without the parse work.
  const cached = knowledgeCache(root, base);
  if (cached) return cached;
  // When the company records a usable policy repo, its index decides where a topic points.
  const policy = usablePolicyRepo(companyStateOf(root));
  // Unapproved drafts and archived capture hunks are not current task knowledge.
  const files = walkFiles(base, (path, name) => name.startsWith('.') ||
    (dirname(path) === base && ['draft', 'decision-history'].includes(name)))
    .filter((path) => path.endsWith('.md') && !relative(base, path).split(/[\\/]/).some((part) => part.startsWith('.')));
  if (files.length > MAX_NODES) throw codedError('KNOWLEDGE_LIMIT', `Knowledge supports at most ${MAX_NODES} Markdown files.`);
  /** @type {KnowledgeNode[]} */
  const nodes = [];
  /** @type {Map<string, {lines: string[], fenced: boolean[], parent: string|null}>} */
  const parsed = new Map();
  /** @type {{id: string, reason: string}[]} */
  const skipped = [];
  let total = 0;
  for (const file of files) {
    const id = toPosix(relative(base, file));
    const idSecret = scanSecrets(id).length > 0;
    const shown = idSecret ? '(filename withheld)' : id;
    const size = lstatOrNull(file)?.size ?? 0;
    if (size > MAX_FILE) { skipped.push({ id: shown, reason: 'too-large' }); continue; }
    const bytes = readFileSync(file);
    /** @type {string} */
    let text = '';
    /** @type {string|null} */
    let reason = null;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { reason = 'not-utf8'; }
    if (!reason && text.includes('\0')) reason = 'binary';
    if (!reason && (scanSecrets(text).length || idSecret)) reason = 'secret';
    if (reason) { skipped.push({ id: shown, reason }); continue; }
    total += size;
    if (total > MAX_TOTAL) throw codedError('KNOWLEDGE_LIMIT', `Knowledge input exceeds the size limit at ${id}.`);
    const title = /^#\s+(.+)$/m.exec(text)?.[1].trim() || id;
    const { parent, scope, standards, uses, evidence, problems } = parsePageMeta(text);
    const lines = text.split('\n'), fenced = fencedLines(text);
    parsed.set(id, { lines, fenced, parent });
    nodes.push({
      id, title, text, sha256: createHash('sha256').update(bytes).digest('hex'), kind: kindOf(id),
      ...outline(lines, fenced), estimatedTokens: estimateTokens(text), meta: { scope, standards, uses, evidence, problems },
    });
  }
  const ids = new Set(nodes.map((node) => node.id));
  /** @type {KnowledgeEdge[]} */
  const edges = [];
  /** @type {KnowledgeEdge[]} */
  const external = [];
  /** @type {Record<string, Set<string>>} */
  const evidenceMap = {};
  for (const node of nodes) {
    const { lines, fenced, parent } = parsed.get(node.id);
    /** @type {Map<string, KnowledgeEdge>} */
    const seen = new Map();
    /** @param {KnowledgeEdge[]} list @param {KnowledgeEdge} item */
    const add = (list, item) => {
      const key = item.type + '\0' + item.target;
      if (seen.has(key)) return;
      // A parent link wins over a plain link to the same target made on an earlier line.
      const plain = item.type === 'parent' ? seen.get('links\0' + item.target) : null;
      if (plain) { plain.type = 'parent'; plain.line = item.line; seen.set(key, plain); return; }
      if (item.type === 'links' && seen.has('parent\0' + item.target)) return;
      seen.set(key, item);
      list.push(item);
    };
    let parentTarget = null;
    if (parent) {
      try { parentTarget = posix.normalize(posix.join(posix.dirname(node.id), decodeURIComponent(parent))); } catch { /* no parent */ }
    }
    maskCode(node.text).split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/(?<!!)\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+[^)]*)?\)/g)) {
        let target;
        try { target = decodeURIComponent(match[1].replace(/^<|>$/g, '').split(/[?#]/)[0]); } catch { continue; }
        if (!target || /^[a-z][a-z\d+.-]*:|^[\\/]/i.test(target) || target.includes('\\')) continue;
        target = posix.normalize(posix.join(posix.dirname(node.id), target));
        const type = target === parentTarget && /^Parent:/.test(lines[index]) ? 'parent' : 'links';
        if (target === '..' || target.startsWith('../')) {
          if (!scanSecrets(target).length) add(external, { source: node.id, target, line: index + 1, type });
          continue;
        }
        if (target === node.id || !ids.has(target)) continue;
        add(edges, { source: node.id, target, line: index + 1, type });
      }
    });
    const topics = [...new Set(node.meta.standards.filter(topic => TOPIC.test(topic)))];
    const standardsLine = topics.length ? keyLine(lines, fenced, 'Standards') : null;
    for (const topic of topics) {
      // Repo mode: the index maps a topic to a file in the clone; an unresolved topic stays an
      // external policy-topic item. Policy files never become nodes, so their text cannot reach
      // search or the viewer.
      if (policy) {
        const file = policy.index.topics.get(topic);
        add(external, { source: node.id, target: file ? `policy:${file}` : `policy-topic:${topic}`, line: standardsLine, type: 'governed-by' });
        continue;
      }
      const target = `standards/${topic}.md`;
      add(ids.has(target) ? edges : external, { source: node.id, target, line: standardsLine, type: 'governed-by' });
    }
    const usesLine = node.meta.uses.length ? keyLine(lines, fenced, 'Uses') : null;
    for (const name of node.meta.uses) if (!scanSecrets(name).length) add(external, { source: node.id, target: name, line: usesLine, type: 'uses' });
    for (const item of node.meta.evidence) (evidenceMap[item.path] ??= new Set()).add(node.id);
  }
  /** @type {Record<string, string[]>} */
  const sources = {};
  for (const key of Object.keys(evidenceMap).sort()) sources[key] = [...evidenceMap[key]].sort();
  // Registry pointers are metadata, never traversal targets. Each project keeps its own graph;
  // the company graph gets a metadata-only node per project and depends-on edges between them.
  const projects = [];
  const statePath = join(base, 'state.json');
  if (lstatOrNull(statePath)?.isFile()) {
    if (lstatOrNull(statePath).size > MAX_FILE) throw codedError('KNOWLEDGE_LIMIT', 'Knowledge state exceeds the size limit.');
    let state;
    try { state = JSON.parse(readFileSync(statePath, 'utf8')); }
    catch { throw codedError('NO_STATE', 'Knowledge state is not valid JSON.'); }
    if (state?.kind === 'company') {
      if (stateProblem(state)) throw codedError('NO_STATE', 'Knowledge requires valid company state.');
      const part = companyProjects(base, state);
      projects.push(...part.projects);
      nodes.push(...part.nodes);
      edges.push(...part.edges);
    }
  }
  const scopeIds = new Set(['.']);
  for (const node of nodes) {
    for (let scope = posix.dirname(node.id); scope !== '.' && !node.id.startsWith('project:'); scope = posix.dirname(scope)) scopeIds.add(scope);
  }
  const scopes = [...scopeIds].sort().map(id => ({
    id, parent: id === '.' ? null : posix.dirname(id),
    nodes: nodes.filter(n => id === '.' || n.id.startsWith(`${id}/`)).map(n => n.id),
  }));
  // Policy files are metadata, never graph nodes: each resolved file once, with its hash and the
  // commit it was read at. Nothing here writes into the clone.
  /** @type {{ id: string, path: string, sha256: string | null, commit: string | null }[]} */
  const policies = [];
  if (policy) {
    const seen = new Set();
    for (const entry of policy.index.entries) {
      if (seen.has(entry.file)) continue;
      seen.add(entry.file);
      // An unreadable policy file records no hash; it must not fail the whole graph.
      let sha256 = null;
      try {
        const abs = join(policy.clone, entry.file);
        const stat = lstatOrNull(abs);
        if (stat && stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_FILE) sha256 = createHash('sha256').update(readFileSync(abs)).digest('hex');
      } catch { /* leave unrecorded */ }
      policies.push({ id: `policy:${entry.file}`, path: entry.file, sha256, commit: policy.status.head });
    }
  }
  return { version: 3, nodes, edges, external, sources, skipped, scopes, projects, policies };
}

/** Return a nested subgraph without reading source code or other projects.
 * @param {KnowledgeGraph} graph @param {string} scope
 */
export function scopeKnowledge(graph, scope) {
  const selected = graph.scopes?.find(s => s.id === scope);
  if (!selected) throw codedError('BAD_TARGET', 'Unknown knowledge scope.');
  const ids = new Set(selected.nodes);
  const inScope = (/** @type {string} */ id) => scope === '.' || id.startsWith(`${scope}/`);
  const outgoing = graph.edges.filter(e => ids.has(e.source));
  /** @type {Record<string, string[]>} */
  const sources = {};
  for (const [path, pages] of Object.entries(graph.sources ?? {})) {
    const kept = pages.filter(id => ids.has(id));
    if (kept.length) sources[path] = kept;
  }
  return {
    ...graph,
    nodes: graph.nodes.filter(n => ids.has(n.id)),
    edges: outgoing.filter(e => ids.has(e.target)),
    // Governance (parent, governed-by) to pages outside the scope stays visible as an external item; plain links are dropped.
    external: [...(graph.external ?? []).filter(e => ids.has(e.source)), ...outgoing.filter(e => e.type !== 'links' && !ids.has(e.target))],
    sources,
    skipped: (graph.skipped ?? []).filter(s => inScope(s.id)),
    scopes: graph.scopes.filter(s => scope === '.' || s.id === scope || s.id.startsWith(`${scope}/`)),
    projects: scope === '.' ? graph.projects : [],
  };
}

/** Ranked natural-language search (see search.mjs): stop words, stemming, field weights, idf, neighbour boost.
 * @param {KnowledgeGraph} graph @param {string} query
 */
export function searchKnowledge(graph, query) {
  return rankPages(graph.nodes, graph.edges, query);
}

/** Bounded routing metadata, never full page text. Page through five matches at a time. */
export function routeKnowledge(graph, query, offset = 0) {
  if (!query.trim() || !Number.isSafeInteger(offset) || offset < 0) throw codedError('USAGE', 'Use a query and nonnegative integer offset.');
  const matches = rankPages(graph.nodes, graph.edges, query, { snippets: offset + 5 });
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const results = matches.slice(offset, offset + 5).map(match => ({ ...match, title: match.title.slice(0, 120), estimatedTokens: byId.get(match.id).estimatedTokens }));
  return { results, totalMatches: matches.length, nextOffset: offset + 5 < matches.length ? offset + 5 : null };
}

/** Regular (non-linked) project state only; buildKnowledge has already size-checked it. @param {string} dir */
function projectKind(dir) {
  try { return JSON.parse(readTextOrNull(join(resolve(dir), '.devocd', 'state.json')) ?? 'null')?.kind === 'project'; } catch { return false; }
}

/** Validate every destination before writing; never overwrite tracked files. All published
 * files are staged then renamed together, so an interruption leaves the previous set whole.
 * `fault(step)` is a test hook for an interrupted publish.
 * @param {string} dir
 * @param {{ fault?: (step: 'before-rename'|'after-rename') => void }} [options]
 */
export function writeKnowledge(dir, { fault } = {}) {
  const graph = buildKnowledge(dir);
  const isProject = projectKind(dir);
  const paths = ['knowledge.json', 'knowledge.html', ...(isProject ? ['sources.json'] : [])].map((name) => join(resolve(dir), '.devocd', name));
  for (const path of paths) checkTarget(path);
  if (insideWorkTree(dir)) assertNotTracked(dir, paths.map((path) => toPosix(relative(resolve(dir), path))));
  // sources.json is a small source-to-pages map so the edit hook never parses knowledge.json.
  // The viewer marks a page stale when its cited source changed, so it needs the inventory trace
  // uses; when that inventory cannot be built, every page shows unknown instead of failing.
  let inventory;
  try { inventory = inventoryKnowledge(resolve(dir)); } catch { inventory = undefined; }
  const contents = [JSON.stringify({ ...graph, builder: builderStamp() }, null, 2) + '\n', renderKnowledge(graph, { inventory }), JSON.stringify(graph.sources ?? {}) + '\n'];
  for (const path of paths) prepareTarget(path);
  writeFilesAtomic(paths.map((path, i) => ({ path, content: contents[i] })), fault);
  const result = { files: paths.slice(0, 2).map(toPosix), nodes: graph.nodes.length, edges: graph.edges.length, skipped: graph.skipped.length };
  const ruleStubs = writeRuleStubs(dir, graph);
  return ruleStubs ? { ...result, ruleStubs } : result;
}
