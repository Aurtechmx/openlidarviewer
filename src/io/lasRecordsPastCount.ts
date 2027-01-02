/**
 * lasRecordsPastCount.ts: where the point records of an uncompressed LAS end,
 * and a header that declares fewer of them than the file holds, as when the
 * program that wrote it stopped before it updated the header. The declared
 * points are read, and the load says what was left.
 */

import type { ByteRangeReader } from './crs';
import type { LasHeader } from './lasHeader';
import { recordWorld } from './lasDataOrigin';
import { LoadError } from './loadErrors';
import type { Truncation } from './truncation';

export interface RecordsPastCount {
  readonly truncation: Truncation;
  readonly warning: string;
}

/** An extended record's header, and where its user id, record id and 64-bit length sit. */
const EVLR_HEADER_BYTES = 60;
const EVLR_USER_ID = 2;
const EVLR_RECORD_ID = 18;
const EVLR_LENGTH = 20;
/** The record id of waveform data packets. */
const WAVEFORM_PACKETS = 65535;
/** Extended records walked before the rest is taken as true. */
const MAX_EVLRS = 64;

const n = (v: number): string => v.toLocaleString('en-US');
const pointsText = (v: number): string => `${n(v)} point${v === 1 ? '' : 's'}`;

/** The load warning for a header that declares fewer points than the file holds. */
export function lowCountWarning(format: 'LAS' | 'LAZ', declared: number, held: number, atLeast = false): string {
  const rest = held - declared;
  return `The ${format} header declares ${pointsText(declared)}, but the file holds ${atLeast ? 'at least ' : ''}${n(held)}. `
    + (atLeast ? 'The points past the declared count were not read. ' : `The last ${n(rest)} ${rest === 1 ? 'was' : 'were'} not read. `)
    + 'Correct the point count in the header to open them.';
}

/** The refusal for a header that declares no points over data that is there. */
export function noCountError(format: 'LAS' | 'LAZ', what: string): LoadError {
  return new LoadError(
    'malformed-file',
    `malformed ${format}: the header declares 0 points, but ${what}. `
      + 'The program that wrote the file may have stopped before it finished. Write the file again, or repair its header.',
  );
}

/** Whether extended records start at `at`: each user id is text, and each header and the length it states fit in the file. */
async function evlrsAt(at: number, count: number, size: number, read: ByteRangeReader): Promise<boolean> {
  for (let i = 0; i < Math.min(count, MAX_EVLRS); i++) {
    if (at + EVLR_HEADER_BYTES > size) return false;
    const head = await read(at, EVLR_HEADER_BYTES);
    if (head.byteLength < EVLR_HEADER_BYTES) return false;
    const userId = new Uint8Array(head, EVLR_USER_ID, EVLR_RECORD_ID - EVLR_USER_ID);
    if (userId.some((b) => b !== 0 && (b < 32 || b > 126))) return false;
    const length = new DataView(head).getBigUint64(EVLR_LENGTH, true);
    if (length > BigInt(size - at - EVLR_HEADER_BYTES)) return false;
    at += EVLR_HEADER_BYTES + Number(length);
  }
  return true;
}

async function waveformsAt(at: number, size: number, read: ByteRangeReader): Promise<boolean> {
  if (at + EVLR_HEADER_BYTES > size) return false;
  const head = await read(at, EVLR_HEADER_BYTES);
  return head.byteLength >= EVLR_HEADER_BYTES && new DataView(head).getUint16(EVLR_RECORD_ID, true) === WAVEFORM_PACKETS;
}

/**
 * Note on `header` where its point records end, when something else follows
 * them: extended records or waveform packets. Each is looked at where the
 * header says it starts. A stale offset must not cut points off, and points
 * written over the old records must not pass for them.
 */
export async function boundLasRecords(header: LasHeader, size: number, read: ByteRangeReader): Promise<void> {
  const from = header.offsetToPointData;
  let end = size;
  const evlrs = header.evlrCount ? header.evlrOffset ?? 0 : 0;
  if (evlrs >= from && evlrs < end && await evlrsAt(evlrs, header.evlrCount!, size, read)) end = evlrs;
  const waves = header.waveformOffset ?? 0;
  if (waves >= from && waves < end && await waveformsAt(waves, size, read)) end = waves;
  if (end < size) header.recordsEnd = end;
}

/** Whole records the file has room for. Call {@link boundLasRecords} first. */
export function lasRecordRoom(header: LasHeader, size: number): number {
  const length = header.pointDataRecordLength;
  const bytes = Math.min(size, header.recordsEnd ?? size) - header.offsetToPointData;
  return length > 0 ? Math.max(0, Math.floor(bytes / length)) : 0;
}

/** Whole records to read: the declared count, or fewer when the file ends early. */
export function lasRecordsToRead(header: LasHeader, size: number): number {
  return Math.min(header.pointCount, lasRecordRoom(header, size));
}

const blank = (bytes: ArrayBuffer): boolean => new Uint8Array(bytes).every((b) => b === 0 || b === 32);

/**
 * How far past a header box its scan may start again and end, in lengths of the
 * box's longest side. Other data read as coordinates mostly lies farther away.
 */
const NEXT_WITHIN = 10;
const LAST_WITHIN = 1000;

/** Whether record `i` lies in the header box, or within `reach` lengths of its longest side; null when its bytes are missing, or blank past the declared count, where padding can be. */
async function recordInBox(header: LasHeader, i: number, read: ByteRangeReader, reach = 0): Promise<boolean | null> {
  const bytes = await read(header.offsetToPointData + i * header.pointDataRecordLength, 12);
  if (bytes.byteLength < 12 || (i >= header.pointCount && blank(bytes))) return null;
  const at = recordWorld(new DataView(bytes), 0, header);
  const past = reach * Math.max(...at.map((_, a) => header.max[a] - header.min[a]));
  return at.every((v, a) => v >= header.min[a] - Math.abs(header.scale[a]) - past && v <= header.max[a] + Math.abs(header.scale[a]) + past);
}

/**
 * The records past the declared count, or null when there are none. Bytes of
 * another kind can follow the points, so the rest counts as records only when
 * its first and last lie in the header box or go on near it, as the later
 * points do when the box was written for the first ones. A whole number of
 * records anywhere counts when the box does not hold the declared points
 * either, and so says nothing about the rest.
 */
export async function recordsPastCount(header: LasHeader, size: number, read: ByteRangeReader): Promise<RecordsPastCount | null> {
  const declared = header.pointCount;
  const held = lasRecordRoom(header, size);
  if (!(declared > 0) || held <= declared) return null;
  const rest = [await recordInBox(header, declared, read), await recordInBox(header, held - 1, read)];
  if (rest.includes(null)) return null;
  if (rest.includes(false)) {
    const whole = (Math.min(size, header.recordsEnd ?? size) - header.offsetToPointData) % header.pointDataRecordLength === 0;
    const near = (await recordInBox(header, declared, read, NEXT_WITHIN)) && (await recordInBox(header, held - 1, read, LAST_WITHIN));
    if (!near && (!whole || ((await recordInBox(header, 0, read)) && (await recordInBox(header, declared - 1, read))))) return null;
  }
  return { truncation: { read: declared, declared: held, lowCount: true }, warning: lowCountWarning('LAS', declared, held) };
}

/** Refuse a LAS that declares no points and holds data where they would be, which is not an empty file. */
export async function assertLasCountWritten(header: LasHeader, size: number, read: ByteRangeReader): Promise<void> {
  if (header.pointCount > 0) return;
  const held = lasRecordRoom(header, size);
  if (held < 2 || blank(await read(header.offsetToPointData, header.pointDataRecordLength))) return;
  throw noCountError('LAS', `data with room for ${n(held)} records follows it`);
}
