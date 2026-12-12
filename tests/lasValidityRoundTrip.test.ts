/**
 * The `intensity_valid` and `rgb_valid` Extra Bytes fields a LAS 1.4 export
 * writes for missing samples are read back as the cloud's missing-sample
 * mask, so a reopened file keeps a missing intensity apart from a measured 0
 * and a missing colour apart from a measured black. Saving the reopened cloud
 * again declares each field once.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { allocRawPoints } from '../src/io/lasDecodeShared';
import { placeChunk } from '../src/io/heavy/decodeLazChunked';
import { validityColumns } from '../src/io/lasExtraBytes';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, PointCloud } from '../src/model/PointCloud';
import { buildColorLegend } from '../src/render/colorLegend';
import { scanReport } from '../src/analysis/modules/scanReport';
import { readLas14 } from './helpers/las14Fields';

const C = ATTR_COLOUR_INVALID;
const I = ATTR_INTENSITY_INVALID;

interface Spec {
  intensity: number[];
  colors?: number[][];
  invalid?: number[];
  extraBytes?: Uint8Array;
  extraBytesRecord?: Uint8Array;
}

function cloud(s: Spec): PointCloud {
  const n = s.intensity.length;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions.set([i, i * 2, i % 3], i * 3);
  return new PointCloud({
    positions,
    intensity: Uint16Array.from(s.intensity),
    ...(s.colors ? { colors: Uint8Array.from(s.colors.flat()) } : {}),
    ...(s.invalid ? { attributeInvalid: Uint8Array.from(s.invalid) } : {}),
    ...(s.extraBytes ? { extraBytes: s.extraBytes, extraBytesRecord: s.extraBytesRecord } : {}),
    origin: [500000, 4100000, 10],
    sourceFormat: 'pcd',
    name: 'validity',
  });
}

function las14(pc: PointCloud, allowSpectralLoss = false): Uint8Array {
  const { file, report } = convertCloud(pc, { format: 'las14', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

const open = (bytes: Uint8Array, pointSemantics?: boolean, stride = 1) =>
  loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'validity.las', stride, undefined, pointSemantics);

/** The names in the file's Extra Bytes record, in order, duplicates kept. */
function descriptorNames(bytes: Uint8Array): string[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0.*$/s, '');
  let p = dv.getUint16(94, true);
  const vlrs = dv.getUint32(100, true);
  for (let v = 0; v < vlrs; v++) {
    const size = dv.getUint16(p + 20, true);
    if (text(bytes.subarray(p + 2, p + 18)) === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) {
      const names: string[] = [];
      for (let d = 0; d < size / 192; d++) names.push(text(bytes.subarray(p + 54 + d * 192 + 4, p + 54 + d * 192 + 36)));
      return names;
    }
    p += 54 + size;
  }
  return [];
}

/** One descriptor of `dataType`, named `name`. */
function descriptor(name: string, dataType: number): Uint8Array {
  const d = new Uint8Array(192);
  d[2] = dataType;
  d.set(new TextEncoder().encode(name), 4);
  return d;
}

const intensityExtent = (pc: PointCloud) =>
  buildColorLegend({ firstStaticCloud: () => pc, streaming: () => null } as never).intensityExtent();

// Point 0: measured 0 intensity and measured black. Point 2: intensity
// missing. Point 3: colour missing.
const MIXED: Spec = {
  intensity: [0, 100, 0, 300, 200],
  colors: [[0, 0, 0], [10, 20, 30], [200, 100, 50], [0, 0, 0], [50, 60, 70]],
  invalid: [0, 0, I, C, 0],
};

describe('validity fields read back from LAS 1.4', () => {
  for (const pointSemantics of [false, true]) {
    it(`a reopened file keeps measured zeros apart from missing samples (point semantics ${pointSemantics ? 'on' : 'off'})`, async () => {
      const bytes = las14(cloud(MIXED));
      const fields = readLas14(bytes).fields;
      expect(fields.get('intensity_valid')).toEqual([1, 1, 0, 1, 1]);
      expect(fields.get('rgb_valid')).toEqual([1, 1, 1, 0, 1]);

      const back = await open(bytes, pointSemantics);
      expect(Array.from(back.attributeInvalid ?? [])).toEqual(MIXED.invalid);
      expect(Array.from(back.intensity!)).toEqual(MIXED.intensity);
      expect(Array.from(back.colors!.subarray(0, 3))).toEqual([0, 0, 0]);
    });
  }

  it('the intensity filter extent leaves the missing sample out after reopening', async () => {
    const pc = cloud({ intensity: [100, 200, 0, 300], invalid: [0, 0, I, 0] });
    expect(intensityExtent(pc)).toEqual({ min: 100, max: 300 });
    const back = await open(las14(pc));
    expect(intensityExtent(back)).toEqual({ min: 100, max: 300 });
  });

  it('the scan report counts the masked samples after reopening', async () => {
    const back = await open(las14(cloud(MIXED)));
    const rows = scanReport.run(back).rows ?? [];
    const row = (label: string) => rows.find((r) => r.label === label)?.value ?? '';
    expect(row('RGB')).toMatch(/1 flagged invalid/);
    expect(row('Intensity')).toMatch(/1 flagged invalid/);
  });

  it('a display sample keeps each flag with its own point', async () => {
    const n = 40;
    const intensity = Array.from({ length: n }, (_, i) => 10 + i);
    const invalid = Array.from({ length: n }, (_, i) => (i % 3 === 0 ? I : 0) | (i % 4 === 1 ? C : 0));
    const colors = Array.from({ length: n }, (_, i) => [i, i, i]);
    const back = await open(las14(cloud({ intensity, colors, invalid })), false, 4);
    expect(back.pointCount).toBe(10);
    for (let k = 0; k < back.pointCount; k++) {
      const source = Math.round(back.origin[0] + back.positions[k * 3] - 500000);
      expect(back.attributeInvalid![k]).toBe(invalid[source]);
    }
  });

  it('saving the reopened cloud again writes the same flags, each field once', async () => {
    const first = las14(cloud(MIXED));
    // Without point semantics the Extra Bytes are not read, so the save is
    // the reduced copy and the fields are written again from the mask.
    for (const pointSemantics of [false, true]) {
      const again = las14(await open(first, pointSemantics), !pointSemantics);
      const names = descriptorNames(again);
      expect(names.filter((x) => x === 'intensity_valid')).toHaveLength(1);
      expect(names.filter((x) => x === 'rgb_valid')).toHaveLength(1);
      const fields = readLas14(again).fields;
      expect(fields.get('intensity_valid')).toEqual([1, 1, 0, 1, 1]);
      expect(fields.get('rgb_valid')).toEqual([1, 1, 1, 0, 1]);
      const third = await open(again, true);
      expect(Array.from(third.attributeInvalid ?? [])).toEqual(MIXED.invalid);
      expect(descriptorNames(las14(third))).toEqual(names);
    }
  });

  it('other Extra Bytes stay as they were beside the validity fields', async () => {
    const extra = Uint8Array.from([7, 8, 9, 10, 11]);
    const pc = cloud({ ...MIXED, extraBytes: extra, extraBytesRecord: descriptor('label', 1) });
    const first = las14(pc);
    expect(descriptorNames(first)).toEqual(['label', 'intensity_valid', 'rgb_valid']);
    const back = await open(first, true);
    expect(Array.from(back.attributeInvalid ?? [])).toEqual(MIXED.invalid);
    const again = las14(back);
    expect(descriptorNames(again)).toEqual(['label', 'intensity_valid', 'rgb_valid']);
    const fields = readLas14(again).fields;
    expect(fields.get('label')).toEqual([7, 8, 9, 10, 11]);
    expect(fields.get('intensity_valid')).toEqual([1, 1, 0, 1, 1]);
  });

  it('the LAZ chunk merge carries the validity bytes', () => {
    const validity = { intensity: 30, rgb: 31 };
    const out = allocRawPoints(4, false, false, true, { validity });
    const local = allocRawPoints(2, false, false, true, { validity });
    local.intensityValid!.set([0, 1]);
    local.rgbValid!.set([1, 0]);
    placeChunk(out, local, 2);
    expect(Array.from(out.intensityValid!)).toEqual([0, 0, 0, 1]);
    expect(Array.from(out.rgbValid!)).toEqual([0, 0, 1, 0]);
  });
});

describe('files without validity fields load as before', () => {
  it('a LAS with no missing samples has no mask', async () => {
    const bytes = las14(cloud({ intensity: [0, 100, 200], colors: [[0, 0, 0], [1, 2, 3], [4, 5, 6]] }));
    expect(descriptorNames(bytes)).toEqual([]);
    expect((await open(bytes)).attributeInvalid).toBeUndefined();
    expect((await open(bytes, true)).attributeInvalid).toBeUndefined();
  });

  const lookalikes: [string, Uint8Array, Uint8Array][] = [
    ['a u8 field with a longer name', descriptor('intensity_valid_x', 1), Uint8Array.from([1, 0, 1])],
    ['the same name with a 16-bit type', descriptor('intensity_valid', 3), Uint8Array.from([1, 0, 0, 0, 1, 0])],
    ['the same name and type holding other values', descriptor('intensity_valid', 1), Uint8Array.from([0, 2, 5])],
  ];
  for (const [label, record, extra] of lookalikes) {
    it(`${label} is kept and not read as a mask`, async () => {
      const bytes = las14(cloud({ intensity: [5, 6, 7], extraBytes: extra, extraBytesRecord: record }));
      for (const pointSemantics of [false, true]) {
        const back = await open(bytes, pointSemantics);
        expect(back.attributeInvalid).toBeUndefined();
        expect(Array.from(back.intensity!)).toEqual([5, 6, 7]);
      }
      const back = await open(bytes, true);
      expect(Array.from(back.extraBytes!)).toEqual(Array.from(extra));
      const again = las14(back);
      expect(descriptorNames(again)).toEqual(descriptorNames(bytes));
    });
  }

  it('the field layout skips columns that are not the validity fields', () => {
    const record = new Uint8Array(192 * 3);
    record.set(descriptor('a', 10), 0);
    record.set(descriptor('rgb_valid', 1), 192);
    record.set(descriptor('intensity_valid', 1), 384);
    expect(validityColumns(record, 10)).toEqual({ intensity: 9, rgb: 8 });
    expect(validityColumns(record, 9)).toEqual({ intensity: null, rgb: 8 });
    expect(validityColumns(descriptor('label', 1), 1)).toBeNull();
  });
});
