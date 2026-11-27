import { parseGedcomBuffer, summarize } from './parse';
import { encodeGraph } from './transfer';
import { pickDefaultFocus } from '../graph/traversal';
import type { WorkerRequest, WorkerResponse } from '../types';

const ctx = self as unknown as {
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
};

// The worker owns the overall progress fractions up to the point where the
// main thread takes over decoding: parse+link 0→0.6, focus pick ~0.62,
// encode 0.65→0.8. The main thread maps its decode onto 0.8→1.
const PARSE_END = 0.6;
const ENCODE_START = 0.65;
const ENCODE_END = 0.8;

ctx.onmessage = (ev) => {
  const { buffer, fileName } = ev.data;
  try {
    const t0 = performance.now();
    // The parser can invoke the callback thousands of times per second;
    // throttle to keep the main thread from drowning in messages. Stage
    // changes always go through so labels never appear stale.
    let lastPost = 0;
    let lastStage = '';
    const report = (stage: string, progress: number | null) => {
      const now = performance.now();
      if (stage === lastStage && now - lastPost < 50) return;
      lastPost = now;
      lastStage = stage;
      ctx.postMessage({ type: 'progress', stage, progress });
    };
    report('Decoding file…', 0);
    const graph = parseGedcomBuffer(buffer, (stage, progress) =>
      report(stage, progress === null ? null : progress * PARSE_END),
    );
    const summary = summarize(graph, fileName, Math.round(performance.now() - t0));

    report('Choosing a starting person…', PARSE_END + 0.02);
    const focusId = pickDefaultFocus(graph);

    const { transfer, buffers } = encodeGraph(graph, (f) =>
      report('Packing data…', ENCODE_START + f * (ENCODE_END - ENCODE_START)),
    );
    ctx.postMessage({ type: 'done', graph: transfer, summary, focusId }, buffers);
  } catch (err) {
    ctx.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'Failed to parse GEDCOM file',
    });
  }
};
