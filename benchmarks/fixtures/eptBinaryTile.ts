/**
 * The binary EPT tile of the decode benchmark: 31 bytes a record, every channel
 * a formula of the point index, so any decoded value can be checked.
 */
import type { DecodedChunk } from '../../src/io/copc/copcChunkDecode';
import type { EptSchemaField } from '../../src/io/ept/eptTypes';

export const BENCH_SCHEMA: readonly EptSchemaField[] = [
  { name: 'X', size: 4, type: 'signed', scale: 0.01, offset: 0 },
  { name: 'Y', size: 4, type: 'signed', scale: 0.01, offset: 0 },
  { name: 'Z', size: 4, type: 'signed', scale: 0.01, offset: 0 },
  { name: 'Red', size: 2, type: 'unsigned' },
  { name: 'Green', size: 2, type: 'unsigned' },
  { name: 'Blue', size: 2, type: 'unsigned' },
  { name: 'Intensity', size: 2, type: 'unsigned' },
  { name: 'Classification', size: 1, type: 'unsigned' },
  { name: 'ReturnNumber', size: 1, type: 'unsigned' },
  { name: 'NumberOfReturns', size: 1, type: 'unsigned' },
  { name: 'GpsTime', size: 8, type: 'float' },
];
export const BENCH_STRIDE = 31;

/** A tile of `n` records. */
export function benchTile(n: number): ArrayBuffer {
  const buffer = new ArrayBuffer(n * BENCH_STRIDE);
  const view = new DataView(buffer);
  for (let i = 0, at = 0; i < n; i++, at += BENCH_STRIDE) {
    view.setInt32(at, i, true);
    view.setInt32(at + 4, 2 * i, true);
    view.setInt32(at + 8, 3 * i, true);
    view.setUint16(at + 12, i & 0xffff, true);
    view.setUint16(at + 14, (3 * i) & 0xffff, true);
    view.setUint16(at + 16, (2 * i) & 0xffff, true);
    view.setUint16(at + 18, (11 * i) & 0xffff, true);
    view.setUint8(at + 20, 2);
    view.setUint8(at + 21, 1);
    view.setUint8(at + 22, 1);
    view.setFloat64(at + 23, 12345 + i, true);
  }
  return buffer;
}

/** The channels the tile decodes to, and nothing else. */
const CHANNELS = ['positions', 'intensity', 'classification', 'returnNumber', 'returnCount', 'gpsTime', 'rgb'];

/** The first wrong value of a decoded tile as text, or null when all are right. */
export function benchMismatch(decoded: DecodedChunk, n: number): string | null {
  if (decoded.pointCount !== n) return `pointCount ${decoded.pointCount}, expected ${n}`;
  const present = Object.entries(decoded).filter(([, v]) => ArrayBuffer.isView(v)).map(([k]) => k);
  const wrong = [...CHANNELS.filter((c) => !present.includes(c)), ...present.filter((c) => !CHANNELS.includes(c))];
  if (wrong.length > 0) return `channels differ: ${wrong.join(', ')}`;
  const { positions, intensity, classification, returnNumber, returnCount, gpsTime, rgb } = decoded;
  const sizes: [string, number, number][] = [
    ['positions', positions.length, 3 * n], ['intensity', intensity!.length, n],
    ['classification', classification!.length, n], ['returnNumber', returnNumber!.length, n],
    ['returnCount', returnCount!.length, n], ['gpsTime', gpsTime!.length, n], ['rgb', rgb!.length, 3 * n],
  ];
  for (const [name, got, want] of sizes) if (got !== want) return `${name} holds ${got} values, expected ${want}`;
  // A colour above 255 anywhere makes the tile 16-bit, and each channel keeps its high byte.
  const shift = n > 86 ? 8 : 0;
  for (let i = 0; i < n; i++) {
    const at = 3 * i;
    const ok =
      positions[at] === Math.fround(i * 0.01) &&
      positions[at + 1] === Math.fround(2 * i * 0.01) &&
      positions[at + 2] === Math.fround(3 * i * 0.01) &&
      rgb![at] === ((i & 0xffff) >> shift) &&
      rgb![at + 1] === (((3 * i) & 0xffff) >> shift) &&
      rgb![at + 2] === (((2 * i) & 0xffff) >> shift) &&
      intensity![i] === ((11 * i) & 0xffff) &&
      classification![i] === 2 && returnNumber![i] === 1 && returnCount![i] === 1 &&
      gpsTime![i] === 12345 + i;
    if (!ok) return `point ${i} differs`;
  }
  return null;
}
