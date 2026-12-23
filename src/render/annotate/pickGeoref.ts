/**
 * pickGeoref.ts
 *
 * Turns a picked cloud + point index into the world-frame fields an annotation
 * carries: the survey `worldPosition` (local + the cloud's source origin), the
 * owning `layerId`, and an optional CRS label.
 *
 * Pure: it depends on a structural `AnnotationPickCloud` surface, not on the
 * concrete `PointCloud` (which pulls in three.js-adjacent code), so this stays
 * Node-testable alongside the rest of the annotation model. The real
 * `PointCloud` satisfies the surface structurally — `worldXYZ(index)` folds the
 * cloud's own `sourceOrigin`, exactly what `Viewer._infoForHit` already uses.
 */

import type { Vec3Object } from './types';

/**
 * The minimal cloud surface the annotation layer needs to georeference a pick.
 * `PointCloud` satisfies this structurally.
 */
export interface AnnotationPickCloud {
  /** Stable layer identity — the cloud's display name / source filename. */
  readonly name: string;
  /** Optional CRS metadata, for the annotation's world-frame label. */
  readonly metadata?: { readonly crs?: { readonly name?: string } | null } | null;
  /**
   * World coordinate of point `index`, as `positions[index] + sourceOrigin`.
   * Survey-frame, fixed for the cloud's life (float64-transform invariant).
   */
  worldXYZ(index: number, out?: [number, number, number]): [number, number, number];
}

/** The world-frame provenance an annotation stores about the point it marks. */
export interface AnnotationGeoref {
  /** Survey coordinate — local render position folded with the source origin. */
  worldPosition: Vec3Object;
  /** The cloud the point was picked on. */
  layerId: string;
  /** Human-readable CRS label (e.g. `EPSG:25830`), when the cloud declares one. */
  crs?: string;
  /** The picked cloud object, so the owner can be resolved from it. Not stored. */
  pickedCloud?: unknown;
  /** The streamed source object the point was picked on, for the same use. Not stored. */
  pickedStream?: unknown;
}

/**
 * Derive the world-frame fields for an annotation from the picked cloud and the
 * hit point's index. `crs` is the caller-resolved coordinate-system label; it is
 * attached only when present so an annotation on a CRS-less scan stays honest.
 */
export function georefFromPick(
  cloud: AnnotationPickCloud,
  index: number,
  crs?: string,
): AnnotationGeoref {
  const w = cloud.worldXYZ(index);
  const georef: AnnotationGeoref = {
    worldPosition: { x: w[0], y: w[1], z: w[2] },
    layerId: cloud.name,
  };
  if (crs !== undefined && crs.length > 0) georef.crs = crs;
  return georef;
}

/**
 * A human-readable CRS label for an annotation's world frame, or undefined when
 * the cloud declares none. Structural param so callers need no io/crs import;
 * `CrsInfo.name` is already a best-effort label ("WGS 84 / UTM zone 12N").
 */
export function crsLabelFor(crs: { name?: string } | null | undefined): string | undefined {
  const name = crs?.name;
  return name !== undefined && name.length > 0 ? name : undefined;
}

/**
 * The georef for a DETAILED static pick, or undefined for a streaming / missed
 * pick. Folds the pick cloud's origin and CRS label so the annotation stores a
 * survey coordinate; a caller with no detailed pick keeps only render-local.
 */
export function annotationGeorefFor(
  pick: { cloud: AnnotationPickCloud; index: number } | null | undefined,
  resolvedCrsLabel?: string | null,
): AnnotationGeoref | undefined {
  if (!pick) return undefined;
  // Prefer the RESOLVED per-cloud CRS label the caller supplies: an annotation
  // created after a user override to CRS B must not store the file's declared CRS
  // A, which the report would then read as the annotation's frame. A wired caller
  // passing `null` means the pick's cloud resolved to Local / no-CRS and stores no
  // label. Only a pure caller (none supplied) falls back to the declared CRS.
  const label =
    resolvedCrsLabel !== undefined
      ? (resolvedCrsLabel ?? undefined)
      : crsLabelFor(pick.cloud.metadata?.crs);
  return { ...georefFromPick(pick.cloud, pick.index, label), pickedCloud: pick.cloud };
}

/**
 * The georef for a pin placed on a STREAMED scan. A streamed hit has no
 * detailed pick, so the survey coordinate is the render-local point folded
 * with the stream's render origin, as Inspect reports it, and the label is the
 * stream's resolved CRS. Undefined with no stream, so the pin keeps only its
 * viewer position.
 */
export function streamedAnnotationGeoref(
  local: Vec3Object,
  stream: { readonly name: string; readonly renderOrigin: readonly [number, number, number] } | null | undefined,
  resolvedCrsLabel?: string | null,
): AnnotationGeoref | undefined {
  if (!stream) return undefined;
  const [ox, oy, oz] = stream.renderOrigin;
  const georef: AnnotationGeoref = { worldPosition: { x: local.x + ox, y: local.y + oy, z: local.z + oz }, layerId: stream.name, pickedStream: stream };
  if (resolvedCrsLabel) georef.crs = resolvedCrsLabel;
  return georef;
}
