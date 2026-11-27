// Pipeline smoke/perf check on the generated 5k sample (no browser needed):
// parse → pick focus → layout → expand a spouse → collapse sanity.
// Run: npx tsx scripts/smoke.mts
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGedcomBuffer, summarize } from '../src/gedcom/parse';
import { pickDefaultFocus } from '../src/graph/traversal';
import { detectPedigreeCollapse } from '../src/graph/collapse';
import { relationshipLabel } from '../src/graph/relationship';
import { computeLayout } from '../src/layout/layout';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bytes = readFileSync(join(root, 'public', 'samples', 'sample-5000.ged'));
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

let t0 = performance.now();
const graph = parseGedcomBuffer(buffer);
const parseMs = performance.now() - t0;
console.log('parse:', `${parseMs.toFixed(0)}ms`, JSON.stringify(summarize(graph, 'sample-5000.ged', Math.round(parseMs))));

const focusId = pickDefaultFocus(graph)!;
console.log('focus:', focusId, graph.persons.get(focusId)?.name);

t0 = performance.now();
const layout = computeLayout({ graph, focusId, expandedSpouses: [] });
const layoutMs = performance.now() - t0;
console.log('layout:', `${layoutMs.toFixed(0)}ms`, 'nodes:', layout.nodes.length, 'edges:', layout.edges.length);

let bad = 0;
const seen = new Set<string>();
for (const n of layout.nodes) {
  if (!isFinite(n.x) || !isFinite(n.y)) bad++;
  if (seen.has(n.key)) bad++;
  seen.add(n.key);
}
console.log('bad nodes:', bad, 'bounds:', JSON.stringify(layout.bounds));

const rows = new Map<number, number[]>();
for (const n of layout.nodes) {
  const arr = rows.get(n.y) ?? [];
  arr.push(n.x);
  rows.set(n.y, arr);
}
let overlaps = 0;
for (const xs of rows.values()) {
  xs.sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] < 189) overlaps++;
}
console.log('row overlaps:', overlaps);

const collapse = detectPedigreeCollapse(graph, focusId);
const ghosts = layout.nodes.filter((n) => n.ghost).length;
const merged = layout.nodes.filter((n) => !n.ghost && (n.pathCount ?? 0) >= 2).length;
console.log('multi-path ancestors:', collapse.size, '| ghosts:', ghosts, '| merged shown:', merged);

// make sure collapse is detectable *somewhere* in this file (descendants of cousin marriages)
let collapseHits = 0;
let exampleFocus: string | null = null;
for (const id of graph.persons.keys()) {
  const c = detectPedigreeCollapse(graph, id);
  if (c.size > 0) {
    collapseHits++;
    if (!exampleFocus) exampleFocus = id;
  }
}
console.log(`people with pedigree collapse in their ancestry: ${collapseHits}`, exampleFocus ? `(e.g. ${exampleFocus})` : '');
if (exampleFocus) {
  const l3 = computeLayout({ graph, focusId: exampleFocus, expandedSpouses: [] });
  const g3 = l3.nodes.filter((n) => n.ghost).length;
  const m3 = l3.nodes.filter((n) => !n.ghost && (n.pathCount ?? 0) >= 2).length;
  console.log(`layout from ${exampleFocus}: ghosts ${g3}, merged collapse nodes ${m3}`);
}

const expandable = layout.nodes.find((n) => n.expandable);
if (expandable) {
  t0 = performance.now();
  const l2 = computeLayout({ graph, focusId, expandedSpouses: [expandable.personId] });
  const inlaws = l2.nodes.filter((n) => n.role === 'inlaw').length;
  console.log(
    `expand ${expandable.personId}: relayout ${(performance.now() - t0).toFixed(0)}ms,`,
    `nodes ${layout.nodes.length} → ${l2.nodes.length}, in-laws added: ${inlaws},`,
    `bands: ${new Set(l2.nodes.map((n) => n.band)).size}`,
  );
} else {
  console.log('WARNING: no expandable spouse found');
}

const someIds = [...graph.persons.keys()].slice(0, 2000);
t0 = performance.now();
const labels = new Map<string, number>();
for (const id of someIds) {
  const l = relationshipLabel(graph, focusId, id);
  labels.set(l, (labels.get(l) ?? 0) + 1);
}
console.log(`relationship labels for 2000 people: ${(performance.now() - t0).toFixed(0)}ms`);
console.log('sample:', [...labels.entries()].slice(0, 10).map(([k, v]) => `${k}:${v}`).join(', '));
