/**
 * heldCheckpointComparison.ts: the checkpoint comparison made last, kept so a
 * review package can include its summary. It is dropped when the terrain it
 * was made on stops being the one on screen.
 */
import type { AnalysedBasis } from '../terrain/export/analysedBasis';
import type { CheckpointComparison } from '../validation/checkpointTerrain';

export interface HeldCheckpointComparison {
  readonly comparison: CheckpointComparison;
  /** The viewer's ID of the analysed scan. */
  readonly layerId: string | null;
  readonly analysedBasis: AnalysedBasis | null;
  readonly crs: string;
  readonly unit: string;
  /** The ID of the terrain grid, digested when first asked for. */
  readonly terrainId: () => string;
  readonly isStale: () => boolean;
}

let held: HeldCheckpointComparison | null = null;
let leave: (() => void) | null = null;

function drop(): void {
  held = null;
  leave?.();
  leave = null;
}

/** Hold `h` in place of the one before. `onResultChange` tells when the terrain result may have changed. */
export function holdCheckpointComparison(h: HeldCheckpointComparison, onResultChange?: (fn: () => void) => () => void): void {
  drop();
  held = h;
  leave = onResultChange?.(() => { heldCheckpointComparison(); }) ?? null;
}

/** The held comparison, or null when there is none for the terrain on screen. */
export function heldCheckpointComparison(): HeldCheckpointComparison | null {
  if (held?.isStale()) drop();
  return held;
}
