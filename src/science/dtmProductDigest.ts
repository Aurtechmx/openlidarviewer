/**
 * dtmProductDigest.ts
 *
 * A SHA-256 over the actual DTM SURFACE the viewer produced — the product, not
 * the method. It answers a question `dtmMethodDigest` cannot: did two runs emit
 * the SAME grid of heights? The method digest (`liveDtmDescriptor.ts`) proves
 * only that the same algorithm was configured; two runs of one algorithm over
 * different points, or over the same points after a numerical change upstream,
 * share a method digest yet deliver different surfaces. This digest moves the
 * moment any delivered cell, any coverage state, the grid geometry, the CRS
 * codes, or the recorded method digest changes.
 *
 * WHAT IS HASHED, and why exactly this. The digest is taken over one framed
 * byte stream:
 *
 *   [4-byte LE uint32: header byte length] [header UTF-8] [Z bytes] [coverage bytes]
 *
 *   header  — a canonical, key-sorted, explicitly-typed JSON object carrying
 *             schemaVersion, cols, rows, cellSizeM, originH1, originH2,
 *             horizontalEpsg, verticalEpsg, dtype ('Float64' | 'Float32'),
 *             endianness ('LE'), the two payload byte lengths, and the optional
 *             methodDigest. The header's own length prefix and its recorded
 *             payload lengths frame every section, so no two distinct inputs
 *             concatenate to the same stream.
 *   Z bytes — the elevation array written element-by-element as EXPLICIT
 *             little-endian floats through a DataView (`setFloat64` /
 *             `setFloat32` with littleEndian = true), NOT the typed array's
 *             own `.buffer`. A raw buffer view is host-endian, so the same
 *             surface would digest differently on a big-endian machine; writing
 *             LE explicitly makes the digest platform-independent. `dtype`
 *             records the element width so a Float32 surface and a Float64
 *             surface of equal values never collide, and the endianness field
 *             records the convention the bytes were written in.
 *   coverage — the per-cell provenance array (Uint8, one byte per cell); byte
 *             order is not a concern for a single-byte element.
 *
 * The digest is deliberately blind to per-run confidence, counts, warnings and
 * prose: two runs that agree on geometry, heights, coverage, CRS and method
 * ARE the same product regardless of those. CRS codes are IN because a grid of
 * identical numbers under a different horizontal/vertical EPSG is a different
 * surface on the ground.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic. The stream is hashed
 * piece by piece (`hashSteps.ts`), so it is never held whole and a caller on
 * the page can pause between pieces. Consumed by validation and
 * (later) export-provenance paths only; never imported from an eager module, so
 * it stays out of the index chunk.
 */

import { canonicalize } from '../render/measure/auditLog';
import { IncrementalSha256 } from '../io/heavy/incrementalSha256';
import { runSteps, type Steps } from '../simulation/simulationSteps';
import { feedBytes, feedFloat32, feedFloat64 } from './hashSteps';

/** Schema of the digested header. Bump only on a breaking layout change. */
export const DTM_PRODUCT_DIGEST_SCHEMA = 1 as const;

/**
 * The minimal projection of a DTM surface the digest reads. `DtmGrid`
 * (`terrain/ground/cellConfidence.ts`) — the shipped product — is structurally
 * assignable to this, as is the validation surface from `dtmSurfaceModel.ts`.
 * `z` accepts either float width so the digest survives the Float32 → Float64
 * flip; the element type is recorded in the digest either way.
 */
export interface DtmProductInput {
  /** Elevation per cell, row-major. */
  readonly z: Float32Array | Float64Array;
  /** Per-cell provenance/coverage state, one byte per cell, row-major. */
  readonly coverage: Uint8Array;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly originH1: number;
  readonly originH2: number;
  /** Numeric horizontal EPSG, or null/undefined when the resolver had none. */
  readonly horizontalEpsg?: number | null;
  /** Numeric vertical EPSG, or null/undefined when none was declared. */
  readonly verticalEpsg?: number | null;
}

/** The float width of the Z array, recorded in the digest header. */
type FloatDtype = 'Float64' | 'Float32';

function floatDtype(z: Float32Array | Float64Array): FloatDtype {
  if (z instanceof Float64Array) return 'Float64';
  if (z instanceof Float32Array) return 'Float32';
  throw new TypeError('dtmProductDigest: z must be a Float32Array or Float64Array');
}

/**
 * SHA-256 (lowercase hex) over a DTM surface's geometry, CRS, delivered heights
 * and coverage, plus an optional method digest. Identical surfaces yield an
 * identical digest; any change to a Z cell, a coverage state, the grid
 * geometry, the CRS codes, the float width, or `methodDigest` moves it.
 *
 * `methodDigest`, when supplied, binds a surface to the method that made it:
 * two surfaces equal in every cell but produced under different method digests
 * digest differently, so the pair (surface, method) is what is proven equal.
 */
export function dtmProductDigest(dtm: DtmProductInput, methodDigest?: string): string {
  return runSteps(dtmProductDigestSteps(dtm, methodDigest));
}

/** {@link dtmProductDigest} in bounded steps. `dtm` must not change between them. */
export function* dtmProductDigestSteps(dtm: DtmProductInput, methodDigest?: string): Steps<string> {
  const dtype = floatDtype(dtm.z);
  const cellCount = dtm.cols * dtm.rows;
  if (dtm.z.length !== cellCount) {
    throw new RangeError(
      `dtmProductDigest: z.length ${dtm.z.length} does not match cols*rows ${cellCount}`,
    );
  }
  if (dtm.coverage.length !== cellCount) {
    throw new RangeError(
      `dtmProductDigest: coverage.length ${dtm.coverage.length} does not match cols*rows ${cellCount}`,
    );
  }

  // Explicitly-typed, key-sorted header. `?? null` normalises absent CRS codes
  // and method digest to a single form so an undefined and an explicit null
  // produce one digest.
  const headerBytes = new TextEncoder().encode(
    canonicalize({
      schemaVersion: DTM_PRODUCT_DIGEST_SCHEMA,
      cols: dtm.cols,
      rows: dtm.rows,
      cellSizeM: dtm.cellSizeM,
      originH1: dtm.originH1,
      originH2: dtm.originH2,
      horizontalEpsg: dtm.horizontalEpsg ?? null,
      verticalEpsg: dtm.verticalEpsg ?? null,
      dtype,
      endianness: 'LE',
      zByteLength: cellCount * (dtype === 'Float64' ? 8 : 4),
      coverageByteLength: dtm.coverage.length,
      methodDigest: methodDigest ?? null,
    }),
  );

  // Frame: [header length as 4-byte LE uint32][header][Z bytes][coverage bytes].
  // The length prefix plus the two byte lengths recorded inside the header make
  // every section boundary explicit, so distinct inputs cannot alias.
  const headerLength = new Uint8Array(4);
  new DataView(headerLength.buffer).setUint32(0, headerBytes.length, true);
  const hasher = new IncrementalSha256().update(headerLength).update(headerBytes);
  yield* (dtype === 'Float64' ? feedFloat64 : feedFloat32)(hasher, dtm.z);
  yield* feedBytes(hasher, dtm.coverage);
  return hasher.digestHex();
}
