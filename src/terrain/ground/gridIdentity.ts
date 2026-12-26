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
import { dtmProductDigestSteps, type DtmProductInput } from '../../science/dtmProductDigest';
import { parametersSha256 } from '../../process/runRecord';
import { SHA256_HEX, type ClosedSchema } from '../../process/closedSchema';
import { bytesDigestSteps } from '../../science/hashSteps';
import { runSteps, type Steps } from '../../simulation/simulationSteps';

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

/** The world position and the frame of a terrain on screen. With no world position the first is zero and no coordinate system is named. */
export function placedGrid(
  dtm: Parameters<typeof gridFrameOf>[0],
  panel: Parameters<typeof gridFrameOf>[1] & { readonly worldOriginX: number | null; readonly worldOriginY: number | null; readonly worldOriginZ: number | null },
): { readonly worldOrigin: { readonly x: number; readonly y: number; readonly z: number }; readonly frame: GridFrame } {
  const { worldOriginX: x, worldOriginY: y, worldOriginZ: z } = panel;
  const frame = gridFrameOf(dtm, panel);
  return x !== null && y !== null && z !== null ? { worldOrigin: { x, y, z }, frame } : { worldOrigin: { x: 0, y: 0, z: 0 }, frame: { ...frame, crs: null } };
}

export function gridIdentity(...args: Parameters<typeof gridIdentitySteps>): string {
  return runSteps(gridIdentitySteps(...args));
}

/** {@link gridIdentity} in bounded steps. `grid` must not change between them. */
export function* gridIdentitySteps(
  grid: DtmProductInput & { readonly selection?: ArrayLike<number> },
  worldOrigin: { readonly x: number; readonly y: number; readonly z: number },
  frame: GridFrame,
): Steps<string> {
  const surface = yield* dtmProductDigestSteps(grid);
  let selection: string | null = null;
  if (grid.selection) {
    const chosen = new Uint8Array(grid.selection.length);
    for (let i = 0; i < chosen.length; i++) chosen[i] = grid.selection[i] === 0 ? 0 : 1;
    yield;
    selection = yield* bytesDigestSteps(chosen);
  }
  const sha = parametersSha256(GRID_PARAMETERS, {
    surface,
    selection,
    worldOrigin: [worldOrigin.x, worldOrigin.y, worldOrigin.z],
    crs: frame.crs,
    horizontalUnitToMetres: frame.horizontalUnitToMetres,
    verticalUnitToMetres: frame.verticalUnitToMetres,
  });
  return `grid-${sha.slice(0, 58)}`;
}
