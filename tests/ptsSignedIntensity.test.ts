/**
 * Signed PTS intensity reaches the exports as measured. The display store
 * shifts a negative range up to start at 0, so the stored value of a point
 * depends on the file's minimum; the measured values are kept beside it, so a
 * point's exported intensity does not change when another point is added.
 */
import { describe, expect, it } from 'vitest';
import { loadPts } from '../src/io/loadPts';
import { loadLas } from '../src/io/loadLas';
import { toCsv } from '../src/io/exporters';
import { voxelDownsample } from '../src/process/voxelDownsample';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import { intensityNormalisationLine, type PointCloud } from '../src/model/PointCloud';
import { bytesOf } from './helpers/scannerTextInputs';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const load = (src: string): Promise<PointCloud> => loadPts(bytesOf(src), 'scan.pts');

/** PTS text, one `x 2 3 intensity` line per [x, intensity] pair. */
const pts = (rows: readonly (readonly [number, number])[]): string =>
  `${rows.length}\n${rows.map(([x, i]) => `${x} 2 3 ${i}`).join('\n')}\n`;

const FOUR = [[10, -100], [11, 0], [12, 100], [13, 400]] as const;
const LOW = [14, -2048] as const;
const TWINS: Record<string, readonly (readonly [number, number])[]> = {
  'four points': FOUR,
  'five points, the low point last': [...FOUR, LOW],
  'five points, the low point first': [LOW, ...FOUR],
};

/** Global x of point i. */
const xOf = (pc: PointCloud, i: number): number => pc.origin[0] + pc.positions[i * 3];

/** ASC intensity by x. */
function ascByX(pc: PointCloud): Map<number, string> {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const rows = text(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
  return new Map(rows.map((r) => { const t = r.split(' '); return [Number(t[0]), t[3]] as const; }));
}

/** A LAS 1.4 field by x, in record order (the converter keeps the cloud's order). */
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

/** Native intensities of a LAS 1.2 file. */
function legacyIntensity(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const recLen = dv.getUint16(105, true);
  const n = dv.getUint32(107, true);
  return Array.from({ length: n }, (_, i) => dv.getUint16(offset + i * recLen + 12, true));
}

describe('signed PTS intensity keeps its measured values', () => {
  for (const [label, rows] of Object.entries(TWINS)) {
    it(`${label}: ASC and LAS 1.4 write the measured values`, async () => {
      const pc = await load(pts(rows));
      const min = Math.min(...rows.map(([, i]) => i));
      expect(Array.from(pc.sourceIntensity!)).toEqual(rows.map(([, i]) => i));
      expect(pc.metadata?.spectral?.intensity).toEqual({ rounded: 0, clamped: 0, scale: 1, offset: -min });

      const asc = ascByX(pc);
      for (const [x, i] of rows) expect(asc.get(x)).toBe(String(i));

      const las = las14ByX(pc);
      for (const [x, i] of rows) {
        expect(las.source.get(x)).toBe(i);
        // The native field holds the display store: shifted by the file minimum.
        expect(las.intensity.get(x)).toBe(i - min);
      }
    });

    it(`${label}: LAS 1.2 is refused, and the reduced copy names the shift`, async () => {
      const pc = await load(pts(rows));
      const min = Math.min(...rows.map(([, i]) => i));
      const refused = convertCloud(pc, { format: 'las' });
      expect(refused.file).toBeNull();
      const why = JSON.stringify(refused.report.log);
      expect(why).toContain(`shifted by +${-min}, then stored as raw values`);
      expect(why).toContain(SPECTRAL_LOSS_OPT_IN);

      const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(text(file!.bytes)).toContain(`shifted by +${-min}, then stored as raw values`);
      expect(legacyIntensity(file!.bytes)).toEqual(Array.from(pc.intensity!));
    });
  }

  it('the four shared points export the same values in every twin', async () => {
    const shared = FOUR.map(([x]) => x);
    const ascs = await Promise.all(Object.values(TWINS).map(async (rows) => ascByX(await load(pts(rows)))));
    const sources = await Promise.all(Object.values(TWINS).map(async (rows) => las14ByX(await load(pts(rows))).source));
    for (const x of shared) {
      expect(new Set(ascs.map((m) => m.get(x))).size).toBe(1);
      expect(new Set(sources.map((m) => m.get(x))).size).toBe(1);
    }
    expect(shared.map((x) => ascs[0].get(x))).toEqual(['-100', '0', '100', '400']);
  });

  it('a shifted store is named normalised in a CSV of a thinned scan and in a LAS opened again', async () => {
    const pc = await load(pts(FOUR));
    const column = (c: PointCloud): string => toCsv(c).split('\n')[0]!.split(',')[3]!;
    expect(column(pc)).toBe('intensity');
    expect(column(voxelDownsample(pc, 0.5))).toBe('intensity_normalised');
    const { file } = convertCloud(pc, { format: 'las14' });
    expect(text(file!.bytes)).toContain('intensity: shifted by +100 for display, not the measured values; ');
    const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'scan.las');
    expect(column(back)).toBe('intensity_normalised');
    // The file does not say which mapping it was, so no range or per-scan step is stated.
    expect(intensityNormalisationLine(back.metadata)).toBe(
      'intensity: normalised, scaled or shifted for display, not calibrated reflectance; measured values are in the Extra Bytes field source_intensity of the source LAS (mapping not read from the source file)',
    );
  });

  it('the display store still starts at 0 for the colour ramp', async () => {
    const pc = await load(pts(TWINS['five points, the low point last']));
    expect(Array.from(pc.intensity!)).toEqual([1948, 2048, 2148, 2448, 0]);
  });
});

describe('positively coded PTS intensity is unchanged', () => {
  for (const [label, values] of [['0 to 255', [0, 17, 128, 255]], ['0 to 2047', [0, 5, 1024, 2047]]] as const) {
    it(`${label}: no measured copy, every route writes the stored values`, async () => {
      const rows = values.map((v, k) => [10 + k, v] as const);
      const pc = await load(pts(rows));
      expect(Array.from(pc.intensity!)).toEqual([...values]);
      expect(pc.sourceIntensity).toBeUndefined();
      expect(pc.metadata?.spectral).toBeUndefined();
      const asc = ascByX(pc);
      for (const [x, v] of rows) expect(asc.get(x)).toBe(String(v));
      const las = las14ByX(pc);
      expect(las.source.size).toBe(0);
      const legacy = convertCloud(pc, { format: 'las' });
      expect(legacy.report.ok, JSON.stringify(legacy.report.log)).toBe(true);
      expect(legacyIntensity(legacy.file!.bytes)).toEqual([...values]);
    });
  }

  it('a 0 to 1 file keeps the documented ×65535 scale and its measured values', async () => {
    const pc = await load(pts([[10, 0.25], [11, 0.75], [12, 1]]));
    expect(Array.from(pc.intensity!)).toEqual([16384, 49151, 65535]);
    expect(Array.from(pc.sourceIntensity!)).toEqual([0.25, 0.75, 1]);
  });
});
