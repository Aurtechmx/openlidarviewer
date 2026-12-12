/**
 * layerFrames.ts: the checks a combination of loaded layers makes on their
 * coordinate systems before it runs or exports. Each layer is resolved on its
 * own (its bound override, else a record stored under its whole-file SHA-256,
 * else its declaration) through `resolveLayerCrs`, the resolve Layer Health
 * uses too, so a check never reads one layer's correction for another.
 */
import { resolveLayerCrs, type CrsService, type LayerCrsInput } from '../geo/CrsService';
import type { ResolvedCrs } from '../geo/CoordinateTypes';

/** What a layer check needs of the CRS service. The correction checks are optional for test fakes. */
export type LayerFrameService = Pick<CrsService, 'resolveFor'> & Partial<Pick<CrsService, 'correctionPending' | 'correctionUnverified'>>;

/** Each layer's resolved CRS, in order. */
export function resolveLayers(crs: LayerFrameService, layers: readonly LayerCrsInput[]): ResolvedCrs[] {
  return layers.map((c) => resolveLayerCrs(crs, c));
}

/**
 * Why a combination must not use a layer whose file could not be identified,
 * or null. A saved correction for its bytes may exist, so its header CRS is
 * not trusted until the checksum is retried or the user confirms it.
 */
function unverifiedCorrectionRefusal(crs: LayerFrameService, layers: readonly LayerCrsInput[], then: string): string | null {
  const unverified = layers.filter((c) => crs.correctionUnverified?.(c) === true);
  if (unverified.length === 0) return null;
  const names = unverified.map((c) => c.name).join(', ');
  const one = unverified.length === 1;
  return `The file checksum of ${names} could not be computed, so a CRS correction saved for ${one ? 'it' : 'them'} may not have been applied. `
    + `Make ${one ? 'it' : 'each'} the active scan and, under Coordinate system, choose Retry checksum, or Confirm header CRS if the declared CRS is right, or pick the correct CRS. Then ${then}.`;
}

/**
 * Why a combination cannot use these layers yet: a correction that is still
 * pending, or one that cannot be verified. Null when neither applies.
 */
export function layerIdentityRefusal(crs: LayerFrameService, layers: readonly LayerCrsInput[], then: string): string | null {
  return pendingCorrectionRefusal(crs, layers, then) ?? unverifiedCorrectionRefusal(crs, layers, then);
}

/**
 * Why a combination waits for a pending correction, or null. `then` is the
 * step to take once it settles, e.g. "run terrain analysis again".
 */
export function pendingCorrectionRefusal(crs: LayerFrameService, layers: readonly LayerCrsInput[], then: string): string | null {
  const pending = layers.filter((c) => crs.correctionPending?.(c) === true);
  if (pending.length === 0) return null;
  const names = pending.map((c) => c.name).join(', ');
  return `The coordinate system of ${names} may still change: a saved correction is matched to the file by its checksum, which is still being computed. Wait until it finishes, then ${then}.`;
}
