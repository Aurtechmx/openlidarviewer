/**
 * mapSheetPagePlan.ts: where the map and its blocks go on sheet one of a
 * Light or Dark contour map sheet. Pure: no pdf-lib and no DOM.
 *
 * The map is the page's main element. Its frame spans the text width (or the
 * width left of the column of blocks) and is as tall as the extent needs at
 * that width, up to the room the blocks leave. The scale is fit-to-frame
 * rounded up to two significant figures, and the ground window widens around
 * the data, centred, until it fills the frame at that scale. The blocks sheet
 * one keeps (title, notice, legend, scale) go in a strip under the map or a
 * column beside it, whichever leaves the larger map.
 */
import { conventionalScaleDenominator, mapScaleRatio, ptPerWorldAtScale, type Frame } from './mapSheetLayout';

/** Page geometry of sheet one, points. Every gap is a multiple of 4. */
export const MAP_PAGE = {
  /** Page margin. */
  margin: 30,
  /** Room the footer takes above the bottom margin. */
  footer: 18,
  /** Band inside the frame, around the map; the coordinate labels are set in it. */
  pad: 8,
  /** Space between blocks, and between the map's labels and the blocks. */
  gap: 16,
  /** Space between columns. */
  gutter: 24,
} as const;

/** Narrowest a column of blocks may be, points. */
const MIN_COLUMN = 150;
/** Column widths tried beside the map, narrowest first. */
const COLUMN_WIDTHS = [160, 184, 208, 232, 256, 280, 304];
/** Strip column counts tried under the map; on a tie the fewer, wider columns win. */
const STRIP_COLUMNS = [2, 3, 4];
/** Type scales tried, largest first. */
const TYPE_SCALES = [1, 0.9];
/** Smallest map side worth planning for, points. */
const MIN_MAP_SIDE = 72;

/** A block of sheet one: its name and its height at a width and type scale. */
export interface PlanBlock {
  readonly id: string;
  readonly height: (w: number, k: number) => number;
}

/** Where a block is drawn: in `panel`, with its top at `y`. */
export interface PlacedBlock {
  readonly id: string;
  readonly panel: Frame;
  readonly y: number;
}

export interface MapPagePlan {
  /** The map frame's outline. */
  readonly frame: Frame;
  /** The map window: the frame less its band. */
  readonly inner: Frame;
  /** The extent at the printed scale, centred in the window; the window when there is no extent. */
  readonly map: Frame;
  /** Page points per world unit; 0 when there is no extent. */
  readonly scale: number;
  /** The scale fit-to-frame would have given in the same arrangement. */
  readonly fitScale: number;
  /** N of the printed 1:N, or null when the scale is not a conventional one. */
  readonly denominator: number | null;
  readonly arrangement: 'strip' | 'column';
  /** Columns of blocks. */
  readonly columns: number;
  /** Type scale of the blocks. */
  readonly k: number;
  /** False when the blocks could not all be placed inside the page. */
  readonly fits: boolean;
  readonly placed: readonly PlacedBlock[];
}

export interface MapPageSpec {
  readonly PW: number;
  readonly PH: number;
  /** The map extent's width and height in world units; null when there is no map. */
  readonly extent: { readonly w: number; readonly h: number } | null;
  readonly blocks: readonly PlanBlock[];
  /**
   * Metres per world unit, for the conventional scale. Null draws the map
   * fit-to-frame: a frame with no known unit states no ratio.
   */
  readonly worldUnitToMetres: number | null;
}

/** Flows `blocks` down `panels` in order at scale `k`; null when they do not fit. */
export function flowBlocks(blocks: readonly PlanBlock[], panels: readonly Frame[], k: number, gap: number = MAP_PAGE.gap): PlacedBlock[] | null {
  const out: PlacedBlock[] = [];
  let col = 0;
  let y = panels[0]!.y + panels[0]!.h;
  for (const block of blocks) {
    let h = block.height(panels[col]!.w, k);
    while (y - h < panels[col]!.y - 1e-6) {
      col++;
      if (col >= panels.length) return null;
      y = panels[col]!.y + panels[col]!.h;
      h = block.height(panels[col]!.w, k);
    }
    out.push({ id: block.id, panel: panels[col]!, y });
    y -= h + gap * k;
  }
  return out;
}

/** {@link flowBlocks} that always places every block: the last panel runs on as far as it must. */
export function flowBlocksLoose(blocks: readonly PlanBlock[], panels: readonly Frame[], k: number, gap: number = MAP_PAGE.gap): PlacedBlock[] {
  const out: PlacedBlock[] = [];
  let col = 0;
  let y = panels[0]!.y + panels[0]!.h;
  for (const block of blocks) {
    const h = block.height(panels[col]!.w, k);
    if (y - h < panels[col]!.y && col < panels.length - 1 && out.some((p) => p.panel === panels[col])) {
      col++;
      y = panels[col]!.y + panels[col]!.h;
    }
    out.push({ id: block.id, panel: panels[col]!, y });
    y -= h + gap * k;
  }
  return out;
}

/**
 * The least height at which `blocks` flow into `n` columns of width `colW`:
 * the height of some run of consecutive blocks, so each one is tried.
 */
export function leastColumnHeight(blocks: readonly PlanBlock[], n: number, colW: number, k: number, gap: number = MAP_PAGE.gap): number {
  const hs = blocks.map((b) => b.height(colW, k));
  const sums: number[] = [];
  for (let i = 0; i < hs.length; i++) {
    let s = 0;
    for (let j = i; j < hs.length; j++) {
      s += hs[j]! + (j > i ? gap * k : 0);
      sums.push(s);
    }
  }
  sums.sort((a, b) => a - b);
  const panels = (h: number): Frame[] => Array.from({ length: n }, () => ({ x: 0, y: 0, w: colW, h }));
  for (const s of sums) if (flowBlocks(blocks, panels(s), k, gap)) return s;
  return sums[sums.length - 1] ?? 0;
}

interface Fitted { readonly w: number; readonly h: number; readonly scale: number; readonly fitScale: number; readonly denominator: number | null }

/**
 * The frame for the extent `w` wide and at most `availH` tall: as tall as the
 * extent needs at that width, at the rounded scale when a unit is known.
 */
function fitFrame(spec: MapPageSpec, w: number, availH: number): Fitted {
  const pad = MAP_PAGE.pad;
  const e = spec.extent;
  if (!e || !(e.w > 0) || !(e.h > 0)) return { w, h: availH, scale: 0, fitScale: 0, denominator: null };
  const fitScale = Math.min((w - 2 * pad) / e.w, (availH - 2 * pad) / e.h);
  const u = spec.worldUnitToMetres;
  const denominator = u != null && u > 0 ? conventionalScaleDenominator(mapScaleRatio(fitScale, u)) : 0;
  const scale = denominator > 0 ? Math.min(fitScale, ptPerWorldAtScale(denominator, u!)) : fitScale;
  return { w, h: e.h * fitScale + 2 * pad, scale, fitScale, denominator: denominator > 0 ? denominator : null };
}

function innerOf(frame: Frame): Frame {
  const pad = MAP_PAGE.pad;
  return { x: frame.x + pad, y: frame.y + pad, w: frame.w - 2 * pad, h: frame.h - 2 * pad };
}

/** The extent at `scale`, centred in `inner`; `inner` itself when there is no extent. */
function mapOf(spec: MapPageSpec, inner: Frame, scale: number): Frame {
  const e = spec.extent;
  if (!e || !(scale > 0)) return inner;
  const w = e.w * scale, h = e.h * scale;
  return { x: inner.x + (inner.w - w) / 2, y: inner.y + (inner.h - h) / 2, w, h };
}

/** The page area the map's data takes: what the arrangements and orientations are compared by. */
export function mapArea(p: MapPagePlan): number {
  return p.map.w * p.map.h;
}

/**
 * Plans sheet one. Every arrangement is tried: a strip of two, three or four
 * columns under the map, and a column of several widths beside it. The one
 * with the largest map wins; on a tie, the larger type, then the strip.
 */
export function planMapPage(spec: MapPageSpec): MapPagePlan {
  const { margin: M, footer, gap, gutter } = MAP_PAGE;
  const x0 = M, x1 = spec.PW - M, y0 = M + footer, y1 = spec.PH - M;
  const cw = x1 - x0, ch = y1 - y0;
  let best: MapPagePlan | null = null;
  const offer = (p: MapPagePlan): void => {
    if (!best || mapArea(p) > mapArea(best) + 0.5) best = p;
  };
  const plan = (fit: Fitted, frame: Frame, arrangement: 'strip' | 'column', columns: number, k: number, placed: PlacedBlock[]): MapPagePlan => {
    const inner = innerOf(frame);
    return { frame, inner, map: mapOf(spec, inner, fit.scale), scale: fit.scale, fitScale: fit.fitScale, denominator: fit.denominator, arrangement, columns, k, fits: true, placed };
  };

  for (const k of TYPE_SCALES) {
    for (const n of STRIP_COLUMNS) {
      const colW = (cw - (n - 1) * gutter) / n;
      if (colW < MIN_COLUMN) continue;
      const need = leastColumnHeight(spec.blocks, n, colW, k);
      const availH = ch - need - gap;
      if (availH < MIN_MAP_SIDE) continue;
      const fit = fitFrame(spec, cw, availH);
      const frame: Frame = { x: x0, y: y1 - fit.h, w: fit.w, h: fit.h };
      const top = frame.y - gap;
      // The columns stay as short as the blocks allow, so they break evenly
      // instead of filling the first one down to the footer.
      const panels: Frame[] = Array.from({ length: n }, (_, c) => ({ x: x0 + c * (colW + gutter), y: top - need, w: colW, h: need }));
      const placed = top - need >= y0 - 1e-6 ? flowBlocks(spec.blocks, panels, k) : null;
      if (placed) offer(plan(fit, frame, 'strip', n, k, placed));
    }
    for (const colW of COLUMN_WIDTHS) {
      const availW = cw - colW - gutter;
      if (availW < MIN_MAP_SIDE) continue;
      const column: Frame = { x: x1 - colW, y: y0, w: colW, h: ch };
      const placed = flowBlocks(spec.blocks, [column], k);
      if (!placed) continue;
      const fit = fitFrame(spec, availW, ch);
      offer(plan(fit, { x: x0, y: y1 - fit.h, w: fit.w, h: fit.h }, 'column', 1, k, placed));
    }
  }
  if (best) return best;

  // Nothing fits: half the page for the map, the blocks in two columns under
  // it at the smallest type, the last column running on as far as it must.
  const k = TYPE_SCALES[TYPE_SCALES.length - 1]!;
  const colW = (cw - gutter) / 2;
  const fit = fitFrame(spec, cw, ch / 2);
  const frame: Frame = { x: x0, y: y1 - fit.h, w: fit.w, h: fit.h };
  const top = frame.y - gap;
  const panels: Frame[] = [0, 1].map((c) => ({ x: x0 + c * (colW + gutter), y: y0, w: colW, h: top - y0 }));
  return { ...plan(fit, frame, 'strip', 2, k, flowBlocksLoose(spec.blocks, panels, k)), fits: false };
}

/** The orientation whose sheet one draws the larger map; portrait on a tie. */
export function largerMapOrientation(portrait: MapPagePlan, landscape: MapPagePlan): 'portrait' | 'landscape' {
  return mapArea(landscape) > mapArea(portrait) + 0.5 ? 'landscape' : 'portrait';
}
