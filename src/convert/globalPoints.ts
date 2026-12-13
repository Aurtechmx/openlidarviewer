/**
 * globalPoints.ts
 *
 * Reconstructs full-precision *global* coordinates from a `PointCloud` (whose
 * positions are stored local to an integer `origin`), and carries the
 * per-point attributes the writers need. Keeping coordinates in Float64 here
 * lets the reprojection step run in double precision and lets the LAS writer
 * pick an honest scale/offset.
 *
 * Pure data — no DOM, no three.js.
 */

import type { PointCloud } from '../model/PointCloud';
import { sourcePositions } from '../model/pointFrames';

/** Global-space points plus the attributes the output writers consume. */
export interface GlobalPoints {
  readonly count: number;
  /** Global X / Y / Z, one entry per point (Float64 for precision). */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Interleaved rgb (0–255), or undefined. */
  readonly colors?: Uint8Array;
  readonly intensity?: Uint16Array;
  /** Intensity as measured, NaN where missing, when the 16-bit store changes it. */
  readonly sourceIntensity?: Float64Array;
  readonly classification?: Uint8Array;
  /** Classification flags in the extended layout (Synthetic 1, Key-Point 2, Withheld 4, Overlap 8). */
  readonly classificationFlags?: Uint8Array;
  readonly returnNumber?: Uint8Array;
  readonly returnCount?: Uint8Array;
  readonly pointSourceId?: Uint16Array;
  readonly gpsTime?: Float64Array;
  /** Interleaved 16-bit rgb as the source stored it; overrides `colors` in LAS output. */
  readonly rgb16?: Uint16Array;
  /** Near-infrared as the source stored it. */
  readonly nir?: Uint16Array;
  /** LAS Extra Bytes as stored, the same width per point, and their record 4 descriptor. */
  readonly extraBytes?: Uint8Array;
  readonly extraBytesRecord?: Uint8Array;
  /** Scan angle in degrees (as decoded by lasDecodeShared's scanAngleToDegrees). */
  readonly scanAngle?: Float32Array;
  readonly userData?: Uint8Array;
  /** Scanner channel 0–3 (extended formats only). */
  readonly scannerChannel?: Uint8Array;
  /** Scan direction flag, 0 or 1. */
  readonly scanDirection?: Uint8Array;
  /** Edge-of-flight-line flag, 0 or 1. */
  readonly edgeOfFlightLine?: Uint8Array;
  /** Attribute validity bits (colour 1, intensity 2); absent means all valid. */
  readonly attributeInvalid?: Uint8Array;
}

/**
 * Lift a `PointCloud` into global coordinates. `global = local + sourceOrigin`,
 * computed in Float64 so survey eastings/northings keep their precision. The
 * source origin is the file's own frame, fixed for the cloud's life, so a
 * global export stays in real-world coordinates even after a layer mounts
 * into a project frame (the two origins coincide until then).
 */
export function cloudToGlobal(cloud: PointCloud): GlobalPoints {
  const n = cloud.pointCount;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const p = sourcePositions(cloud);
  const [ox, oy, oz] = cloud.sourceOrigin;
  for (let i = 0; i < n; i++) {
    x[i] = p[i * 3] + ox;
    y[i] = p[i * 3 + 1] + oy;
    z[i] = p[i * 3 + 2] + oz;
  }
  return {
    count: n,
    x,
    y,
    z,
    colors: cloud.colors,
    intensity: cloud.intensity,
    sourceIntensity: cloud.sourceIntensity,
    classification: cloud.classification,
    classificationFlags: cloud.classificationFlags,
    returnNumber: cloud.returnNumber,
    returnCount: cloud.returnCount,
    pointSourceId: cloud.pointSourceId,
    gpsTime: cloud.gpsTime,
    rgb16: cloud.rgb16,
    nir: cloud.nir,
    extraBytes: cloud.extraBytes,
    extraBytesRecord: cloud.extraBytesRecord,
    scanAngle: cloud.scanAngle,
    userData: cloud.userData,
    scannerChannel: cloud.scannerChannel,
    scanDirection: cloud.scanDirection,
    edgeOfFlightLine: cloud.edgeOfFlightLine,
    attributeInvalid: cloud.attributeInvalid,
  };
}

/** Axis-aligned min/max over the global coordinates. */
export function globalBounds(g: GlobalPoints): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.count; i++) {
    if (g.x[i] < min[0]) min[0] = g.x[i];
    if (g.y[i] < min[1]) min[1] = g.y[i];
    if (g.z[i] < min[2]) min[2] = g.z[i];
    if (g.x[i] > max[0]) max[0] = g.x[i];
    if (g.y[i] > max[1]) max[1] = g.y[i];
    if (g.z[i] > max[2]) max[2] = g.z[i];
  }
  if (g.count === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  return { min, max };
}
