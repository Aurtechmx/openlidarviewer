/**
 * The losses named before a conversion, from a file header or the loaded
 * scan's facts, held against the list the conversion itself gives.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { HEADER_CHECK_BYTES, headerLosses, loadedLosses, unreadLosses, type LoadedFacts, type LoadedRequest } from '../src/convert/lossPreflight';
import { changedLosses } from '../src/convert/lossPolicy';
import type { LossDetail } from '../src/convert/lossDetails';
import type { ConvertFormat } from '../src/convert/types';
import { buildLas } from './helpers/rawLas';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';

const ALL = {
  allowLegacyClassWrap: true, allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
  allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true, allowSpectralLoss: true,
} as const;
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const head = (b: Uint8Array): ArrayBuffer => buf(b.subarray(0, HEADER_CHECK_BYTES));
const codes = (list: readonly LossDetail[]): string[] => list.map((d) => d.fieldCode);

const SOURCES: Record<string, Uint8Array> = {
  'format 0': buildLas({ version: '1.2', pdrf: 0, points: [{ cls: 2 }, { cls: 5 }] }),
  'format 3': buildLas({ version: '1.2', pdrf: 3, points: [{ cls: 2 }, { cls: 12 }] }),
  'format 6': buildLas({ version: '1.4', pdrf: 6, points: [{ cls: 66, flags: 8, angle: 120, channel: 3 }, { cls: 10, angle: 10.4 }, { cls: 2 }] }),
  'format 7 with extra bytes': buildSpectralLas(7, spectralGrid(), '', 3),
  'format 8': buildSpectralLas(8, spectralGrid()),
  'format 10': buildSpectralLas(10, spectralGrid()),
  'format 8 LAZ': new Uint8Array(readFileSync('tests/fixtures/spectral-pdrf8.laz')),
};

describe('a LAS header against the conversion of the same file', () => {
  for (const [name, bytes] of Object.entries(SOURCES)) {
    for (const format of ['las14', 'las', 'xyz', 'asc'] as ConvertFormat[]) {
      it(`${name} to ${format}: every known entry is confirmed and every loss was listed`, async () => {
        const before = headerLosses(head(bytes), { format, crsMode: 'keep' }, bytes.length);
        const cloud = await decodeFull(buf(bytes), name.endsWith('LAZ') ? 's.laz' : 's.las');
        const { report } = convertCloud(cloud, { format, ...ALL, lossPolicy: { baseline: before } });
        expect(report.ok, JSON.stringify(report.log)).toBe(true);
        const after = report.losses!;
        expect(before.points).toBe(cloud.pointCount);
        for (const d of before.details.filter((x) => x.certainty === 'known')) {
          expect(after.find((x) => x.fieldCode === d.fieldCode && x.count === d.count), d.fieldCode).toBeDefined();
        }
        const listed = new Set(codes(before.details));
        for (const d of after.filter((x) => !x.reversible)) {
          expect(listed.has(d.fieldCode) || listed.has(d.fieldCode.replace(/\.class-\d+$/, '')), d.fieldCode).toBe(true);
        }
        expect(changedLosses(before, after)).toEqual([]);
      });
    }
  }
});

describe('what a header says', () => {
  it('knows the points that lose NIR in LAS 1.2 and leaves class values pending', () => {
    const list = headerLosses(head(SOURCES['format 8']), { format: 'las', crsMode: 'keep' }).details;
    expect(list.find((d) => d.fieldCode === 'spectral.nir.dropped')).toMatchObject({ count: spectralGrid().length, certainty: 'known', requiresApproval: true });
    expect(list.find((d) => d.fieldCode === 'classification.codes.wrapped')).toMatchObject({ count: null, certainty: 'pending' });
  });

  it('names no dropped field for a format 8 file written as LAS 1.4', () => {
    const list = headerLosses(head(SOURCES['format 8']), { format: 'las14', crsMode: 'keep' }).details;
    expect(list.filter((d) => d.certainty === 'known')).toEqual([]);
  });

  it('says a file with no LAS header has not been read, and never that nothing is lost', () => {
    const target = { format: 'las14', crsMode: 'keep' } as const;
    for (const bytes of [null, new ArrayBuffer(0), new TextEncoder().encode('ply\nformat ascii 1.0\n').buffer as ArrayBuffer]) {
      const list = headerLosses(bytes, target);
      expect(list).toEqual(unreadLosses(target));
      expect(list.points).toBeNull();
      expect(list.details[0]).toMatchObject({ fieldCode: 'source.not-read', certainty: 'pending', count: null });
    }
  });

  it('adds the coordinate system choice', () => {
    expect(codes(headerLosses(head(SOURCES['format 6']), { format: 'las14', crsMode: 'assign' }).details)).toContain('crs.replaced');
    const moved = (movesPoints?: boolean) =>
      headerLosses(head(SOURCES['format 6']), { format: 'las14', crsMode: 'reproject', movesPoints }).details.find((d) => d.fieldCode === 'coordinates.reprojected');
    expect(moved(true)).toMatchObject({ count: 3, certainty: 'known' });
    // The code of the file is not read from the header, and it can be the target code.
    expect(moved()).toMatchObject({ count: null, certainty: 'pending' });
    expect(moved(false)).toBeUndefined();
  });
});

describe('the facts of a loaded scan', () => {
  const facts: LoadedFacts = { pointCount: 100, hasRgb: true, hasIntensity: true, hasClassification: true, spectral: { nir: true, rgb: 'full' }, acquisitionNotHeld: ['scanAngle'] };
  const req: LoadedRequest = { format: 'xyz', crsMode: 'keep', includeClassification: true, rereads: false, sample: null };

  const known = (list: { details: readonly LossDetail[] }): unknown[] => list.details.filter((d) => d.certainty === 'known').map((d) => [d.fieldCode, d.count]);
  const open = (list: { details: readonly LossDetail[] }): string[] => codes(list.details.filter((d) => d.certainty === 'pending'));
  /** What a loaded cloud holds; `facts` without it describe a stream. */
  const columns = { classification: 1, intensity: 1, metadata: { pointFormat: 7, gpsTimeType: 'week' as const } };

  it('counts the loaded points when they are what is written', () => {
    const list = loadedLosses({ ...facts, columns }, req);
    expect(list).toMatchObject({ basis: 'loaded', points: 100 });
    expect(known(list)).toEqual([
      ['spectral.nir.dropped', 100], ['spectral.rgb.depth-reduced', 100], ['classification.codes.omitted', 100], ['intensity.omitted', 100],
      ['acquisition.scan-angle.omitted', 100],
    ]);
    expect(open(list)).toEqual(['coordinates.rounded']);
  });

  it('names as open the columns a stream may hold', () => {
    expect(open(loadedLosses(facts, req))).toEqual(expect.arrayContaining(['returns.omitted', 'acquisition.user-data.omitted', 'normals.omitted', 'streamed-channel.omitted', 'coordinates.rounded']));
    // Read from the file, no loaded chunk decides what is left out.
    expect(open(loadedLosses(facts, { ...req, rereads: true, otherPoints: true }))).not.toContain('streamed-channel.omitted');
  });

  it('names as open what a second read can find: missing marks, unconfirmed marks and measured intensity', () => {
    const bytes = head(SOURCES['format 7 with extra bytes']);
    for (const read of [
      (format: ConvertFormat) => headerLosses(bytes, { format, crsMode: 'keep' }),
      (format: ConvertFormat) => loadedLosses({ ...facts, columns }, { ...req, format, rereads: true, otherPoints: true, countsOpen: true }),
    ]) {
      const legacy = open(read('las'));
      expect(legacy).toEqual(expect.arrayContaining([
        'intensity.measured.reduced', 'intensity.missing-marker', 'acquisition.gps-time.missing-marker', 'acquisition.gps-time.unknown-marker', 'extra-bytes.validity-unconfirmed',
      ]));
      const extended = open(read('las14'));
      expect(extended).toEqual(expect.arrayContaining(['spectral.rgb.missing-overwritten', 'intensity.missing.overwritten', 'extra-bytes.validity-unconfirmed']));
      expect(extended).not.toContain('intensity.missing-marker');
    }
    // Every loaded value is held and none is marked: nothing of the kind is open.
    expect(open(loadedLosses({ ...facts, columns }, { ...req, format: 'las' }))).not.toContain('intensity.missing-marker');
  });

  it('names as open every LAS 1.2 loss the values of a loaded scan decide', () => {
    const held = {
      ...columns, returnNumber: 1, returnCount: 1, scanAngle: 1, scannerChannel: 1, classificationFlags: 1, gpsTime: 1,
      metadata: { pointFormat: 7, classLookup: [{ code: 40, description: 'Kerb' }] },
    };
    const list = loadedLosses({ ...facts, hasCrs: true, columns: held, spectral: undefined, acquisitionNotHeld: [] }, { ...req, format: 'las' });
    expect(open(list).sort()).toEqual([
      'acquisition.gps-time.type-assumed', 'acquisition.scan-angle.clipped', 'acquisition.scan-angle.rounded', 'acquisition.scanner-channel.omitted',
      'classification.codes.wrapped', 'classification.description', 'classification.meaning', 'classification.overlap-flag.omitted',
      'coordinates.rounded', 'crs', 'returns.number.clamped', 'returns.zero.raised',
    ]);
    const approval = list.details.filter((d) => d.requiresApproval).map((d) => d.fieldCode).sort();
    expect(approval).toEqual([
      'acquisition.scan-angle.clipped', 'acquisition.scanner-channel.omitted', 'classification.codes.wrapped', 'classification.meaning',
      'classification.overlap-flag.omitted', 'returns.number.clamped',
    ]);
  });

  it('settles the wrapped classes when the loaded codes were counted, unless other points are written', () => {
    const wrap = (wrappedClasses: number | null, more: Partial<LoadedRequest> = {}) =>
      loadedLosses({ ...facts, columns, wrappedClasses }, { ...req, format: 'las', ...more }).details.find((d) => d.fieldCode === 'classification.codes.wrapped');
    expect(wrap(7)).toMatchObject({ count: 7, certainty: 'known', requiresApproval: true });
    expect(wrap(0)).toBeUndefined();
    expect(wrap(null)).toMatchObject({ count: null, certainty: 'pending' });
    expect(wrap(0, { otherPoints: true, countsOpen: true })).toMatchObject({ count: null, certainty: 'pending' });
    expect(wrap(7, { includeClassification: false })).toBeUndefined();
  });

  it('counts the normals of a loaded cloud and the records its file does not hold', () => {
    const list = loadedLosses({ ...facts, columns: { ...columns, normals: 1 }, truncation: { read: 100, declared: 130 } }, { ...req, format: 'las14' });
    expect(known(list)).toEqual(expect.arrayContaining([['normals.omitted', 100], ['points.not-included', 30]]));
  });

  it('gives no loaded-sample count for an export that writes other points', () => {
    const list = loadedLosses(facts, { ...req, rereads: true, countsOpen: true });
    expect(list.points).toBeNull();
    expect(list.details.length).toBeGreaterThan(0);
    expect(list.details.every((d) => d.count === null)).toBe(true);
  });

  it('leaves out what a second read of the same points brings back', () => {
    expect(known(loadedLosses({ ...facts, columns }, { ...req, format: 'las14', rereads: true }))).toEqual([]);
    expect(known(loadedLosses({ ...facts, columns }, { ...req, format: 'las', rereads: true }))).toEqual([['spectral.nir.dropped', 100]]);
  });

  it('counts the columns the loaded points hold and an ASCII file leaves out', () => {
    const codes_ = codes(loadedLosses({ ...facts, columns: { classification: 1, returnNumber: 1, userData: 1 } }, { ...req, format: 'asc' }).details);
    expect(codes_).toEqual(expect.arrayContaining(['returns.omitted', 'acquisition.user-data.omitted', 'classification.codes.omitted', 'spectral.rgb.omitted']));
    expect(codes_).not.toContain('intensity.omitted');
  });

  it('counts the source points a sample leaves out, or says the total is not known', () => {
    const left = (source: number | null) => loadedLosses(facts, { ...req, format: 'las14', sample: { held: 100, source } }).details.find((d) => d.fieldCode === 'points.not-included');
    expect(left(400)!.count).toBe(300);
    expect(left(null)).toMatchObject({ count: null, certainty: 'known' });
    expect(left(100)).toBeUndefined();
  });

  it('names classes left out by the request, with the way to keep them', () => {
    const list = loadedLosses(facts, { ...req, format: 'las14', includeClassification: false }).details;
    expect(list.find((d) => d.fieldCode === 'classification.codes.omitted')).toMatchObject({ remedy: 'include-classification', count: 100 });
  });
});
