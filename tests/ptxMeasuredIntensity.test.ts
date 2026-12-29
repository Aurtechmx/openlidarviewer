/**
 * PTX intensity the 16-bit store changes (a negative clamped to 0, a raw value
 * rounded) reaches the exports as measured. A 0 to 1 file keeps its ×65535 display
 * scale and a measured copy. Whole-number PTX intensity is stored exactly as
 * before, with no measured copy.
 */
import { describe, expect, it } from 'vitest';
import { loadPtx } from '../src/io/loadPtx';
import { loadLas } from '../src/io/loadLas';
import { toCsv } from '../src/io/exporters';
import { downsampleToBudget } from '../src/process/voxelDownsample';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import type { PointCloud } from '../src/model/PointCloud';
import { bytesOf, ptxGridBlock } from './helpers/scannerTextInputs';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** One PTX block with an `x 2 3 intensity` record per [x, intensity] pair. */
const ptx = (rows: readonly (readonly [number, number])[]): Promise<PointCloud> =>
  loadPtx(bytesOf(ptxGridBlock(rows.length, rows.map(([x, i]) => `${x} 2 3 ${i}`))), 'scan.ptx');

const xOf = (pc: PointCloud, i: number): number => pc.origin[0] + pc.positions[i * 3];

function ascByX(pc: PointCloud): Map<number, string> {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const rows = text(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
  return new Map(rows.map((r) => { const t = r.split(' '); return [Number(t[0]), t[3]] as const; }));
}

function las14ByX(pc: PointCloud): { intensity: Map<number, number>; source: Map<number, number> } {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const las = readLas14(file!.bytes);
  const source = las.fields.get('source_intensity') ?? [];
  const intensity = new Map<number, number>();
  const src = new Map<number, number>();
  for (let i = 0; i < pc.pointCount; i++) {
    intensity.set(xOf(pc, i), las.intensity[i]);
    if (source.length) src.set(xOf(pc, i), Number(source[i]));
  }
  return { intensity, source: src };
}

function legacyIntensity(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const recLen = dv.getUint16(105, true);
  const n = dv.getUint32(107, true);
  return Array.from({ length: n }, (_, i) => dv.getUint16(offset + i * recLen + 12, true));
}

const CHANGED = [
  {
    label: 'raw values with negatives',
    rows: [[10, -100], [11, 0], [12, 100], [13, 400]] as const,
    store: [0, 0, 100, 400],
    facts: { rounded: 0, clamped: 1, scale: 1 },
    phrase: '1 point clamped to 0 to 65535',
  },
  {
    label: 'raw fractional values above 1',
    rows: [[10, 1.25], [11, 2.5], [12, 300]] as const,
    store: [1, 3, 300],
    facts: { rounded: 2, clamped: 0, scale: 1 },
    phrase: '2 points rounded to whole numbers',
  },
  {
    label: 'a 0 to 1 file with a negative value',
    rows: [[10, -0.25], [11, 0.5], [12, 1]] as const,
    store: [0, 32768, 65535],
    facts: { rounded: 1, clamped: 1, scale: 65535 },
    phrase: '1 point clamped to 0 to 65535 and 1 point rounded to whole numbers',
  },
  {
    label: 'a 0 to 1 file',
    rows: [[10, 0.25], [11, 0.75], [12, 1]] as const,
    store: [16384, 49151, 65535],
    facts: { rounded: 2, clamped: 0, scale: 65535 },
    phrase: '2 points rounded to whole numbers',
  },
];

describe('PTX intensity the store changes keeps its measured values', () => {
  for (const c of CHANGED) {
    it(`${c.label}: ASC and LAS 1.4 write the measured values`, async () => {
      const pc = await ptx(c.rows);
      expect(Array.from(pc.intensity!)).toEqual(c.store);
      expect(Array.from(pc.sourceIntensity!)).toEqual(c.rows.map(([, i]) => i));
      expect(pc.metadata?.spectral?.intensity).toEqual(c.facts);

      const asc = ascByX(pc);
      for (const [x, i] of c.rows) expect(asc.get(x)).toBe(String(i));
      const las = las14ByX(pc);
      c.rows.forEach(([x, i], k) => {
        expect(las.source.get(x)).toBe(i);
        expect(las.intensity.get(x)).toBe(c.store[k]);
      });
    });

    it(`${c.label}: LAS 1.2 is refused, and the reduced copy names the change`, async () => {
      const pc = await ptx(c.rows);
      const refused = convertCloud(pc, { format: 'las' });
      expect(refused.file).toBeNull();
      const why = JSON.stringify(refused.report.log);
      expect(why).toMatch(/measured intensity is written as 16-bit integers/i);
      expect(why).toContain(c.phrase);
      expect(why).toContain(SPECTRAL_LOSS_OPT_IN);

      const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(text(file!.bytes)).toContain(c.phrase);
      expect(legacyIntensity(file!.bytes)).toEqual(c.store);
    });
  }
});

describe('PTX intensity the store holds is unchanged', () => {
  it('whole-number raw values pass every route unchanged', async () => {
    const rows = [[10, 0], [11, 17], [12, 2047], [13, 4000]] as const;
    const pc = await ptx(rows);
    expect(Array.from(pc.intensity!)).toEqual([0, 17, 2047, 4000]);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(pc.metadata?.spectral).toBeUndefined();
    const asc = ascByX(pc);
    for (const [x, v] of rows) expect(asc.get(x)).toBe(String(v));
    expect(las14ByX(pc).source.size).toBe(0);
    const legacy = convertCloud(pc, { format: 'las' });
    expect(legacy.report.ok, JSON.stringify(legacy.report.log)).toBe(true);
    expect(legacyIntensity(legacy.file!.bytes)).toEqual([0, 17, 2047, 4000]);
  });
});

describe('a 0 to 1 PTX intensity shown scaled is named as such', () => {
  const rows = [[10, 0.25], [11, 0.75], [12, 1], [12.001, 1]] as const;
  const column = (csv: string): string => csv.split('\n')[0]!.split(',')[3]!;

  it('in the CSV of a scan thinned to the point budget', async () => {
    const pc = await ptx(rows);
    expect(column(toCsv(pc))).toBe('intensity');
    const thinned = downsampleToBudget(pc, 3);
    expect(thinned.pointCount).toBe(3);
    expect(column(toCsv(thinned))).toBe('intensity_normalised');
  });

  it('in a LAS 1.4 opened again', async () => {
    const { file } = convertCloud(await ptx(rows), { format: 'las14' });
    const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'scan.las');
    expect(column(toCsv(back))).toBe('intensity_normalised');
    expect(text(convertCloud(back, { format: 'las14', allowSpectralLoss: true }).file!.bytes)).toContain('measured values are in the Extra Bytes field source_intensity of the source LAS');
  });
});
