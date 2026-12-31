/** Raw scan channels keep their values and row order without inventing units. */
import { expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { F4, F8, U4, U8, I8, PCD_ENCODINGS, pcdBytes, type PcdField } from './helpers/pcdBytes';

const ring: PcdField = { name: 'ring', type: 'U', size: 2 };
const xyz = [F8('x'), F8('y'), F8('z')];
const start = 1759000123456789012n;

it.each(PCD_ENCODINGS)('%s: scan fields survive a missing point, a wide label and LAS 1.4', async (encoding) => {
  const fields = [...xyz, ring, U8('timestamp'), F8('reflectivity'), U4('label')];
  const input = pcdBytes(fields, [
    [500000.001, 4010000.003, 2, 31, start, -1.25, 329],
    ['nan', 4010000.004, 3, 32, start + 1n, -5.625, 331],
    [500000.002, 4010000.005, 4, 33, start + 2n, -8.875, 333],
  ], encoding);
  const cloud = await loadPcd(input);
  expect(cloud.pointCount).toBe(2);
  expect(cloud.intensity).toBeUndefined();
  expect(cloud.gpsTime).toBeUndefined();
  expect(cloud.metadata?.spectral?.extraBytesFields).toEqual(['label', 'ring', 'timestamp', 'reflectivity']);
  expect(cloud.metadata?.sourceFields?.every((field) => field.kept)).toBe(true);
  const bytes = cloud.extraBytes!;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(bytes.length).toBe(44);
  for (const [row, step] of [[0, 0], [1, 2]]) {
    const at = row * 22;
    expect(data.getUint32(at, true)).toBe(329 + 2 * step);
    expect(data.getUint16(at + 4, true)).toBe(31 + step);
    expect(data.getBigUint64(at + 6, true)).toBe(start + BigInt(step));
    expect(data.getFloat64(at + 14, true)).toBe(row ? -8.875 : -1.25);
  }
  const las = convertCloud(cloud, { format: 'las14' });
  expect(las.report.ok, JSON.stringify(las.report.log)).toBe(true);
  // Request the per-point attributes. The lightweight LAS path reads descriptors only.
  const reopened = await loadLas(new Uint8Array(las.file!.bytes).buffer, 'las', 'scan.las', 1, undefined, true);
  expect(reopened.extraBytes).toEqual(bytes);
  expect(reopened.metadata?.spectral?.extraBytesFields).toEqual(['label', 'ring', 'timestamp', 'reflectivity']);
  const text = convertCloud(cloud, { format: 'xyz' });
  expect(text.report.ok).toBe(false);
  expect(JSON.stringify(text.report.log)).toContain('timestamp');
});

it.each(PCD_ENCODINGS)('%s: aligned field columns, native float positions and signed times', async (encoding) => {
  const input = pcdBytes([F4('x'), F4('y'), F4('z'), I8('time'), ring, F4('intensity')], [
    [1.25, 2, 3, -start, 1, 42], [4, 5, 6, -start + 1n, 2, 255],
  ], encoding, { headerEol: '\r\n', dataEol: '\r\n' });
  const bytes = new Uint8Array(input);
  const original = new TextDecoder().decode(bytes).split('DATA ')[0];
  const aligned = new TextEncoder().encode(original.replace('x y z', 'x    y\tz ').replace('SIZE 4', 'SIZE    4'));
  const file = new Uint8Array(aligned.length + bytes.length - original.length);
  file.set(aligned);
  file.set(bytes.subarray(original.length), aligned.length);
  const cloud = await loadPcd(file.buffer);
  expect([...cloud.intensity!]).toEqual([42, 255]);
  const data = new DataView(cloud.extraBytes!.buffer, cloud.extraBytes!.byteOffset);
  expect(data.getBigInt64(0, true)).toBe(-start);
  expect(data.getBigInt64(10, true)).toBe(-start + 1n);
  expect(data.getUint16(18, true)).toBe(2);
  const p: [number, number, number] = [0, 0, 0];
  cloud.worldXYZ(0, p);
  expect(p).toEqual([1.25, 2, 3]);
});

it.each(PCD_ENCODINGS)('%s: unsupported attributes are named on open and at export', async (encoding) => {
  const cloud = await loadPcd(pcdBytes([...xyz, ring, F4('custom_value')], [[1, 2, 3, 4, 5]], encoding));
  expect(cloud.metadata?.sourceFields).toContainEqual({ name: 'custom_value', type: 'F4', kept: false });
  expect(cloud.metadata?.spectral?.fieldsNotKept).toEqual(['custom_value']);
  expect(cloud.metadata?.loadWarnings?.join(' ')).toContain('custom_value');
  expect(cloud.extraBytes).toEqual(Uint8Array.of(4, 0));
  const las = convertCloud(cloud, { format: 'las14' });
  expect(las.report.ok).toBe(false);
  expect(JSON.stringify(las.report.log)).toContain('custom_value');
});

it('omits out-of-range unsigned channels without zero-fill, wrapping, or losing decimal precision', async () => {
  const cloud = await loadPcd(pcdBytes([...xyz, ring, U8('timestamp'), F4('confidence')], [
    [1, 2, 3, -1, 1n << 64n, 0.123456789012],
  ], 'ascii'));
  expect(cloud.metadata?.spectral?.fieldsNotKept).toEqual(['ring', 'timestamp']);
  expect(cloud.metadata?.spectral?.extraBytesFields).toEqual(['confidence']);
  expect(new DataView(cloud.extraBytes!.buffer).getFloat64(0, true)).toBe(0.123456789012);
});
