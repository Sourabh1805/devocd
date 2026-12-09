// T8: golden retrieval questions. Each must point at its page in the top 3 for search and route,
// and at the same page for trace. The fixture is fixed, so a ranking drift is a visible regression.
import { workspace } from '../helpers/workspace.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTree } from '../helpers/tree.mjs';
import { buildKnowledge, searchKnowledge, routeKnowledge } from '../../scripts/lib/knowledge.mjs';
import { traceKnowledge } from '../../scripts/lib/trace.mjs';

function fixture(t) {
  const root = workspace(t).root;
  makeTree(root, {
    '.devocd/PROJECT.md': '# Project\nSystem overview: [events](code/events.md), [discounts](code/discounts.md).\n',
    '.devocd/code/events.md': '# Event handling\nEND events are ignored by the dispatcher; the run ends on its last START event.\n',
    '.devocd/flows/folder-move.md': '# Moving a folder\nMoving a folder can lose state: the registry pointer still names the old path. Re-register after a move.\n',
    '.devocd/code/discounts.md': '# Discounts\nNormal discounts fail when the charge type is missing from ChargeKind.\n',
    '.devocd/guides/retries.md': '# Retries\nRetry a payment twice before failing it.\n',
    '.devocd/guides/testing.md': '# Tests\nRun the unit tests for a change.\n',
    // Near misses: each shares words with one question, so only a real ranking puts the target first.
    '.devocd/guides/event-log.md': '# Event log\nEvents are written to the log; START and END markers frame each run.\n',
    '.devocd/flows/folder-sync.md': '# Folder sync\nSyncing a folder keeps its state in the registry.\n',
    '.devocd/code/charges.md': '# Charges\nA charge type names how a discount is billed.\n',
  });
  return root;
}

const CASES = [
  { query: 'why are END events ignored', page: 'code/events.md' },
  { query: 'can moving a folder lose state', page: 'flows/folder-move.md' },
  { query: 'why do normal discounts fail', page: 'code/discounts.md' },
];

for (const c of CASES) {
  test(`retrieval: ${c.query}`, t => {
    const root = fixture(t);
    const graph = buildKnowledge(root);
    const search = searchKnowledge(graph, c.query).slice(0, 3).map((r) => r.id);
    assert.equal(search[0], c.page, `search first: ${JSON.stringify(search)}`);
    const route = routeKnowledge(graph, c.query).results.slice(0, 3).map((r) => r.id);
    assert.equal(route[0], c.page, `route first: ${JSON.stringify(route)}`);
    const trace = traceKnowledge(root, c.query);
    assert.equal(trace.leaf?.id, c.page, `trace leaf: ${trace.leaf?.id}`);
  });
}
