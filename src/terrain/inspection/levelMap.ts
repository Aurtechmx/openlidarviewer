/**
 * levelMap.ts: a small picture of the inspected grid, north up, coloured by
 * attention level or by main reason.
 *
 * A grid larger than the picture is reduced by whole blocks of cells. A block
 * takes the colour of its highest level, so a single flagged cell stays in the
 * picture; then a cell with no level, then level 0, then a cell with no height.
 *
 * Pure: no DOM.
 */
import { ATTENTION_REASON_CODE as REASON } from '../export/attentionCodes';
import { FINDING_REASON } from './findingRecord';
import type { Inspection } from './inspectTerrain';

type Rgb = readonly [number, number, number];
export type MapBand = 'level' | 'reason';

const LEVEL_0: Rgb = [214, 220, 226];
const UNRESOLVED: Rgb = [128, 146, 176];
/** Drawn as stripes, so it does not depend on a colour. */
export const MISSING: readonly [Rgb, Rgb] = [[38, 44, 52], [66, 74, 84]];
export const LEVEL_COLOR: readonly Rgb[] = [[252, 222, 115], [242, 140, 51], [184, 31, 51]];
const REASON_COLOR: Readonly<Record<number, Rgb>> = {
  [REASON.LONG_INTERPOLATION]: [0, 114, 178],
  [REASON.LOW_SUPPORT]: [230, 159, 0],
  [REASON.EDGE_AFFECTED]: [204, 121, 167],
  [REASON.MODEL_SENSITIVITY]: [0, 158, 115],
  [REASON.RECONSTRUCTION_RESIDUAL]: [213, 94, 0],
};

export interface LevelMap {
  readonly width: number;
  readonly height: number;
  /** Cells per pixel along each axis. */
  readonly block: number;
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
}

/** 0 no height, 1 level 0, 2 level not known, 3 to 5 levels 1 to 3. */
function rankOf(i: Inspection, cell: number): number {
  if (i.mask[cell] === 0) return 0;
  const lv = i.level[cell]!;
  if (lv > 3) return 2;
  return lv === 0 ? 1 : lv + 2;
}

/** The colour of a block whose highest rank is in `cell`. `stripe` alternates between neighbouring pixels. */
function colorOf(i: Inspection, band: MapBand, rank: number, cell: number, stripe: number): Rgb {
  if (rank === 0) return MISSING[stripe]!;
  if (rank === 1) return LEVEL_0;
  if (rank === 2) return UNRESOLVED;
  return band === 'level' ? LEVEL_COLOR[rank - 3]! : REASON_COLOR[i.reason[cell]!] ?? UNRESOLVED;
}

export function levelMap(i: Inspection, band: MapBand, maxSide: number): LevelMap {
  const block = Math.max(1, Math.ceil(Math.max(i.cols, i.rows) / maxSide));
  const width = Math.ceil(i.cols / block);
  const height = Math.ceil(i.rows / block);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      let best = -1;
      let rank = -1;
      const rowEnd = Math.min(i.rows, (height - py) * block);
      const colEnd = Math.min(i.cols, (px + 1) * block);
      for (let r = (height - 1 - py) * block; r < rowEnd; r++) {
        for (let c = px * block; c < colEnd; c++) {
          const k = rankOf(i, r * i.cols + c);
          if (k > rank) { rank = k; best = r * i.cols + c; }
        }
      }
      const color = colorOf(i, band, rank, best, ((px + py) >> 1) % 2);
      rgba.set([...color, 255], (py * width + px) * 4);
    }
  }
  return { width, height, block, rgba };
}

/** The cell at the middle of a picture position given as fractions of its width and height. */
export function cellAtMap(map: Pick<LevelMap, 'width' | 'height' | 'block'>, grid: { readonly cols: number; readonly rows: number }, fx: number, fy: number): number {
  const at = (f: number, pixels: number): number => Math.min(pixels - 1, Math.max(0, Math.floor(f * pixels)));
  const middle = Math.floor(map.block / 2);
  const col = Math.min(grid.cols - 1, at(fx, map.width) * map.block + middle);
  const row = Math.min(grid.rows - 1, (map.height - 1 - at(fy, map.height)) * map.block + middle);
  return row * grid.cols + col;
}

export interface LegendRow {
  readonly label: string;
  /** Null for the striped cells with no height. */
  readonly color: Rgb | null;
}

export function mapLegend(band: MapBand): LegendRow[] {
  const flagged: LegendRow[] = band === 'level'
    ? LEVEL_COLOR.map((color, k) => ({ label: `Level ${k + 1}`, color }))
    : Object.entries(REASON_COLOR).map(([code, color]) => ({ label: `${FINDING_REASON[Number(code)]![0]!.toUpperCase()}${FINDING_REASON[Number(code)]!.slice(1)}`, color }));
  return [{ label: 'Level 0, no reason found', color: LEVEL_0 }, ...flagged, { label: 'Level not known', color: UNRESOLVED }, { label: 'No height, or outside the analysis area', color: null }];
}
