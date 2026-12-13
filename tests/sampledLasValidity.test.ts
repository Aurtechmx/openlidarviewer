/**
 * A strided LAS load decodes a sample of the records, and a sample cannot show
 * that a field named `intensity_valid` holds only flags: a quality code of 0,
 * 1 and 7 looks like a flag wherever the sample misses the 7s. An uncompressed
 * LAS held whole is checked across every record, one byte each. A load that
 * cannot read every record leaves the field unconfirmed and masks nothing.
 * A full decode reads its own records as before.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas, loadLasFromFile } from '../src/io/loadLas';
import { parseOlvDeclaration } from '../src/io/olvDeclaration';
import { ATTR_INTENSITY_INVALID, type PointCloud } from '../src/model/PointCloud';

const I = ATTR_INTENSITY_INVALID;
const REC = 36; // PDRF 7
const N = 256;
const STRIDE = 8;

/** A LAS 1.4 PDRF 7 file of N points with one `intensity_valid` byte per record. */
function buildLas(codes: readonly number[]): ArrayBuffer {
  const len = REC + 1;
  const vlr = 192;
  const start = 375 + 54 + vlr;
  const buffer = new ArrayBuffer(start + N * len);
  const v = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const ascii = (at: number, t: string): void => t.split('').forEach((ch, k) => v.setUint8(at + k, ch.charCodeAt(0)));
  ascii(0, 'LASF');
  ascii(26, 'Producer');
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, 375, true);
  v.setUint32(96, start, true);
  v.setUint32(100, 1, true);
  v.setUint8(104, 7);
  v.setUint16(105, len, true);
  for (let a = 0; a < 3; a++) v.setFloat64(131 + a * 8, 0.01, true);
  v.setFloat64(179, 500000 + N, true);
  v.setFloat64(187, 500000, true);
  v.setFloat64(195, 4100000 + 1, true);
  v.setFloat64(203, 4100000, true);
  v.setFloat64(211, 10, true);
  v.setFloat64(219, 0, true);
  v.setBigUint64(247, BigInt(N), true);
  v.setBigUint64(255, BigInt(N), true);
  ascii(375 + 2, 'LASF_Spec');
  v.setUint16(375 + 18, 4, true);
  v.setUint16(375 + 20, vlr, true);
  const d = 375 + 54;
  u8[d + 2] = 1;
  u8.set(new TextEncoder().encode('intensity_valid'), d + 4);
  for (let i = 0; i < N; i++) {
    const p = start + i * len;
    v.setInt32(p, 50_000_000 + i * 100, true);
    v.setInt32(p + 4, 410_000_000 + (i % 2) * 100, true);
    v.setInt32(p + 8, (i % 10) * 100, true);
    v.setUint16(p + 12, 100 + i, true);
    v.setUint8(p + 14, 0x11);
    v.setUint8(p + 16, 1);
    v.setFloat64(p + 22, 1000 + i, true);
    v.setUint8(p + REC, codes[i]);
  }
  return buffer;
}

/** 0 at every fifth record, 1 elsewhere. */
const FLAGS = Array.from({ length: N }, (_, i) => (i % 5 === 0 ? 0 : 1));

const load = (buffer: ArrayBuffer, stride: number): Promise<PointCloud> =>
  loadLas(buffer.slice(0), 'las', 'quality.las', stride, undefined, true);

/** The record index of each point a load kept, from its intensity. */
const recordsOf = (pc: PointCloud): number[] => Array.from(pc.intensity!, (v) => v - 100);

/** FLAGS with code 7 at every record the strided sample leaves out whose index is a multiple of 7. */
async function qualityCodes(): Promise<number[]> {
  const sampled = new Set(recordsOf(await load(buildLas(FLAGS), STRIDE)));
  const codes = FLAGS.map((f, i) => (!sampled.has(i) && i % 7 === 3 ? 7 : f));
  expect(codes.filter((c) => c === 7).length).toBeGreaterThan(0);
  return codes;
}

const masked = (pc: PointCloud): number => pc.attributeInvalid ? Array.from(pc.attributeInvalid).filter((b) => (b & I) !== 0).length : 0;

describe('a strided load of a LAS held whole', () => {
  it('reads a quality code the sample misses as not a flag', async () => {
    const buffer = buildLas(await qualityCodes());
    const pc = await load(buffer, STRIDE);
    expect(recordsOf(pc).some((i) => FLAGS[i] === 0)).toBe(true);
    expect(masked(pc)).toBe(0);
    expect(pc.metadata?.spectral?.validityNotFlag).toEqual(['intensity_valid']);
    expect(pc.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
    // The full decode reads the same field the same way.
    const full = await load(buffer, 1);
    expect(masked(full)).toBe(0);
    expect(full.metadata?.spectral?.validityNotFlag).toEqual(['intensity_valid']);
  });

  it('a display-sample LAS 1.4 export declares the field not a flag, and the reopen does not mask', async () => {
    const pc = await load(buildLas(await qualityCodes()), STRIDE);
    const { file, report } = convertCloud(pc, { format: 'las14' });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const bytes = file!.bytes.slice().buffer as ArrayBuffer;
    const line = /OpenLiDARViewer declaration v1:[^\n\0]*/.exec(new TextDecoder().decode(bytes));
    expect(line).not.toBeNull();
    expect(parseOlvDeclaration(line![0])?.validityNotFlag).toEqual(['intensity_valid']);
    const back = await loadLas(bytes, 'las', 'again.las');
    expect(masked(back)).toBe(0);
    expect(Array.from(back.intensity!)).toEqual(Array.from(pc.intensity!));
  });

  it('still masks a field that holds only flags across the file', async () => {
    const buffer = buildLas(FLAGS);
    const pc = await load(buffer, STRIDE);
    const want = recordsOf(pc).filter((i) => FLAGS[i] === 0).length;
    expect(want).toBeGreaterThan(0);
    expect(masked(pc)).toBe(want);
    expect(pc.metadata?.spectral?.validityNotFlag).toBeUndefined();
    expect(pc.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
  });
});

describe('a strided load read by ranges', () => {
  it('leaves a field that looks like a flag in the sample unconfirmed', async () => {
    for (const codes of [FLAGS, await qualityCodes()]) {
      const pc = await loadLasFromFile(new File([buildLas(codes)], 'quality.las'), 'quality.las', STRIDE);
      expect(masked(pc)).toBe(0);
      expect(pc.metadata?.spectral?.validityUnconfirmed).toEqual(['intensity_valid']);
      expect(pc.metadata?.spectral?.validityNotFlag).toBeUndefined();
    }
  });

  it('marks a field the sample alone leaves unconfirmed, which a full decode reads as flags', async () => {
    const pc = await loadLasFromFile(new File([buildLas(FLAGS)], 'quality.las'), 'quality.las', STRIDE);
    expect(pc.metadata?.spectral?.validityUnconfirmedBySample).toEqual(['intensity_valid']);
    const full = await loadLasFromFile(new File([buildLas(FLAGS)], 'quality.las'), 'quality.las', 1);
    expect(full.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
    expect(full.metadata?.spectral?.validityUnconfirmedBySample).toBeUndefined();
  });

  it('a full ranged load masks a genuine flag as before', async () => {
    const pc = await loadLasFromFile(new File([buildLas(FLAGS)], 'flags.las'), 'flags.las', 1);
    expect(masked(pc)).toBe(FLAGS.filter((f) => f === 0).length);
    expect(pc.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
  });
});
