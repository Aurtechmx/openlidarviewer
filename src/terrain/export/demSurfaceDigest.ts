/**
 * demSurfaceDigest.ts
 *
 * The "Surface digest" a DEM package README prints: a SHA-256 over the DTM
 * band as the package delivers it, so two packages share the value exactly
 * when they deliver the same terrain under the same method.
 *
 * Canonical form, version tag `olv-dem-surface/2`:
 *
 *   [4-byte LE uint32: header length] [header UTF-8] [samples] [coverage]
 *
 *   header   key-sorted JSON: the version tag, cols, rows, cell size, the
 *            placed lower-left origin, the horizontal EPSG, whether it is
 *            geographic, the horizontal unit, the vertical EPSG and vertical
 *            unit code the DTM GeoTIFF carries (null when it carries none),
 *            the NoData value, the sample type and order, and the method
 *            digest when there is one.
 *   samples  one float32 per cell, little-endian, north-first row-major: the
 *            value the GeoTIFF stores, which is the height with the world Z
 *            origin restored, or the NoData value for an uncovered or
 *            non-finite cell. Taken through the writer's own helpers
 *            ({@link writtenSample}, {@link northFirstGridRow}).
 *   coverage one byte per cell in the same north-first order: 0 uncovered,
 *            otherwise the cell's coverage state.
 *
 * Version 1 hashed the grid before the world Z origin was restored and
 * without a vertical EPSG; the tag keeps the versions apart. The per-file
 * SHA-256 manifest is separate and still answers byte identity of each file.
 */

import { canonicalize } from '../../render/measure/auditLog';
import { sha256Hex } from './sha256';
import { northFirstGridRow, writtenSample } from './demGeoTiff';

export const DEM_SURFACE_DIGEST_VERSION = 'olv-dem-surface/2' as const;

export interface DemSurfaceDigestInput {
  /** The DTM band values as written: heights with the world Z origin restored. */
  readonly values: ArrayLike<number>;
  readonly coverage: ArrayLike<number>;
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  /** Placed lower-left corner of the grid, in CRS units. */
  readonly originX: number;
  readonly originY: number;
  readonly horizontalEpsg: number | null;
  readonly isGeographic: boolean;
  readonly horizontalUnit: string;
  /** The vertical EPSG the DTM GeoTIFF carries, or null when it carries none. */
  readonly verticalEpsg: number | null;
  /** The GeoTIFF vertical unit code of the heights, or null when unknown. */
  readonly verticalUnitCode: number | null;
  readonly noData: number;
}

export function demSurfaceDigest(input: DemSurfaceDigestInput, methodDigest?: string | null): string {
  const { cols, rows } = input;
  const n = cols * rows;
  if (input.values.length !== n || input.coverage.length !== n) {
    throw new RangeError(`demSurfaceDigest: arrays do not match ${cols} x ${rows} cells`);
  }
  const samples = new Uint8Array(n * 4);
  const dv = new DataView(samples.buffer);
  const coverage = new Uint8Array(n);
  let k = 0;
  for (let r = 0; r < rows; r++) {
    const base = northFirstGridRow(r, rows) * cols;
    for (let c = 0; c < cols; c++, k++) {
      const i = base + c;
      dv.setFloat32(k * 4, writtenSample(input.values, input.coverage, i, input.noData), true);
      coverage[k] = input.coverage[i] & 0xff;
    }
  }
  const header = new TextEncoder().encode(canonicalize({
    version: DEM_SURFACE_DIGEST_VERSION,
    cols, rows,
    cellSize: input.cellSize,
    originX: input.originX,
    originY: input.originY,
    horizontalEpsg: input.horizontalEpsg,
    isGeographic: input.isGeographic,
    horizontalUnit: input.horizontalUnit,
    verticalEpsg: input.verticalEpsg,
    verticalUnitCode: input.verticalUnitCode,
    noData: input.noData,
    sampleType: 'float32-le',
    order: 'north-first-row-major',
    uncovered: 'nodata-sample-and-coverage-0',
    methodDigest: methodDigest ?? null,
  }));
  const stream = new Uint8Array(4 + header.length + samples.length + coverage.length);
  new DataView(stream.buffer).setUint32(0, header.length, true);
  stream.set(header, 4);
  stream.set(samples, 4 + header.length);
  stream.set(coverage, 4 + header.length + samples.length);
  return sha256Hex(stream);
}
