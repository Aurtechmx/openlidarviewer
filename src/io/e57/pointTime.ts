/**
 * pointTime.ts: how the per-point time of an E57 reaches the cloud.
 *
 * ASTM E2807 gives each point of a scan a `timeStamp` in seconds counted from
 * the scan's `acquisitionStart`, a dateTime whose `dateTimeValue` is GPS time
 * in seconds since 1980-01-06. `isTimeStampInvalid` = 1 marks a value that is
 * not valid. Each scan (Data3D) has its own `acquisitionStart`.
 *
 * The decision is made per scan:
 *
 * - A scan that declares its start gets absolute time, held as adjusted
 *   standard GPS time (GPS seconds minus 1e9), which LAS 1.2 and LAS 1.4
 *   write in their GPS time field.
 * - A scan that does not declare its start gets no invented absolute time.
 *   Its offsets are kept as they are in one LAS Extra Bytes field,
 *   `time_offset_s` (double), which LAS 1.4 writes and every other output
 *   needs a reduced copy for.
 *
 * When only some scans declare a start, both are kept: GPS time for the
 * scans with a start (0 and marked invalid for the others), and
 * `time_offset_s` for every point, each counted from its own scan's start.
 * Whenever `time_offset_s` is written, each point's point source ID is the
 * 1-based number of its scan in the merged cloud, so the offsets of one scan
 * can be told apart from those of another.
 *
 * Pure: no DOM, no I/O.
 */

/** GPS seconds minus this is adjusted standard GPS time (LAS global encoding bit 0). */
export const ADJUSTED_STANDARD_GPS_OFFSET = 1e9;

/** The Extra Bytes field holding relative point time. */
export const TIME_OFFSET_FIELD = 'time_offset_s';

/**
 * How the merged cloud holds point time: absolute GPS time for every timed
 * scan (`gps`), GPS time for some scans and offsets for all (`mixed`),
 * offsets only (`offset`), or none.
 */
export type E57TimeMode = 'gps' | 'mixed' | 'offset' | null;

/** The facts of one merged scan this module reads. */
export interface E57TimedScan {
  readonly hasTime: boolean;
  /** The scan's declared `acquisitionStart` in GPS seconds, or null. */
  readonly acquisitionStart: number | null | undefined;
}

/**
 * `gps` when every scan that carries `timeStamp` declares an
 * `acquisitionStart`; `mixed` when some do and some do not; `offset` when
 * none does; null when no scan carries point time. A scan without
 * `timeStamp` does not decide the mode: its points are marked as having no
 * time.
 */
export function e57TimeMode(scans: readonly E57TimedScan[]): E57TimeMode {
  const timed = scans.filter((s) => s.hasTime);
  if (timed.length === 0) return null;
  const started = timed.filter((s) => s.acquisitionStart != null).length;
  return started === timed.length ? 'gps' : started > 0 ? 'mixed' : 'offset';
}

/**
 * Absolute adjusted standard GPS time from per-point offsets, for `mixed`.
 * `scanOf[i]` is the 1-based scan number of point i and `starts[k - 1]` the
 * GPS start of scan k, or null. A point with a start and a finite offset gets
 * `start - 1e9 + offset`; any other point gets 0 and the `invalidBit` in
 * `mask`, which is changed in place.
 */
export function gpsFromOffsets(
  offsets: Float64Array,
  scanOf: Uint16Array,
  starts: readonly (number | null)[],
  mask: Uint8Array,
  invalidBit: number,
): Float64Array<ArrayBuffer> {
  const gps = new Float64Array(offsets.length);
  for (let i = 0; i < offsets.length; i++) {
    const start = starts[scanOf[i] - 1];
    const t = offsets[i];
    if (start != null && Number.isFinite(t)) {
      // The large base is subtracted first, so it is exact before the offset is added.
      gps[i] = (start - ADJUSTED_STANDARD_GPS_OFFSET) + t;
    } else {
      mask[i] |= invalidBit;
    }
  }
  return gps;
}

const DESCRIPTOR = 192;
const DATA_TYPE_AT = 2;
const NAME_AT = 4;
const DESCRIPTION_AT = 160;
const TYPE_F64 = 10;

/** The offsets as one f64 Extra Bytes field per point, with its LASF_Spec record 4 descriptor. */
export function timeOffsetExtraBytes(offsets: Float64Array): { extraBytes: Uint8Array; extraBytesRecord: Uint8Array } {
  const extraBytes = new Uint8Array(offsets.length * 8);
  const view = new DataView(extraBytes.buffer);
  for (let i = 0; i < offsets.length; i++) view.setFloat64(i * 8, offsets[i], true);
  const extraBytesRecord = new Uint8Array(DESCRIPTOR);
  extraBytesRecord[DATA_TYPE_AT] = TYPE_F64;
  const name = TIME_OFFSET_FIELD;
  const description = 'seconds since scan start';
  for (let i = 0; i < name.length; i++) extraBytesRecord[NAME_AT + i] = name.charCodeAt(i);
  for (let i = 0; i < description.length; i++) extraBytesRecord[DESCRIPTION_AT + i] = description.charCodeAt(i);
  return { extraBytes, extraBytesRecord };
}
