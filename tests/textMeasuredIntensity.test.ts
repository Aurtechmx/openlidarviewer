/**
 * A text point list whose intensity is not whole numbers from 0 to 65535
 * keeps the measured values when it is reopened. A cloud is written as ASC,
 * the ASC is read back with the text loader, and the reopened cloud is
 * written as ASC and LAS 1.4 again; every file is compared by x.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadLas } from '../src/io/loadLas';
import { toXyz } from '../src/io/exporters';
import { legacyNormalisedIntensity } from '../src/io/olvDeclaration';
import { pcdIntensityStore } from '../src/io/pcdIntensity';
import { convertCloud, convertCloudForDownload } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import { ATTR_INTENSITY_INVALID, PointCloud, intensityNormalisationLine } from '../src/model/PointCloud';
import { voxelDownsample } from '../src/process/voxelDownsample';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function buf(u: Uint8Array | string): ArrayBuffer {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Four points at x = 10..13 carrying `values` (NaN for missing) as measured intensity. */
function source(values: readonly number[]): PointCloud {
  const store = pcdIntensityStore(Float64Array.from(values), 'ascii', 0);
  const n = values.length;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions.set([i, 2, 3], i * 3);
  const attributeInvalid = store.invalid
    ? Uint8Array.from(store.invalid, (v) => (v ? ATTR_INTENSITY_INVALID : 0))
    : undefined;
  return new PointCloud({
    positions,
    intensity: store.intensity,
    ...(store.sourceIntensity ? { sourceIntensity: store.sourceIntensity } : {}),
    ...(attributeInvalid ? { attributeInvalid } : {}),
    origin: [10, 0, 0],
    sourceFormat: 'pcd',
    name: 'scan.pcd',
    ...(store.facts ? { metadata: { spectral: { intensity: store.facts } } } : {}),
  });
}

function asc(pc: PointCloud): Uint8Array {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

/** ASC intensity token by x. */
function ascByX(bytes: Uint8Array): Map<number, string> {
  const rows = text(bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
  return new Map(rows.map((r) => { const t = r.split(' '); return [Number(t[0]), t[3]!] as const; }));
}

const xOf = (pc: PointCloud, i: number): number => pc.origin[0] + pc.positions[i * 3];

/** LAS 1.4 native intensity and Extra Bytes fields by x. */
function las14ByX(pc: PointCloud): { native: Map<number, number>; field: (name: string) => Map<number, number> } {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const las = readLas14(file!.bytes);
  const native = new Map<number, number>();
  for (let i = 0; i < pc.pointCount; i++) native.set(xOf(pc, i), las.intensity[i]!);
  return {
    native,
    field: (name) => {
      const out = new Map<number, number>();
      const v = las.fields.get(name);
      if (v) for (let i = 0; i < pc.pointCount; i++) out.set(xOf(pc, i), Number(v[i]));
      return out;
    },
  };
}

/** The measured values the second exports must carry, as ASC tokens. */
const token = (v: number): string => (Number.isFinite(v) ? String(v) : 'nan');

const CASES: Record<string, readonly number[]> = {
  'one fraction among representable integers': [0, 100, 65535, 101.5],
  'signed values': [-100, 0, 100, 400],
  'values above 65535': [0, 70000, 100000, 65535],
  'four fractions between 10 and 11': [10.125, 10.25, 10.5, 10.75],
};

describe('reopened ASC intensity beyond the 16-bit store', () => {
  for (const [label, values] of Object.entries(CASES)) {
    it(`${label}: the second ASC and LAS 1.4 keep every measured value`, async () => {
      const xs = values.map((_, i) => 10 + i);
      const first = asc(source(values));
      const firstByX = ascByX(first);
      for (let i = 0; i < xs.length; i++) expect(firstByX.get(xs[i]!)).toBe(token(values[i]!));

      const reopened = await loadXyz(buf(first), 'scan.asc');
      expect(reopened.intensity).toBeDefined();
      expect(Array.from(reopened.sourceIntensity!)).toEqual([...values]);
      expect(reopened.metadata?.spectral?.intensity).toBeDefined();
      expect(reopened.metadata?.spectral?.intensity?.offset).toBeUndefined();
      expect(reopened.metadata?.loadWarnings?.join(' ')).toMatch(/ASC and LAS 1\.4 exports write the measured values/);

      const second = ascByX(asc(reopened));
      for (let i = 0; i < xs.length; i++) expect(second.get(xs[i]!)).toBe(token(values[i]!));

      const las = las14ByX(reopened);
      const measured = las.field('source_intensity');
      for (let i = 0; i < xs.length; i++) {
        expect(measured.get(xs[i]!)).toBe(values[i]);
        expect(las.native.get(xs[i]!)).toBe(reopened.intensity![i]);
      }
    });
  }

  it('the display store rounds and clamps without shifting', async () => {
    const reopened = await loadXyz(buf(asc(source([-100, 0, 100.4, 70000]))), 'scan.asc');
    expect(Array.from(reopened.intensity!)).toEqual([0, 0, 100, 65535]);
    expect(reopened.metadata?.spectral?.intensity).toEqual({ rounded: 1, clamped: 2, scale: 1 });
  });

  it('LAS 1.2 is refused, then written with the opt-in and the loss recorded', async () => {
    const reopened = await loadXyz(buf(asc(source([0, 100, 65535, 101.5]))), 'scan.asc');
    const refused = convertCloud(reopened, { format: 'las' });
    expect(refused.file).toBeNull();
    const why = JSON.stringify(refused.report.log);
    expect(why).toContain('Measured intensity is written as 16-bit integers (stored as raw values; 1 point rounded to whole numbers)');
    expect(why).toContain(SPECTRAL_LOSS_OPT_IN);

    const { file, report } = convertCloud(reopened, { format: 'las', allowSpectralLoss: true });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    expect(text(file!.bytes)).toContain('Reduced copy of the source. Measured intensity is written as 16-bit integers (stored as raw values; 1 point rounded to whole numbers)');
  });
});

describe('reopened ASC intensity the 16-bit store holds', () => {
  it('four in-range integers: no measured copy, every route writes them', async () => {
    const values = [0, 17, 4096, 65535];
    const reopened = await loadXyz(buf(asc(source(values))), 'scan.asc');
    expect(Array.from(reopened.intensity!)).toEqual(values);
    expect(reopened.sourceIntensity).toBeUndefined();
    expect(reopened.metadata?.spectral).toBeUndefined();
    expect(reopened.metadata?.loadWarnings).toBeUndefined();
    const second = ascByX(asc(reopened));
    expect(values.map((_, i) => second.get(10 + i))).toEqual(values.map(String));
    const las = las14ByX(reopened);
    expect(las.field('source_intensity').size).toBe(0);
    expect(values.map((_, i) => las.native.get(10 + i))).toEqual(values);
    expect(convertCloud(reopened, { format: 'las' }).report.ok).toBe(true);
  });

  it('0, 100, 65535, nan: the zero and the missing marker survive', async () => {
    const reopened = await loadXyz(buf(asc(source([0, 100, 65535, NaN]))), 'scan.asc');
    expect(reopened.sourceIntensity).toBeUndefined();
    expect(Array.from(reopened.intensity!.subarray(0, 3))).toEqual([0, 100, 65535]);
    expect(reopened.attributeInvalid![3]! & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
    const second = ascByX(asc(reopened));
    expect([10, 11, 12, 13].map((x) => second.get(x))).toEqual(['0', '100', '65535', 'nan']);
    const las = las14ByX(reopened);
    expect([10, 11, 12].map((x) => las.native.get(x))).toEqual([0, 100, 65535]);
    expect([10, 11, 12, 13].map((x) => las.field('intensity_valid').get(x))).toEqual([1, 1, 1, 0]);
  });

  it('a fraction with a missing value keeps both', async () => {
    const reopened = await loadXyz(buf('x y z intensity\n10 2 3 0\n11 2 3 101.5\n12 2 3 nan\n13 2 3 65535\n'), 'scan.txt');
    expect(reopened.sourceIntensity![1]).toBe(101.5);
    expect(Number.isNaN(reopened.sourceIntensity![2])).toBe(true);
    expect(reopened.attributeInvalid![2]! & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
    const second = ascByX(asc(reopened));
    expect([10, 11, 12, 13].map((x) => second.get(x))).toEqual(['0', '101.5', 'nan', '65535']);
    const las = las14ByX(reopened);
    expect([10, 11, 13].map((x) => las.field('source_intensity').get(x))).toEqual([0, 101.5, 65535]);
    expect([10, 11, 12, 13].map((x) => las.field('intensity_valid').get(x))).toEqual([1, 1, 0, 1]);
  });
});

describe('intensity that a file states as normalised', () => {
  const NOTE = 'intensity: normalised to 0-65535 per scan for display, not calibrated reflectance; ';
  const ascOf = (note: string, column: string, values: readonly string[]) =>
    buf(`# OpenLiDARViewer ASC export\n# crs: EPSG:32612\n${note ? `# ${note}\n` : ''}# columns: x y z ${column}\n${values.map((v, i) => `${500000 + i} 4100000 5 ${v}`).join('\n')}\n`);
  const isNormalised = (pc: PointCloud): boolean => pc.metadata?.intensityNormalisation?.rescaled === true;

  it('is read from the note of an ASC of versions 0.7.0 to 0.7.2 without the source values', async () => {
    const lost = await loadXyz(ascOf(`${NOTE}source values not retained ("s" declared limits 0..1)`, 'intensity', ['5000', '20000']), 'old.asc');
    expect(isNormalised(lost)).toBe(true);
    expect(toXyz(lost, ',').split('\n')[0]).toBe('x,y,z,intensity_normalised');
    const kept = await loadXyz(ascOf(`${NOTE}measured values retained where the output format holds them ("s" declared limits 0..1)`, 'intensity', ['0.25', '0.5']), 'old.asc');
    expect(isNormalised(kept)).toBe(false);
    const [names, first] = toXyz(kept, ',').split('\n').map((l) => l.split(','));
    expect([names![3], first![3]]).toEqual(['intensity', '0.25']);
  });

  const RETAINED = `${NOTE}measured values retained where the output format holds them ("s" declared limits 0..255)`;
  const reducedCopy = (loss: string): string => `Conversion event spectral-reduced: Reduced copy of the source. ${loss}. Allowed in the export request.`;

  it('is read from an ASC of version 0.7.2 that says its column holds 16-bit integers', async () => {
    const thinned = await loadXyz(ascOf(
      `${RETAINED}\n# Classes edited in app: no\n# ${reducedCopy('RGB is not written; measured intensity is written as 16-bit integers (normalised per scan)')}`,
      'intensity', ['1285', '65535'],
    ), 'old.asc');
    expect(isNormalised(thinned)).toBe(true);
    expect(toXyz(thinned, ',').split('\n')[0]).toBe('x,y,z,intensity_normalised');
    const other = await loadXyz(ascOf(`${RETAINED}\n# ${reducedCopy('RGB is not written')}`, 'intensity', ['5', '300']), 'old.asc');
    expect(isNormalised(other)).toBe(false);
  });

  it('is read from an ASC of version 0.7.2 made from a column named normalised', async () => {
    const pc = await loadXyz(ascOf(
      `${NOTE}measured values retained where the output format holds them (per-scan mapping not stated in the source file)`,
      'intensity', ['0.25', '0.5'],
    ), 'old.asc');
    expect(isNormalised(pc)).toBe(true);
    const [names, first] = toXyz(pc, ',').split('\n').map((l) => l.split(','));
    expect([names![3], first![3]]).toEqual(['intensity_normalised', '0.25']);
  });

  it('is read from an ASC of version 0.7.2 whose 16-bit integers are scaled or shifted, with no other note', async () => {
    for (const how of ['scaled x65535; 2 points rounded to whole numbers', 'shifted by +100, then stored as raw values']) {
      const pc = await loadXyz(ascOf(reducedCopy(`Measured intensity is written as 16-bit integers (${how})`), 'intensity', ['16384', '65535']), 'old.asc');
      expect(isNormalised(pc), how).toBe(true);
      expect(legacyNormalisedIntensity(reducedCopy(`Measured intensity is written as 16-bit integers (${how})`)), how).toBe(true);
    }
    const raw = await loadXyz(ascOf(reducedCopy('Measured intensity is written as 16-bit integers (stored as raw values; 1 point rounded to whole numbers)'), 'intensity', ['5', '300']), 'old.asc');
    expect(isNormalised(raw)).toBe(false);
  });

  it('is read from an intensity_display column where the file has no intensity column', async () => {
    const pc = await loadXyz(buf('x,y,z,intensity_display\n1,2,3,16384\n2,2,3,65535\n'), 'returns.csv');
    expect([Array.from(pc.intensity!), isNormalised(pc)]).toEqual([[16384, 65535], true]);
    const both = await loadXyz(buf('x,y,z,intensity_display,intensity\n1,2,3,,7\n2,2,3,65535,\n'), 'returns.csv');
    expect([both.intensity![0], isNormalised(both)]).toEqual([7, false]);
    expect(both.attributeInvalid![1]! & ATTR_INTENSITY_INVALID).toBe(ATTR_INTENSITY_INVALID);
  });

  describe('in parts joined to one file', () => {
    const joined = (a: ArrayBuffer, b: ArrayBuffer) => loadXyz(buf(text(new Uint8Array(a)) + text(new Uint8Array(b))), 'joined.asc');
    const mapped = () => ascOf(`${RETAINED}\n# ${reducedCopy('Measured intensity is written as 16-bit integers (normalised per scan)')}`, 'intensity', ['50000', '40000']);
    const measured = () => ascOf(RETAINED, 'intensity', ['120', '90']);

    it('refuses a part with measured values after a normalised one, and the reverse', async () => {
      await expect(joined(mapped(), measured())).rejects.toThrow(
        'Line 11 declares the intensity as measured, but an earlier part of the file declares it as normalised for display. The parts declare different kinds of intensity. Split the file and open each part on its own.',
      );
      await expect(joined(measured(), mapped())).rejects.toThrow(
        'Line 9 declares the intensity as normalised for display, but an earlier part of the file declares it as measured. The parts declare different kinds of intensity. Split the file and open each part on its own.',
      );
    });

    it('opens parts of one kind, and a part with no intensity column', async () => {
      const both = await joined(mapped(), mapped());
      expect([both.pointCount, isNormalised(both)]).toEqual([4, true]);
      const kept = await joined(measured(), measured());
      expect([kept.pointCount, isNormalised(kept)]).toEqual([4, false]);
      const bare = buf('# OpenLiDARViewer ASC export\n# crs: EPSG:32612\n# columns: x y z\n500004 4100000 5\n');
      const without = await joined(mapped(), bare);
      expect([without.pointCount, isNormalised(without)]).toEqual([3, true]);
    });
  });

  it('is not read from the same words in a text file of another program', async () => {
    const other = await loadXyz(buf(`# ${NOTE}source values not retained\n# columns: x y z intensity\n1 2 3 5000\n2 2 3 6000\n`), 'other.asc');
    expect(isNormalised(other)).toBe(false);
  });

  it('stays named so when the 16-bit store does not hold its values', async () => {
    const pc = await loadXyz(ascOf('', 'intensity_normalized', ['0.25', '0.5']), 'unit.asc');
    expect(Array.from(pc.sourceIntensity!)).toEqual([0.25, 0.5]);
    expect(toXyz(pc, ',').split('\n')[0]).toBe('x,y,z,intensity_normalised');
    const written = text(asc(pc));
    expect(written).toContain('# columns: x y z intensity_normalised\n');
    expect(written).toContain('source values not retained');
  });

  it('goes to LAS 1.4 under its own name, which reads back as normalised', async () => {
    const pc = await loadXyz(ascOf('', 'intensity_normalised', ['0.25', '0.5', '1']), 'unit.asc');
    expect(pc.metadata?.loadWarnings?.join(' ')).toMatch(/ASC and LAS 1\.4 exports write the values as read\./);
    const { file, report } = convertCloud(pc, { format: 'las14' });
    const { fields } = readLas14(file!.bytes);
    expect(fields.get('intensity_normalised')).toEqual([0.25, 0.5, 1]);
    expect(fields.has('source_intensity')).toBe(false);
    const written = text(file!.bytes);
    expect(written).toContain('normalised values as read');
    expect(written).not.toContain('intensity as measured');
    const said = report.log.map((l) => l.message).join('\n');
    expect(said).toContain('the normalised values as read are kept in the Extra Bytes field intensity_normalised (double)');
    expect(said).not.toContain('the measured intensity of every point is kept');

    const back = await loadLas(buf(file!.bytes), 'las', 'unit.las');
    expect(isNormalised(back)).toBe(true);
    for (const format of ['asc', 'las', 'las14'] as const) {
      const again = text(convertCloud(back, { format, allowSpectralLoss: true }).file!.bytes);
      expect(again).toContain('source values not retained');
      expect(again).not.toContain('source_intensity');
    }
    expect(toXyz(back, ' ')).not.toContain('source_intensity');
  });

  it('is read from the provenance text of a LAS of versions 0.7.0 to 0.7.2', () => {
    const line = `${NOTE}source values not retained ("s" declared limits 0..1)`;
    expect(legacyNormalisedIntensity(`Point basis: full file\n${line}\nClasses edited in app: no`)).toBe(true);
    expect(legacyNormalisedIntensity('intensity: normalised to 0\u201365535 per scan for display')).toBe(true);
    // The LAS intensity field is the mapping even when Extra Bytes hold the measured values.
    expect(legacyNormalisedIntensity(line.replace('source values not retained', 'measured values retained where the output format holds them'))).toBe(true);
    expect(legacyNormalisedIntensity(`Source name: ${line}`)).toBe(false);
  });

  for (const format of ['las', 'las14'] as const) {
    it(`is read from a ${format} file that holds the provenance text and no declaration line`, async () => {
      const pc = await loadXyz(ascOf('', 'intensity_normalised', ['5000', '20000']), 'points.asc');
      // Those versions wrote the note of an E57 scan.
      Object.assign(pc.metadata!, { intensityNormalisation: { rescaled: true, scans: [{ scan: 's', rule: 'declared-limits', minimum: 0, maximum: 1 }] } });
      const { file } = convertCloudForDownload(pc, { format });
      const bytes = file!.bytes.slice();
      const at = Buffer.from(bytes.buffer).indexOf('OpenLiDARViewer declaration v1:');
      expect(at).toBeGreaterThan(0);
      bytes.set(new TextEncoder().encode('An earlier version wrote this: '), at);
      const back = await loadLas(buf(bytes), 'las', 'old.las');
      expect([...back.intensity!]).toEqual([5000, 20000]);
      expect(isNormalised(back)).toBe(true);
      expect(toXyz(back, ',').split('\n')[0]!.split(',')[3]).toBe('intensity_normalised');
    });
  }

  it('says which field of a reopened LAS 1.4 holds the measured values', () => {
    const meta = { intensityNormalisation: { rescaled: true, scans: [] }, spectral: { extraBytesFields: ['source_intensity'] } };
    expect(intensityNormalisationLine(meta)).toContain('measured values are in the Extra Bytes field source_intensity of the source LAS');
    expect(intensityNormalisationLine({ ...meta, spectral: {} })).toContain('source values not retained');
  });
});

describe('a 0 to 1 intensity shown scaled', () => {
  const load = () => loadXyz(buf('x y z intensity\n10 2 3 0.25\n10.1 2 3 0.25\n20 2 3 0.5\n30 2 3 1\n'), 'unit.txt');
  // XYZ and LAS text is ASCII; ASC writes the multiplication sign.
  const SCALED = /^# intensity: scaled [x\u00d7]65535 for display, not the measured values; source values not retained$/m;

  it('is named normalised, with its scale, where a thinned scan holds only the display values', async () => {
    const thinned = voxelDownsample(await load(), 1);
    expect(thinned.sourceIntensity).toBeUndefined();
    expect(Math.max(...thinned.intensity!)).toBe(65535);
    expect(toXyz(thinned, ',').split('\n')[0]).toBe('x,y,z,intensity_normalised');
    const written = text(convertCloud(thinned, { format: 'asc', allowSpectralLoss: true }).file!.bytes);
    for (const file of [toXyz(thinned, ' '), written]) {
      expect(file).toContain('# columns: x y z intensity_normalised\n');
      expect(file).toMatch(SCALED);
    }
    const back = await loadXyz(buf(written), 'thinned.asc');
    expect(back.metadata?.intensityNormalisation?.rescaled).toBe(true);
  });

  it('stays named intensity where the measured values are written', async () => {
    const pc = await load();
    const [names, first] = toXyz(pc, ',').split('\n').map((l) => l.split(','));
    expect([names![3], first![3]]).toEqual(['intensity', '0.25']);
    const written = text(asc(pc));
    expect(written).toContain('# columns: x y z intensity\n');
    expect(written).not.toContain('for display');
  });

  for (const format of ['las', 'las14'] as const) {
    it(`is declared normalised in the ${format} intensity field`, async () => {
      const bytes = convertCloud(await load(), { format, allowSpectralLoss: true }).file!.bytes;
      expect(text(bytes)).toContain('intensity: scaled x65535 for display, not the measured values; measured values retained where the output format holds them');
      const back = await loadLas(buf(bytes), 'las', 'unit.las');
      expect(back.metadata?.intensityNormalisation).toEqual({ rescaled: true, scans: [] });
      expect(toXyz(back, ',').split('\n')[0]!.split(',')[3]).toBe('intensity_normalised');
    });
  }

  it('leaves a list that is only rounded and clamped named intensity', async () => {
    const pc = voxelDownsample(await loadXyz(buf('x y z intensity\n10 2 3 -4\n20 2 3 1.5\n30 2 3 70000\n'), 'raw.txt'), 1);
    expect(pc.sourceIntensity).toBeUndefined();
    expect(toXyz(pc, ',').split('\n')[0]).toBe('x,y,z,intensity');
    const bytes = convertCloud(pc, { format: 'las', allowSpectralLoss: true }).file!.bytes;
    expect((await loadLas(buf(bytes), 'las', 'raw.las')).metadata?.intensityNormalisation).toBeUndefined();
  });
});

describe('intensity provenance through the download converter', () => {
  for (const format of ['asc', 'las', 'las14'] as const) {
    for (const normalised of [true, false]) {
      const field = normalised ? 'intensity_normalised' : 'intensity';
      it(`keeps ${field} on reopening ${format} and exporting CSV`, async () => {
        const input = await loadXyz(buf(`# OpenLiDARViewer XYZ export\n# crs: EPSG:32612\n# columns: x y z ${field}\n500000 4100000 5 5000\n500001 4100000 6 20000\n`));
        const { file, report } = convertCloudForDownload(input, { format });
        expect(file, JSON.stringify(report.log)).toBeTruthy();
        const reopened = format === 'asc'
          ? await loadXyz(buf(file!.bytes), 'points.asc')
          : await loadLas(buf(file!.bytes), 'las', 'points.las');
        expect([...reopened.intensity!]).toEqual([5000, 20000]);
        expect(reopened.metadata?.intensityNormalisation?.rescaled === true).toBe(normalised);
        expect(toXyz(reopened, ',').split('\n')[0]!.split(',')[3]).toBe(field);
      });
    }
  }
});
