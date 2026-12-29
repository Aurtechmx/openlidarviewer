/**
 * placedLas.ts: a LAS file with points at given coordinates and a given
 * coordinate record, and the GeoKeys of a written file. Neither uses the
 * application's reader or writer.
 */
import { buildLas, readLas, type RawRecord } from './rawLas';

export type Place3 = readonly [number, number, number];
/** A short beside its key, or a citation. */
export type GeoKeyList = readonly (readonly [number, number | string])[];
/** LAS 1.2 with GeoKeys, LAS 1.4 with a WKT, or LAS 1.2 with no record. */
export type LasRecord = { readonly keys: GeoKeyList } | { readonly wkt: string } | null;

function recordsOf(record: LasRecord): RawRecord[] {
  const of = (recordId: number, data: Uint8Array): RawRecord => ({ userId: 'LASF_Projection', recordId, data });
  if (record === null) return [];
  if ('wkt' in record) return [of(2112, new TextEncoder().encode(`${record.wkt}\0`))];
  let text = '';
  const words = [1, 1, 0, record.keys.length];
  for (const [id, value] of record.keys) {
    if (typeof value === 'number') words.push(id, 0, 1, value);
    else { words.push(id, 34737, value.length + 1, text.length); text += `${value}|`; }
  }
  const directory = of(34735, new Uint8Array(Uint16Array.from(words).buffer));
  return text ? [directory, of(34737, new TextEncoder().encode(`${text}\0`))] : [directory];
}

/** `step`: the scale of x and y. The heights are in steps of 0.001. */
export function placedLas(points: readonly Place3[], record: LasRecord, step = 0.001): Uint8Array {
  const v14 = record !== null && 'wkt' in record;
  const pdrf = v14 ? 6 : 3;
  const bytes = buildLas({ version: v14 ? '1.4' : '1.2', pdrf, globalEncoding: v14 ? 16 : 0, points: points.map(() => ({ cls: 2 })), vlrs: recordsOf(record) });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [start, length] = [view.getUint32(96, true), view.getUint16(105, true)];
  for (let k = 0; k < 3; k++) {
    const scale = k < 2 ? step : 0.001;
    const at = points.map((p) => p[k]!);
    const [low, high] = [at.reduce((a, b) => Math.min(a, b), Infinity), at.reduce((a, b) => Math.max(a, b), -Infinity)];
    const offset = Math.floor(low);
    view.setFloat64(131 + k * 8, scale, true);
    view.setFloat64(155 + k * 8, offset, true);
    view.setFloat64(179 + k * 16, high, true);
    view.setFloat64(187 + k * 16, low, true);
    at.forEach((v, i) => view.setInt32(start + i * length + k * 4, Math.round((v - offset) / scale), true));
  }
  return bytes;
}

/** The GeoKeys of a LAS file, or null when it has no such record. */
export function geoKeysOf(bytes: Uint8Array): [number, number][] | null {
  const data = readLas(bytes).vlrs.find((v) => v.userId === 'LASF_Projection' && v.recordId === 34735)?.data;
  if (!data) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return Array.from({ length: view.getUint16(6, true) }, (_, k) => [view.getUint16(8 + k * 8, true), view.getUint16(14 + k * 8, true)]);
}

/** The coordinates the points of a LAS file are stored at. */
export function storedPlaces(bytes: Uint8Array): [number, number, number][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [start, length] = [view.getUint32(96, true), view.getUint16(105, true)];
  return Array.from({ length: readLas(bytes).count }, (_, i) => [0, 1, 2].map((k) =>
    view.getInt32(start + i * length + k * 4, true) * view.getFloat64(131 + k * 8, true) + view.getFloat64(155 + k * 8, true)) as [number, number, number]);
}
