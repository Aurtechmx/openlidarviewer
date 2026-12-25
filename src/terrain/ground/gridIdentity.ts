/**
 * gridIdentity.ts: an ID for one terrain grid at one place in the world.
 *
 * Two grids share it when their heights, support, selection, cell geometry,
 * world position, coordinate system and unit factors are equal. A record that
 * names a cell or a comparison stores it, so a reader can tell whether the
 * terrain in front of them is the one the record was made on.
 *
 * Pure: no DOM.
 */
import { dtmProductDigest, type DtmProductInput } from '../../science/dtmProductDigest';
import { parametersSha256 } from '../../process/runRecord';
import { SHA256_HEX, type ClosedSchema } from '../../process/closedSchema';
import { sha256Hex } from '../export/sha256';

const factor: ClosedSchema = { type: 'nullable', of: { type: 'number', above: 0 } };
const GRID_PARAMETERS: ClosedSchema = {
  type: 'record',
  fields: {
    surface: { type: 'text', pattern: SHA256_HEX },
    selection: { type: 'nullable', of: { type: 'text', pattern: SHA256_HEX } },
    worldOrigin: { type: 'list', length: 3, of: { type: 'number' } },
    crs: { type: 'nullable', of: { type: 'text' } },
    horizontalUnitToMetres: factor,
    verticalUnitToMetres: factor,
  },
};

export interface GridFrame {
  readonly crs: string | null;
  readonly horizontalUnitToMetres: number | null;
  readonly verticalUnitToMetres: number | null;
}

/** The frame a terrain on screen is identified in. Every record of that terrain takes it from here, so they name the same grid. */
export function gridFrameOf(
  dtm: { readonly crs?: string | null },
  panel: { readonly crsName: string | null; readonly resolvedUnitToMetres: number | null; readonly verticalUnitToMetres?: number | null },
): GridFrame & { readonly crs: string } {
  return { crs: dtm.crs ?? panel.crsName ?? 'the scan\'s coordinate system', horizontalUnitToMetres: panel.resolvedUnitToMetres, verticalUnitToMetres: panel.verticalUnitToMetres ?? null };
}

export function gridIdentity(
  grid: DtmProductInput & { readonly selection?: ArrayLike<number> },
  worldOrigin: { readonly x: number; readonly y: number; readonly z: number },
  frame: GridFrame,
): string {
  const sha = parametersSha256(GRID_PARAMETERS, {
    surface: dtmProductDigest(grid),
    selection: grid.selection ? sha256Hex(Uint8Array.from(grid.selection, (v) => (v === 0 ? 0 : 1))) : null,
    worldOrigin: [worldOrigin.x, worldOrigin.y, worldOrigin.z],
    crs: frame.crs,
    horizontalUnitToMetres: frame.horizontalUnitToMetres,
    verticalUnitToMetres: frame.verticalUnitToMetres,
  });
  return `grid-${sha.slice(0, 58)}`;
}
