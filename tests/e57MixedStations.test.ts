/**
 * An E57 whose scans do not all carry the same channels: a measured station
 * (returns, intensity, RGB) merged with a station that carries none of them.
 * The measured station's intensity and colour reach every export that can mark
 * the other station's points missing; return numbers, which have no missing
 * marker, make every export a reduced copy that names the loss.
 */
import { describe, it, expect } from 'vitest';
import { preflightE57 } from '../src/io/e57/preflight';
import { loadE57 } from '../src/io/loadE57';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, type PointCloud } from '../src/model/PointCloud';
import { buildE57 } from './helpers/e57Writer';
import type { E57ScanSpec } from './helpers/e57Writer';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** 8 pulses of returns 1/3, 2/3, 3/3, with intensity 1000 to 1230 and 24 distinct colours. */
function measuredScan(): E57ScanSpec {
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const index: number[] = [];
  const count: number[] = [];
  const intensity: number[] = [];
  const red: number[] = [];
  const green: number[] = [];
  const blue: number[] = [];
  for (let p = 0; p < 8; p++) {
    for (let r = 0; r < 3; r++) {
      const k = p * 3 + r;
      x.push(1000 + p);
      y.push(2000 + p);
      z.push(100 - r * 2);
      index.push(r);
      count.push(3);
      intensity.push(1000 + k * 10);
      red.push(10 * k);
      green.push(250 - 10 * k);
      blue.push(k);
    }
  }
  return {
    name: 'measured',
    fields: [
      { name: 'cartesianX', type: 'float', values: x },
      { name: 'cartesianY', type: 'float', values: y },
      { name: 'cartesianZ', type: 'float', values: z },
      { name: 'returnIndex', type: 'integer', minimum: 0, maximum: 3, values: index },
      { name: 'returnCount', type: 'integer', minimum: 0, maximum: 3, values: count },
      { name: 'intensity', type: 'integer', minimum: 0, maximum: 4095, values: intensity },
      { name: 'colorRed', type: 'integer', minimum: 0, maximum: 255, values: red },
      { name: 'colorGreen', type: 'integer', minimum: 0, maximum: 255, values: green },
      { name: 'colorBlue', type: 'integer', minimum: 0, maximum: 255, values: blue },
    ],
  };
}

/** 6 points with coordinates only. */
function unknownScan(): E57ScanSpec {
  return {
    name: 'unknown',
    fields: [
      { name: 'cartesianX', type: 'float', values: [1100, 1101, 1102, 1103, 1104, 1105] },
      { name: 'cartesianY', type: 'float', values: [2100, 2100, 2100, 2100, 2100, 2100] },
      { name: 'cartesianZ', type: 'float', values: [90, 90, 90, 90, 90, 90] },
    ],
  };
}

const measuredE57 = (): ArrayBuffer => buildE57({ scans: [measuredScan()] });
const unknownE57 = (): ArrayBuffer => buildE57({ scans: [unknownScan()] });
const mixedE57 = (order: 'measured first' | 'unknown first'): ArrayBuffer =>
  buildE57({ scans: order === 'measured first' ? [measuredScan(), unknownScan()] : [unknownScan(), measuredScan()] });

/** The point indices of the measured station in a mixed cloud of 30. */
const measuredRange = (order: 'measured first' | 'unknown first'): [number, number] => (order === 'measured first' ? [0, 24] : [6, 30]);

function dataRows(bytes: Uint8Array): string[][] {
  return text(bytes).trim().split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
}

/** A LAS file's per-point intensity, RGB (when present), return byte and Extra Bytes fields. */
function readLas(bytes: Uint8Array): { intensity: number[]; rgb: number[][] | null; returns: number[]; fields: Map<string, number[]> } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = dv.getUint16(94, true);
  const offset = dv.getUint32(96, true);
  const vlrs = dv.getUint32(100, true);
  const fmt = bytes[104];
  const recLen = dv.getUint16(105, true);
  const legacy = fmt < 6;
  const n = legacy ? dv.getUint32(107, true) : Number(dv.getBigUint64(247, true));
  const rgbAt = ({ 2: 20, 3: 28, 7: 30, 8: 30 } as Record<number, number>)[fmt];
  const base = ({ 0: 20, 1: 28, 2: 26, 3: 34, 6: 30, 7: 36, 8: 38 } as Record<number, number>)[fmt];
  let p = headerSize;
  let record: Uint8Array | null = null;
  for (let v = 0; v < vlrs; v++) {
    const user = text(bytes.subarray(p + 2, p + 18)).replace(/\0.*$/s, '');
    const size = dv.getUint16(p + 20, true);
    if (user === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) record = bytes.subarray(p + 54, p + 54 + size);
    p += 54 + size;
  }
  const at = (i: number): number => offset + i * recLen;
  const intensity = Array.from({ length: n }, (_, i) => dv.getUint16(at(i) + 12, true));
  const returns = Array.from({ length: n }, (_, i) => bytes[at(i) + 14]);
  const rgb = rgbAt === undefined ? null : Array.from({ length: n }, (_, i) => [0, 2, 4].map((c) => dv.getUint16(at(i) + rgbAt + c, true)));
  const fields = new Map<string, number[]>();
  if (record) {
    let o = base;
    for (let d = 0; d < record.length / 192; d++) {
      const type = record[d * 192 + 2];
      const name = text(record.subarray(d * 192 + 4, d * 192 + 36)).replace(/\0.*$/s, '');
      const width = type === 0 ? record[d * 192 + 3] : [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8][type];
      const col = o;
      fields.set(name, Array.from({ length: n }, (_, i) => (type === 1 ? dv.getUint8(at(i) + col) : type === 10 ? dv.getFloat64(at(i) + col, true) : NaN)));
      o += width;
    }
  }
  return { intensity, rgb, returns, fields };
}

function convert(pc: PointCloud, format: 'las' | 'las14' | 'asc' | 'xyz', allowSpectralLoss = false) {
  return convertCloud(pc, { format, allowSpectralLoss });
}

describe('E57 stations with different channels', () => {
  it('the separate files: the measured one exports whole, the unknown one has no channels', async () => {
    const measured = await loadE57(measuredE57(), 'measured.e57');
    expect(measured.pointCount).toBe(24);
    expect(measured.metadata?.spectral?.channelGaps).toBeUndefined();
    expect(convert(measured, 'las14').report.ok).toBe(true);
    const unknown = await loadE57(unknownE57(), 'unknown.e57');
    expect(unknown.pointCount).toBe(6);
    expect(unknown.intensity).toBeUndefined();
    expect(unknown.colors).toBeUndefined();
    expect(unknown.returnNumber).toBeUndefined();
  });

  for (const order of ['measured first', 'unknown first'] as const) {
    describe(order, () => {
      const [m0, m1] = measuredRange(order);
      const isMeasured = (i: number): boolean => i >= m0 && i < m1;

      it('the XML plan and the actual merged buffers agree on retained channels', async () => {
        const input = mixedE57(order);
        const plan = preflightE57(input);
        const cloud = await loadE57(input);
        expect(plan.attributes).toMatchObject({
          hasColor: !!cloud.colors, hasIntensity: !!cloud.intensity,
          hasClassification: !!cloud.classification, hasNormals: !!cloud.normals,
          hasAttributeMask: !!cloud.attributeInvalid,
        });
      });

      it('the cloud keeps intensity and colour for the measured station and marks the rest missing', async () => {
        const alone = await loadE57(measuredE57(), 'measured.e57');
        const mixed = await loadE57(mixedE57(order), 'mixed.e57');
        expect(mixed.pointCount).toBe(30);
        expect(Array.from(mixed.intensity!.subarray(m0, m1))).toEqual(Array.from(alone.intensity!));
        expect(Array.from(mixed.colors!.subarray(m0 * 3, m1 * 3))).toEqual(Array.from(alone.colors!));
        for (let i = 0; i < 30; i++) {
          expect(mixed.attributeInvalid![i], `point ${i}`).toBe(isMeasured(i) ? 0 : ATTR_COLOUR_INVALID | ATTR_INTENSITY_INVALID);
        }
        expect(mixed.returnNumber).toBeUndefined();
        expect(mixed.metadata?.spectral?.channelGaps).toEqual([{ channel: 'return numbers', measured: 24, without: 6 }]);
        const warnings = (mixed.metadata?.loadWarnings ?? []).join('\n');
        expect(warnings).toMatch(/colour channel is kept for the scans that carry it; scan "unknown" does not carry it/);
        expect(warnings).toMatch(/intensity channel is kept for the scans that carry it/);
        expect(warnings).toMatch(/return number channel is left out of the merged cloud: scan "unknown" does not carry it/);
      });

      it('every LAS export is refused by default and names the lost return numbers', async () => {
        const mixed = await loadE57(mixedE57(order), 'mixed.e57');
        // ASC and XYZ never carry return numbers, so they lose nothing here.
        for (const format of ['asc', 'xyz'] as const) {
          const why = JSON.stringify(convert(mixed, format).report.log);
          expect(why, format).not.toContain('return number and number of returns measured on');
        }
        expect(convert(mixed, 'asc').file).not.toBeNull();
        for (const format of ['las14', 'las'] as const) {
          const { file, report } = convert(mixed, format);
          expect(file, format).toBeNull();
          const why = JSON.stringify(report.log);
          expect(why).toContain('return number and number of returns measured on 24 points are not written: 6 points come from scans without them');
          expect(why).toContain(SPECTRAL_LOSS_OPT_IN);
        }
        // The export panel shows the same loss beside the box.
        const source = exportClassFacts(mixed).spectral;
        expect(spectralLosses(source, {}, 'las14').join(' ')).toContain('measured on 24 points');
      });

      it('LAS 1.2 also names the colour and intensity it cannot mark missing', async () => {
        const mixed = await loadE57(mixedE57(order), 'mixed.e57');
        const why = JSON.stringify(convert(mixed, 'las').report.log);
        expect(why).toMatch(/colour is left out of the whole file because 6 points have no colour measurement, which LAS 1.2 cannot mark/i);
        expect(why).toContain('6 points with no intensity measurement are written with intensity 0');
      });

      it('ASC keeps the 24 measured intensities and writes nan for the other 6', async () => {
        const alone = dataRows(convert(await loadE57(measuredE57(), 'measured.e57'), 'asc').file!.bytes);
        const { file, report } = convert(await loadE57(mixedE57(order), 'mixed.e57'), 'asc');
        expect(report.ok, JSON.stringify(report.log)).toBe(true);
        const rows = dataRows(file!.bytes);
        expect(rows).toHaveLength(30);
        expect(rows.slice(m0, m1).map((r) => r[3])).toEqual(alone.map((r) => r[3]));
        expect(new Set(alone.map((r) => r[3])).size).toBe(24);
        rows.forEach((r, i) => { if (!isMeasured(i)) expect(r[3]).toBe('nan'); });
      });

      it('XYZ keeps the 24 measured colours and writes nan for the other 6', async () => {
        const alone = dataRows(convert(await loadE57(measuredE57(), 'measured.e57'), 'xyz').file!.bytes);
        const { file } = convert(await loadE57(mixedE57(order), 'mixed.e57'), 'xyz', true);
        const rows = dataRows(file!.bytes);
        expect(rows.slice(m0, m1).map((r) => r.slice(3, 6))).toEqual(alone.map((r) => r.slice(3, 6)));
        rows.forEach((r, i) => { if (!isMeasured(i)) expect(r.slice(3, 6)).toEqual(['nan', 'nan', 'nan']); });
      });

      it('LAS 1.4 keeps the measured intensity and RGB, marks the other 6, and records the lost returns', async () => {
        const alone = readLas(convert(await loadE57(measuredE57(), 'measured.e57'), 'las14').file!.bytes);
        const { file, report } = convert(await loadE57(mixedE57(order), 'mixed.e57'), 'las14', true);
        expect(report.ok, JSON.stringify(report.log)).toBe(true);
        const las = readLas(file!.bytes);
        expect(las.intensity.slice(m0, m1)).toEqual(alone.intensity);
        expect(las.rgb!.slice(m0, m1)).toEqual(alone.rgb);
        expect(new Set(alone.rgb!.map((c) => c.join(','))).size).toBe(24);
        expect(new Set(alone.intensity).size).toBe(24);
        // Returns 1/3, 2/3, 3/3 survive the single-station file (LAS 1.4: number of returns in the high nibble).
        expect(new Set(alone.returns).size).toBe(3);
        const valid = Array.from({ length: 30 }, (_, i) => (isMeasured(i) ? 1 : 0));
        expect(las.fields.get('intensity_valid')).toEqual(valid);
        expect(las.fields.get('rgb_valid')).toEqual(valid);
        las.rgb!.forEach((c, i) => { if (!isMeasured(i)) expect(c).toEqual([0, 0, 0]); });
        const record = text(file!.bytes);
        expect(record).toContain('Reduced copy of the source');
        expect(record).toContain('return number and number of returns measured on 24 points are not written');
      });

      it('LAS 1.2 with a reduced copy allowed keeps the measured intensity and records every loss', async () => {
        const alone = readLas(convert(await loadE57(measuredE57(), 'measured.e57'), 'las').file!.bytes);
        const { file, report } = convert(await loadE57(mixedE57(order), 'mixed.e57'), 'las', true);
        expect(report.ok, JSON.stringify(report.log)).toBe(true);
        const las = readLas(file!.bytes);
        expect(las.intensity.slice(m0, m1)).toEqual(alone.intensity);
        las.intensity.forEach((v, i) => { if (!isMeasured(i)) expect(v).toBe(0); });
        expect(las.rgb).toBeNull();
        const record = text(file!.bytes);
        expect(record).toMatch(/colour is left out of the whole file because 6 points have no colour measurement/i);
        expect(record).toContain('6 points with no intensity measurement');
        expect(record).toContain('return number and number of returns measured on 24 points');
      });
    });
  }
});
