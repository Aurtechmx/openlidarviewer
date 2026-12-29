/**
 * PLY vertex properties beyond x/y/z, colour and normals: intensity and
 * classification reach the outputs, alpha below fully opaque and any other
 * declared property are named before an export leaves them out, and every
 * declared property is listed with whether the cloud keeps it.
 */
import { describe, expect, it } from 'vitest';
import { byteExact, loadPly } from '../src/io/loadPly';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import type { PointCloud } from '../src/model/PointCloud';
import { readLas14 } from './helpers/las14Fields';

type Encoding = 'ascii' | 'binary_little_endian' | 'binary_big_endian';
const ENCODINGS: readonly Encoding[] = ['ascii', 'binary_little_endian', 'binary_big_endian'];

interface Prop { readonly type: string; readonly name: string }

const WIDTH: Record<string, number> = { uchar: 1, char: 1, ushort: 2, short: 2, uint: 4, int: 4, float: 4, double: 8 };

/** A PLY of one vertex element with `props`, one row of numbers per vertex. */
function plyBytes(props: readonly Prop[], rows: readonly (readonly number[])[], encoding: Encoding): ArrayBuffer {
  const head = ['ply', `format ${encoding} 1.0`, `element vertex ${rows.length}`,
    ...props.map((p) => `property ${p.type} ${p.name}`), 'end_header', ''].join('\n');
  const h = new TextEncoder().encode(head);
  if (encoding === 'ascii') {
    const body = new TextEncoder().encode(rows.map((r) => r.join(' ')).join('\n') + '\n');
    const out = new Uint8Array(h.length + body.length);
    out.set(h);
    out.set(body, h.length);
    return out.buffer;
  }
  const le = encoding === 'binary_little_endian';
  const stride = props.reduce((a, p) => a + WIDTH[p.type], 0);
  const out = new Uint8Array(h.length + rows.length * stride);
  out.set(h);
  const dv = new DataView(out.buffer);
  rows.forEach((r, i) => {
    let o = h.length + i * stride;
    props.forEach((p, k) => {
      const v = r[k];
      switch (p.type) {
        case 'uchar': dv.setUint8(o, v); break;
        case 'char': dv.setInt8(o, v); break;
        case 'ushort': dv.setUint16(o, v, le); break;
        case 'short': dv.setInt16(o, v, le); break;
        case 'uint': dv.setUint32(o, v, le); break;
        case 'int': dv.setInt32(o, v, le); break;
        case 'float': dv.setFloat32(o, v, le); break;
        default: dv.setFloat64(o, v, le);
      }
      o += WIDTH[p.type];
    });
  });
  return out.buffer;
}

const XYZ: Prop[] = [{ type: 'float', name: 'x' }, { type: 'float', name: 'y' }, { type: 'float', name: 'z' }];
const RGB: Prop[] = [{ type: 'uchar', name: 'red' }, { type: 'uchar', name: 'green' }, { type: 'uchar', name: 'blue' }];
const NORMALS: Prop[] = [{ type: 'float', name: 'nx' }, { type: 'float', name: 'ny' }, { type: 'float', name: 'nz' }];
const xyz = (i: number): number[] => [10 + i, 20 + i, 3];

const text = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';

function write(pc: PointCloud, format: 'las' | 'las14' | 'xyz' | 'asc', allow = false) {
  return convertCloud(pc, { format, ...(allow ? { allowSpectralLoss: true } : {}) });
}

async function readBack(bytes: Uint8Array): Promise<PointCloud> {
  return loadLas(bytes.slice().buffer, 'las');
}

describe('intensity and classification are kept', () => {
  const props = [...XYZ, { type: 'float', name: 'intensity' }, { type: 'uchar', name: 'classification' }];
  const intensity = [0.125, 17.5, 100, 300];
  const classes = [2, 5, 6, 9];
  const rows = intensity.map((v, i) => [...xyz(i), v, classes[i]]);

  for (const encoding of ENCODINGS) {
    it(`${encoding}: LAS 1.4 writes the classes and the measured intensity`, async () => {
      const pc = await loadPly(plyBytes(props, rows, encoding), 'f.ply');
      expect(Array.from(pc.classification!)).toEqual(classes);
      expect(Array.from(pc.sourceIntensity!)).toEqual(intensity);
      expect(pc.metadata?.sourceFields).toEqual([
        { name: 'x', type: 'float', kept: true }, { name: 'y', type: 'float', kept: true },
        { name: 'z', type: 'float', kept: true }, { name: 'intensity', type: 'float', kept: true },
        { name: 'classification', type: 'uchar', kept: true },
      ]);
      const { file, report } = write(pc, 'las14');
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      const las = readLas14(file!.bytes);
      expect(las.intensity).toEqual([0, 18, 100, 300]);
      expect(las.fields.get('source_intensity')).toEqual(intensity);
      expect(Array.from((await readBack(file!.bytes)).classification!)).toEqual(classes);
    });

    it(`${encoding}: LAS 1.2 is refused for the rounded intensity and records it when allowed`, async () => {
      const pc = await loadPly(plyBytes(props, rows, encoding), 'f.ply');
      const refused = write(pc, 'las');
      expect(refused.file).toBeNull();
      expect(errorOf(refused)).toMatch(/measured intensity is written as 16-bit integers/i);
      expect(errorOf(refused)).toContain(SPECTRAL_LOSS_OPT_IN);
      const { file, report } = write(pc, 'las', true);
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(text(file!.bytes)).toContain('2 points rounded to whole numbers');
      const back = await readBack(file!.bytes);
      expect(Array.from(back.classification!)).toEqual(classes);
      expect(Array.from(back.intensity!)).toEqual([0, 18, 100, 300]);
    });
  }

  it('reads scalar_Intensity, scalar_Classification and an integer label', async () => {
    const named = [...XYZ, { type: 'float', name: 'scalar_Intensity' }, { type: 'float', name: 'scalar_Classification' }];
    const pc = await loadPly(plyBytes(named, [[...xyz(0), 120, 2], [...xyz(1), 340, 6]], 'binary_little_endian'));
    expect(Array.from(pc.intensity!)).toEqual([120, 340]);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(Array.from(pc.classification!)).toEqual([2, 6]);
    expect(pc.metadata?.spectral).toBeUndefined();

    const label = await loadPly(plyBytes([...XYZ, { type: 'int', name: 'label' }], [[...xyz(0), 3], [...xyz(1), 7]], 'ascii'));
    expect(Array.from(label.classification!)).toEqual([3, 7]);
  });

  it('a float label is not taken for classification and is named', async () => {
    const pc = await loadPly(plyBytes([...XYZ, { type: 'float', name: 'label' }], [[...xyz(0), 3], [...xyz(1), 7]], 'ascii'));
    expect(pc.classification).toBeUndefined();
    expect(pc.metadata?.spectral?.fieldsNotKept).toEqual(['label']);
  });

  for (const encoding of ENCODINGS) {
    it(`${encoding}: classes outside 0 to 255 or fractional stay as stored in an Extra Bytes field`, async () => {
      const cls = [{ type: 'int', name: 'class' }];
      const pc = await loadPly(plyBytes([...XYZ, ...cls], [[...xyz(0), 2], [...xyz(1), 300], [...xyz(2), -1]], encoding));
      expect(pc.classification).toBeUndefined();
      expect(pc.metadata?.loadWarnings?.join(' ')).toMatch(/PLY class values of 2 points are not whole numbers from 0 to 255/);
      const { file, report } = write(pc, 'las14');
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(readLas14(file!.bytes).fields.get('class')).toEqual([2, 300, -1]);
      const refused = write(pc, 'las');
      expect(refused.file).toBeNull();
      expect(errorOf(refused)).toMatch(/extra bytes per point/i);
      expect(text(write(pc, 'las', true).file!.bytes)).toMatch(/extra bytes per point/);

      const frac = await loadPly(plyBytes([...XYZ, { type: 'float', name: 'classification' }], [[...xyz(0), 2], [...xyz(1), 2.5]], encoding));
      expect(frac.classification).toBeUndefined();
      expect(readLas14(write(frac, 'las14').file!.bytes).fields.get('classification')).toEqual([2, 2.5]);
    });
  }
});

describe('alpha', () => {
  const props = [...XYZ, ...RGB, { type: 'uchar', name: 'alpha' }];

  for (const encoding of ENCODINGS) {
    it(`${encoding}: an opaque alpha loses nothing`, async () => {
      const pc = await loadPly(plyBytes(props, [[...xyz(0), 10, 20, 30, 255], [...xyz(1), 40, 50, 60, 255]], encoding));
      expect(pc.metadata?.spectral).toBeUndefined();
      expect(pc.metadata?.sourceFields?.find((f) => f.name === 'alpha')).toEqual({ name: 'alpha', type: 'uchar', kept: false });
      for (const format of ['las', 'las14', 'xyz'] as const) expect(write(pc, format).report.ok).toBe(true);
    });

    it(`${encoding}: an alpha below opaque is named and needs a reduced copy`, async () => {
      const alpha = [0, 64, 128, 255];
      const pc = await loadPly(plyBytes(props, alpha.map((a, i) => [...xyz(i), 10 * i, 20, 30, a]), encoding));
      expect(Array.from(pc.colors!.subarray(0, 6))).toEqual([0, 20, 30, 10, 20, 30]);
      for (const format of ['las14', 'las', 'xyz'] as const) {
        const refused = write(pc, format);
        expect(refused.file).toBeNull();
        expect(errorOf(refused)).toContain('Transparency (alpha) is not written (from vertex colour alpha: 3 points see-through)');
        const { file, report } = write(pc, format, true);
        expect(report.ok).toBe(true);
        expect(text(file!.bytes)).toMatch(/transparency \(alpha\) is not written/i);
      }
    });
  }
});

describe('other declared properties', () => {
  const props = [...XYZ, ...RGB, { type: 'float', name: 'curvature' }, { type: 'ushort', name: 'scan_id' }];
  const rows = [[...xyz(0), 1, 2, 3, 0.5, 7], [...xyz(1), 4, 5, 6, 0.25, 8]];

  for (const encoding of ENCODINGS) {
    it(`${encoding}: are named at load and refused by every output without the tick`, async () => {
      const pc = await loadPly(plyBytes(props, rows, encoding));
      expect(pc.metadata?.spectral?.fieldsNotKept).toEqual(['curvature', 'scan_id']);
      expect(pc.metadata?.sourceFields?.filter((f) => !f.kept).map((f) => f.name)).toEqual(['curvature', 'scan_id']);
      expect(pc.metadata?.loadWarnings?.join(' ')).toContain('The PLY vertex properties curvature, scan_id are not kept.');
      for (const format of ['las14', 'las', 'xyz', 'asc'] as const) {
        const refused = write(pc, format);
        expect(refused.file).toBeNull();
        expect(errorOf(refused)).toContain('The source fields curvature, scan_id are not kept, so they are not written');
        const { file, report } = write(pc, format, true);
        expect(report.ok).toBe(true);
        expect(text(file!.bytes)).toContain('source fields curvature, scan_id are not kept');
      }
      for (const target of ['ply', 'obj', 'csv'] as const) {
        expect(spectralLosses(pc.metadata?.spectral, {}, target).join(' ')).toContain('curvature, scan_id');
      }
    });
  }
});

describe('RGB-only and normals PLY are unchanged', () => {
  const cases: { label: string; props: Prop[]; rows: number[][] }[] = [
    { label: 'RGB', props: [...XYZ, ...RGB], rows: [[...xyz(0), 1, 2, 3], [...xyz(1), 200, 100, 50]] },
    { label: 'normals', props: [...XYZ, ...NORMALS], rows: [[...xyz(0), 0, 0, 1], [...xyz(1), 1, 0, 0]] },
  ];
  for (const encoding of ENCODINGS) {
    for (const c of cases) {
      it(`${encoding}, ${c.label}: every field kept, nothing gated, output independent of the field list`, async () => {
        const pc = await loadPly(plyBytes(c.props, c.rows, encoding));
        expect(pc.metadata?.spectral).toBeUndefined();
        expect(pc.metadata?.loadWarnings).toBeUndefined();
        expect(pc.metadata?.sourceFields?.every((f) => f.kept)).toBe(true);
        expect(pc.intensity).toBeUndefined();
        expect(pc.classification).toBeUndefined();
        expect(pc.attributeInvalid).toBeUndefined();
        if (c.label === 'normals') expect(pc.normals).toBeDefined();
        const bare = Object.assign(Object.create(Object.getPrototypeOf(pc) as object) as PointCloud, pc, { metadata: undefined });
        const fixed = new Date('2026-01-01T00:00:00Z');
        for (const format of ['las', 'las14', 'xyz'] as const) {
          const a = convertCloud(pc, { format, createdAt: fixed });
          const b = convertCloud(bare, { format, createdAt: fixed });
          expect(a.report.ok).toBe(true);
          expect(Buffer.from(a.file!.bytes).equals(Buffer.from(b.file!.bytes))).toBe(true);
        }
      });
    }
  }
});

describe('float colour is a byte only to its declared precision', () => {
  const k = 1 / 255;
  it('float32: k/255 to float32 rounding is exact, the next float32 up is not', () => {
    expect(byteExact(Math.fround(k), 'float')).toBe(true);
    expect(byteExact(0.003921569, 'float')).toBe(true);
    const next = new Float32Array([Math.fround(k)]);
    new Uint32Array(next.buffer)[0] += 1;
    expect(byteExact(next[0], 'float32')).toBe(false);
    expect(byteExact(Math.fround(k + 0.0000001), 'float')).toBe(false);
  });

  it('double: only k/255 to double precision is exact', () => {
    expect(byteExact(k, 'double')).toBe(true);
    expect(byteExact(k + 1e-16, 'double')).toBe(true);
    expect(byteExact(k + 1e-15, 'float64')).toBe(false);
    expect(byteExact(k + 0.0000001, 'double')).toBe(false);
    expect(byteExact(Math.fround(k), 'double')).toBe(false);
  });

  it('a double red of 1/255 + 0.0000001 is kept as floating-point colour, not written as 257', async () => {
    const props = [...XYZ, { type: 'double', name: 'red' }, { type: 'double', name: 'green' }, { type: 'double', name: 'blue' }];
    const near = await loadPly(plyBytes(props, [[...xyz(0), k + 0.0000001, 0, 1]], 'binary_little_endian'));
    expect(near.metadata?.spectral).toEqual({ rgb: 'full', rgbStored: 'floating-point' });
    expect(errorOf(write(near, 'las14'))).toContain('Floating-point RGB is reduced to 8 bits');
    const exact = await loadPly(plyBytes(props, [[...xyz(0), k, 0, 1]], 'binary_little_endian'));
    expect(exact.metadata?.spectral).toBeUndefined();
  });
});

it('an ASCII class that is NaN or infinite is not written as 0 to the LAS 1.4 Extra Bytes', async () => {
  const props = [...XYZ, { type: 'int', name: 'classification' }];
  const rows = [2, NaN, 0, Infinity, -Infinity].map((v, i) => [...xyz(i), v]);
  const pc = await loadPly(plyBytes(props, rows, 'ascii'));
  expect(pc.classification).toBeUndefined();
  const { file, report } = write(pc, 'las14');
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  expect(readLas14(file!.bytes).fields.get('classification')).toEqual([2, NaN, 0, Infinity, -Infinity]);
});
