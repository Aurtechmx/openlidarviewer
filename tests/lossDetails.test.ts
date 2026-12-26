/**
 * What a conversion changes, as data: one detail per field, its count, whether
 * the count is known and whether the change can be undone; and the checks that
 * withhold a file on the final list.
 */
import { describe, expect, it } from 'vitest';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, PointCloud, type PointCloudOptions } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import type { ConversionEvent } from '../src/convert/conversionEvents';
import {
  classTranslationReversible, countRoundedCoordinates, detailOfEvent, isMaterial, lossDetail, spectralDetails, type LossDetail,
} from '../src/convert/lossDetails';
import {
  changedLosses, detailKey, lossBlockMessage, lossBlocks, mergeDetails, strictBlocks, STRICT_LOSS_OPT_IN, type LossBaseline,
} from '../src/convert/lossPolicy';
import { countText, hasLossLabel, lossLabel, remedyText } from '../src/convert/lossText';
import type { ConvertOptions } from '../src/convert/types';

function cloud(extra: Partial<PointCloudOptions> = {}, xyz = [0, 0, 0, 1, 1, 1, 2, 2, 2]): PointCloud {
  return new PointCloud({ positions: Float32Array.from(xyz), origin: [0, 0, 0], sourceFormat: 'ply', name: 's.ply', ...extra });
}
const LIST = { lossPolicy: {} } as const;
const ALL: Partial<ConvertOptions> = {
  allowLegacyClassWrap: true, allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
  allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true, allowSpectralLoss: true,
};
const lossesOf = (c: PointCloud, opts: ConvertOptions): readonly LossDetail[] => {
  const { report } = convertCloud(c, { ...opts, ...LIST });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return report.losses!;
};
const find = (list: readonly LossDetail[], code: string): LossDetail | undefined => list.find((d) => d.fieldCode === code);
const event = (id: string, extra: Partial<ConversionEvent> = {}): ConversionEvent => ({ id, kind: 'dropped', level: 'warn', points: 3, message: 'm', acknowledged: false, ...extra });
const D = (fieldCode: string, extra: Partial<LossDetail> = {}): LossDetail => lossDetail(null, { fieldCode, kind: 'dropped', count: 3, ...extra });

describe('the detail of one event', () => {
  it('names the field, the count and the approval of a legacy loss', () => {
    expect(detailOfEvent(event('return-clamp', { kind: 'clipped', points: 7 }), 'las')).toEqual({
      eventId: 'return-clamp', fieldCode: 'returns.number.clamped', kind: 'clipped', level: 'warn', count: 7,
      countBasis: 'points', certainty: 'known', requiresApproval: true, remedy: 'use-las14', reversible: false,
    });
  });

  it('counts records for a class description and the file for a declaration', () => {
    expect(detailOfEvent(event('class-lookup-66-dropped', { points: 40 }), 'las')).toMatchObject({ fieldCode: 'classification.description.class-66', count: 1, countBasis: 'records' });
    expect(detailOfEvent(event('synthetic-returns-dropped', { points: 40 }), 'las')).toMatchObject({ count: 1, countBasis: 'file' });
  });

  it('needs approval for a changed class meaning only where the converter refuses it', () => {
    expect(detailOfEvent(event('class-meaning-10'), 'las').requiresApproval).toBe(true);
    expect(detailOfEvent(event('class-meaning-10'), 'las14').requiresApproval).toBe(false);
  });

  it('lists an event it has no entry for as irreversible, under its own id', () => {
    const d = detailOfEvent(event('some-new-event', { points: 9 }), 'las14');
    expect(d).toMatchObject({ eventId: 'some-new-event', fieldCode: 'event.some-new-event', count: 9, reversible: false });
    expect(isMaterial(d)).toBe(true);
  });
});

describe('the details of a conversion', () => {
  it('reports nothing when no list was asked for', () => {
    const { report } = convertCloud(cloud(), { format: 'xyz' });
    expect(report).not.toHaveProperty('losses');
    expect(report).not.toHaveProperty('withheld');
  });

  it('names every column an ASCII export leaves out, with its points', () => {
    const c = cloud({
      classification: Uint8Array.from([2, 2, 6]), returnNumber: Uint8Array.from([1, 1, 1]), returnCount: Uint8Array.from([1, 1, 1]),
      intensity: Uint16Array.from([1, 2, 3]), colors: new Uint8Array(9), pointSourceId: Uint16Array.from([1, 1, 1]),
    });
    const xyz = lossesOf(c, { format: 'xyz' });
    expect(xyz.filter((d) => d.eventId === 'ascii-fields-dropped').map((d) => [d.fieldCode, d.count])).toEqual([
      ['classification.codes.omitted', 3], ['returns.omitted', 3], ['acquisition.point-source-id.omitted', 3], ['intensity.omitted', 3],
    ]);
    const asc = lossesOf(c, { format: 'asc' }).filter((d) => d.eventId === 'ascii-fields-dropped').map((d) => d.fieldCode);
    expect(asc).toEqual(['classification.codes.omitted', 'returns.omitted', 'acquisition.point-source-id.omitted', 'spectral.rgb.omitted']);
  });

  it('counts the points whose coordinates the output step rounds', () => {
    // 1.5 and 2.25 are on the 1 mm step; 0.0004 is not.
    const c = cloud({}, [1.5, 2.25, 3, 0, 0, 0.0004, 7, 8, 9]);
    expect(find(lossesOf(c, { format: 'xyz' }), 'coordinates.rounded')).toMatchObject({ count: 1, kind: 'quantised' });
    expect(find(lossesOf(c, { format: 'las' }), 'coordinates.rounded')).toMatchObject({ count: 1 });
    expect(find(lossesOf(c, { format: 'xyz', asciiPrecision: 6 }), 'coordinates.rounded')).toBeUndefined();
  });

  it('does not count the 32-bit step the position was held in as rounding', () => {
    // 1234.567 is stored as 1234.5670166015625, which 1 mm steps bring back.
    const g = { count: 1, x: Float64Array.of(Math.fround(1234.567)), y: Float64Array.of(0), z: Float64Array.of(0) };
    const mm = { scale: [0.001, 0.001, 0.001], offset: [0, 0, 0] } as const;
    expect(countRoundedCoordinates(g, mm, [0, 0, 0])).toBe(0);
    expect(countRoundedCoordinates(g, mm, null)).toBe(1);
  });

  it('counts normals and points outside a display sample, and says when the total is not known', () => {
    const c = cloud({ normals: new Float32Array(9) });
    expect(find(lossesOf(c, { format: 'las' }), 'normals.omitted')!.count).toBe(3);
    expect(find(lossesOf(c, { format: 'las', displaySample: { held: 3, source: 10 } }), 'points.not-included')).toMatchObject({ count: 7, certainty: 'known', remedy: 'use-full-resolution' });
    expect(find(lossesOf(c, { format: 'las', displaySample: { held: 3, source: null } }), 'points.not-included')).toMatchObject({ count: null, certainty: 'known' });
  });

  it('counts classes left out at the request', () => {
    const c = cloud({ classification: Uint8Array.from([2, 2, 6]) });
    expect(find(lossesOf(c, { format: 'las', omitClassification: true }), 'classification.codes.omitted')).toMatchObject({ eventId: null, count: 3, remedy: 'include-classification' });
  });

  it('treats an assigned code as reversible unless it replaces another CRS', () => {
    const crs = { source: 'wkt', name: 'UTM 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as never;
    const none = find(lossesOf(cloud(), { format: 'las', crsMode: 'assign', targetEpsg: 32613 }), 'crs.assigned')!;
    expect(none).toMatchObject({ eventId: 'crs-assigned', reversible: true, countBasis: 'file' });
    const over = lossesOf(cloud({ metadata: { crs } }), { format: 'las', crsMode: 'assign', targetEpsg: 32613 });
    expect(find(over, 'crs.replaced')).toMatchObject({ eventId: 'crs-assigned', reversible: false, remedy: 'keep-crs' });
    expect(find(lossesOf(cloud({ metadata: { crs } }), { format: 'las', crsMode: 'assign', targetEpsg: 32612 }), 'crs.assigned')!.reversible).toBe(true);
  });

  it('counts stored values a missing mark replaces, and only those that are not 0', () => {
    const c = cloud({
      intensity: Uint16Array.from([5, 0, 9]), colors: Uint8Array.from([1, 2, 3, 0, 0, 0, 4, 5, 6]),
      attributeInvalid: Uint8Array.of(ATTR_INTENSITY_INVALID | ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID | ATTR_COLOUR_INVALID, 0),
    });
    const list = lossesOf(c, { format: 'las14' });
    expect(find(list, 'intensity.missing.overwritten')!.count).toBe(1);
    expect(find(list, 'spectral.rgb.missing-overwritten')!.count).toBe(1);
    expect(find(list, 'missing-samples.marked')).toMatchObject({ eventId: 'attribute-invalid', reversible: true });
  });

  it('counts one point in every field it loses, not once for the file', () => {
    const c = cloud({
      classification: Uint8Array.from([40, 2, 2]), returnNumber: Uint8Array.from([6, 1, 1]), returnCount: Uint8Array.from([7, 1, 1]),
      scanAngle: Float32Array.from([120, 0, 0]), scannerChannel: Uint8Array.from([1, 0, 0]),
    });
    const list = lossesOf(c, { format: 'las', ...ALL });
    const one = ['classification.codes.wrapped', 'returns.number.clamped', 'acquisition.scan-angle.clipped', 'acquisition.scanner-channel.omitted'];
    expect(one.map((code) => find(list, code)?.count)).toEqual([1, 1, 1, 1]);
  });

  it('gives every retained event at least one detail and words for its field', () => {
    const c = cloud({
      classification: Uint8Array.from([40, 10, 2]), classificationFlags: Uint8Array.from([8, 0, 0]),
      returnNumber: Uint8Array.from([6, 0, 1]), returnCount: Uint8Array.from([7, 1, 1]),
      scanAngle: Float32Array.from([120, 0.5, 0]), scannerChannel: Uint8Array.from([1, 0, 0]),
      metadata: { syntheticReturnNumbers: true, spectral: { nir: true, waveform: true, extraBytes: 2 } },
    });
    const { report } = convertCloud(c, { format: 'las', ...ALL, ...LIST });
    expect(report.events!.length).toBeGreaterThanOrEqual(8);
    for (const e of report.events!) expect(report.losses!.some((d) => d.eventId === e.id), e.id).toBe(true);
    for (const d of report.losses!) {
      expect(d.eventId === null || report.events!.some((e) => e.id === d.eventId), d.fieldCode).toBe(true);
      expect(hasLossLabel(d.fieldCode), d.fieldCode).toBe(true);
      expect(remedyText(d.remedy)).toMatch(/\.$/);
    }
  });
});

describe('RGB of an unknown depth', () => {
  const fact = [{ code: 'spectral.rgb.depth-reduced', count: null, text: 't' }] as const;

  it('is pending until the stored values are read, then counted', () => {
    expect(spectralDetails(fact, { count: 2 }, 'xyz')[0]).toMatchObject({ certainty: 'pending', count: null, reversible: false });
    // 0x1234 loses its low byte; 257 times a byte does not.
    expect(spectralDetails(fact, { count: 2, rgb16: Uint16Array.of(0x1234, 0, 0, 257, 514, 65535) }, 'xyz')[0]).toMatchObject({ certainty: 'known', count: 1, reversible: false });
    expect(spectralDetails(fact, { count: 1, rgb16: Uint16Array.of(257, 514, 65535) }, 'xyz')[0]).toMatchObject({ certainty: 'known', count: 0, reversible: true });
  });
});

describe('a legacy class written as a flag', () => {
  const after = (cls: number[], flags: number[]) => ({ classification: Uint8Array.from(cls), classificationFlags: Uint8Array.from(flags) });

  it('can be undone when nothing else has that flag', () => {
    expect(classTranslationReversible(12, { count: 2, classification: Uint8Array.of(12, 1) }, after([1, 1], [8, 0]))).toBe(true);
  });

  it('cannot when another class 1 point has it, or the point had it already', () => {
    expect(classTranslationReversible(12, { count: 2, classification: Uint8Array.of(12, 1), classificationFlags: Uint8Array.of(0, 8) }, after([1, 1], [8, 8]))).toBe(false);
    expect(classTranslationReversible(8, { count: 1, classification: Uint8Array.of(8), classificationFlags: Uint8Array.of(2) }, after([1], [2]))).toBe(false);
  });
});

describe('merging details of one field', () => {
  it('keeps the larger count, an unknown count over any, and the stricter facts', () => {
    const a = D('x', { count: 3, reversible: true, level: 'info' });
    const b = D('x', { count: 5, requiresApproval: true });
    expect(mergeDetails([a, b])).toEqual([{ ...b, level: 'warn', requiresApproval: true, reversible: false }]);
    expect(mergeDetails([b, D('x', { count: null })])[0].count).toBeNull();
    expect(mergeDetails([D('x', { count: null }), b])[0].count).toBeNull();
  });

  it('keeps fields with other names or another change apart', () => {
    expect(new Set([D('x'), D('x', { kind: 'clipped' }), D('x', { fieldNames: ['a'] })].map(detailKey)).size).toBe(3);
  });
});

describe('the strict check', () => {
  it('blocks what cannot be undone and what is not settled, and passes a reversible change', () => {
    const list = [D('a'), D('b', { reversible: true }), D('c', { certainty: 'pending', count: null })];
    expect(strictBlocks(list).map((b) => [b.code, b.fieldCode])).toEqual([['loss.strict', 'a'], ['loss.unresolved', 'c']]);
  });
});

describe('comparing with the list shown before', () => {
  const base = (details: LossDetail[], basis: LossBaseline['basis'] = 'full', sha256?: string): LossBaseline => ({ details, basis, sha256 });

  it('passes the same losses, fewer points and a field that is not lost after all', () => {
    expect(changedLosses(base([D('a'), D('b')]), [D('a', { count: 2 })])).toEqual([]);
  });

  it('reports a larger count, an unknown count and a field that was not listed', () => {
    expect(changedLosses(base([D('a')]), [D('a', { count: 4 })])).toEqual([{ code: 'loss.changed', fieldCode: 'a', before: 3, after: 4 }]);
    expect(changedLosses(base([D('a')]), [D('a', { count: null })])[0]).toMatchObject({ before: 3, after: null });
    expect(changedLosses(base([]), [D('a')])).toEqual([{ code: 'loss.changed', fieldCode: 'a', after: 3 }]);
  });

  it('reports a change that was listed as reversible and is not', () => {
    expect(changedLosses(base([D('a', { reversible: true })]), [D('a')])).toHaveLength(1);
  });

  it('settles a pending field and compares a count the header gave', () => {
    expect(changedLosses(base([D('a', { certainty: 'pending', count: null })]), [D('a', { count: 900 })])).toEqual([]);
    expect(changedLosses(base([D('a')], 'header'), [D('a', { count: 4 })])).toHaveLength(1);
  });

  it('reports a loss no list named, whatever the list was read from', () => {
    for (const basis of ['header', 'loaded', 'full'] as const) {
      expect(changedLosses(base([D('b', { certainty: 'pending', count: null })], basis), [D('a')]), basis).toEqual([{ code: 'loss.changed', fieldCode: 'a', after: 3 }]);
      expect(changedLosses(base([], basis), [D('a', { reversible: true })]), basis).toEqual([]);
    }
  });

  it('takes an open entry for a group as naming its members, and no other field', () => {
    const open = base([D('classification.meaning', { certainty: 'pending', count: null })], 'header');
    expect(changedLosses(open, [D('classification.meaning.class-19')])).toEqual([]);
    expect(changedLosses(open, [D('classification.meanings')])).toHaveLength(1);
    expect(changedLosses(open, [D('classification.description.class-66')])).toHaveLength(1);
    // A group with a count of its own names no member.
    expect(changedLosses(base([D('classification.meaning')]), [D('classification.meaning.class-19')])).toHaveLength(1);
  });

  it('compares the field names of a loss that has some', () => {
    const named = (...fieldNames: string[]): LossDetail => D('extra-bytes.omitted', { fieldNames });
    expect(changedLosses(base([named('height', 'echo')]), [named('height')])).toEqual([]);
    expect(changedLosses(base([D('extra-bytes.omitted')]), [named('height')])).toEqual([]);
    expect(changedLosses(base([named('height')]), [named('height', 'echo')])).toHaveLength(1);
  });

  it('holds a file that was not read to nothing before it is read', () => {
    expect(changedLosses(base([D('source.not-read', { certainty: 'pending', count: null })], 'header'), [D('a')])).toEqual([]);
  });

  it('reports other source bytes before anything else', () => {
    expect(changedLosses(base([], 'full', 'aa'), [D('a')], 'bb')).toEqual([{ code: 'source.changed', fieldCode: null }]);
    expect(changedLosses(base([D('a')], 'full', 'aa'), [D('a')], 'aa')).toEqual([]);
  });
});

describe('the words of a withheld file', () => {
  it('names the field, both counts and the control', () => {
    const msg = lossBlockMessage(lossBlocks({ strict: true, baseline: { details: [D('normals.omitted')], basis: 'full' } }, [D('normals.omitted', { count: 1204 })]));
    expect(msg).toContain('More is lost than the list showed: Surface normals not written (3 before, 1,204 in the file)');
    expect(msg).toContain(`"${STRICT_LOSS_OPT_IN}" is on, and this conversion changes: Surface normals not written.`);
  });

  it('says a count that is not known apart from a count of one, a record and a whole file', () => {
    expect(countText(D('a', { count: null }))).toBe('count not known');
    expect(countText(D('a', { count: null, certainty: 'pending' }))).toBe('not settled');
    expect(countText(D('a', { count: 1 }))).toBe('1 point');
    expect(countText(D('a', { count: 2, countBasis: 'records' }))).toBe('2 records');
    expect(countText(D('a', { count: 1, countBasis: 'file' }))).toBe('whole file');
    expect(countText(D('a', { count: 0 }))).toBe('0 points');
  });

  it('names class codes by number', () => {
    expect(lossLabel('classification.meaning.class-19')).toBe('Class 19 read with another meaning');
  });
});

describe('how to keep a height unit the output reads otherwise', () => {
  const WKT = 'PROJCS["Site grid",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]';
  const UTM = { source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };
  const remedy = (crs: object, options: Pick<ConvertOptions, 'format' | 'crsMode'> & Partial<ConvertOptions>): string | null => {
    const cloud = new PointCloud({ positions: Float32Array.of(0, 0, 0, 1, 1, 1), origin: [500000, 4400000, 0], sourceFormat: 'las', name: 's.las', metadata: { crs } as never });
    const { report } = convertCloud(cloud, { lossPolicy: {}, ...options });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    return report.losses!.find((d) => d.fieldCode === 'crs.vertical.assumed')?.remedy ?? null;
  };

  it('never advises keeping the coordinate system when it is kept', () => {
    for (const format of ['xyz', 'asc'] as const) expect(remedy({ ...UTM, verticalEpsg: 9999 }, { format, crsMode: 'keep' }), format).toBe('keep-source');
  });

  it('advises LAS 1.4 only when it writes the source WKT with its vertical part, and that write has no such loss', () => {
    const crs = { ...UTM, verticalEpsg: 9999, wkt: `COMPD_CS["Site grid + heights",${WKT},VERT_CS["Site heights",VERT_DATUM["Site datum",2005],UNIT["metre",1]]]` };
    const model = { ...crs, verticalEpsg: 5703, verticalLinearUnit: 'metre', verticalUnitToMetres: 1, wkt: `COMPD_CS["Site grid + heights",${WKT},VERT_CS["NAVD88 height - Geoid09",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AUTHORITY["EPSG","5703"]]]` };
    expect(remedy({ ...model, verticalGeoid: 'Geoid09' }, { format: 'las', crsMode: 'keep' })).toBe('use-las14');
    expect(remedy({ ...model, verticalGeoid: 'Geoid09' }, { format: 'las14', crsMode: 'keep' })).toBeNull();
    // A geoid model that the WKT does not name is in no output.
    for (const format of ['las', 'las14'] as const) expect(remedy({ ...model, verticalGeoid: 'Geoid12B' }, { format, crsMode: 'keep' }), format).toBe('keep-source');
    expect(remedy(crs, { format: 'las14', crsMode: 'keep' })).toBeNull();
    // The .prj beside a text file is the same WKT, its vertical part included. A code the GeoKeys add to it is in LAS 1.4 only.
    expect(remedy({ ...crs, verticalEpsg: undefined }, { format: 'xyz', crsMode: 'keep' })).toBeNull();
    expect(remedy(crs, { format: 'xyz', crsMode: 'keep' })).toBe('use-las14');
    // LAS 1.4 refuses a code it has no definition for when the WKT has no vertical part.
    for (const wkt of [WKT, 'COMPD_CS["cut']) expect(remedy({ ...crs, wkt }, { format: 'xyz', crsMode: 'keep' })).toBe('keep-source');
  });

  it('advises keeping it when Assign is what states a unit, and that write has no such loss', () => {
    const assign = { crsMode: 'assign', targetEpsg: 2277 } as const;
    for (const format of ['las', 'xyz'] as const) {
      expect(remedy(UTM, { format, ...assign }), format).toBe('keep-crs');
      expect(remedy(UTM, { format, crsMode: 'keep' }), format).toBeNull();
    }
    expect(remedy({ ...UTM, verticalEpsg: 9999, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 }, { format: 'xyz', ...assign })).toBe('keep-source');
  });
});
