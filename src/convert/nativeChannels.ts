/**
 * nativeChannels.ts: put the stored 16-bit RGB, NIR and acquisition fields of a
 * source file, and its Extra Bytes, back on the loaded cloud for a LAS export.
 *
 * The loaded cloud keeps 8-bit colours and no NIR. A re-decode of the same
 * file holds them in the same record order, so they attach by index, and only
 * when every position and intensity agrees. Live edits (classes) stay those of
 * the loaded cloud.
 *
 * Pure: no DOM, no I/O.
 */
import type { PointCloud } from '../model/PointCloud';
import { sourcePositions } from '../model/pointFrames';
import { inheritSource } from '../model/sourceCredit';
import { acquisitionMissing } from './acquisitionFields';

/** Why the stored values could not be attached. */
export const NATIVE_CHANNELS_MISMATCH =
  'The re-read source records do not match the loaded points one to one, so their stored values were not used.';

function sameValues(a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * True when record `i` of `full` is point `i` of `loaded` for every point.
 * Colours are compared too, so records at the same place but of another
 * revision do not match.
 */
function sameRecords(loaded: PointCloud, full: PointCloud): boolean {
  return loaded.pointCount === full.pointCount
    && (loaded.loadStride ?? 1) === 1 && (full.loadStride ?? 1) === 1
    && !loaded.pointReduction && !full.pointReduction
    && loaded.sourceOrigin.every((v, k) => v === full.sourceOrigin[k])
    && sameValues(sourcePositions(loaded), sourcePositions(full))
    && sameValues(loaded.intensity, full.intensity)
    && sameValues(loaded.gpsTime, full.gpsTime)
    && sameValues(loaded.colors, full.colors);
}

/** `loaded` with `full`'s stored channels, or null when the records do not match. */
export function withNativeChannels(loaded: PointCloud, full: PointCloud): PointCloud | null {
  if (!sameRecords(loaded, full)) return null;
  const { rgb16, nir, extraBytes, extraBytesRecord, scanAngle, userData, scannerChannel, scanDirection, edgeOfFlightLine } = full;
  // A shallow copy: every buffer and the class state stay shared with the loaded cloud,
  // and so does its source credit.
  return inheritSource(Object.assign(Object.create(Object.getPrototypeOf(loaded) as object) as PointCloud, loaded,
    { rgb16, nir, extraBytes, extraBytesRecord, scanAngle, userData, scannerChannel, scanDirection, edgeOfFlightLine }), loaded);
}

/**
 * Whether a LAS export of the loaded cloud needs the source records re-read:
 * for stored RGB, NIR or extra bytes the display colours cannot hold, or for
 * acquisition fields the source format carries and the display load did not
 * decode. The two are independent, so a source without colour is read again
 * for its scan angle, user data, scanner channel and flags.
 */
export function needsNativeChannels(cloud: PointCloud, format: string): boolean {
  if (acquisitionMissing(cloud, format).length > 0) return true;
  const s = cloud.metadata?.spectral;
  if (!s || cloud.rgb16 || cloud.nir || cloud.extraBytes) return false;
  return format === 'las14' ? !!(s.rgb || s.nir || s.extraBytes) : format === 'las' ? !!s.rgb : false;
}
