/**
 * PCD values reach the cloud and its exports as the file stores them:
 * 32-bit integer axes keep every unit, a missing intensity changes no other
 * point, a short ascii body is named partial, and labels above 255 are not
 * merged into one class.
 */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { convertCloud } from '../src/convert/convertCloud';
import { toCsv, toXyz } from '../src/io/exporters';
import { truncationOf } from '../src/io/truncation';
import { pointBasisOfCloud } from '../src/export/exportProvenanceLines';
import { buildExportSummary } from '../src/export/exportSummary';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_INTENSITY_INVALID, type PointCloud } from '../src/model/PointCloud';
import { F4, F8, I4, PCD_ENCODINGS, U1, U4, pcdBytes, type PcdField, type PcdValue } from './helpers/pcdBytes';

/** Global x, y, z of point i: the origin plus the stored local offset, in f64. */
function globalOf(pc: PointCloud, i: number): [number, number, number] {
  return [0, 1, 2].map((k) => pc.origin[k] + pc.positions[i * 3 + k]) as [number, number, number];
}

function rowsOf(file: Uint8Array): { comments: string[]; rows: string[] } {
  const lines = new TextDecoder().decode(file).trim().split('\n');
  return { comments: lines.filter((l) => l.startsWith('#')), rows: lines.filter((l) => !l.startsWith('#')) };
}

function converted(pc: PointCloud, format: 'xyz' | 'asc'): { comments: string[]; rows: string[] } {
  const { file, report } = convertCloud(pc, { format });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return rowsOf(file!.bytes);
}

describe('32-bit integer axes keep every unit', () => {
  const xyzOf = (f: (n: string) => PcdField): PcdField[] => [f('x'), f('y'), f('z')];
  const cases: { label: string; fields: PcdField[]; a: number; b: number }[] = [
    { label: 'signed, 1-unit edge at 500000000', fields: xyzOf(I4), a: 500000000, b: 500000001 },
    { label: 'unsigned, 1-unit edge at 500000000', fields: xyzOf(U4), a: 500000000, b: 500000001 },
    { label: 'signed, negative', fields: xyzOf(I4), a: -500000001, b: -500000000 },
    { label: 'unsigned, above the signed range', fields: xyzOf(U4), a: 4000000000, b: 4000000001 },
    { label: 'signed, at the float32 boundary 16777216', fields: xyzOf(I4), a: 16777216, b: 16777217 },
    { label: 'unsigned, at the float32 boundary 16777216', fields: xyzOf(U4), a: 16777216, b: 16777217 },
    { label: 'only x is a 32-bit integer', fields: [I4('x'), F4('y'), F4('z')], a: 500000000, b: 500000001 },
  ];
  for (const encoding of PCD_ENCODINGS) {
    for (const c of cases) {
      it(`${encoding}, ${c.label}`, async () => {
        const pc = await loadPcd(pcdBytes(c.fields, [[c.a, 7, 9], [c.b, 7, 9]], encoding), 'int.pcd');
        expect(pc.pointCount).toBe(2);
        expect(globalOf(pc, 0)).toEqual([c.a, 7, 9]);
        expect(globalOf(pc, 1)).toEqual([c.b, 7, 9]);
        expect(pc.positions[3] - pc.positions[0]).toBe(1);
        const { rows } = converted(pc, 'xyz');
        expect(rows).toEqual([`${c.a}.000 7.000 9.000`, `${c.b}.000 7.000 9.000`]);
      });
    }

    it(`${encoding}, small integers and float axes are unchanged`, async () => {
      const small = await loadPcd(pcdBytes(xyzOf(I4), [[1, 2, 3], [4, 5, 6]], encoding));
      expect(globalOf(small, 1)).toEqual([4, 5, 6]);
      const f4 = await loadPcd(pcdBytes(xyzOf(F4), [[1.5, 2.25, 3], [4, 5, 6.5]], encoding));
      expect(globalOf(f4, 0)).toEqual([1.5, 2.25, 3]);
      const f8 = await loadPcd(pcdBytes(xyzOf(F8), [[500000.125, 7, 9], [500000.25, 7, 9]], encoding));
      expect(globalOf(f8, 1)[0]).toBe(500000.25);
    });
  }
});

describe('a missing PCD intensity changes no other point', () => {
  const fields = [F4('x'), F4('y'), F4('z'), F4('intensity')];
  const rows = (vals: PcdValue[]): PcdValue[][] => vals.map((v, i) => [i, 0, 0, v]);
  const valid = (pc: PointCloud): number[] =>
    Array.from(pc.intensity!).filter((_, i) => ((pc.attributeInvalid?.[i] ?? 0) & ATTR_INTENSITY_INVALID) === 0);

  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: 0.25, 0.75, 1.0 keep their values with nan last or first`, async () => {
      const clean = await loadPcd(pcdBytes(fields, rows([0.25, 0.75, 1]), encoding));
      expect(Array.from(clean.intensity!)).toEqual([16384, 49151, 65535]);
      expect(clean.attributeInvalid).toBeUndefined();

      const last = await loadPcd(pcdBytes(fields, rows([0.25, 0.75, 1, 'nan']), encoding));
      expect(last.pointCount).toBe(4);
      expect(valid(last)).toEqual([16384, 49151, 65535]);
      expect(Array.from(last.attributeInvalid!)).toEqual([0, 0, 0, ATTR_INTENSITY_INVALID]);

      const first = await loadPcd(pcdBytes(fields, rows(['nan', 0.25, 0.75, 1]), encoding));
      expect(valid(first)).toEqual([16384, 49151, 65535]);
      expect(Array.from(first.attributeInvalid!)).toEqual([ATTR_INTENSITY_INVALID, 0, 0, 0]);
    });

    it(`${encoding}: raw intensities 100, 200, 300 keep their scale beside a nan`, async () => {
      const pc = await loadPcd(pcdBytes(fields, rows([100, 'nan', 200, 300]), encoding));
      expect(valid(pc)).toEqual([100, 200, 300]);
      expect(pc.attributeInvalid![1]).toBe(ATTR_INTENSITY_INVALID);
    });
  }

  it('ASC writes the missing sample as nan and the others as measured', async () => {
    const pc = await loadPcd(pcdBytes(fields, rows(['nan', 0.25, 0.75, 1]), 'ascii'));
    const intensities = converted(pc, 'asc').rows.map((r) => r.split(' ')[3]);
    expect(intensities).toEqual(['nan', '0.25', '0.75', '1']);
  });

  it('CSV leaves the missing sample empty, not 0', async () => {
    const pc = await loadPcd(pcdBytes(fields, rows([0.25, 'nan']), 'ascii'));
    const data = toCsv(pc).split('\n').filter((l) => l && !l.startsWith('#'));
    expect(data).toEqual(['x,y,z,intensity', '0.000,0.000,0.000,0.25', '1.000,0.000,0.000,']);
  });

  it('LAS 1.2 refuses a missing sample unless a reduced copy is allowed', async () => {
    const pc = await loadPcd(pcdBytes(fields, rows([0.25, 'nan']), 'ascii'));
    const { report } = convertCloud(pc, { format: 'las' });
    expect(report.ok).toBe(false);
    expect(JSON.stringify(report)).toContain('1 point with no intensity measurement is written with intensity 0');
  });
});

describe('a short ascii PCD is a partial source', () => {
  const xyz = [F8('x'), F8('y'), F8('z')];
  const four: PcdValue[][] = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]];
  const ten: PcdValue[][] = Array.from({ length: 10 }, (_, i) => [i, 0, 0]);
  const BASIS = 'Point basis: truncated file (4 of 10 declared points read)';

  for (const [label, opts] of [
    ['one row, WIDTH 10 HEIGHT 1', { points: 10, width: 10, height: 1 }],
    ['an organized 5 x 2 grid', { points: 10, width: 5, height: 2 }],
  ] as const) {
    it(`${label}: 4 of 10 reaches the load warning and every export basis`, async () => {
      const pc = await loadPcd(pcdBytes(xyz, four, 'ascii', opts), 'short.pcd');
      expect(pc.pointCount).toBe(4);
      expect(truncationOf(pc)).toEqual({ read: 4, declared: 10 });
      expect(pc.metadata?.loadWarnings).toContain('Truncated: 4 of 10 points read');
      expect(pointBasisOfCloud(pc, null)).toBe(BASIS);
      expect(converted(pc, 'xyz').comments).toContain(`# ${BASIS}`);
      expect(toXyz(pc)).toContain(`# ${BASIS}\n`);
      const facts = exportClassFacts(pc);
      const s = buildExportSummary({ pointCount: pc.pointCount, format: 'xyz', crsMode: 'keep', truncation: facts.truncation });
      expect(s.basisLabel).toBe(BASIS);
    });
  }

  it('complete 4- and 10-point files stay full', async () => {
    for (const rows of [four, ten]) {
      const pc = await loadPcd(pcdBytes(xyz, rows, 'ascii'));
      expect(truncationOf(pc)).toBeNull();
      expect(converted(pc, 'xyz').comments).toContain(`# Point basis: full file (${rows.length} points)`);
    }
  });

  it('a header with no POINTS, WIDTH or HEIGHT reads the rows it has', async () => {
    const text = 'VERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nCOUNT 1 1 1\nDATA ascii\n1 2 3\n4 5 6\n';
    const pc = await loadPcd(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(pc.pointCount).toBe(2);
    expect(truncationOf(pc)).toBeNull();
  });

  it('a short binary or compressed PCD is still refused', async () => {
    for (const encoding of ['binary', 'binary_compressed'] as const) {
      await expect(loadPcd(pcdBytes(xyz, four, encoding, { points: 10 }))).rejects.toThrow(/POINTS 10/);
    }
  });
});

describe('PCD labels outside 0 to 255 are not merged into one class', () => {
  const LABELS = [255, 256, 257, 65535, 2147483648, 4294967295];
  const fields = [F4('x'), F4('y'), F4('z'), U4('label')];
  const rows = (labels: number[]): PcdValue[][] => labels.map((l, i) => [i, 0, 0, l]);

  /** The u32 Extra Bytes value of each point record in a LAS 1.4 file with one 4-byte extra field. */
  function lasExtraU32(bytes: Uint8Array): number[] {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const offset = dv.getUint32(96, true);
    const recLen = dv.getUint16(105, true);
    const n = Number(dv.getBigUint64(247, true));
    return Array.from({ length: n }, (_, i) => dv.getUint32(offset + i * recLen + recLen - 4, true));
  }

  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: each label is kept as written and none becomes a class`, async () => {
      const pc = await loadPcd(pcdBytes(fields, rows(LABELS), encoding), 'labels.pcd');
      expect(pc.classification).toBeUndefined();
      expect(pc.extraBytes).toBeDefined();
      const dv = new DataView(pc.extraBytes!.buffer, pc.extraBytes!.byteOffset, pc.extraBytes!.byteLength);
      expect(LABELS.map((_, i) => dv.getUint32(i * 4, true))).toEqual(LABELS);
      expect(pc.metadata?.loadWarnings?.some((w) => w.includes('outside 0 to 255'))).toBe(true);

      const las = convertCloud(pc, { format: 'las14' });
      expect(las.report.ok, JSON.stringify(las.report.log)).toBe(true);
      expect(lasExtraU32(las.file!.bytes)).toEqual(LABELS);
      const xyz = convertCloud(pc, { format: 'xyz' });
      expect(xyz.report.ok).toBe(false);
      expect(JSON.stringify(xyz.report.log)).toContain('extra bytes per point');
    });

    it(`${encoding}: labels 0 to 255 stay the classification`, async () => {
      const control = [0, 1, 2, 128, 254, 255];
      const pc = await loadPcd(pcdBytes(fields, rows(control), encoding));
      expect(Array.from(pc.classification!)).toEqual(control);
      expect(pc.extraBytes).toBeUndefined();
      const byte = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), U1('label')], rows(control), encoding));
      expect(Array.from(byte.classification!)).toEqual(control);
    });

    it(`${encoding}: a signed label of -1 is kept signed`, async () => {
      const pc = await loadPcd(pcdBytes([F4('x'), F4('y'), F4('z'), I4('label')], rows([-1, 3]), encoding));
      expect(pc.classification).toBeUndefined();
      const dv = new DataView(pc.extraBytes!.buffer, pc.extraBytes!.byteOffset, pc.extraBytes!.byteLength);
      expect([dv.getInt32(0, true), dv.getInt32(4, true)]).toEqual([-1, 3]);
      expect(pc.extraBytesRecord![2]).toBe(6);
    });
  }

  it('labels follow their points when a point without coordinates is dropped', async () => {
    const pc = await loadPcd(pcdBytes(fields, [[0, 0, 0, 256], ['nan', 0, 0, 300], [1, 0, 0, 70000]], 'ascii'));
    expect(pc.pointCount).toBe(2);
    const dv = new DataView(pc.extraBytes!.buffer, pc.extraBytes!.byteOffset, pc.extraBytes!.byteLength);
    expect([dv.getUint32(0, true), dv.getUint32(4, true)]).toEqual([256, 70000]);
  });
});
