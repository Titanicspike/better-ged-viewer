import type { Graph, Sex } from '../types';
import {
  ancestorDepths,
  bloodRelatives,
  childrenOf,
  parentsOf,
  siblingsOf,
  spousesOf,
} from '../graph/traversal';
import { detectPedigreeCollapse } from '../graph/collapse';

export const CARD_W = 160;
export const CARD_H = 320;
export const GAP_X = 34;
export const COUPLE_GAP = 14;
export const ROW_H = 520;
export const JUNCTION_DROP = 16;
export const BAND_GAP = 260;
/** Horizontal distance beyond which converging pedigree-collapse lines get duplicated ghost nodes. */
export const COLLAPSE_SPLIT_DISTANCE = 2400;

export type NodeRole = 'blood' | 'spouse' | 'inlaw';

/**
 * What a direct-mode expansion reveals. `parents`: the person's parents.
 * `siblings`: their siblings and the siblings' spouses. `children`: their own
 * spouses, their children, and the children's spouses.
 */
export type ExpandKind = 'parents' | 'siblings' | 'children';
export const EXPAND_KINDS: readonly ExpandKind[] = ['parents', 'siblings', 'children'];

export interface DirectExpansion {
  id: string;
  kind: ExpandKind;
}

export interface ExpandChip {
  kind: ExpandKind;
  /** the user expanded this kind for this person — the chip collapses it */
  expanded: boolean;
}

export interface PlacedNode {
  /** personId for the primary occurrence, `${personId}~gN` for ghost duplicates */
  key: string;
  personId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  gen: number;
  band: number;
  role: NodeRole;
  /** full mode: shows an expand/collapse chip — a spouse with a hidden family of origin */
  expandable: boolean;
  expanded: boolean;
  /**
   * direct mode: one toggle per relative kind (parents / siblings / children)
   * that this person can reveal or hide. Absent or empty when there is none.
   */
  expandChips?: ExpandChip[];
  ghost: boolean;
  /** all visual occurrences of this person, in cycle order (set when > 1) */
  dupKeys?: string[];
  /** pedigree-collapse path multiplicity (≥ 2 when this person is reached via multiple lines) */
  pathCount?: number;
}

export interface LayoutEdge {
  kind: 'couple' | 'child';
  points: [number, number][];
}

export interface LayoutResult {
  nodes: PlacedNode[];
  edges: LayoutEdge[];
  byKey: Map<string, PlacedNode>;
  /** person id → keys of every visual occurrence */
  keysByPerson: Map<string, string[]>;
  /** junction dots to render (couple connectors) */
  junctions: [number, number][];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * How the chart grows around the focus. `full` shows every blood relative at
 * once, with spouses expandable into their own families. `direct` starts with
 * the focus's immediate family only — parents, siblings and their spouses,
 * children and their spouses — and every shown person can be expanded to
 * reveal *their* immediate family in turn. `male-line` / `female-line` show a
 * single descent line: the focus and their descendants reached through
 * same-sex links only (sons of sons, or daughters of daughters), optionally
 * with the line members' spouses. `ancestors` is the pedigree chart: every
 * ancestor of the focus, plus the focus's own spouse(s) and children — no
 * collateral kin at all.
 */
export type ExpandMode = 'full' | 'direct' | 'male-line' | 'female-line' | 'ancestors';

/**
 * Modes whose membership is fully determined by the focus: there is nothing to
 * expand, since revealing a hidden relative would contradict the mode.
 */
export function isClosedMode(mode: ExpandMode): boolean {
  return mode === 'male-line' || mode === 'female-line' || mode === 'ancestors';
}

/** The sex a line mode descends through, or null for the non-line modes. */
export function lineSexOf(mode: ExpandMode): Sex | null {
  if (mode === 'male-line') return 'M';
  if (mode === 'female-line') return 'F';
  return null;
}

export interface LayoutInput {
  graph: Graph;
  focusId: string;
  /**
   * `full` mode only: spouses whose family of origin is shown, in expansion
   * order.
   */
  expandedIds: readonly string[];
  /** `direct` mode only: which kinds of relatives each person has revealed. */
  directExpansions?: readonly DirectExpansion[];
  mode?: ExpandMode;
  /** line modes only: also show the spouses of the people on the line */
  lineSpouses?: boolean;
  /** Split shared relatives into separate visual occurrences. */
  traditionalTree?: boolean;
}

interface Block {
  members: string[];
  width: number;
  x: number; // center
  order: number;
}

interface WorkNode {
  id: string;
  gen: number;
  band: number;
  role: NodeRole;
  discovery: number;
  x: number;
  y: number;
}

const emptyBounds = { minX: -400, minY: -300, maxX: 400, maxY: 300 };

/**
 * Left-to-right precedence within a couple: men left of women, with unknown
 * sex between them so the order stays total and stable either way.
 */
const SEX_ORDER: Record<Sex, number> = { M: 0, U: 1, F: 2 };

export function computeLayout(input: LayoutInput): LayoutResult {
  const { graph: g, focusId } = input;
  if (!g.persons.has(focusId)) {
    return { nodes: [], edges: [], byKey: new Map(), keysByPerson: new Map(), junctions: [], bounds: emptyBounds };
  }

  // ---- 1. Membership -------------------------------------------------------
  // `full`: main blood band + expanded in-law bands.
  // `direct`: one band grown person by person from the focus's immediate
  // family; each expansion adds that person's immediate family.
  // `male-line` / `female-line`: one band holding a single descent line.
  const mode = input.mode ?? 'full';
  const lineSex = lineSexOf(mode);
  const bandOf = new Map<string, number>();
  const roleOf = new Map<string, NodeRole>();
  const bandAnchor = new Map<number, string>(); // band -> anchoring spouse

  let nextBand = 1;
  const expandedSet = new Set<string>();
  /** direct mode: kinds of relatives each person has revealed (the focus: all) */
  const directKinds = new Map<string, Set<ExpandKind>>();

  if (lineSex) {
    // Descent through same-sex links only — the classic patriline/matriline
    // chart. The focus always anchors the line whatever their own sex; from
    // there only children of `lineSex` continue it, so a man's daughters (and
    // everyone below them) are out of the chart in male-line mode. Following
    // *every* male descendant instead — daughters' sons included — would draw
    // a chart whose lines cannot connect, since the linking generation is
    // hidden.
    bandOf.set(focusId, 0);
    roleOf.set(focusId, 'blood');
    const line = [focusId];
    for (let i = 0; i < line.length; i++) {
      for (const c of childrenOf(g, line[i])) {
        if (bandOf.has(c) || g.persons.get(c)?.sex !== lineSex) continue;
        bandOf.set(c, 0);
        roleOf.set(c, 'blood');
        line.push(c);
      }
    }
    if (input.lineSpouses ?? true) {
      // after the whole line is known, so a line member who also married into
      // it keeps their blood role
      for (const id of line) {
        for (const s of spousesOf(g, id)) {
          if (bandOf.has(s)) continue;
          bandOf.set(s, 0);
          roleOf.set(s, 'spouse');
        }
      }
    }
  } else if (mode === 'ancestors') {
    // Pedigree chart: the whole ancestor cone, and from the focus only their
    // own spouse(s) and children. Every ancestor couple is included by
    // definition (both partners of a child-of family are parents), so no
    // separate spouse pass is needed above the focus — an ancestor's *other*
    // marriages, and every collateral branch, stay out.
    for (const id of ancestorDepths(g, focusId).keys()) {
      bandOf.set(id, 0);
      roleOf.set(id, 'blood');
    }
    for (const s of spousesOf(g, focusId)) {
      if (bandOf.has(s)) continue;
      bandOf.set(s, 0);
      roleOf.set(s, 'spouse');
    }
    for (const c of childrenOf(g, focusId)) {
      if (bandOf.has(c)) continue;
      bandOf.set(c, 0);
      roleOf.set(c, 'blood');
    }
  } else if (mode === 'direct') {
    const addPerson = (id: string, role: NodeRole) => {
      if (!bandOf.has(id)) {
        bandOf.set(id, 0);
        roleOf.set(id, role);
      }
    };
    const reveal = (id: string, kind: ExpandKind) => {
      // relatives of the focus's kin stay blood; relatives revealed through a
      // spouse are in-laws
      const kin: NodeRole = roleOf.get(id) === 'blood' ? 'blood' : 'inlaw';
      if (kind === 'parents') {
        for (const p of parentsOf(g, id)) addPerson(p, kin);
      } else if (kind === 'siblings') {
        for (const sib of siblingsOf(g, id)) {
          addPerson(sib, kin);
          for (const s of spousesOf(g, sib)) addPerson(s, 'spouse');
        }
      } else {
        for (const s of spousesOf(g, id)) addPerson(s, 'spouse');
        for (const c of childrenOf(g, id)) {
          addPerson(c, kin);
          for (const s of spousesOf(g, c)) addPerson(s, 'spouse');
        }
      }
      let kinds = directKinds.get(id);
      if (!kinds) directKinds.set(id, (kinds = new Set()));
      kinds.add(kind);
    };
    addPerson(focusId, 'blood');
    expandedSet.add(focusId);
    for (const kind of EXPAND_KINDS) reveal(focusId, kind);
    // Apply expansions until nothing changes: an expansion of someone who is
    // only reachable through a *later* expansion still takes effect, and ones
    // whose person is not shown at all (stale) are ignored.
    let pending = (input.directExpansions ?? []).filter(
      (e) => !directKinds.get(e.id)?.has(e.kind),
    );
    for (let progress = true; progress && pending.length > 0; ) {
      progress = false;
      const rest: DirectExpansion[] = [];
      for (const e of pending) {
        if (directKinds.get(e.id)?.has(e.kind)) continue; // duplicate
        if (!bandOf.has(e.id)) {
          rest.push(e);
          continue;
        }
        reveal(e.id, e.kind);
        expandedSet.add(e.id);
        progress = true;
      }
      pending = rest;
    }
  } else {
    const blood = bloodRelatives(g, focusId);
    for (const id of blood) {
      bandOf.set(id, 0);
      roleOf.set(id, 'blood');
    }

    const attachSpouses = (band: number) => {
      const members = [...bandOf.entries()].filter(([, b]) => b === band).map(([id]) => id);
      for (const id of members) {
        for (const s of spousesOf(g, id)) {
          if (!bandOf.has(s)) {
            bandOf.set(s, band);
            roleOf.set(s, 'spouse');
          }
        }
      }
    };
    attachSpouses(0);

    for (const spouseId of input.expandedIds) {
      if (roleOf.get(spouseId) !== 'spouse') continue; // stale entry or not visible yet
      // The spouse's own blood family: ancestors, siblings, nieces/nephews,
      // cousins — including all of their descendants — plus any of the spouse's
      // own children hidden from the main band (e.g. from another marriage),
      // and the spouse's other partners so those children aren't orphaned.
      const origin = bloodRelatives(g, spouseId);
      const fresh = [...origin].filter((id) => !bandOf.has(id));
      const otherPartners = spousesOf(g, spouseId).filter((id) => !bandOf.has(id));
      if (fresh.length === 0 && otherPartners.length === 0) continue;
      const band = nextBand++;
      for (const id of fresh) {
        bandOf.set(id, band);
        roleOf.set(id, 'inlaw');
      }
      for (const id of otherPartners) {
        bandOf.set(id, band);
        roleOf.set(id, 'spouse');
      }
      bandAnchor.set(band, spouseId);
      attachSpouses(band);
      expandedSet.add(spouseId);
    }
  }

  if (input.traditionalTree) {
    return traditionalLayout(input, bandOf, roleOf, expandedSet, directKinds);
  }

  // ---- 1b. Pedigree positions of ancestors --------------------------------
  // Every ancestor of a band's seed person (the focus, or the anchoring spouse
  // of an in-law band) gets a value in (0, 1): the seed sits at 0.5, the
  // father's line halves toward 0, the mother's toward 1 — the classic
  // pedigree-chart order. These values pick the left-to-right order of
  // ancestor branches so lines don't weave between paternal and maternal kin.
  const ancVal = new Map<string, number>();
  const seedAncestors = (seedId: string) => {
    if (ancVal.has(seedId)) return;
    ancVal.set(seedId, 0.5);
    const depth = new Map<string, number>([[seedId, 0]]);
    const queue = [seedId];
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      const d = depth.get(cur)!;
      const v = ancVal.get(cur)!;
      for (const fid of g.persons.get(cur)?.childOfFamilies ?? []) {
        const fam = g.families.get(fid);
        if (!fam) continue;
        // father's line halves toward 0, mother's toward 1 — so the parent
        // ordered first must be the father. GEDCOM usually lists HUSB first,
        // but not always; sex decides it, with the recorded order breaking
        // ties (same-sex or unrecorded partners).
        sortedBySex(g, fam.partners).forEach((p, idx) => {
          if (!bandOf.has(p) || ancVal.has(p)) return;
          ancVal.set(p, v + (idx === 0 ? -1 : 1) * 2 ** -(d + 2));
          depth.set(p, d + 1);
          queue.push(p);
        });
      }
    }
  };
  seedAncestors(focusId);
  for (let b = 1; b < nextBand; b++) {
    const anchor = bandAnchor.get(b);
    if (anchor) seedAncestors(anchor);
  }

  // ---- 2. Generation ranks: BFS from focus, minimum distance --------------
  // Ancestors get negative ranks, descendants positive; spouses share ranks.
  const gen = new Map<string, number>([[focusId, 0]]);
  const discovery = new Map<string, number>([[focusId, 0]]);
  {
    const queue = [focusId];
    let disc = 1;
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      const gcur = gen.get(cur)!;
      const visit = (id: string, gval: number) => {
        if (bandOf.has(id) && !gen.has(id)) {
          gen.set(id, gval);
          discovery.set(id, disc++);
          queue.push(id);
        }
      };
      for (const p of parentsOf(g, cur)) visit(p, gcur - 1);
      // siblings share the rank directly, so they stay reachable even when
      // the connecting parents aren't shown (possible in direct mode)
      for (const sib of siblingsOf(g, cur)) visit(sib, gcur);
      for (const fid of g.persons.get(cur)?.spouseOfFamilies ?? []) {
        const fam = g.families.get(fid);
        if (!fam) continue;
        for (const s of fam.partners) if (s !== cur) visit(s, gcur);
        for (const c of fam.children) visit(c, gcur + 1);
      }
    }
  }

  // ---- 3. Rows and couple blocks per band ---------------------------------
  const work = new Map<string, WorkNode>();
  for (const [id, band] of bandOf) {
    const gval = gen.get(id);
    if (gval === undefined) continue; // unreachable safety net
    work.set(id, {
      id,
      gen: gval,
      band,
      role: roleOf.get(id) ?? 'blood',
      discovery: discovery.get(id) ?? 0,
      x: 0,
      y: gval * ROW_H,
    });
  }

  // rows[band] = Map<gen, Block[]>
  const bandCount = nextBand;
  const rowsPerBand: Map<number, Block[]>[] = [];
  for (let b = 0; b < bandCount; b++) rowsPerBand.push(new Map());

  {
    // bucket members by (band, gen)
    const cells = new Map<string, string[]>();
    for (const n of work.values()) {
      const key = `${n.band}|${n.gen}`;
      let arr = cells.get(key);
      if (!arr) cells.set(key, (arr = []));
      arr.push(n.id);
    }
    for (const [key, ids] of cells) {
      const [bandStr, genStr] = key.split('|');
      const band = Number(bandStr);
      const gval = Number(genStr);
      ids.sort((a, b) => work.get(a)!.discovery - work.get(b)!.discovery);

      // chain spouses in the same cell into blocks
      const inCell = new Set(ids);
      const used = new Set<string>();
      const blocks: Block[] = [];
      for (const id of ids) {
        if (used.has(id)) continue;
        const chain = [id];
        used.add(id);
        // Grow the chain outward through spouse links inside this cell,
        // extending rightward first so that a plain couple comes out in the
        // order it was discovered in (growing left first would reverse every
        // couple, since a one-person chain is its own left end).
        let grew = true;
        while (grew) {
          grew = false;
          for (const side of [1, -1] as const) {
            const end = side === 1 ? chain[chain.length - 1] : chain[0];
            for (const s of spousesOf(g, end)) {
              if (inCell.has(s) && !used.has(s)) {
                if (side === 1) chain.push(s);
                else chain.unshift(s);
                used.add(s);
                grew = true;
                break;
              }
            }
            if (grew) break;
          }
        }
        // Men left of women. A chain is built from spouse adjacency, so the
        // only rearrangement that preserves it is flipping the whole thing —
        // enough for the common couple, and for a chain like wife–husband–wife
        // it correctly leaves the ends alone.
        if (sexRank(g, chain[0]) > sexRank(g, chain[chain.length - 1])) chain.reverse();

        blocks.push({
          members: chain,
          width: chain.length * CARD_W + (chain.length - 1) * COUPLE_GAP,
          x: 0,
          order: Math.min(...chain.map((m) => work.get(m)!.discovery)),
        });
      }
      blocks.sort((a, b) => a.order - b.order);
      rowsPerBand[band].set(gval, blocks);
    }
  }

  // ---- 4. Per-band ordering (barycenter) + coordinate relaxation ----------
  for (let b = 0; b < bandCount; b++) {
    const rows = rowsPerBand[b];
    if (rows.size === 0) continue;
    const gens = [...rows.keys()].sort((x, y) => x - y);

    // -- initial ordering: genealogical walk of the block forest ------------
    // Sorting every row by the emission sequence below starts the ordering
    // phase nearly planar; discovery-order seeding (the old start)
    // interleaved far-apart branches, which the local barycenter/transpose
    // polish could never untangle on large trees.
    {
      const blockOf = new Map<string, Block>();
      const genOfBlock = new Map<Block, number>();
      for (const gv of gens) {
        for (const blk of rows.get(gv)!) {
          genOfBlock.set(blk, gv);
          for (const m of blk.members) blockOf.set(m, blk);
        }
      }
      const isAncBlock = (blk: Block): boolean => blk.members.some((m) => ancVal.has(m));
      const blockSeq = new Map<Block, number>();
      let counter = 0;

      /** child blocks strictly below, in birth order */
      const childBlocksOf = (blk: Block): Block[] => {
        const entries: { blk: Block; year: number; idx: number }[] = [];
        const seen = new Set<Block>([blk]);
        for (const m of blk.members) {
          for (const fid of g.persons.get(m)?.spouseOfFamilies ?? []) {
            const fam = g.families.get(fid);
            if (!fam) continue;
            fam.children.forEach((c, idx) => {
              const cb = blockOf.get(c);
              if (!cb || seen.has(cb) || genOfBlock.get(cb)! <= genOfBlock.get(blk)!) return;
              seen.add(cb);
              entries.push({
                blk: cb,
                year: g.persons.get(c)?.birth?.year ?? Number.MAX_SAFE_INTEGER,
                idx,
              });
            });
          }
        }
        entries.sort((a, bb) => a.year - bb.year || a.idx - bb.idx);
        return entries.map((e) => e.blk);
      };

      const seqIt = (blk: Block) => {
        if (!blockSeq.has(blk)) blockSeq.set(blk, counter++);
      };
      /** DFS a non-ancestor descendant subtree: contiguous sequence */
      const visitSub = (blk: Block) => {
        if (blockSeq.has(blk)) return;
        blockSeq.set(blk, counter++);
        for (const cb of childBlocksOf(blk)) {
          if (!isAncBlock(cb)) visitSub(cb);
        }
      };
      /** the children of an ancestor couple that don't continue the line */
      const collatsOf = (P: Block) => {
        for (const cb of childBlocksOf(P)) {
          if (!isAncBlock(cb)) visitSub(cb);
        }
      };
      /** the couples holding the parents of K's leftmost / rightmost ancestor */
      const ancParentsOf = (K: Block): [Block | undefined, Block | undefined] => {
        const mems = K.members
          .filter((m) => ancVal.has(m))
          .sort((a, bb) => ancVal.get(a)! - ancVal.get(bb)!);
        let L: Block | undefined;
        let R: Block | undefined;
        for (const m of mems) {
          for (const p of parentsOf(g, m)) {
            const pb = blockOf.get(p);
            if (!pb || pb === K || genOfBlock.get(pb)! >= genOfBlock.get(K)! || !isAncBlock(pb)) continue;
            if (!L) L = pb;
            else if (pb !== L && !R) R = pb;
          }
        }
        return [L, R];
      };

      // Walk of the ancestor lattice, fathers' lines left of mothers'. Each
      // couple emits its parents' lattices and their collateral children
      // (siblings of its own members) — the classic chart: collateral kin
      // just outside the couple they branch from, cousins beside their
      // parents. Every subtree is emitted contiguously, so per-row sequence
      // order starts the ordering phase nearly planar. A couple's own slot
      // goes at the end of its wing's emission on the side facing the focus —
      // its children hang toward the middle of the chart, and the isotonic
      // coordinate passes can only center it over them if no other branch is
      // ordered between them.
      const emitLattice = (K: Block, wing: -1 | 1) => {
        if (blockSeq.has(K)) return;
        const [L, R] = ancParentsOf(K);
        if (wing === -1) {
          // left wing: ...lattices, siblings, then K nearest the middle
          if (L) {
            emitLattice(L, wing);
            collatsOf(L);
          }
          if (R) {
            emitLattice(R, wing);
            collatsOf(R);
          }
          seqIt(K);
        } else {
          // right wing: mirrored — K nearest the middle, lattices outward
          seqIt(K);
          if (L) {
            collatsOf(L);
            emitLattice(L, wing);
          }
          if (R) {
            collatsOf(R);
            emitLattice(R, wing);
          }
        }
      };

      // The bottom couple splits around the seed person's cluster instead:
      // father's line and the seed's siblings to the left, everything of the
      // mother's to the right, so maternal kin end up right of the seed's own
      // descendants. The seed is the focus, or an in-law band's anchoring
      // spouse (whose own block lives in the band it married into — then the
      // anchor's parents take the bottom spot and their children stand in
      // for the seed cluster).
      const seedId = b === 0 ? focusId : bandAnchor.get(b);
      const seedBlock = seedId !== undefined ? blockOf.get(seedId) : undefined;
      const emitCenter = (C: Block | undefined, kids: () => void) => {
        const [L, R] = C ? ancParentsOf(C) : [undefined, undefined];
        if (L) {
          emitLattice(L, -1);
          collatsOf(L);
        }
        if (C) seqIt(C);
        kids();
        if (R) {
          collatsOf(R);
          emitLattice(R, 1);
        }
      };
      if (seedBlock) {
        const [C] = ancParentsOf(seedBlock);
        emitCenter(C, () => {
          if (C) collatsOf(C);
          seqIt(seedBlock);
          for (const cb of childBlocksOf(seedBlock)) {
            if (!isAncBlock(cb)) visitSub(cb);
          }
        });
      } else {
        // in-law band: the anchor itself lives in another band, so its
        // parents' couple is the bottom of this band's lattice
        let bottom: Block | undefined;
        let bottomScore = -Infinity;
        for (const gv of gens) {
          for (const blk of rows.get(gv)!) {
            if (!isAncBlock(blk)) continue;
            let sum = 0;
            let n = 0;
            for (const m of blk.members) {
              const v = ancVal.get(m);
              if (v !== undefined) {
                sum += v;
                n++;
              }
            }
            // closest to the pedigree middle; on ties the lowest row wins
            const score = -Math.abs(sum / n - 0.5) * 1e6 + gv;
            if (score > bottomScore) {
              bottomScore = score;
              bottom = blk;
            }
          }
        }
        if (bottom) {
          const bot = bottom;
          emitCenter(bot, () => collatsOf(bot));
        }
      }
      // safety net: anything unreached (generation anomalies, stray
      // components) keeps its discovery order at the right edge
      for (const gv of gens) {
        for (const blk of rows.get(gv)!) seqIt(blk);
      }

      for (const gv of gens) {
        rows.get(gv)!.sort((a, bb) => blockSeq.get(a)! - blockSeq.get(bb)!);
      }
    }

    const placeRow = (blocks: Block[]) => {
      let cursor = 0;
      for (const blk of blocks) {
        blk.x = cursor + blk.width / 2;
        cursor += blk.width + GAP_X;
      }
    };
    for (const gv of gens) placeRow(rows.get(gv)!);

    const memberX = new Map<string, number>();
    const syncMembers = () => {
      for (const gv of gens) {
        for (const blk of rows.get(gv)!) {
          let cx = blk.x - blk.width / 2;
          for (const m of blk.members) {
            memberX.set(m, cx + CARD_W / 2);
            cx += CARD_W + COUPLE_GAP;
          }
        }
      }
    };
    syncMembers();

    // neighbors within this band. Same-row spouses sit in the same block and
    // are filtered out by the gen filters below; cross-generation spouses
    // (min-distance ranking can split a couple across rows) act as neighbors
    // so their long connector gets pulled short.
    const neighborsInBand = (id: string): string[] => {
      const out: string[] = [];
      for (const p of parentsOf(g, id)) if (work.get(p)?.band === b) out.push(p);
      for (const s of spousesOf(g, id)) if (work.get(s)?.band === b) out.push(s);
      for (const fid of g.persons.get(id)?.spouseOfFamilies ?? []) {
        const fam = g.families.get(fid);
        if (fam) for (const c of fam.children) if (work.get(c)?.band === b) out.push(c);
      }
      return out;
    };

    const barycenter = (blk: Block, genFilter: (gv: number) => boolean): { x: number; n: number } | null => {
      let sum = 0;
      let n = 0;
      for (const m of blk.members) {
        for (const nb of neighborsInBand(m)) {
          const wn = work.get(nb)!;
          if (!genFilter(wn.gen)) continue;
          const x = memberX.get(nb);
          if (x !== undefined) {
            sum += x;
            n++;
          }
        }
      }
      return n ? { x: sum / n, n } : null;
    };

    // member -> index of its block within its row; block order stands in for
    // horizontal position when counting crossings
    const blockIdx = new Map<string, number>();
    const reindexRow = (gv: number) => {
      rows.get(gv)!.forEach((blk, i) => {
        for (const m of blk.members) blockIdx.set(m, i);
      });
    };
    for (const gv of gens) reindexRow(gv);

    /** crossings between each pair of vertically adjacent rows */
    const countCrossings = (): number => {
      let total = 0;
      for (let gi = 0; gi + 1 < gens.length; gi++) {
        const upperGen = gens[gi];
        const lower = rows.get(gens[gi + 1])!;
        const es: [number, number][] = [];
        lower.forEach((blk, vi) => {
          for (const m of blk.members) {
            for (const nb of neighborsInBand(m)) {
              if (work.get(nb)!.gen !== upperGen) continue;
              const ui = blockIdx.get(nb);
              if (ui !== undefined) es.push([ui, vi]);
            }
          }
        });
        total += countInversions(es, lower.length);
      }
      return total;
    };

    // greedy adjacent-swap refinement: swap neighboring blocks when that
    // removes more crossings than it creates (Sugiyama "transpose" step)
    const transpose = () => {
      for (let guard = 0; guard < 4; guard++) {
        let improved = false;
        for (const gv of gens) {
          const blocks = rows.get(gv)!;
          if (blocks.length < 2) continue;
          // per block: neighbor block indices grouped by the neighbor's row
          const npos = blocks.map((blk) => {
            const out = new Map<number, number[]>();
            for (const m of blk.members) {
              for (const nb of neighborsInBand(m)) {
                const ng = work.get(nb)!.gen;
                if (ng === gv) continue;
                const idx = blockIdx.get(nb);
                if (idx === undefined) continue;
                let arr = out.get(ng);
                if (!arr) out.set(ng, (arr = []));
                arr.push(idx);
              }
            }
            return out;
          });
          for (let i = 0; i + 1 < blocks.length; i++) {
            let asIs = 0;
            let swapped = 0;
            for (const [ng, aList] of npos[i]) {
              const bList = npos[i + 1].get(ng);
              if (!bList) continue;
              for (const a of aList) {
                for (const bb of bList) {
                  if (a > bb) asIs++;
                  else if (bb > a) swapped++;
                }
              }
            }
            if (asIs > swapped) {
              [blocks[i], blocks[i + 1]] = [blocks[i + 1], blocks[i]];
              [npos[i], npos[i + 1]] = [npos[i + 1], npos[i]];
              improved = true;
            }
          }
          reindexRow(gv);
        }
        if (!improved) break;
      }
      for (const gv of gens) placeRow(rows.get(gv)!);
      syncMembers();
    };

    const sortRowBy = (gv: number, genFilter: (og: number) => boolean) => {
      const blocks = rows.get(gv)!;
      const keys = blocks.map((blk) => {
        const bc = barycenter(blk, genFilter);
        return bc === null ? blk.x : bc.x;
      });
      const idx = blocks.map((_, i) => i).sort((a, bb) => keys[a] - keys[bb]);
      rows.set(gv, idx.map((i) => blocks[i]));
      placeRow(rows.get(gv)!);
      reindexRow(gv);
      syncMembers();
    };

    // ordering: barycenter sweeps plus transpose refinement, keeping the
    // ordering with the fewest crossings seen across iterations
    const snapshot = () => new Map(gens.map((gv): [number, Block[]] => [gv, [...rows.get(gv)!]]));
    let best = snapshot();
    let bestCross = countCrossings();
    for (let iter = 0; iter < 4 && bestCross > 0; iter++) {
      for (const gv of gens) sortRowBy(gv, (og) => og < gv);
      for (let gi = gens.length - 1; gi >= 0; gi--) sortRowBy(gens[gi], (og) => og > gens[gi]);
      transpose();
      const c = countCrossings();
      if (c < bestCross) {
        bestCross = c;
        best = snapshot();
      }
    }
    for (const [gv, blks] of best) rows.set(gv, [...blks]);
    for (const gv of gens) {
      placeRow(rows.get(gv)!);
      reindexRow(gv);
    }
    syncMembers();

    // siblings in age order: within each row, blocks carrying children of the
    // same family swap among their own slots so they run oldest → youngest
    // (birth year, falling back to GEDCOM child order). Only *local runs* of
    // sibling blocks are reordered — a sibling placed far away beside their
    // spouse's cluster stays put, so the global layout doesn't stretch.
    for (const gv of gens) {
      const blocks = rows.get(gv)!;
      const pos = new Map<Block, number>();
      blocks.forEach((b, i) => pos.set(b, i));

      const famBlocks = new Map<string, { blk: Block; year: number; childIdx: number }[]>();
      for (const blk of blocks) {
        // ancestor-line couples keep their DFS position at the edge of their
        // sibling group; age-ordering them back into the middle would send
        // the whole lower tree's lines weaving through the siblings
        if (blk.members.some((m) => ancVal.has(m))) continue;
        for (const m of blk.members) {
          const p = g.persons.get(m);
          if (!p) continue;
          for (const fid of p.childOfFamilies) {
            let arr = famBlocks.get(fid);
            if (!arr) famBlocks.set(fid, (arr = []));
            if (arr.some((e) => e.blk === blk)) continue;
            arr.push({
              blk,
              year: p.birth?.year ?? Number.MAX_SAFE_INTEGER,
              childIdx: g.families.get(fid)?.children.indexOf(m) ?? 0,
            });
          }
        }
      }
      for (const entries of famBlocks.values()) {
        if (entries.length < 2) continue;
        entries.sort((a, bb) => pos.get(a.blk)! - pos.get(bb.blk)!);
        // split into runs of nearby slots (allow small gaps for in-between spouses)
        const runs: (typeof entries)[] = [];
        let run: typeof entries = [entries[0]];
        runs.push(run);
        for (let i = 1; i < entries.length; i++) {
          if (pos.get(entries[i].blk)! - pos.get(entries[i - 1].blk)! <= 3) run.push(entries[i]);
          else runs.push((run = [entries[i]]));
        }
        for (const r of runs) {
          if (r.length < 2) continue;
          const slots = r.map((e) => pos.get(e.blk)!).sort((x, y) => x - y);
          r.sort((a, bb) => a.year - bb.year || a.childIdx - bb.childIdx);
          slots.forEach((slot, i) => {
            blocks[slot] = r[i].blk;
            pos.set(r[i].blk, slot);
          });
        }
      }
      placeRow(blocks);
    }
    syncMembers();

    // coordinate relaxation: pull blocks toward the mean of their neighbors
    // while keeping row order and minimum separation
    for (let iter = 0; iter < 24; iter++) {
      const sweep = iter % 2 === 0 ? gens : [...gens].reverse();
      for (const gv of sweep) {
        const blocks = rows.get(gv)!;
        const desired: number[] = [];
        const weights: number[] = [];
        for (const blk of blocks) {
          const bc = barycenter(blk, (og) => og !== gv);
          desired.push(bc === null ? blk.x : bc.x);
          // connection-poor blocks follow their row instead of anchoring it
          weights.push(bc === null ? 0.05 : bc.n);
        }
        resolveRow(blocks, desired, weights);
        syncMembers();
      }
    }

    // final bottom-up sweep: every couple dead-centered over the people below
    // it. The alternating relaxation above balances pulls from parents and
    // children, which strands each ancestor couple partway between the two —
    // anchor the tree at its deepest rows instead and center upward only.
    // One pass is the fixed point: each row depends only on rows below it.
    for (let gi = gens.length - 2; gi >= 0; gi--) {
      const gv = gens[gi];
      const blocks = rows.get(gv)!;
      const desired: number[] = [];
      const weights: number[] = [];
      for (const blk of blocks) {
        const bc = barycenter(blk, (og) => og > gv);
        desired.push(bc === null ? blk.x : bc.x);
        weights.push(bc === null ? 0.05 : bc.n);
      }
      resolveRow(blocks, desired, weights);
      syncMembers();
    }

    for (const [m, x] of memberX) {
      const wn = work.get(m);
      if (wn && wn.band === b) wn.x = x;
    }
  }

  // ---- 5. Band placement: main centered on focus, in-law bands beside anchor
  const bandBounds: { minX: number; maxX: number; minY: number; maxY: number }[] = [];
  for (let b = 0; b < bandCount; b++) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of work.values()) {
      if (n.band !== b) continue;
      minX = Math.min(minX, n.x - CARD_W / 2);
      maxX = Math.max(maxX, n.x + CARD_W / 2);
      minY = Math.min(minY, n.y - CARD_H / 2);
      maxY = Math.max(maxY, n.y + CARD_H / 2);
    }
    bandBounds.push({ minX, maxX, minY, maxY });
  }

  const shiftBand = (b: number, dx: number) => {
    for (const n of work.values()) if (n.band === b) n.x += dx;
    bandBounds[b].minX += dx;
    bandBounds[b].maxX += dx;
  };

  // center main band on the focus person
  const focusNode = work.get(focusId);
  if (focusNode) shiftBand(0, -focusNode.x);

  const placed: number[] = [0];
  for (let b = 1; b < bandCount; b++) {
    if (!isFinite(bandBounds[b].minX)) continue;
    const anchor = work.get(bandAnchor.get(b) ?? '');
    const anchorX = anchor?.x ?? 0;
    // start centered over the anchoring spouse
    let dx = anchorX - (bandBounds[b].minX + bandBounds[b].maxX) / 2;
    shiftBand(b, dx);
    // push sideways until it no longer overlaps an already-placed band
    for (let guard = 0; guard < 50; guard++) {
      let overlap: { left: number; right: number } | null = null;
      for (const ob of placed) {
        const A = bandBounds[b];
        const B = bandBounds[ob];
        if (!isFinite(B.minX)) continue;
        const yOverlap = A.minY < B.maxY + 40 && A.maxY > B.minY - 40;
        const xOverlap = A.minX < B.maxX + BAND_GAP && A.maxX > B.minX - BAND_GAP;
        if (yOverlap && xOverlap) {
          overlap = {
            left: B.minX - BAND_GAP - A.maxX, // negative shift to clear leftward
            right: B.maxX + BAND_GAP - A.minX, // positive shift to clear rightward
          };
          break;
        }
      }
      if (!overlap) break;
      const anchorSide = anchorX >= 0 ? overlap.right : overlap.left;
      dx = Math.abs(overlap.left) <= Math.abs(overlap.right) && anchorX < 0 ? overlap.left : anchorSide;
      shiftBand(b, dx);
    }
    placed.push(b);
  }

  // ---- 6. Pedigree collapse: merge by default, split ghosts when far apart
  const collapse = detectPedigreeCollapse(g, focusId);
  const nodes = new Map<string, PlacedNode>();
  const keysByPerson = new Map<string, string[]>();
  /** `${parentId}|${childId}` → ghost key the child's descent line should attach to */
  const ghostAttach = new Map<string, string>();

  // a spouse can be expanded when any of their close family is not shown —
  // parents/siblings (family of origin), children from another marriage, or
  // another partner. Already-expanded spouses stay togglable for collapse.
  const hasHiddenFamily = (id: string): boolean =>
    parentsOf(g, id).some((p) => !bandOf.has(p)) ||
    childrenOf(g, id).some((c) => !bandOf.has(c)) ||
    spousesOf(g, id).some((s) => !bandOf.has(s));

  // closed modes (lines, pedigree) are exactly what they say they are, so
  // nothing is expandable; direct mode uses per-kind chips instead
  const isExpandable = (id: string, role: NodeRole): boolean => {
    if (isClosedMode(mode) || mode === 'direct') return false;
    return role === 'spouse' && (expandedSet.has(id) || hasHiddenFamily(id));
  };
  const shown = (id: string) => bandOf.has(id);

  for (const n of work.values()) {
    const node: PlacedNode = {
      key: n.id,
      personId: n.id,
      x: n.x,
      y: n.y,
      w: CARD_W,
      h: CARD_H,
      gen: n.gen,
      band: n.band,
      role: n.role,
      expandable: isExpandable(n.id, n.role),
      expanded: mode !== 'direct' && expandedSet.has(n.id) && n.id !== focusId,
      expandChips: mode === 'direct' && n.id !== focusId
        ? directChips(g, n.id, shown, directKinds.get(n.id))
        : undefined,
      ghost: false,
      pathCount: collapse.get(n.id),
    };
    nodes.set(n.id, node);
    keysByPerson.set(n.id, [n.id]);
  }

  // rows across bands, for finding free slots for ghosts
  const rowNodes = new Map<number, PlacedNode[]>();
  for (const node of nodes.values()) {
    let arr = rowNodes.get(node.gen);
    if (!arr) rowNodes.set(node.gen, (arr = []));
    arr.push(node);
  }
  for (const arr of rowNodes.values()) arr.sort((a, b) => a.x - b.x);

  for (const [pid, pathCount] of collapse) {
    const primary = nodes.get(pid);
    if (!primary) continue;
    // shown children of this person
    const kids: PlacedNode[] = [];
    for (const fid of g.persons.get(pid)?.spouseOfFamilies ?? []) {
      const fam = g.families.get(fid);
      if (fam) for (const c of fam.children) {
        const cn = nodes.get(c);
        if (cn) kids.push(cn);
      }
    }
    if (kids.length < 2) continue;

    // cluster children by x gap
    kids.sort((a, b) => a.x - b.x);
    const clusters: PlacedNode[][] = [[kids[0]]];
    for (let i = 1; i < kids.length; i++) {
      if (kids[i].x - kids[i - 1].x > COLLAPSE_SPLIT_DISTANCE) clusters.push([kids[i]]);
      else clusters[clusters.length - 1].push(kids[i]);
    }
    if (clusters.length < 2) continue;

    // primary stays with the biggest cluster (nearest on tie)
    let primaryIdx = 0;
    let bestSize = -1;
    clusters.forEach((cl, i) => {
      const centroid = cl.reduce((s, k) => s + k.x, 0) / cl.length;
      const size = cl.length * 1e6 - Math.abs(centroid - primary.x);
      if (size > bestSize) {
        bestSize = size;
        primaryIdx = i;
      }
    });

    const keys = [pid];
    clusters.forEach((cl, i) => {
      if (i === primaryIdx) return;
      const centroid = cl.reduce((s, k) => s + k.x, 0) / cl.length;
      const key = `${pid}~g${i}`;
      const row = rowNodes.get(primary.gen) ?? [];
      const gx = findFreeX(row, centroid, CARD_W);
      const ghost: PlacedNode = {
        ...primary,
        key,
        x: gx,
        ghost: true,
        expandable: false,
        expanded: false,
        expandChips: undefined,
        pathCount,
      };
      nodes.set(key, ghost);
      row.push(ghost);
      row.sort((a, b) => a.x - b.x);
      rowNodes.set(primary.gen, row);
      keys.push(key);
      for (const k of cl) ghostAttach.set(`${pid}|${k.personId}`, key);
    });
    if (keys.length > 1) {
      for (const k of keys) {
        const node = nodes.get(k)!;
        node.dupKeys = keys;
        node.pathCount = pathCount;
      }
      keysByPerson.set(pid, keys);
    }
  }

  // ---- 7. Edges ------------------------------------------------------------
  // Descent lines are routed through horizontal "lanes" in the channel between
  // generation rows. Families whose horizontal spans overlap get different
  // lane heights (greedy interval coloring), so unrelated families' lines
  // never run on top of each other. Distant-partner connectors (cross-band
  // marriages, reordered rows) are routed through the same lanes.
  const edges: LayoutEdge[] = [];
  const junctions: [number, number][] = [];

  interface DropGroup {
    ax: number; // attach x (junction / single parent / ghost)
    ay: number; // attach y
    gen: number; // generation row whose lower channel carries this group
    children: PlacedNode[];
    couple?: { a: PlacedNode; b: PlacedNode }; // distant partners to connect
    spanMin: number;
    spanMax: number;
    laneY: number;
  }
  const groups: DropGroup[] = [];

  const addGroup = (partial: Omit<DropGroup, 'spanMin' | 'spanMax' | 'laneY'>) => {
    let spanMin = partial.ax;
    let spanMax = partial.ax;
    for (const c of partial.children) {
      spanMin = Math.min(spanMin, c.x);
      spanMax = Math.max(spanMax, c.x);
    }
    if (partial.couple) {
      spanMin = Math.min(spanMin, partial.couple.a.x, partial.couple.b.x);
      spanMax = Math.max(spanMax, partial.couple.a.x, partial.couple.b.x);
    }
    groups.push({ ...partial, spanMin, spanMax, laneY: partial.ay });
    if (partial.children.length > 0) junctions.push([partial.ax, partial.ay]);
  };

  for (const fam of g.families.values()) {
    const partnerNodes = fam.partners.map((p) => nodes.get(p)).filter((n): n is PlacedNode => !!n);
    const childNodes = fam.children.map((c) => nodes.get(c)).filter((n): n is PlacedNode => !!n);
    if (partnerNodes.length === 0) continue;

    // children of a split (pedigree-collapse) parent hang off the ghost nearest them
    const primaryKids: PlacedNode[] = [];
    const ghostKids = new Map<string, PlacedNode[]>();
    for (const child of childNodes) {
      let ghostKey: string | null = null;
      for (const p of fam.partners) {
        const k = ghostAttach.get(`${p}|${child.personId}`);
        if (k) {
          ghostKey = k;
          break;
        }
      }
      if (ghostKey) {
        const arr = ghostKids.get(ghostKey) ?? [];
        arr.push(child);
        ghostKids.set(ghostKey, arr);
      } else {
        primaryKids.push(child);
      }
    }

    if (partnerNodes.length >= 2) {
      const [a, b] = partnerNodes;
      const adjacent = a.y === b.y && Math.abs(a.x - b.x) < CARD_W + GAP_X * 3;
      if (adjacent) {
        const jx = (a.x + b.x) / 2;
        const jy = a.y + CARD_H / 2 + JUNCTION_DROP;
        edges.push({
          kind: 'couple',
          points: [
            [a.x, a.y + CARD_H / 2],
            [a.x, jy],
            [b.x, jy],
            [b.x, b.y + CARD_H / 2],
          ],
        });
        if (primaryKids.length > 0) addGroup({ ax: jx, ay: jy, gen: a.gen, children: primaryKids });
      } else {
        // children hang off whichever partner is nearest to them
        let anchor = a;
        if (primaryKids.length > 0) {
          const cx = primaryKids.reduce((s, k) => s + k.x, 0) / primaryKids.length;
          anchor = Math.abs(a.x - cx) <= Math.abs(b.x - cx) ? a : b;
        }
        addGroup({
          ax: anchor.x,
          ay: anchor.y + CARD_H / 2 + JUNCTION_DROP,
          gen: Math.max(a.gen, b.gen),
          children: primaryKids,
          couple: { a, b },
        });
      }
    } else if (primaryKids.length > 0) {
      const a = partnerNodes[0];
      addGroup({ ax: a.x, ay: a.y + CARD_H / 2 + JUNCTION_DROP, gen: a.gen, children: primaryKids });
    }

    for (const [ghostKey, kids] of ghostKids) {
      const gh = nodes.get(ghostKey);
      if (!gh) continue;
      addGroup({ ax: gh.x, ay: gh.y + CARD_H / 2 + JUNCTION_DROP, gen: gh.gen, children: kids });
    }
  }

  // lane assignment per generation channel
  {
    const LANE_SPACING = 13;
    const MAX_LANES = 12;
    const LANE_MARGIN = 26;
    const byGen = new Map<number, DropGroup[]>();
    for (const grp of groups) {
      const arr = byGen.get(grp.gen) ?? [];
      arr.push(grp);
      byGen.set(grp.gen, arr);
    }
    for (const [genRow, arr] of byGen) {
      arr.sort((p, q) => p.spanMin - q.spanMin || p.spanMax - q.spanMax);
      const laneEnds: number[] = [];
      let overflow = 0;
      for (const grp of arr) {
        let lane = -1;
        for (let i = 0; i < laneEnds.length; i++) {
          if (grp.spanMin > laneEnds[i] + LANE_MARGIN) {
            lane = i;
            break;
          }
        }
        if (lane === -1) {
          if (laneEnds.length < MAX_LANES) {
            lane = laneEnds.length;
            laneEnds.push(-Infinity);
          } else {
            lane = overflow++ % MAX_LANES;
          }
        }
        laneEnds[lane] = Math.max(laneEnds[lane], grp.spanMax);
        grp.laneY = genRow * ROW_H + CARD_H / 2 + JUNCTION_DROP + 16 + lane * LANE_SPACING;
      }
    }
  }

  for (const grp of groups) {
    if (grp.couple) {
      const { a, b } = grp.couple;
      edges.push({
        kind: 'couple',
        points: [
          [a.x, a.y + CARD_H / 2],
          [a.x, grp.laneY],
          [b.x, grp.laneY],
          [b.x, b.y + CARD_H / 2],
        ],
      });
    }
    for (const child of grp.children) {
      edges.push({
        kind: 'child',
        points: [
          [grp.ax, grp.ay],
          [grp.ax, grp.laneY],
          [child.x, grp.laneY],
          [child.x, child.y - CARD_H / 2],
        ],
      });
    }
  }

  // ---- 8. Bounds and result -------------------------------------------------
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes.values()) {
    minX = Math.min(minX, n.x - n.w / 2);
    maxX = Math.max(maxX, n.x + n.w / 2);
    minY = Math.min(minY, n.y - n.h / 2);
    maxY = Math.max(maxY, n.y + n.h / 2);
  }
  const bounds = isFinite(minX) ? { minX, minY, maxX, maxY } : emptyBounds;

  return {
    nodes: [...nodes.values()],
    edges,
    byKey: nodes,
    keysByPerson,
    junctions,
    bounds,
  };
}

/**
 * Place blocks in a row as close as possible (weighted least squares) to their
 * desired x positions while preserving order and a minimum gap.
 *
 * Substituting z_i = x_i - offset_i (offset = cumulative minimum spacing)
 * turns the gap constraints into "z is non-decreasing", which is solved
 * exactly by isotonic regression (pool adjacent violators). Unlike a greedy
 * pass, this centers a run of blocks that all want the same spot — e.g.
 * siblings pulled to their parents' junction end up centered beneath it.
 */
function resolveRow(blocks: Block[], desired: number[], weights?: number[]): void {
  const n = blocks.length;
  if (n === 0) return;
  const off = new Array<number>(n);
  off[0] = 0;
  for (let i = 1; i < n; i++) {
    off[i] = off[i - 1] + blocks[i - 1].width / 2 + blocks[i].width / 2 + GAP_X;
  }
  const segs: { v: number; w: number; count: number }[] = [];
  for (let i = 0; i < n; i++) {
    let cur = { v: desired[i] - off[i], w: weights?.[i] ?? 1, count: 1 };
    while (segs.length > 0 && segs[segs.length - 1].v >= cur.v) {
      const prev = segs.pop()!;
      const w = prev.w + cur.w;
      cur = {
        v: w > 0 ? (prev.v * prev.w + cur.v * cur.w) / w : (prev.v + cur.v) / 2,
        w,
        count: prev.count + cur.count,
      };
    }
    segs.push(cur);
  }
  let i = 0;
  for (const seg of segs) {
    for (let k = 0; k < seg.count; k++, i++) blocks[i].x = seg.v + off[i];
  }
}

function sexRank(g: Graph, id: string): number {
  return SEX_ORDER[g.persons.get(id)?.sex ?? 'U'];
}

/** Partners ordered men-first, keeping the recorded order within a rank. */
function sortedBySex(g: Graph, ids: readonly string[]): string[] {
  return ids
    .map((id, i) => ({ id, i, rank: sexRank(g, id) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((e) => e.id);
}

/**
 * Count pairs of edges (u, v) that cross: u ascending while v descending.
 * Edges sharing the same u don't cross each other. Fenwick tree, O(E log V).
 */
function countInversions(es: [number, number][], maxV: number): number {
  es.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const tree = new Array<number>(maxV + 2).fill(0);
  const add = (i: number) => {
    for (i++; i < tree.length; i += i & -i) tree[i]++;
  };
  const countLE = (i: number) => {
    let s = 0;
    for (i++; i > 0; i -= i & -i) s += tree[i];
    return s;
  };
  let inv = 0;
  for (let a = 0; a < es.length; a++) {
    inv += a - countLE(es[a][1]); // previously added edges with a larger v
    add(es[a][1]);
  }
  return inv;
}

/** Find a free x slot for a ghost card in an occupied row, nearest to `desired`. */
function findFreeX(row: PlacedNode[], desired: number, width: number): number {
  const need = width + GAP_X;
  const overlaps = (x: number) =>
    row.some((n) => Math.abs(n.x - x) < (n.w + width) / 2 + GAP_X / 2);
  if (!overlaps(desired)) return desired;
  for (let step = 1; step < 60; step++) {
    const right = desired + step * need * 0.5;
    if (!overlaps(right)) return right;
    const left = desired - step * need * 0.5;
    if (!overlaps(left)) return left;
  }
  return desired;
}

/**
 * Direct-mode chips for one person: a kind gets a chip when the person has
 * expanded it (so it can be collapsed) or when it would reveal someone hidden.
 */
export function directChips(
  g: Graph,
  id: string,
  shown: (id: string) => boolean,
  expandedKinds: ReadonlySet<ExpandKind> | undefined,
): ExpandChip[] | undefined {
  const hidden = (pid: string) => !shown(pid);
  const withSpouses = (pid: string) => hidden(pid) || spousesOf(g, pid).some(hidden);
  const hasHidden: Record<ExpandKind, () => boolean> = {
    parents: () => parentsOf(g, id).some(hidden),
    siblings: () => siblingsOf(g, id).some(withSpouses),
    children: () => spousesOf(g, id).some(hidden) || childrenOf(g, id).some(withSpouses),
  };
  const chips: ExpandChip[] = [];
  for (const kind of EXPAND_KINDS) {
    const expanded = expandedKinds?.has(kind) ?? false;
    if (expanded || hasHidden[kind]()) chips.push({ kind, expanded });
  }
  return chips.length > 0 ? chips : undefined;
}

/** Unfold the visible person/family graph into a tree of family occurrences.
 * Shared parent families are split at their child branches; relatives already
 * attached elsewhere get another card. Only the first occurrence continues
 * traversal, bounding growth even for cyclic or very dense files.
 */
function traditionalLayout(
  input: LayoutInput,
  visible: Map<string, number>,
  roles: Map<string, NodeRole>,
  expanded: Set<string>,
  directKinds: Map<string, Set<ExpandKind>>,
): LayoutResult {
  const { graph, focusId } = input;
  const unfolded: Graph = { ...graph, persons: new Map(), families: new Map() };
  const original = new Map<string, string>();
  const occurrences = new Map<string, string[]>();
  const queue: string[] = [];
  const pedigreeOnly = input.mode === 'ancestors';
  const branchParent = new Map<string, string>();
  const add = (id: string): string => {
    const keys = occurrences.get(id) ?? [];
    // Internal IDs are independent of GEDCOM IDs, including unusual IDs with ~.
    const key = `occurrence:${original.size}`;
    original.set(key, id);
    occurrences.set(id, [...keys, key]);
    unfolded.persons.set(key, { ...graph.persons.get(id)!, id: key,
      childOfFamilies: [], spouseOfFamilies: [] });
    if (pedigreeOnly || keys.length === 0) queue.push(key);
    return key;
  };
  const root = add(focusId);
  const seenFamilies = new Set<string>();
  const coveredChildren = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i];
    const id = original.get(key)!;
    const person = graph.persons.get(id)!;
    if (pedigreeOnly) {
      // Unfold every ancestor occurrence independently. Only true cycles on
      // this branch stop traversal; pedigree collapse on other branches does not.
      let previous = branchParent.get(key);
      let cycle = false;
      while (previous !== undefined) {
        if (original.get(previous) === id) { cycle = true; break; }
        previous = branchParent.get(previous);
      }
      if (cycle) continue;
      for (const fid of person.childOfFamilies) {
        const family = graph.families.get(fid);
        if (!family) continue;
        const visualFamilyId = `family:${unfolded.families.size}`;
        const partners = family.partners.filter((pid) => graph.persons.has(pid)).map((pid) => {
          const parentKey = add(pid);
          branchParent.set(parentKey, key);
          unfolded.persons.get(parentKey)!.spouseOfFamilies.push(visualFamilyId);
          return parentKey;
        });
        unfolded.persons.get(key)!.childOfFamilies.push(visualFamilyId);
        unfolded.families.set(visualFamilyId, { ...family, id: visualFamilyId,
          partners, children: [key] });
      }
      continue;
    }
    for (const fid of [...person.childOfFamilies, ...person.spouseOfFamilies]) {
      const ascending = person.childOfFamilies.includes(fid);
      if (ascending ? coveredChildren.has(`${fid}|${key}`) : seenFamilies.has(fid)) continue;
      seenFamilies.add(fid);
      const family = graph.families.get(fid);
      if (!family) continue;
      const visualFamilyId = `family:${unfolded.families.size}`;
      const attach = (ids: string[], child: boolean) => ids
        .filter((pid) => visible.has(pid) && graph.persons.has(pid))
        .filter((pid) => !child || !ascending || pid === id || !occurrences.has(pid))
        .map((pid) => {
          const occurrence = pid === id ? key : add(pid);
          const p = unfolded.persons.get(occurrence)!;
          (child ? p.childOfFamilies : p.spouseOfFamilies).push(visualFamilyId);
          if (child) coveredChildren.add(`${fid}|${occurrence}`);
          return occurrence;
        });
      unfolded.families.set(visualFamilyId, { ...family, id: visualFamilyId,
        partners: attach(family.partners, false), children: attach(family.children, true) });
    }
  }
  // the unfolded graph holds only visible people, so expanding everyone in
  // every direction lays out exactly that set
  const result = computeLayout({ graph: unfolded, focusId: root, mode: pedigreeOnly ? 'ancestors' : 'direct',
    expandedIds: [], directExpansions: queue.flatMap((id) => EXPAND_KINDS.map((kind) => ({ id, kind }))) });
  const keysByPerson = new Map<string, string[]>();
  // Preserve the primary key expected by focus/selection navigation.
  const displayKeys = new Map<string, string>();
  for (const n of result.nodes) {
    const id = original.get(n.personId)!;
    const keys = keysByPerson.get(id) ?? [];
    const key = keys.length === 0 ? id : `traditional:${n.key}`;
    displayKeys.set(n.key, key);
    keys.push(key);
    keysByPerson.set(id, keys);
  }
  for (const n of result.nodes) {
    const id = original.get(n.personId)!;
    n.key = displayKeys.get(n.key)!;
    n.personId = id;
    n.role = roles.get(id) ?? 'blood';
    n.band = visible.get(id) ?? 0;
    n.ghost = false;
    const direct = input.mode === 'direct';
    n.expanded = !direct && expanded.has(id) && id !== focusId;
    const hidden = (pid: string) => !visible.has(pid);
    n.expandable = !isClosedMode(input.mode ?? 'full') && !direct &&
      n.role === 'spouse' && (n.expanded || parentsOf(graph, id).some(hidden) ||
        spousesOf(graph, id).some(hidden) || childrenOf(graph, id).some(hidden));
    n.expandChips = direct && id !== focusId
      ? directChips(graph, id, (pid) => visible.has(pid), directKinds.get(id))
      : undefined;
    const keys = keysByPerson.get(id)!;
    n.dupKeys = keys.length > 1 ? keys : undefined;
    n.pathCount = undefined;
  }
  return { ...result, keysByPerson, byKey: new Map(result.nodes.map((n) => [n.key, n])) };
}
