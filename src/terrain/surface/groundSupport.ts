/**
 * groundSupport.ts: which terrain cells hold accepted ground returns, which
 * were filled from their neighbours, and where the surface has no estimate.
 * The relief overlay, the click readouts and the profile sheet all read it, so
 * they agree on every cell.
 */
import { outsideReportMask } from '../ground/coverageFootprint';
import { squaredDistanceToSeeds } from '../export/demEvidence';

type CellSupport = 'measured' | 'filled' | 'gap' | 'outside';

interface SupportGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly coverage: Uint8Array;
  readonly counts: ArrayLike<number>;
  readonly coverageMode?: string;
  /** 1 where a drawn area's polygon reaches the cell (`DtmGrid.selection`). */
  readonly selection?: Uint8Array;
}

const outsideOf = new WeakMap<Uint8Array, Uint8Array>();
const nearestOf = new WeakMap<Uint8Array, Float64Array>();

/** What cell `i` rests on. `outside` is beyond the analysed footprint, or the drawn area; `gap` is inside it. */
export function cellSupport(g: SupportGrid, i: number): CellSupport {
  if (g.coverage[i] !== 0) return g.counts[i]! > 0 ? 'measured' : 'filled';
  let mask = outsideOf.get(g.coverage);
  if (!mask) outsideOf.set(g.coverage, (mask = outsideReportMask(g)));
  return mask[i] === 1 ? 'outside' : 'gap';
}

/** Distance in cells from cell `i` to the nearest measured cell's centre; null when there is none. */
export function cellsToMeasured(g: SupportGrid, i: number): number | null {
  let d2 = nearestOf.get(g.coverage);
  if (!d2) {
    const seed = new Uint8Array(g.cols * g.rows);
    for (let k = 0; k < seed.length; k++) if (g.coverage[k] !== 0 && g.counts[k]! > 0) seed[k] = 1;
    nearestOf.set(g.coverage, (d2 = squaredDistanceToSeeds(seed, g.cols, g.rows)));
  }
  const d = Math.sqrt(d2[i]!);
  return Number.isFinite(d) && d <= Math.hypot(g.cols, g.rows) ? d : null;
}

/** Whether the surface was built from part of the points: the stream loaded so far, or a sample. */
export function supportBasis(g: Pick<SupportGrid, 'coverageMode'>): 'full' | 'loaded' | 'sample' {
  if (g.coverageMode === 'resident-only') return 'loaded';
  return g.coverageMode === 'sampled' ? 'sample' : 'full';
}

/** The readout for a cell with no terrain. */
export function noTerrainText(g: SupportGrid, i: number): string {
  if (g.selection) {
    if (g.selection[i] !== 1) return 'Outside the selected area';
    return { full: 'No terrain estimate in this cell', loaded: 'No terrain estimate in the loaded sample', sample: 'No terrain estimate in the analysed sample' }[supportBasis(g)];
  }
  if (supportBasis(g) === 'loaded') return 'No terrain estimate in the loaded sample';
  return cellSupport(g, i) === 'outside' ? 'Outside analysed footprint' : 'No terrain estimate in this cell';
}

/** The readout for what a cell's height rests on. `cellMetres` is the cell size in metres, or null when its unit is unknown. */
export function supportText(g: SupportGrid, i: number, cellMetres: number | null): string {
  const basis = { full: '', loaded: ' in the loaded sample', sample: ' in the analysed sample' }[supportBasis(g)];
  const n = g.counts[i]!;
  if (n > 0) return `${n.toLocaleString('en-US')} ground return${n === 1 ? '' : 's'} in the cell${basis}`;
  const d = cellsToMeasured(g, i);
  if (d === null) return `no ground returns in the cell${basis}`;
  const far = cellMetres === null ? `${d.toFixed(1)} cells` : `${(d * cellMetres).toFixed(2)} m`;
  return `no ground returns in the cell${basis}, nearest measured cell ${far} away`;
}

const SUPPORT_LEGEND: ReadonlyArray<{ readonly support: Exclude<CellSupport, 'outside'>; readonly text: string; readonly swatch: string }> = [
  { support: 'measured', swatch: 'rgb(138,143,152)', text: 'Ground returns in the cell' },
  { support: 'filled', swatch: 'repeating-linear-gradient(45deg, rgb(230,159,0) 0 3px, rgb(138,143,152) 3px 6px)', text: 'Filled from neighbouring cells' },
  { support: 'gap', swatch: 'repeating-linear-gradient(0deg, rgb(0,114,178) 0 1px, rgb(235,240,245) 1px 4px)', text: 'No terrain estimate inside the footprint' },
];

/** {@link SUPPORT_LEGEND}, naming the drawn area where the grid has one. */
export function supportLegend(g: Pick<SupportGrid, 'selection'>): typeof SUPPORT_LEGEND {
  return g.selection ? SUPPORT_LEGEND.map((e) => (e.support === 'gap' ? { ...e, text: 'No terrain estimate inside the selected area' } : e)) : SUPPORT_LEGEND;
}

/** The overlay's colour for a cell drawn at (col, row), or null where the relief shows through. Patterned, so it reads without colour. */
export function supportOverlayPixel(s: CellSupport, col: number, row: number): readonly [number, number, number] | null {
  if (s === 'filled') return (col + row) % 4 < 2 ? [230, 159, 0] : null;
  if (s === 'gap') return col % 4 === 0 || row % 4 === 0 ? [0, 114, 178] : [235, 240, 245];
  return null;
}

export interface SupportSpan { readonly from: number; readonly to: number; readonly support: CellSupport }

/** The support along a line in the grid's frame, as spans of its 0 to 1 length. Beyond the grid is `outside`. */
export function supportAlong(
  g: SupportGrid & { readonly originH1: number; readonly originH2: number },
  a: readonly [number, number],
  b: readonly [number, number],
): SupportSpan[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(len > 0) || !(g.cellSizeM > 0)) return [];
  // Every crossing of a cell edge, so a span ends exactly where the cell does.
  const cuts = [0, 1];
  for (const [p, q, o, n] of [[a[0], b[0], g.originH1, g.cols], [a[1], b[1], g.originH2, g.rows]] as const) {
    if (p === q) continue;
    const c0 = (Math.min(p, q) - o) / g.cellSizeM, c1 = (Math.max(p, q) - o) / g.cellSizeM;
    for (let k = Math.max(0, Math.ceil(c0)); k <= Math.min(n, Math.floor(c1)); k++) cuts.push((o + k * g.cellSizeM - p) / (q - p));
  }
  cuts.sort((x, y) => x - y);
  const out: SupportSpan[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const from = Math.max(0, cuts[i - 1]!), to = Math.min(1, cuts[i]!);
    if (!(to - from > 1e-12)) continue;
    const t = (from + to) / 2;
    const col = Math.floor((a[0] + (b[0] - a[0]) * t - g.originH1) / g.cellSizeM), row = Math.floor((a[1] + (b[1] - a[1]) * t - g.originH2) / g.cellSizeM);
    const support = col < 0 || row < 0 || col >= g.cols || row >= g.rows ? 'outside' : cellSupport(g, row * g.cols + col);
    const last = out[out.length - 1];
    if (last && last.support === support) out[out.length - 1] = { ...last, to };
    else out.push({ from, to, support });
  }
  return out;
}

/** The share of the line on each kind of support, as a row of a profile's details. */
export function supportSharesText(spans: readonly SupportSpan[]): string {
  const part = (k: CellSupport): number => spans.reduce((n, s) => n + (s.support === k ? s.to - s.from : 0), 0) * 100;
  const words: ReadonlyArray<readonly [CellSupport, string]> = [['measured', 'measured'], ['filled', 'filled'], ['gap', 'no estimate'], ['outside', 'outside the footprint']];
  // A kind that is there never reads as 0 %, and one short of the whole line never as 100 %.
  const share = (p: number): string => {
    if (p >= 100 - 1e-9) return '100';
    const r = p.toFixed(0);
    return r === '0' ? '<1' : r === '100' ? '>99' : r;
  };
  return words.filter(([k]) => part(k) > 0).map(([k, w]) => `${share(part(k))} % ${w}`).join(', ');
}

export const SUPPORT_STRIP_KEY = 'Strip at the foot: terrain grid, solid measured, hatched filled, outlined no estimate.';

/** The strip along the foot of a profile plot: solid measured, hatched filled, empty where there is no estimate. */
export function drawSupportStrip(
  ctx: Pick<CanvasRenderingContext2D, 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'globalAlpha' | 'fillRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke'>,
  spans: readonly SupportSpan[], xOf: (t: number) => number, width: number, bottom: number,
): void {
  const h = 6, top = bottom - h;
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  for (const s of spans) {
    const x0 = Math.max(0, xOf(s.from)), x1 = Math.min(width, xOf(s.to));
    if (!(x1 > x0) || s.support === 'outside') continue;
    ctx.strokeStyle = ctx.fillStyle = s.support === 'filled' ? '#e69f00' : s.support === 'gap' ? '#0072b2' : '#8a8f98';
    if (s.support === 'measured') { ctx.fillRect(x0, top, x1 - x0, h); continue; }
    ctx.beginPath();
    if (s.support === 'filled') for (let x = x0; x < x1; x += 5) { ctx.moveTo(x, bottom); ctx.lineTo(Math.min(x + h, x1), bottom - Math.min(h, x1 - x)); }
    else { ctx.moveTo(x0, top); ctx.lineTo(x1, top); ctx.moveTo(x0, bottom - 1); ctx.lineTo(x1, bottom - 1); }
    ctx.stroke();
  }
}
