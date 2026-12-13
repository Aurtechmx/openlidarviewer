/**
 * PCD values wider than the display channels reach the exports as the file
 * stores them: 8-byte integer coordinates and labels keep every unit, and
 * measured intensity that the 16-bit store rounds, clamps or marks missing is
 * written exactly where the target can hold it and gated where it cannot.
 */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { convertCloud } from '../src/convert/convertCloud';
import { spectralLosses, SPECTRAL_LOSS_OPT_IN } from '../src/convert/spectralLoss';
import { toCsv } from '../src/io/exporters';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { loadLas } from '../src/io/loadLas';
import type { PointCloud } from '../src/model/PointCloud';
import { F4, F8, I8, PCD_ENCODINGS, U4, U8, pcdBytes, type PcdField, type PcdValue } from './helpers/pcdBytes';
import { readLas14 } from './helpers/las14Fields';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function rowsOf(file: Uint8Array): string[] {
  return text(file).trim().split('\n').filter((l) => !l.startsWith('#'));
}

/** Global x, y, z of point i: the origin plus the stored local offset. */
function globalOf(pc: PointCloud, i: number): number[] {
  return [0, 1, 2].map((k) => pc.origin[k] + pc.positions[i * 3 + k]);
}

function las14(pc: PointCloud) {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return { ...readLas14(file!.bytes), bytes: file!.bytes };
}

function asc(pc: PointCloud): string[] {
  const { file, report } = convertCloud(pc, { format: 'asc' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return rowsOf(file!.bytes);
}

describe('8-byte integer coordinates keep every unit', () => {
  const U = [4294967306n, 4294967307n, 4294967311n, 4294967314n];
  const I = [-4294967286n, -4294967285n, -4294967281n, -4294967278n];
  const cases: { label: string; field: (n: string) => PcdField; xs: bigint[] }[] = [
    { label: 'unsigned, just above 2^32', field: U8, xs: U },
    { label: 'signed, just below -2^32', field: I8, xs: I },
    { label: 'unsigned, at 2^32 - 1 and 2^32', field: U8, xs: [4294967295n, 4294967296n] },
    { label: 'unsigned, at the largest exact integer', field: U8, xs: [9007199254740990n, 9007199254740991n] },
    { label: 'signed, at the smallest exact integer', field: I8, xs: [-9007199254740991n, -9007199254740990n] },
    { label: 'small values', field: I8, xs: [10n, 11n, 15n, 18n] },
  ];
  for (const encoding of PCD_ENCODINGS) {
    for (const c of cases) {
      it(`${encoding}, ${c.label}`, async () => {
        const fields = [c.field('x'), c.field('y'), c.field('z')];
        const rows: PcdValue[][] = c.xs.map((x) => [x, 7n, 9n]);
        const pc = await loadPcd(pcdBytes(fields, rows, encoding), 'wide.pcd');
        expect(pc.pointCount).toBe(c.xs.length);
        c.xs.forEach((x, i) => expect(globalOf(pc, i)).toEqual([Number(x), 7, 9]));
        // First edge length and absolute position both survive the export.
        expect(pc.positions[3] - pc.positions[0]).toBe(Number(c.xs[1] - c.xs[0]));
        const { file, report } = convertCloud(pc, { format: 'xyz' });
        expect(report.ok, JSON.stringify(report.log)).toBe(true);
        expect(rowsOf(file!.bytes)).toEqual(c.xs.map((x) => `${x}.000 7.000 9.000`));
      });
    }

    it(`${encoding}, a coordinate beyond the exact integer range is refused`, async () => {
      for (const [field, x] of [[U8, 9007199254740993n], [I8, -9007199254740993n], [U8, 18446744073709551615n]] as const) {
        const rows: PcdValue[][] = [[x, 0n, 0n], [1n, 0n, 0n]];
        await expect(loadPcd(pcdBytes([field('x'), field('y'), field('z')], rows, encoding))).rejects.toThrow(
          /largest whole number the viewer holds exactly/,
        );
      }
    });
  }
});

describe('8-byte integer labels keep every value', () => {
  const xyz = [F4('x'), F4('y'), F4('z')];
  const rows = (labels: PcdValue[]): PcdValue[][] => labels.map((l, i) => [i, 0, 0, l]);

  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: unsigned labels around 2^32 reach LAS 1.4 unchanged`, async () => {
      const labels = [2n, 4294967295n, 4294967296n, 4294967297n];
      const pc = await loadPcd(pcdBytes([...xyz, U8('label')], rows(labels), encoding));
      expect(pc.classification).toBeUndefined();
      expect(pc.extraBytes!.length).toBe(4 * 8);
      expect(las14(pc).fields.get('label')).toEqual(labels);
    });

    it(`${encoding}: signed labels keep their sign and width`, async () => {
      const labels = [-4294967297n, 5n, 300n, 9007199254740991n];
      const pc = await loadPcd(pcdBytes([...xyz, I8('label')], rows(labels), encoding));
      expect(las14(pc).fields.get('label')).toEqual(labels);
    });

    it(`${encoding}: an 8-byte label of 0 to 255 is still the classification`, async () => {
      const pc = await loadPcd(pcdBytes([...xyz, U8('label')], rows([0n, 1n, 255n]), encoding));
      expect(Array.from(pc.classification!)).toEqual([0, 1, 255]);
    });

    it(`${encoding}: a label beyond the exact integer range is not used`, async () => {
      const pc = await loadPcd(pcdBytes([...xyz, U8('label')], rows([1n, 9007199254740993n]), encoding));
      expect(pc.classification).toBeUndefined();
      expect(pc.extraBytes).toBeUndefined();
      expect(pc.metadata?.loadWarnings?.some((w) => w.includes('label field is not used'))).toBe(true);
    });
  }

  it('an ascii 4-byte label above 2^32 - 1 is widened, not wrapped', async () => {
    const pc = await loadPcd(pcdBytes([...xyz, U4('label')], rows([2, 4294967296]), 'ascii'));
    expect(las14(pc).fields.get('label')).toEqual([2n, 4294967296n]);
  });

  it('4-byte labels stay 4 bytes', async () => {
    const pc = await loadPcd(pcdBytes([...xyz, U4('label')], rows([2, 4294967295]), 'binary'));
    expect(pc.extraBytes!.length).toBe(2 * 4);
    expect(las14(pc).fields.get('label')).toEqual([2, 4294967295]);
  });
});

describe('measured PCD intensity is kept apart from its display encoding', () => {
  const fieldsWith = (intensity: PcdField): PcdField[] => [F4('x'), F4('y'), F4('z'), intensity];
  const rows = (vals: PcdValue[]): PcdValue[][] => vals.map((v, i) => [i, 0, 0, v]);
  const changed: { label: string; values: number[]; store: number[]; facts: { rounded: number; clamped: number } }[] = [
    { label: 'above 65535', values: [100, 65535, 70000, 90000], store: [100, 65535, 65535, 65535], facts: { rounded: 0, clamped: 2 } },
    { label: 'negative', values: [-25, -10, 0, 100], store: [0, 0, 0, 100], facts: { rounded: 0, clamped: 2 } },
    { label: 'fractional', values: [10.125, 10.375, 10.625, 10.875], store: [10, 10, 11, 11], facts: { rounded: 4, clamped: 0 } },
  ];

  for (const encoding of PCD_ENCODINGS) {
    for (const width of [F4, F8]) {
      for (const c of changed) {
        it(`${encoding}, ${width('i').size}-byte float, ${c.label}: ASC and LAS 1.4 keep the measured values`, async () => {
          const pc = await loadPcd(pcdBytes(fieldsWith(width('intensity')), rows(c.values), encoding));
          expect(Array.from(pc.intensity!)).toEqual(c.store);
          expect(Array.from(pc.sourceIntensity!)).toEqual(c.values);
          expect(pc.metadata?.spectral?.intensity).toEqual({ ...c.facts, scale: 1 });

          expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(c.values.map(String));

          const las = las14(pc);
          expect(las.intensity).toEqual(c.store);
          expect(las.fields.get('source_intensity')).toEqual(c.values);
          expect(las.fields.has('intensity_valid')).toBe(false);
          expect(text(las.bytes)).toContain('Extra Bytes field source_intensity');

          const csv = toCsv(pc).split('\n').filter((l) => l && !l.startsWith('#')).slice(1);
          expect(csv.map((l) => l.split(',')[3])).toEqual(c.values.map(String));
        });

        it(`${encoding}, ${width('i').size}-byte float, ${c.label}: LAS 1.2 is gated and records the reduction`, async () => {
          const pc = await loadPcd(pcdBytes(fieldsWith(width('intensity')), rows(c.values), encoding));
          const refused = convertCloud(pc, { format: 'las' });
          expect(refused.file).toBeNull();
          const why = JSON.stringify(refused.report.log);
          expect(why).toMatch(/measured intensity is written as 16-bit integers/i);
          expect(why).toContain(SPECTRAL_LOSS_OPT_IN);

          const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
          expect(report.ok, JSON.stringify(report.log)).toBe(true);
          const record = text(file!.bytes);
          expect(record).toContain('stored as raw values');
          if (c.facts.clamped) expect(record).toContain(`${c.facts.clamped} points clamped to 0 to 65535`);
          if (c.facts.rounded) expect(record).toContain(`${c.facts.rounded} points rounded to whole numbers`);
        });
      }
    }

    it(`${encoding}: integer intensities 100 to 400 pass every route unchanged`, async () => {
      const pc = await loadPcd(pcdBytes(fieldsWith(F4('intensity')), rows([100, 200, 300, 400]), encoding));
      expect(pc.sourceIntensity).toBeUndefined();
      expect(pc.metadata?.spectral).toBeUndefined();
      expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['100', '200', '300', '400']);
      const las = las14(pc);
      expect(las.intensity).toEqual([100, 200, 300, 400]);
      expect(las.fields.size).toBe(0);
      const legacy = convertCloud(pc, { format: 'las' });
      expect(legacy.report.ok, JSON.stringify(legacy.report.log)).toBe(true);
      expect(legacyIntensity(legacy.file!.bytes)).toEqual([100, 200, 300, 400]);
    });

    it(`${encoding}: a 0 to 1 file keeps the documented ×65535 scale in the intensity field and the measured values beside it`, async () => {
      const pc = await loadPcd(pcdBytes(fieldsWith(F4('intensity')), rows([0.25, 0.75, 1]), encoding));
      expect(Array.from(pc.sourceIntensity!)).toEqual([0.25, 0.75, 1]);
      const las = las14(pc);
      expect(las.intensity).toEqual([16384, 49151, 65535]);
      expect(las.fields.get('source_intensity')).toEqual([0.25, 0.75, 1]);
      const refused = convertCloud(pc, { format: 'las' });
      expect(refused.file).toBeNull();
      expect(JSON.stringify(refused.report.log)).toContain('scaled \u00d765535');
      const legacy = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
      expect(legacy.report.ok, JSON.stringify(legacy.report.log)).toBe(true);
      expect(legacyIntensity(legacy.file!.bytes)).toEqual([16384, 49151, 65535]);
    });

    it(`${encoding}: an 8-byte integer intensity is read whole`, async () => {
      const pc = await loadPcd(pcdBytes(fieldsWith(U8('intensity')), rows([100n, 4294967396n]), encoding));
      expect(Array.from(pc.sourceIntensity!)).toEqual([100, 4294967396]);
      expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['100', '4294967396']);
    });
  }

  it('a 4-byte float intensity is written in its shortest exact form', async () => {
    const pc = await loadPcd(pcdBytes(fieldsWith(F4('intensity')), rows([0.1, 70000.5]), 'binary'));
    expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['0.1', '70000.5']);
    expect(Math.fround(pc.sourceIntensity![0])).toBe(Math.fround(0.1));
  });

  it('the export panel shows the reduced-copy box for LAS 1.2 and ASC only when the values are not held', async () => {
    const pc = await loadPcd(pcdBytes(fieldsWith(F4('intensity')), rows([-25, 100]), 'ascii'));
    const source = exportClassFacts(pc).spectral;
    expect(spectralLosses(source, { sourceIntensity: true }, 'las')).toHaveLength(1);
    expect(spectralLosses(source, { sourceIntensity: true }, 'las14')).toHaveLength(0);
    expect(spectralLosses(source, { sourceIntensity: true }, 'asc')).toHaveLength(0);
    expect(spectralLosses(source, {}, 'asc')).toHaveLength(1);
    expect(spectralLosses(source, {}, 'xyz')).toHaveLength(0);
  });
});

/** Native intensities of a LAS 1.2 file. */
function legacyIntensity(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const recLen = dv.getUint16(105, true);
  const n = dv.getUint32(107, true);
  return Array.from({ length: n }, (_, i) => dv.getUint16(offset + i * recLen + 12, true));
}

describe('a missing PCD intensity keeps the other samples on LAS', () => {
  const fields = [F4('x'), F4('y'), F4('z'), F4('intensity')];
  const rows = (vals: PcdValue[]): PcdValue[][] => vals.map((v, i) => [i, 0, 0, v]);
  const CONTROL = [16384, 49151, 65535];
  const placements: PcdValue[][] = [
    ['nan', 0.25, 0.75, 1],
    [0.25, 'nan', 0.75, 1],
    [0.25, 0.75, 1, 'nan'],
  ];

  for (const encoding of PCD_ENCODINGS) {
    for (const vals of placements) {
      const gap = vals.indexOf('nan');
      it(`${encoding}, missing sample at ${gap}: LAS 1.4 keeps the valid samples and marks the missing one`, async () => {
        const pc = await loadPcd(pcdBytes(fields, rows(vals), encoding));
        const las = las14(pc);
        expect(las.intensity.filter((_, i) => i !== gap)).toEqual(CONTROL);
        expect(las.intensity[gap]).toBe(0);
        expect(las.fields.get('intensity_valid')).toEqual(vals.map((v) => (v === 'nan' ? 0 : 1)));
        const measured = las.fields.get('source_intensity')!;
        expect(measured.filter((_, i) => i !== gap)).toEqual([0.25, 0.75, 1]);
        expect(Number.isNaN(measured[gap])).toBe(true);
        expect(text(las.bytes)).toContain('1 point has no intensity measurement');
      });

      it(`${encoding}, missing sample at ${gap}: LAS 1.2 is refused, or with the reduced copy allowed keeps the valid samples`, async () => {
        const pc = await loadPcd(pcdBytes(fields, rows(vals), encoding));
        const refused = convertCloud(pc, { format: 'las' });
        expect(refused.file).toBeNull();
        expect(JSON.stringify(refused.report.log)).toContain('LAS 1.4 and ASC can');

        const { file } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
        const written = legacyIntensity(file!.bytes);
        expect(written.filter((_, i) => i !== gap)).toEqual(CONTROL);
        expect(written[gap]).toBe(0);
        expect(text(file!.bytes)).toContain('1 point with no intensity measurement is written with intensity 0');
      });
    }
  }

  it('a missing sample beside values the store changes: both fields are written', async () => {
    const pc = await loadPcd(pcdBytes(fields, rows([70000, 'nan', 10.5]), 'binary'));
    const las = las14(pc);
    expect(las.intensity).toEqual([65535, 0, 11]);
    const measured = las.fields.get('source_intensity')!;
    expect(measured[0]).toBe(70000);
    expect(Number.isNaN(measured[1])).toBe(true);
    expect(measured[2]).toBe(10.5);
    expect(las.fields.get('intensity_valid')).toEqual([1, 0, 1]);
    expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['70000', 'nan', '10.5']);
  });

  it('labels and intensity fields share the Extra Bytes record', async () => {
    const f = [...fields, U8('label')];
    const pc = await loadPcd(pcdBytes(f, [[0, 0, 0, 70000, 4294967296n], [1, 0, 0, 'nan', 7n]], 'binary_compressed'));
    const las = las14(pc);
    expect(las.fields.get('label')).toEqual([4294967296n, 7n]);
    expect(las.fields.get('source_intensity')![0]).toBe(70000);
    expect(las.fields.get('intensity_valid')).toEqual([1, 0]);
  });
});

describe('a 0 to 1 PCD intensity keeps its measured values', () => {
  const fields = [F4('x'), F4('y'), F4('z'), F4('intensity')];
  const rows = (vals: PcdValue[]): PcdValue[][] => vals.map((v, i) => [i, 0, 0, v]);
  // 0.5 plus one float32 step at 2^-18: both display as 32768.
  const NEAR = 0.500003814697265625;
  const arrayBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

  for (const encoding of PCD_ENCODINGS) {
    it(`${encoding}: 0.5 and the next float32 stay apart in ASC and LAS 1.4, with the display unchanged`, async () => {
      const pc = await loadPcd(pcdBytes(fields, rows([0.5, NEAR]), encoding));
      expect(Array.from(pc.intensity!)).toEqual([32768, 32768]);
      const written = asc(pc).map((r) => Number(r.split(' ')[3]));
      expect(written[0]).toBe(0.5);
      expect(Math.fround(written[1])).toBe(NEAR);
      const las = las14(pc);
      expect(las.intensity).toEqual([32768, 32768]);
      const measured = las.fields.get('source_intensity') as number[];
      expect(measured[0]).toBe(0.5);
      expect(Math.fround(measured[1])).toBe(NEAR);
    });

    it(`${encoding}: the four-point control writes its own units to ASC`, async () => {
      const pc = await loadPcd(pcdBytes(fields, rows([0.25, 0.5, 1, 0.75]), encoding));
      expect(Array.from(pc.intensity!)).toEqual([16384, 32768, 65535, 49151]);
      expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['0.25', '0.5', '1', '0.75']);
      expect(pc.metadata?.spectral?.intensity).toEqual({ rounded: 3, clamped: 0, scale: 65535 });
    });

    for (const order of ['forward', 'reversed'] as const) {
      it(`${encoding}, ${order}: a measured 0 and a missing sample keep apart on every route`, async () => {
        const base: PcdValue[] = [0, 'nan', 0.5, NEAR, 1];
        const vals = order === 'forward' ? base : [...base].reverse();
        const pc = await loadPcd(pcdBytes(fields, rows(vals), encoding));
        const expected = vals.map((v) => (v === 'nan' ? 'nan' : v));
        const ascVals = asc(pc).map((r) => r.split(' ')[3]);
        ascVals.forEach((t, i) => {
          if (expected[i] === 'nan') expect(t).toBe('nan');
          else expect(Math.fround(Number(t))).toBe(Math.fround(expected[i] as number));
        });

        const las = las14(pc);
        const valid = vals.map((v) => (v === 'nan' ? 0 : 1));
        expect(las.fields.get('intensity_valid')).toEqual(valid);
        const measured = las.fields.get('source_intensity') as number[];
        measured.forEach((m, i) => {
          if (vals[i] === 'nan') expect(Number.isNaN(m)).toBe(true);
          else expect(Math.fround(m)).toBe(Math.fround(vals[i] as number));
        });
        // A measured 0 is 0 in the field and valid; the missing one is 0 and not valid.
        expect(las.intensity[vals.indexOf(0)]).toBe(0);
        expect(las.intensity[vals.indexOf('nan')]).toBe(0);

        // Reopened and saved again as LAS 1.4, both fields keep their values.
        const reopened = await loadLas(arrayBuffer(las.bytes), 'las', 'resaved.las', 1, undefined, true);
        const again = las14(reopened);
        expect(again.fields.get('intensity_valid')).toEqual(valid);
        const measuredAgain = again.fields.get('source_intensity') as number[];
        measuredAgain.forEach((m, i) => {
          if (Number.isNaN(measured[i])) expect(Number.isNaN(m)).toBe(true);
          else expect(m).toBe(measured[i]);
        });
        expect(again.intensity).toEqual(las.intensity);
      });
    }

    it(`${encoding}: LAS 1.2 needs a reduced copy and names the ×65535 scale`, async () => {
      const pc = await loadPcd(pcdBytes(fields, rows([0.5, NEAR, 1]), encoding));
      const refused = convertCloud(pc, { format: 'las' });
      expect(refused.file).toBeNull();
      const why = JSON.stringify(refused.report.log);
      expect(why).toContain('easured intensity is written as 16-bit integers (scaled \u00d765535; 2 points rounded to whole numbers)');
      expect(why).toContain(SPECTRAL_LOSS_OPT_IN);
      const { file, report } = convertCloud(pc, { format: 'las', allowSpectralLoss: true });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(legacyIntensity(file!.bytes)).toEqual([32768, 32768, 65535]);
      // The file's record is plain ASCII, where the multiplication sign may not survive.
      expect(text(file!.bytes)).toMatch(/scaled \S*65535; 2 points rounded to whole numbers/);
    });
  }

  it('values of exactly 0 and 1 still keep their own units, and LAS 1.2 names the scale alone', async () => {
    const pc = await loadPcd(pcdBytes(fields, rows([0, 1]), 'binary'));
    expect(asc(pc).map((r) => r.split(' ')[3])).toEqual(['0', '1']);
    const refused = convertCloud(pc, { format: 'las' });
    expect(JSON.stringify(refused.report.log)).toContain('easured intensity is written as 16-bit integers (scaled \u00d765535)');
  });
});
