// Benchmark the full load pipeline against a real GEDCOM file:
//   npx vite-node scripts/bench-parse.mts -- "C:\path\to\file.ged"
import { readFileSync } from 'node:fs';
import { parseGedcomBuffer, summarize } from '../src/gedcom/parse';
import { decodeGraph, encodeGraph } from '../src/gedcom/transfer';
import { pickDefaultFocus } from '../src/graph/traversal';
import { computeLayout } from '../src/layout/layout';

const path = process.argv[2];
if (!path) {
  console.error('Usage: npx vite-node scripts/bench-parse.mts -- <file.ged>');
  process.exit(1);
}
const buf = readFileSync(path);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
console.log(`file: ${(ab.byteLength / 1024 / 1024).toFixed(1)} MB`);

const step = (label: string, t: number) =>
  console.log(`${label}: ${((performance.now() - t) / 1000).toFixed(2)}s`);

let t = performance.now();
const graph = parseGedcomBuffer(ab);
step('parse+link', t);
console.log(summarize(graph, path, 0));

t = performance.now();
const focusId = pickDefaultFocus(graph)!;
step('pickDefaultFocus', t);
console.log('focus:', focusId);

t = performance.now();
const { transfer } = encodeGraph(graph);
step('encode', t);
console.log(`transfer text: ${(transfer.text.length / 1024 / 1024).toFixed(1)} M chars`);

t = performance.now();
const decoded = await decodeGraph(transfer);
step('decode (chunked)', t);
console.log('decoded sizes:', decoded.persons.size, decoded.families.size);

t = performance.now();
const direct = computeLayout({ graph: decoded, focusId, expandedIds: [], mode: 'direct' });
step('layout mode=direct', t);
console.log('direct nodes:', direct.nodes.length);

t = performance.now();
const full = computeLayout({ graph: decoded, focusId, expandedIds: [], mode: 'full' });
step('layout mode=full', t);
console.log('full nodes:', full.nodes.length);

console.log(`heap used: ${(process.memoryUsage().heapUsed / 1024 / 1024).toFixed(0)} MB`);
