import {
  Application,
  Container,
  Graphics,
  Sprite,
  Text,
  Texture,
} from 'pixi.js';
import RBush from 'rbush';
import { select, type Selection } from 'd3-selection';
import { zoom, zoomIdentity, type D3ZoomEvent, type ZoomBehavior } from 'd3-zoom';
import {
  CARD_H,
  CARD_W,
  EXPAND_KINDS,
  type ExpandKind,
  type LayoutEdge,
  type LayoutResult,
  type PlacedNode,
} from '../layout/layout';
import { initialsOf, isEastAsianName } from '../gedcom/names';
import type { Graph } from '../types';
import type { Theme } from '../store';

interface IndexEntry {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  key: string;
}

interface EdgeEntry {
  edge: LayoutEdge;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

type Tier = 0 | 1 | 2;

// Direct-mode expand chips: a fixed slot per kind along the card's bottom
// edge, so each chip's position says what it reveals.
const DIR_CHIP_W = 42;
const DIR_CHIP_H = 22;
const DIR_CHIP_GAP = 6;
const DIR_CHIP_ICON: Record<ExpandKind, string> = { parents: '↑', siblings: '↔', children: '↓' };
const DIR_CHIP_LABEL: Record<ExpandKind, string> = {
  parents: 'parents',
  siblings: 'siblings',
  children: 'spouses & children',
};
function dirChipCenter(kind: ExpandKind, h: number): { x: number; y: number } {
  const slot = EXPAND_KINDS.indexOf(kind) - 1; // -1, 0, 1
  return { x: slot * (DIR_CHIP_W + DIR_CHIP_GAP), y: h / 2 - DIR_CHIP_H / 2 - 8 };
}

type HitPart = 'body' | 'expand' | 'dup';
interface Hit {
  node: PlacedNode;
  part: HitPart;
  /** direct mode: which relatives the clicked expand chip toggles */
  kind?: ExpandKind;
}

interface DotVisual {
  tier: 0;
  spr: Sprite;
}
interface RectVisual {
  tier: 1;
  root: Container;
  bg: Sprite;
  stripe: Sprite;
  label: Text;
}
interface CardVisual {
  tier: 2;
  root: Container;
  bg: Graphics;
  name: Text;
  surname: Text;
  dates: Text;
  initials: Text;
  chips: Graphics;
  chipText: Text;
  expandText: Text;
  /** direct-mode chip labels, one per EXPAND_KINDS slot */
  dirTexts: Text[];
}
type Visual = DotVisual | RectVisual | CardVisual;

interface Palette {
  bg: number;
  card: number;
  cardBorder: number;
  text: number;
  subtext: number;
  edge: number;
  junction: number;
  male: number;
  female: number;
  unknown: number;
  focus: number;
  selection: number;
  chipBg: number;
  chipText: number;
}

const PALETTES: Record<Theme, Palette> = {
  light: {
    bg: 0xf3efe7,
    card: 0xffffff,
    cardBorder: 0xd9d2c4,
    text: 0x2b2723,
    subtext: 0x77705f,
    edge: 0xb9b09c,
    junction: 0x9a917e,
    male: 0x3f7fb5,
    female: 0xbd5f88,
    unknown: 0x8b867a,
    focus: 0xd9822b,
    selection: 0xe8a13d,
    chipBg: 0x2b2723,
    chipText: 0xffffff,
  },
  dark: {
    bg: 0x14161a,
    card: 0x242a33,
    cardBorder: 0x39424f,
    text: 0xe9e4d8,
    subtext: 0x9aa1ad,
    edge: 0x46505f,
    junction: 0x5a6575,
    male: 0x6aa5d8,
    female: 0xd88aac,
    unknown: 0x9aa1ad,
    focus: 0xe8a13d,
    selection: 0xf0b45a,
    chipBg: 0xe9e4d8,
    chipText: 0x14161a,
  },
};

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 4;
const ANIM_MS = 200;
const CAMERA_MS = 400;

export interface RendererCallbacks {
  onSelect: (personId: string | null) => void;
  onToggleExpand: (personId: string, kind?: ExpandKind) => void;
}

interface CameraAnim {
  fromX: number;
  fromY: number;
  fromK: number;
  toX: number;
  toY: number;
  toK: number;
  t0: number;
}

function easeCubicOut(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

export class TreeRenderer {
  private app!: Application;
  private world!: Container;
  private edgeG!: Graphics;
  private nodeLayer!: Container;
  private ringG!: Graphics;

  private zoomBehavior!: ZoomBehavior<HTMLCanvasElement, unknown>;
  private sel!: Selection<HTMLCanvasElement, unknown, null, undefined>;
  private transform = { x: 0, y: 0, k: 1 };

  private graph: Graph | null = null;
  private layout: LayoutResult | null = null;
  private index = new RBush<IndexEntry>();
  private edgeEntries: EdgeEntry[] = [];

  private active = new Map<string, Visual>();
  private pools: [DotVisual[], RectVisual[], CardVisual[]] = [[], [], []];
  private dotTexture!: Texture;
  private rectTexture!: Texture;
  private stripeTexture!: Texture;

  private theme: Theme = 'light';
  private selectedId: string | null = null;
  private focusId: string | null = null;

  private lastQuery: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private lastK = 1;
  private tier: Tier = 0;
  private needsRefresh = true;
  /** rasterization density for pooled Text objects; tracks zoom so text stays sharp */
  private textRes = 1;

  // layout transition
  private animFrom = new Map<string, { x: number; y: number }>();
  private animStart = 0;
  private animating = false;

  private cameraAnim: CameraAnim | null = null;
  private pointerDown: { x: number; y: number } | null = null;
  private hoverPending = false;
  private destroyed = false;
  /** pending requestAnimationFrame id for the on-demand render loop (0 = idle) */
  private rafId = 0;

  private callbacks: RendererCallbacks;
  private host: HTMLElement;
  private resizeObserver: ResizeObserver | null = null;

  private constructor(host: HTMLElement, callbacks: RendererCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
  }

  static async create(host: HTMLElement, callbacks: RendererCallbacks): Promise<TreeRenderer> {
    const r = new TreeRenderer(host, callbacks);
    await r.init();
    return r;
  }

  private async init(): Promise<void> {
    const app = new Application();
    const resolution = Math.min(window.devicePixelRatio || 1, 2);
    // MSAA cost scales with backing-store size and falls off a cliff on
    // modest GPUs past ~3.5 MP (a 4× MSAA 3200×1900 canvas manages ~15 fps
    // even when empty on a T600). Above that, the high pixel density already
    // smooths edges, so skip MSAA there and keep it for smaller canvases.
    const screenPx = (window.screen?.width || 1920) * (window.screen?.height || 1080) * resolution * resolution;
    await app.init({
      resizeTo: this.host,
      antialias: screenPx <= 3_200_000,
      resolution,
      autoDensity: true,
      background: PALETTES[this.theme].bg,
      preference: 'webgl',
      // Render on demand instead of every display frame: a static tree
      // otherwise redraws the full MSAA canvas 60–144×/s and pins the GPU.
      autoStart: false,
    });
    if (this.destroyed) {
      app.destroy(true);
      return;
    }
    this.app = app;
    this.host.appendChild(app.canvas);

    this.world = new Container();
    this.edgeG = new Graphics();
    this.nodeLayer = new Container();
    this.ringG = new Graphics();
    this.world.addChild(this.edgeG, this.nodeLayer, this.ringG);
    app.stage.addChild(this.world);

    // shared textures for the cheap LOD tiers
    const dot = new Graphics().circle(32, 32, 30).fill(0xffffff);
    this.dotTexture = app.renderer.generateTexture(dot);
    const rect = new Graphics().roundRect(0, 0, CARD_W, CARD_H, 16).fill(0xffffff);
    this.rectTexture = app.renderer.generateTexture(rect);
    const stripe = new Graphics().roundRect(0, 0, CARD_W, 10, 5).fill(0xffffff);
    this.stripeTexture = app.renderer.generateTexture(stripe);

    // pan / zoom
    const canvas = app.canvas as HTMLCanvasElement;
    this.sel = select(canvas);
    this.zoomBehavior = zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([MIN_ZOOM, MAX_ZOOM])
      .on('zoom', (ev: D3ZoomEvent<HTMLCanvasElement, unknown>) => {
        const t = ev.transform;
        this.transform = { x: t.x, y: t.y, k: t.k };
        this.world.position.set(t.x, t.y);
        this.world.scale.set(t.k);
        this.needsRefresh = true;
        this.requestFrame();
      });
    this.sel.call(this.zoomBehavior).on('dblclick.zoom', null);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed || !this.app) return;
      this.app.resize();
      this.needsRefresh = true;
      this.lastQuery = null;
      this.requestFrame();
    });
    this.resizeObserver.observe(this.host);

    this.requestFrame();
  }

  // ---------------------------------------------------------- render loop
  /**
   * Schedule a single frame. The loop keeps itself alive only while a camera
   * or layout animation is in flight; otherwise the GPU sits idle until the
   * next interaction or state change.
   */
  private requestFrame(): void {
    if (this.rafId || this.destroyed) return;
    this.rafId = requestAnimationFrame(this.frame);
  }

  private frame = (): void => {
    this.rafId = 0;
    if (this.destroyed || !this.app) return;
    this.tick();
    this.app.render();
    if (this.cameraAnim || this.animating || this.needsRefresh) this.requestFrame();
  };

  private tick(): void {
    const now = performance.now();

    if (this.cameraAnim) {
      const a = this.cameraAnim;
      const t = Math.min(1, (now - a.t0) / CAMERA_MS);
      const e = easeCubicOut(t);
      const k = a.fromK + (a.toK - a.fromK) * e;
      const x = a.fromX + (a.toX - a.fromX) * e;
      const y = a.fromY + (a.toY - a.fromY) * e;
      this.zoomBehavior.transform(this.sel, zoomIdentity.translate(x, y).scale(k));
      if (t >= 1) this.cameraAnim = null;
    }

    if (this.animating) {
      const t = Math.min(1, (now - this.animStart) / ANIM_MS);
      const e = easeCubicOut(t);
      for (const [key, v] of this.active) {
        const node = this.layout?.byKey.get(key);
        if (node) this.positionVisual(v, this.animatedPos(node, e));
      }
      this.edgeG.alpha = 0.15 + 0.85 * e;
      this.updateRing(e);
      if (t >= 1) {
        this.animating = false;
        this.animFrom.clear();
        this.edgeG.alpha = 1;
      }
    }

    if (this.needsRefresh) {
      this.needsRefresh = false;
      this.refresh();
    }
  }

  private animatedPos(node: PlacedNode, e: number): { x: number; y: number } {
    const from = this.animating ? this.animFrom.get(node.key) : undefined;
    if (!from) return node;
    return { x: from.x + (node.x - from.x) * e, y: from.y + (node.y - from.y) * e };
  }

  // ------------------------------------------------------------- public API
  setData(graph: Graph | null, layout: LayoutResult | null, opts?: { animate?: boolean; fit?: boolean }): void {
    const prev = this.layout;
    this.graph = graph;
    this.layout = layout;

    this.index.clear();
    this.edgeEntries = [];
    this.animFrom.clear();
    this.animating = false;

    if (layout) {
      this.index.load(
        layout.nodes.map((n) => ({
          minX: n.x - n.w / 2,
          minY: n.y - n.h / 2,
          maxX: n.x + n.w / 2,
          maxY: n.y + n.h / 2,
          key: n.key,
        })),
      );
      this.edgeEntries = layout.edges.map((edge) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of edge.points) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
        return { edge, minX, minY, maxX, maxY };
      });

      if (opts?.animate && prev) {
        for (const n of prev.nodes) {
          const next = layout.byKey.get(n.key);
          if (next && (next.x !== n.x || next.y !== n.y)) {
            this.animFrom.set(n.key, { x: n.x, y: n.y });
          }
        }
        if (this.animFrom.size > 0) {
          this.animating = true;
          this.animStart = performance.now();
        }
      }
    }

    // visuals already on screen were drawn from the previous layout: redraw
    // them, so per-node state (expand chips, duplicates) reflects this one —
    // otherwise a just-clicked "+" keeps showing "+" until it scrolls away
    for (const [key, v] of this.active) {
      const node = layout?.byKey.get(key);
      if (node) {
        this.configure(v, node);
      } else {
        this.release(v);
        this.active.delete(key);
      }
    }

    this.lastQuery = null;
    this.needsRefresh = true;
    this.requestFrame();
    if (opts?.fit && layout) this.initialCamera(layout, !prev);
  }

  /**
   * Starting view: fit the whole tree when it is compact enough to read;
   * otherwise (huge, ribbon-shaped layouts) center on the focus person at
   * card zoom so users start somewhere meaningful.
   */
  private initialCamera(layout: LayoutResult, instant: boolean): void {
    const vw = this.app.screen.width;
    const vh = this.app.screen.height;
    const b = layout.bounds;
    const fitK = Math.min(vw / (b.maxX - b.minX + 300), vh / (b.maxY - b.minY + 300));
    if (fitK >= 0.12) {
      this.fit(b, instant);
      return;
    }
    const focus = this.focusId ? layout.byKey.get(this.focusId) : undefined;
    if (!focus) {
      this.fit(b, instant);
      return;
    }
    const k = 0.55;
    const x = vw / 2 - k * focus.x;
    const y = vh / 2 - k * focus.y;
    if (instant) this.zoomBehavior.transform(this.sel, zoomIdentity.translate(x, y).scale(k));
    else this.tweenCamera(x, y, k);
  }

  setTheme(theme: Theme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (this.app) this.app.renderer.background.color = PALETTES[theme].bg;
    // release everything so visuals are rebuilt with the new palette
    for (const v of this.active.values()) this.release(v);
    this.active.clear();
    this.lastQuery = null;
    this.needsRefresh = true;
    this.requestFrame();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.updateRing();
    this.requestFrame();
  }

  setFocusId(id: string | null): void {
    if (id === this.focusId) return;
    this.focusId = id;
    for (const v of this.active.values()) this.release(v);
    this.active.clear();
    this.lastQuery = null;
    this.needsRefresh = true;
    this.requestFrame();
  }

  focusOnPerson(id: string): void {
    const keys = this.layout?.keysByPerson.get(id);
    if (keys?.length) this.focusOnKey(keys[0]);
  }

  focusOnKey(key: string): void {
    const node = this.layout?.byKey.get(key);
    if (!node) return;
    const k = Math.max(this.transform.k, 0.7);
    this.tweenCamera(this.app.screen.width / 2 - k * node.x, this.app.screen.height / 2 - k * node.y, k);
  }

  fit(bounds: { minX: number; minY: number; maxX: number; maxY: number }, instant = false): void {
    const vw = this.app.screen.width;
    const vh = this.app.screen.height;
    const bw = Math.max(1, bounds.maxX - bounds.minX + 300);
    const bh = Math.max(1, bounds.maxY - bounds.minY + 300);
    const k = Math.min(Math.max(Math.min(vw / bw, vh / bh), MIN_ZOOM), 1);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const x = vw / 2 - k * cx;
    const y = vh / 2 - k * cy;
    if (instant) {
      this.zoomBehavior.transform(this.sel, zoomIdentity.translate(x, y).scale(k));
    } else {
      this.tweenCamera(x, y, k);
    }
  }

  async exportPNG(): Promise<Blob | null> {
    const canvas = this.app.renderer.extract.canvas(this.app.stage) as HTMLCanvasElement & {
      convertToBlob?: (opts?: { type?: string }) => Promise<Blob>;
    };
    if (typeof canvas.convertToBlob === 'function') {
      return canvas.convertToBlob({ type: 'image/png' });
    }
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  }

  destroy(): void {
    this.destroyed = true;
    this.resizeObserver?.disconnect();
    if (this.app) {
      const canvas = this.app.canvas as HTMLCanvasElement;
      canvas.removeEventListener('pointerdown', this.onPointerDown);
      canvas.removeEventListener('pointerup', this.onPointerUp);
      canvas.removeEventListener('pointermove', this.onPointerMove);
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.rafId = 0;
      this.app.destroy(true, { children: true, texture: true });
    }
  }

  private tweenCamera(x: number, y: number, k: number): void {
    this.cameraAnim = {
      fromX: this.transform.x,
      fromY: this.transform.y,
      fromK: this.transform.k,
      toX: x,
      toY: y,
      toK: k,
      t0: performance.now(),
    };
    this.requestFrame();
  }

  // ------------------------------------------------------------- interaction
  private onPointerDown = (ev: PointerEvent): void => {
    this.pointerDown = { x: ev.offsetX, y: ev.offsetY };
  };

  private onPointerUp = (ev: PointerEvent): void => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down) return;
    const dx = ev.offsetX - down.x;
    const dy = ev.offsetY - down.y;
    if (dx * dx + dy * dy > 36) return; // it was a drag

    const hit = this.hitAt(ev.offsetX, ev.offsetY);
    if (!hit) {
      this.callbacks.onSelect(null);
      return;
    }
    const { node, part } = hit;
    if (part === 'expand') {
      this.callbacks.onToggleExpand(node.personId, hit.kind);
    } else if (part === 'dup' && node.dupKeys && node.dupKeys.length > 1) {
      const i = node.dupKeys.indexOf(node.key);
      const next = node.dupKeys[(i + 1) % node.dupKeys.length];
      this.focusOnKey(next);
      this.callbacks.onSelect(node.personId);
    } else {
      this.callbacks.onSelect(node.personId);
    }
  };

  private onPointerMove = (ev: PointerEvent): void => {
    if (this.hoverPending || this.pointerDown) return;
    this.hoverPending = true;
    requestAnimationFrame(() => {
      this.hoverPending = false;
      if (this.destroyed || !this.app) return;
      const hit = this.hitAt(ev.offsetX, ev.offsetY);
      const canvas = this.app.canvas as HTMLCanvasElement;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      // native tooltip naming what a direct-mode chip does
      const tip = hit?.part === 'expand' && hit.kind
        ? `${hit.node.expandChips?.find((c) => c.kind === hit.kind)?.expanded ? 'Hide' : 'Show'} ${DIR_CHIP_LABEL[hit.kind]}`
        : '';
      if (canvas.title !== tip) canvas.title = tip;
    });
  };

  /** Click hit-test via the spatial index — no Pixi interaction tree involved. */
  hitAt(sx: number, sy: number): Hit | null {
    if (!this.layout) return null;
    const t = this.transform;
    const wx = (sx - t.x) / t.k;
    const wy = (sy - t.y) / t.k;
    const hits = this.index.search({ minX: wx, minY: wy, maxX: wx, maxY: wy });
    if (hits.length === 0) return null;
    const node = this.layout.byKey.get(hits[hits.length - 1].key);
    if (!node) return null;

    if (this.tier === 2) {
      const lx = wx - node.x;
      const ly = wy - node.y;
      // direct-mode chips: a row along the bottom edge
      for (const chip of node.expandChips ?? []) {
        const c = dirChipCenter(chip.kind, node.h);
        if (Math.abs(lx - c.x) <= DIR_CHIP_W / 2 + 2 && Math.abs(ly - c.y) <= DIR_CHIP_H / 2 + 2) {
          return { node, part: 'expand', kind: chip.kind };
        }
      }
      // expand chip: bottom-right corner
      if (node.expandable) {
        const ex = node.w / 2 - 18;
        const ey = node.h / 2 - 16;
        if ((lx - ex) ** 2 + (ly - ey) ** 2 < 16 ** 2) return { node, part: 'expand' };
      }
      // duplicate chip: top-right corner
      if (node.dupKeys && node.dupKeys.length > 1) {
        if (lx > node.w / 2 - 52 && ly < -node.h / 2 + 18) return { node, part: 'dup' };
      }
    }
    return { node, part: 'body' };
  }

  // ------------------------------------------------------------------ culling
  private refresh(): void {
    if (!this.app) return;
    if (!this.layout) {
      for (const v of this.active.values()) this.release(v);
      this.active.clear();
      this.edgeG.clear();
      this.ringG.clear();
      return;
    }

    const t = this.transform;
    const vw = this.app.screen.width;
    const vh = this.app.screen.height;
    const view = {
      minX: -t.x / t.k,
      minY: -t.y / t.k,
      maxX: (vw - t.x) / t.k,
      maxY: (vh - t.y) / t.k,
    };

    const zoomChanged = Math.abs(Math.log(t.k / this.lastK)) > 0.2;
    const contained =
      this.lastQuery &&
      view.minX >= this.lastQuery.minX &&
      view.minY >= this.lastQuery.minY &&
      view.maxX <= this.lastQuery.maxX &&
      view.maxY <= this.lastQuery.maxY;
    if (contained && !zoomChanged) return;

    const padX = (view.maxX - view.minX) * 0.35;
    const padY = (view.maxY - view.minY) * 0.35;
    const query = {
      minX: view.minX - padX,
      minY: view.minY - padY,
      maxX: view.maxX + padX,
      maxY: view.maxY + padY,
    };

    const hits = this.index.search(query);
    const tier = this.tierFor(t.k, hits.length);
    const tierChanged = tier !== this.tier;
    this.tier = tier;

    // re-rasterize text when the zoom crosses a density notch, so labels stay
    // sharp when zoomed in instead of showing a magnified low-res texture
    const desiredRes = Math.min(8, Math.max(1, Math.ceil(t.k * this.app.renderer.resolution)));
    const resChanged = desiredRes !== this.textRes && tier > 0;
    if (resChanged) this.textRes = desiredRes;

    const nextKeys = new Set<string>();
    for (const h of hits) nextKeys.add(h.key);

    for (const [key, v] of this.active) {
      if (!nextKeys.has(key) || tierChanged || resChanged) {
        this.release(v);
        this.active.delete(key);
      }
    }
    for (const h of hits) {
      if (!this.active.has(h.key)) {
        const node = this.layout.byKey.get(h.key);
        if (!node) continue;
        const v = this.acquire(tier, node);
        this.active.set(h.key, v);
      }
    }

    // position everything (respects in-flight layout animation)
    const e = this.animating
      ? easeCubicOut(Math.min(1, (performance.now() - this.animStart) / ANIM_MS))
      : 1;
    for (const [key, v] of this.active) {
      const node = this.layout.byKey.get(key);
      if (node) this.positionVisual(v, this.animatedPos(node, e));
    }

    this.redrawEdges(query, tier);
    this.updateRing();
    this.lastQuery = query;
    this.lastK = t.k;
  }

  private tierFor(k: number, count: number): Tier {
    let tier: Tier = k >= 0.5 ? 2 : k >= 0.14 ? 1 : 0;
    if (tier === 2 && count > 350) tier = 1;
    if (tier === 1 && count > 1600) tier = 0;
    return tier;
  }

  // ----------------------------------------------------------------- visuals
  private acquire(tier: Tier, node: PlacedNode): Visual {
    let v = this.pools[tier].pop() as Visual | undefined;
    if (!v) v = this.createVisual(tier);
    if (v.tier === 0) this.nodeLayer.addChild(v.spr);
    else this.nodeLayer.addChild(v.root);
    this.configure(v, node);
    return v;
  }

  private release(v: Visual): void {
    if (v.tier === 0) this.nodeLayer.removeChild(v.spr);
    else this.nodeLayer.removeChild(v.root);
    (this.pools[v.tier] as Visual[]).push(v);
  }

  private createVisual(tier: Tier): Visual {
    if (tier === 0) {
      const spr = new Sprite(this.dotTexture);
      spr.anchor.set(0.5);
      return { tier: 0, spr };
    }
    if (tier === 1) {
      const root = new Container();
      const bg = new Sprite(this.rectTexture);
      bg.anchor.set(0.5);
      const stripe = new Sprite(this.stripeTexture);
      stripe.anchor.set(0.5, 0);
      const label = new Text({
        text: '',
        style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 30, fontWeight: '600', fill: 0x000000 },
      });
      label.anchor.set(0.5);
      root.addChild(bg, stripe, label);
      return { tier: 1, root, bg, stripe, label };
    }
    const root = new Container();
    const bg = new Graphics();
    const initials = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 32, fontWeight: '700', fill: 0xffffff },
    });
    initials.anchor.set(0.5);
    const name = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 19, fontWeight: '600', fill: 0x000000 },
    });
    name.anchor.set(0.5);
    const surname = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 21, fontWeight: '700', fill: 0x000000 },
    });
    surname.anchor.set(0.5);
    const dates = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 14, fill: 0x000000 },
    });
    dates.anchor.set(0.5);
    const chips = new Graphics();
    const chipText = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 11, fontWeight: '700', fill: 0xffffff },
    });
    chipText.anchor.set(0.5);
    const expandText = new Text({
      text: '',
      style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 18, fontWeight: '700', fill: 0xffffff },
    });
    expandText.anchor.set(0.5);
    const dirTexts = EXPAND_KINDS.map(() => {
      const t = new Text({
        text: '',
        style: { fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 15, fontWeight: '700', fill: 0xffffff },
      });
      t.anchor.set(0.5);
      return t;
    });
    root.addChild(bg, initials, name, surname, dates, chips, chipText, expandText, ...dirTexts);
    return { tier: 2, root, bg, name, surname, dates, initials, chips, chipText, expandText, dirTexts };
  }

  private sexColor(personId: string): number {
    const pal = PALETTES[this.theme];
    const sex = this.graph?.persons.get(personId)?.sex ?? 'U';
    return sex === 'M' ? pal.male : sex === 'F' ? pal.female : pal.unknown;
  }

  private configure(v: Visual, node: PlacedNode): void {
    const pal = PALETTES[this.theme];
    const person = this.graph?.persons.get(node.personId);
    const alpha = node.ghost ? 0.62 : 1;

    if (v.tier === 0) {
      const d = Math.min(Math.max(7 / this.transform.k, 26), 130);
      v.spr.width = d;
      v.spr.height = d;
      v.spr.tint = node.personId === this.focusId ? pal.focus : this.sexColor(node.personId);
      v.spr.alpha = alpha;
      return;
    }

    if (v.tier === 1) {
      v.bg.tint = pal.card;
      v.bg.width = CARD_W;
      v.bg.height = CARD_H;
      v.stripe.tint = node.personId === this.focusId ? pal.focus : this.sexColor(node.personId);
      v.stripe.position.set(0, -CARD_H / 2);
      v.label.resolution = this.textRes;
      v.label.text = person?.surname || person?.given || '?';
      v.label.style.fill = pal.text;
      fitText(v.label, CARD_W - 24);
      v.root.alpha = alpha;
      return;
    }

    // tier 2: full portrait card — avatar on top, name / dates centered below
    const w = node.w;
    const h = node.h;
    const accent = node.personId === this.focusId ? pal.focus : this.sexColor(node.personId);
    const avatarY = -h / 2 + 96;
    const avatarR = 48;
    v.bg.clear();
    v.bg
      .roundRect(-w / 2, -h / 2, w, h, 16)
      .fill({ color: pal.card, alpha: node.ghost ? 0.82 : 1 })
      .stroke({ width: node.personId === this.focusId ? 3 : 1.5, color: node.personId === this.focusId ? pal.focus : pal.cardBorder });
    v.bg.roundRect(-w / 2, -h / 2, w, 9, 5).fill(accent);
    // photo placeholder
    v.bg.circle(0, avatarY, avatarR).fill({ color: accent, alpha: 0.25 });
    v.bg.circle(0, avatarY, avatarR).stroke({ width: 2, color: accent });

    v.initials.resolution = this.textRes;
    v.name.resolution = this.textRes;
    v.surname.resolution = this.textRes;
    v.dates.resolution = this.textRes;
    v.chipText.resolution = this.textRes;
    v.expandText.resolution = this.textRes;
    for (const t of v.dirTexts) t.resolution = this.textRes;

    v.initials.text = initialsOf(person?.given, person?.surname);
    v.initials.style.fill = accent;
    v.initials.position.set(0, avatarY);

    const given = person?.given?.trim() ?? '';
    const surname = person?.surname?.trim() ?? '';
    const nameTop = avatarY + avatarR + 40;
    // East Asian names are short and read surname-first as one unit, so
    // they take a single line rather than the given/surname split.
    if (given && surname && !isEastAsianName(given, surname)) {
      v.name.text = given;
      v.surname.text = surname;
      v.name.position.set(0, nameTop);
      v.surname.position.set(0, nameTop + 28);
    } else {
      // person.name is already the full display name in the right order
      // (surname-first for East Asian names), or "(unknown)" when empty.
      v.name.text = person?.name || node.personId;
      v.surname.text = '';
      v.name.position.set(0, nameTop + 14);
    }
    v.name.style.fill = pal.text;
    v.surname.style.fill = pal.text;
    fitText(v.name, w - 24);
    fitText(v.surname, w - 24);

    v.dates.text = lifespanOf(person?.birth?.year, person?.death?.year);
    v.dates.style.fill = pal.subtext;
    v.dates.position.set(0, nameTop + 70);
    fitText(v.dates, w - 24);

    // chips
    v.chips.clear();
    v.chipText.text = '';
    v.expandText.text = '';
    if (node.expandable) {
      const ex = w / 2 - 18;
      const ey = h / 2 - 16;
      v.chips.circle(ex, ey, 11).fill({ color: accent, alpha: node.expanded ? 1 : 0.85 });
      v.expandText.text = node.expanded ? '–' : '+';
      v.expandText.position.set(ex, ey - 1);
    }
    for (const t of v.dirTexts) t.text = '';
    for (const chip of node.expandChips ?? []) {
      // collapsed: outlined, accent text; expanded: filled, so the state
      // reads at a glance and always flips on click
      const c = dirChipCenter(chip.kind, h);
      const rect = v.chips.roundRect(c.x - DIR_CHIP_W / 2, c.y - DIR_CHIP_H / 2, DIR_CHIP_W, DIR_CHIP_H, DIR_CHIP_H / 2);
      if (chip.expanded) rect.fill(accent);
      else rect.fill(pal.card).stroke({ width: 1.5, color: accent });
      const t = v.dirTexts[EXPAND_KINDS.indexOf(chip.kind)];
      t.text = `${DIR_CHIP_ICON[chip.kind]} ${chip.expanded ? '–' : '+'}`;
      t.style.fill = chip.expanded ? 0xffffff : accent;
      t.position.set(c.x, c.y - 1);
    }
    const dupCount = node.dupKeys && node.dupKeys.length > 1 ? node.dupKeys.length : 0;
    const pathCount = node.pathCount ?? 0;
    if (dupCount > 0 || pathCount >= 2) {
      const label = dupCount > 0 ? `↗ ×${pathCount || dupCount}` : `×${pathCount}`;
      const cw = 16 + label.length * 7;
      const cx = w / 2 - cw / 2 - 6;
      const cy = -h / 2;
      v.chips.roundRect(cx - cw / 2, cy - 9, cw, 18, 9).fill(pal.chipBg);
      v.chipText.text = label;
      v.chipText.style.fill = pal.chipText;
      v.chipText.position.set(cx, cy);
    }
    v.root.alpha = node.ghost ? 0.85 : 1;
  }

  private positionVisual(v: Visual, pos: { x: number; y: number }): void {
    if (v.tier === 0) v.spr.position.set(pos.x, pos.y);
    else v.root.position.set(pos.x, pos.y);
  }

  // ------------------------------------------------------------------- edges
  private redrawEdges(query: { minX: number; minY: number; maxX: number; maxY: number }, tier: Tier): void {
    const pal = PALETTES[this.theme];
    const g = this.edgeG;
    g.clear();
    if (!this.layout) return;

    const width = Math.min(Math.max(1.4 / this.transform.k, 1.4), 30);
    // draw in two passes: long-range edges (cross-band marriages, far-flung
    // children) dimmed underneath, local family structure at full strength
    const LONG_SPAN = 3200;
    let drawn = 0;
    for (const pass of [1, 0] as const) {
      let inPass = 0;
      for (const e of this.edgeEntries) {
        if (e.maxX < query.minX || e.minX > query.maxX || e.maxY < query.minY || e.minY > query.maxY) continue;
        const isLong = e.maxX - e.minX > LONG_SPAN ? 1 : 0;
        if (isLong !== pass) continue;
        const pts = e.edge.points;
        if (tier === 0) {
          // cheap straight segments when zoomed far out
          g.moveTo(pts[0][0], pts[0][1]);
          g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
        } else {
          g.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
        }
        drawn++;
        inPass++;
        if (drawn > 40000) break;
      }
      if (inPass === 0) continue;
      const base = tier === 0 ? 0.55 : 0.8;
      g.stroke({ width, color: pal.edge, alpha: pass === 1 ? base * 0.4 : base });
    }

    if (tier > 0) {
      const r = Math.min(Math.max(3 / this.transform.k, 4), 10);
      let dots = 0;
      for (const [jx, jy] of this.layout.junctions) {
        if (jx < query.minX || jx > query.maxX || jy < query.minY || jy > query.maxY) continue;
        g.circle(jx, jy, r);
        dots++;
      }
      if (dots > 0) g.fill(pal.junction);
    }
  }

  // ----------------------------------------------------------- selection ring
  private updateRing(animT = 1): void {
    const g = this.ringG;
    g.clear();
    if (!this.layout || !this.selectedId) return;
    const keys = this.layout.keysByPerson.get(this.selectedId);
    if (!keys) return;
    const pal = PALETTES[this.theme];
    for (const key of keys) {
      const node = this.layout.byKey.get(key);
      if (!node) continue;
      const pos = this.animatedPos(node, animT);
      if (this.tier === 0) {
        const d = Math.min(Math.max(7 / this.transform.k, 26), 130);
        g.circle(pos.x, pos.y, d / 2 + Math.max(4, 3 / this.transform.k));
      } else {
        g.roundRect(pos.x - node.w / 2 - 6, pos.y - node.h / 2 - 6, node.w + 12, node.h + 12, 19);
      }
    }
    g.stroke({ width: Math.min(Math.max(2.5 / this.transform.k, 2.5), 20), color: pal.selection });
  }
}

function lifespanOf(birth?: number, death?: number): string {
  if (birth === undefined && death === undefined) return '';
  return `${birth ?? '?'} – ${death ?? ''}`.trim();
}

function fitText(t: Text, maxWidth: number): void {
  let s = t.text;
  if (t.width <= maxWidth || s.length === 0) return;
  while (s.length > 2 && t.width > maxWidth) {
    s = s.slice(0, -2);
    t.text = s + '…';
  }
}
