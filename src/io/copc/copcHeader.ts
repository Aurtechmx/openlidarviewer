/**
 * copcHeader.ts
 *
 * Parses the LAS 1.4 public header and the COPC `info` VLR from a file's head
 * slice — the cheap preflight that produces {@link CopcMetadata} before any
 * hierarchy page or point chunk is read.
 *
 * Malformed input (a non-COPC point format, an impossible octree, a bad root
 * hierarchy size) is rejected with a typed `LoadError('malformed-file', …)` so
 * the load surfaces a clear message rather than failing deep in the pipeline.
 *
 * Pure — no DOM, no three.js, no I/O.
 */

import { LoadError } from '../loadErrors';
import { noReadablePoints } from '../noReadablePoints';
import { readSafeUint64 } from '../lasHeader';
import { recordLengthFitsFormat, minimumRecordLength } from '../../lasSemantics';
import { parseCrsFromVlrs } from '../crs';
import { MAX_COPC_HIERARCHY_PAGE_BYTES } from './copcHierarchy';
import type { CopcMetadata, CopcHeaderInfo, CopcInfo } from './copcTypes';

/** Offset of the COPC `info` VLR payload: 375 header + 54 VLR header. */
const INFO_VLR_PAYLOAD_OFFSET = 429;

/** Offset of the LAS Global Encoding field (uint16). */
const GLOBAL_ENCODING_OFFSET = 6;
/** Global Encoding bit 0: GPS time is Adjusted Standard GPS Time. */
const GLOBAL_ENCODING_GPS_STANDARD = 0x1;
/** Global Encoding bit 3: the return numbers are synthetic. */
const GLOBAL_ENCODING_SYNTHETIC_RETURNS = 0x8;

/** The minimum head-slice length: header + info VLR header + info payload. */
const MIN_HEAD_BYTES = INFO_VLR_PAYLOAD_OFFSET + 160;

/**
 * Parse the LAS 1.4 header and COPC `info` VLR from `headSlice` (at least the
 * first 589 bytes of the file). Throws `LoadError('malformed-file')` on
 * structurally invalid input.
 */
export function parseCopcMetadata(headSlice: ArrayBuffer): CopcMetadata {
  if (headSlice.byteLength < MIN_HEAD_BYTES) {
    throw new LoadError('malformed-file', 'COPC header slice is too short to parse.');
  }
  const view = new DataView(headSlice);

  // --- LAS 1.4 public header -------------------------------------------------
  const headerSize = view.getUint16(94, true);
  if (headerSize < 375) {
    throw new LoadError('malformed-file', 'LAS header size is invalid for a COPC file.');
  }

  // PDRF: low six bits; the two high bits are the LAZ compression flag.
  const pdrf = view.getUint8(104) & 0x3f;
  if (pdrf !== 6 && pdrf !== 7 && pdrf !== 8) {
    throw new LoadError(
      'malformed-file',
      `COPC requires point data record format 6, 7, or 8: this file is ${pdrf}.`,
    );
  }

  const pointRecordLength = view.getUint16(105, true);
  if (pointRecordLength <= 0) {
    throw new LoadError('malformed-file', 'LAS point record length is invalid.');
  }
  // The record must hold at least the fields its format defines; a shorter
  // declared length makes the decoder read past each record into the next.
  if (!recordLengthFitsFormat(pdrf, pointRecordLength)) {
    throw new LoadError(
      'malformed-file',
      `LAS point data record length ${pointRecordLength} is shorter than the ` +
        `${minimumRecordLength(pdrf)} bytes point data record format ${pdrf} requires.`,
    );
  }

  const pointCount = readSafeUint64(view, 247, 'LAS point count');
  const rootHierSize = readSafeUint64(view, INFO_VLR_PAYLOAD_OFFSET + 48, 'COPC root hierarchy size');
  // No points and no index is an empty file, not a damaged one. Its bounds and
  // cube may be unset, so this is decided before they are checked.
  if (pointCount === 0 && rootHierSize === 0) throw noReadablePoints('This file', 0, true);

  const scale: [number, number, number] = [
    view.getFloat64(131, true),
    view.getFloat64(139, true),
    view.getFloat64(147, true),
  ];
  const offset: [number, number, number] = [
    view.getFloat64(155, true),
    view.getFloat64(163, true),
    view.getFloat64(171, true),
  ];
  // Bounds are stored max-then-min per axis.
  const max: [number, number, number] = [
    view.getFloat64(179, true),
    view.getFloat64(195, true),
    view.getFloat64(211, true),
  ];
  const min: [number, number, number] = [
    view.getFloat64(187, true),
    view.getFloat64(203, true),
    view.getFloat64(219, true),
  ];
  // Scale, offset and bounds seed every coordinate conversion downstream —
  // the render origin, node bounds, camera framing. A non-finite value (or a
  // non-positive scale) from a corrupt header would propagate NaN through all
  // of them, so reject the file up front.
  if (scale.some((v) => !Number.isFinite(v) || v <= 0)) {
    throw new LoadError('malformed-file', 'LAS header scale factor is invalid.');
  }
  if (offset.some((v) => !Number.isFinite(v))) {
    throw new LoadError('malformed-file', 'LAS header offset is invalid.');
  }
  if (min.some((v) => !Number.isFinite(v)) || max.some((v) => !Number.isFinite(v))) {
    throw new LoadError('malformed-file', 'LAS header bounds are invalid.');
  }

  // walk the LAS VLR list for a LASF_Projection CRS VLR.
  // COPC files always start with the COPC info VLR at offset 375; any
  // LASF_Projection VLRs follow it. A slice that ends before the last VLR
  // gives the CRS of the records in it, or null; `CopcSource.open` reads the
  // rest of the list and resolves the CRS again.
  const numVlr = view.getUint32(100, true);
  const crs = (numVlr > 0)
    ? parseCrsFromVlrs(headSlice, headerSize, numVlr)
    : null;

  // LAS Global Encoding: bit 0 names the GPS time convention, bit 3 declares
  // the return numbers synthetic. COPC is LAS 1.4, where both bits are defined.
  const globalEncoding = view.getUint16(GLOBAL_ENCODING_OFFSET, true);

  const header: CopcHeaderInfo = {
    pointDataRecordFormat: pdrf,
    pointRecordLength,
    pointCount,
    scale,
    offset,
    min,
    max,
    hasRgb: pdrf === 7 || pdrf === 8,
    hasGpsTime: true,
    crs,
    gpsTimeType: (globalEncoding & GLOBAL_ENCODING_GPS_STANDARD) !== 0 ? 'adjusted-standard' : 'week',
    syntheticReturnNumbers: (globalEncoding & GLOBAL_ENCODING_SYNTHETIC_RETURNS) !== 0,
    pointDataOffset: view.getUint32(96, true),
    lazCompressed: (view.getUint8(104) & 0x80) !== 0,
  };

  // --- COPC info VLR payload -------------------------------------------------
  const ip = INFO_VLR_PAYLOAD_OFFSET;
  const info: CopcInfo = {
    center: [
      view.getFloat64(ip, true),
      view.getFloat64(ip + 8, true),
      view.getFloat64(ip + 16, true),
    ],
    halfsize: view.getFloat64(ip + 24, true),
    spacing: view.getFloat64(ip + 32, true),
    rootHierOffset: readSafeUint64(view, ip + 40, 'COPC root hierarchy offset'),
    rootHierSize,
    gpsTimeRange: [
      view.getFloat64(ip + 56, true),
      view.getFloat64(ip + 64, true),
    ],
  };

  // The octree center becomes the render origin (floored); a NaN here would
  // survive into bounds and camera framing for the whole session.
  if (info.center.some((v) => !Number.isFinite(v))) {
    throw new LoadError('malformed-file', 'COPC octree center is invalid.');
  }
  if (!Number.isFinite(info.halfsize) || info.halfsize <= 0) {
    throw new LoadError('malformed-file', 'COPC octree half-size is invalid.');
  }
  if (!Number.isFinite(info.spacing) || info.spacing <= 0) {
    throw new LoadError('malformed-file', 'COPC point spacing is invalid.');
  }
  if (
    !Number.isFinite(info.rootHierOffset) ||
    info.rootHierOffset <= 0 ||
    !Number.isFinite(info.rootHierSize) ||
    info.rootHierSize <= 0 ||
    info.rootHierSize % 32 !== 0 ||
    info.rootHierSize > MAX_COPC_HIERARCHY_PAGE_BYTES
  ) {
    throw new LoadError('malformed-file', 'COPC root hierarchy location is invalid.');
  }

  return { header, info };
}
