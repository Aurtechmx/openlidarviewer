/**
 * Every loss a conversion reports was on the list made before it, known or
 * open: from the facts of a loaded scan and from a LAS header. A list that
 * left one out would hold back the first write of an ordinary request.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { acquisitionNotHeld } from '../src/convert/acquisitionFields';
import { decodeFull } from '../src/convert/decodeFull';
import { changedLosses } from '../src/convert/lossPolicy';
import { statesCrs } from '../src/convert/crsStatement';
import { hasLossLabel } from '../src/convert/lossText';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { HEADER_CHECK_BYTES, headerLosses, loadedLosses, unreadLosses, type LoadedRequest } from '../src/convert/lossPreflight';
import type { ConvertFormat, ConvertOptions, CrsMode } from '../src/convert/types';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud, type CloudMetadata, type PointCloudOptions } from '../src/model/PointCloud';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { buildLas, type RawPoint, type RawRecord } from './helpers/rawLas';

const ALL = {
  allowLegacyClassWrap: true, allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
  allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true, allowSpectralLoss: true,
} as const;
const FORMATS: readonly ConvertFormat[] = ['las14', 'las', 'xyz', 'asc'];
const N = 6;

/** A repeatable sequence of numbers in [0, 1). */
function sequence(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Crs = NonNullable<CloudMetadata['crs']>;
const UTM = { source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as Crs;
const CRS: readonly (Crs | null)[] = [
  null, UTM, { ...UTM, verticalEpsg: 9999 } as Crs, { ...UTM, verticalEpsg: 5703 } as Crs,
  { source: 'wkt', name: 'Local grid', wkt: 'LOCAL_CS["Local grid"]', linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as Crs,
  // Systems with neither a code nor a WKT: a name, a unit, a vertical code, a placeholder and a unit that only the format gives.
  { source: 'geotiff', name: 'Site grid', linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalEpsg: 5703, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as unknown as Crs,
  { source: 'geotiff', name: 'Unknown CRS', linearUnit: 'us-survey-foot', linearUnitToMetres: 0.3048006096012192, isGeographic: false } as unknown as Crs,
  { source: 'geotiff', name: 'Unknown CRS', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: false } as unknown as Crs,
  { source: 'format-specification', name: 'Local coordinates in metres (no CRS)', linearUnit: 'metre', linearUnitToMetres: 1, verticalLinearUnit: 'metre', verticalUnitToMetres: 1, isGeographic: false, localFrame: true, formatSpecification: 'E57' } as unknown as Crs,
  // Heights given by name or with a geoid model, a WKT beside its code, and a unit the code does not have.
  { ...UTM, verticalDatum: 'Local mean sea level 1956', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as Crs,
  { ...UTM, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalGeoid: 'Geoid12B' } as Crs,
  { ...UTM, wkt: compoundWkt(wktForEpsg(32612)!.replace('WGS 84 / UTM', 'Site UTM'), 5703)!, verticalEpsg: 5703 } as Crs,
  { ...UTM, linearUnit: 'foot', linearUnitToMetres: 0.3048 } as Crs,
  // A name that says more than its code, heights in another unit than their code, and a geoid model beside a compound WKT without one.
  { ...UTM, name: 'Site calibrated UTM12 v7 (EPSG:32612)' } as Crs,
  { ...UTM, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (ftUS)', verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: 0.3048006096012192 } as Crs,
  { ...UTM, wkt: compoundWkt(wktForEpsg(32612)!, 5703)!, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalGeoid: 'Geoid09', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as Crs,
];

/** `stored` clouds hold the NIR, RGB and Extra Bytes their facts name, as a full read does. */
function randomCloud(r: () => number, stored = false): PointCloud {
  const some = (p = 0.5): boolean => r() < p;
  const of = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)];
  const u8 = (values: readonly number[]): Uint8Array => Uint8Array.from({ length: N }, () => of(values));
  const extraByte = some(0.3);
  const crs = of(CRS);
  const pdrf = of([undefined, 1, 3, 6, 7]);
  const legacy = pdrf !== undefined && pdrf < 6;
  const gaps = [...(some(0.2) ? [{ channel: 'return numbers' as const, measured: 2, without: N - 2 }] : []), ...(some(0.2) ? [{ channel: 'normals' as const, measured: 3, without: N - 3 }] : [])];
  const measured = some(0.2);
  const colours = some();
  const spectral = {
    ...(some(0.3) ? { nir: true as const } : {}), ...(colours && some() ? { rgb: of(['full', 'low-byte', 'unknown'] as const) } : {}),
    ...(some(0.2) ? { waveform: true as const } : {}), ...(colours && some(0.2) ? { alpha: true as const } : {}),
    ...(extraByte ? { extraBytes: 1, extraBytesFields: ['height'] } : {}),
    ...(measured ? { intensity: { rounded: 4, clamped: 0, scale: 1 } } : {}), ...(gaps.length > 0 ? { channelGaps: gaps } : {}),
  };
  const metadata: CloudMetadata = {
    ...(crs ? { crs } : {}), ...(pdrf !== undefined ? { pointFormat: pdrf } : {}),
    ...(some() ? { gpsTimeType: of(['week', 'adjusted-standard'] as const) } : {}),
    ...(some(0.3) ? { classLookup: [{ code: 2, description: 'Bare earth' }, { code: 40, description: 'Kerb' }, { code: 200, description: 'Sign' }] } : {}),
    ...(some(0.2) ? { syntheticReturnNumbers: true as const } : {}),
    ...(some(0.2) ? { truncation: { read: N, declared: N + 4 } } : {}),
    ...(Object.keys(spectral).length > 0 ? { spectral } : {}),
  } as CloudMetadata;
  const options: PointCloudOptions = {
    positions: Float32Array.from({ length: N * 3 }, () => r() * 50), origin: [500000, 4400000, 1200], sourceFormat: of(['las', 'laz', 'e57', 'ply'] as const), name: 'plot.las', metadata,
    ...(colours ? { colors: Uint8Array.from({ length: N * 3 }, () => Math.floor(r() * 256)) } : {}),
    ...(measured || some(0.7) ? { intensity: Uint16Array.from({ length: N }, () => Math.floor(r() * 65536)) } : {}),
    ...(measured && (stored || some()) ? { sourceIntensity: Float64Array.from({ length: N }, () => r() * 65536) } : {}),
    ...(some(0.7) ? { classification: u8([0, 1, 2, 7, 8, 12, 18, 19, 31, 40, 64, 200]) } : {}),
    ...(some() ? { classificationFlags: u8([0, 1, 2, 4, 8, 15]) } : {}),
    ...(some() && !gaps.some((x) => x.channel === 'return numbers') ? {
      returnNumber: u8(pdrf === undefined ? [0, 1, 2, 5, 6, 20] : [0, 1, 2, 5, 6, 7]), ...(some() ? { returnCount: u8(pdrf === undefined ? [0, 1, 5, 22] : [0, 1, 5, 7]) } : {}),
    } : {}),
    // Formats 0 to 5 hold whole degrees; the others steps of 0.006, up to 196.6; another source any value.
    ...(some() ? { scanAngle: Float32Array.from({ length: N }, () => of(legacy ? [0, 10, 11, 120, -100] : pdrf === undefined ? [0, 10, 10.4, 120, -100, 200] : [0, 10.002, 10.398, 120, -100.002, 190.002])) } : {}),
    ...(some() ? { userData: u8([0, 9]) } : {}), ...(some() ? { scannerChannel: u8([0, 1, 3]) } : {}),
    ...(some() ? { scanDirection: u8([0, 1]) } : {}), ...(some() ? { edgeOfFlightLine: u8([0, 1]) } : {}),
    ...(some() ? { gpsTime: Float64Array.from({ length: N }, () => 1000 + r() * 10) } : {}),
    ...(some() ? { pointSourceId: Uint16Array.from({ length: N }, () => of([0, 7])) } : {}),
    ...((stored || some(0.3)) && spectral.nir ? { nir: new Uint16Array(N).fill(300) } : {}), ...((stored || some(0.3)) && colours ? { rgb16: new Uint16Array(N * 3).fill(300) } : {}),
    ...(stored && extraByte ? { extraBytes: new Uint8Array(N).fill(4) } : {}),
    ...(some(0.2) && !gaps.some((x) => x.channel === 'normals') ? { normals: new Float32Array(N * 3).fill(0.5) } : {}),
    ...(some(0.4) ? { attributeInvalid: u8([0, ATTR_INTENSITY_INVALID, ATTR_COLOUR_INVALID, ATTR_TIME_INVALID, 0]) } : {}),
  };
  return new PointCloud(options);
}

describe('the list of a loaded scan against its conversion', () => {
  const written = { las14: 0, las: 0, xyz: 0, asc: 0 };
  const seen = new Set<string>();

  it('names every loss of 1,200 scans with mixed fields, in every format and coordinate choice', () => {
    for (let seed = 1; seed <= 1200; seed++) {
      const r = sequence(seed);
      const cloud = randomCloud(r);
      const format = FORMATS[seed % 4];
      const crsMode = (['keep', 'keep', 'assign', 'reproject'] as const)[Math.floor(r() * 4)] as CrsMode;
      const includeClassification = r() < 0.8;
      const sample = r() < 0.2 ? { held: N, source: r() < 0.5 ? 40 : null } : null;
      const info = exportClassFacts(cloud);
      const targetEpsg = crsMode === 'keep' ? null : crsMode === 'assign' ? 32613 : seed % 3 === 0 ? 32612 : 32611;
      const request: LoadedRequest = { format, crsMode, includeClassification, rereads: false, sample, movesPoints: targetEpsg !== 32612 };
      const before = loadedLosses({
        pointCount: N, hasRgb: cloud.colors != null, hasClassification: info.classProvenance !== 'none', hasCrs: statesCrs(cloud.metadata?.crs),
        columns: info.columns, spectral: info.spectral, acquisitionNotHeld: info.acquisitionNotHeld, truncation: info.truncation,
      }, request);
      const options: ConvertOptions = {
        format, crsMode, omitClassification: !includeClassification, displaySample: sample, ...ALL, lossPolicy: { baseline: before },
        ...(crsMode === 'keep' ? {} : { targetEpsg, sourceEpsg: 32612 }),
      };
      const { report } = convertCloud(cloud, options);
      const why = `scan ${seed}, ${format}, ${crsMode}`;
      expect(report.withheld ?? [], why).toEqual([]);
      if (!report.ok) continue;
      written[format]++;
      expect(changedLosses(before, report.losses!), why).toEqual([]);
      // A count that was given is the count of the conversion, or more than it.
      for (const d of before.details.filter((x) => x.certainty === 'known' && x.count !== null)) {
        const after = report.losses!.find((x) => x.fieldCode === d.fieldCode && x.kind === d.kind);
        expect(after?.count ?? null, `${why}: ${d.fieldCode}`).toBe(d.count);
      }
      for (const d of [...before.details, ...report.losses!]) { seen.add(d.fieldCode); expect(hasLossLabel(d.fieldCode), d.fieldCode).toBe(true); }
    }
    for (const [format, n] of Object.entries(written)) expect(n, format).toBeGreaterThan(150);
    // The sources did hold what the open entries are about.
    for (const code of [
      'classification.codes.wrapped', 'returns.number.clamped', 'returns.zero.raised', 'acquisition.scan-angle.clipped', 'acquisition.scan-angle.rounded',
      'acquisition.scanner-channel.omitted', 'classification.overlap-flag.omitted', 'normals.omitted', 'coordinates.rounded', 'points.not-included',
      'returns.number.clamped-15', 'acquisition.scan-angle.stepped', 'acquisition.scan-angle.clipped-180', 'returns.omitted', 'classification.description', 'intensity.measured.extra-bytes',
      'crs.record.omitted', 'crs.unit.omitted', 'crs.vertical.assumed', 'crs.wkt.replaced', 'crs.replaced', 'crs.assigned',
      'crs.name.omitted', 'crs.vertical.code-replaced',
    ]) expect(seen, code).toContain(code);
  });
});

describe('the list of points that are not loaded', () => {
  const ACQUISITION = ['scanAngle', 'userData', 'scannerChannel', 'scanDirection', 'edgeOfFlightLine'] as const;

  it('names every loss of a stream and of a full read, from facts that leave the columns open', () => {
    let files = 0;
    for (let seed = 5000; seed < 5800; seed++) {
      const r = sequence(seed);
      const streamed = r() < 0.5;
      const cloud = randomCloud(r, !streamed);
      const format = FORMATS[seed % 4];
      // A full read brings every acquisition field its format has.
      if (!streamed && acquisitionNotHeld(cloud).length > 0) delete (cloud.metadata as { pointFormat?: number }).pointFormat;
      const info = exportClassFacts(cloud);
      // The loaded points of a full read hold no acquisition field and no missing marks.
      const { attributeInvalid: _marks, ...columns } = {
        classification: cloud.classification, classificationFlags: cloud.classificationFlags, returnNumber: cloud.returnNumber, returnCount: cloud.returnCount,
        gpsTime: cloud.gpsTime, pointSourceId: cloud.pointSourceId, intensity: cloud.intensity, normals: cloud.normals, attributeInvalid: cloud.attributeInvalid,
        metadata: cloud.metadata,
      };
      const before = loadedLosses({
        pointCount: 2, hasRgb: cloud.colors != null, hasClassification: info.classProvenance !== 'none', hasCrs: statesCrs(cloud.metadata?.crs),
        ...(streamed ? {} : { columns }), spectral: cloud.metadata?.spectral,
        acquisitionNotHeld: streamed ? info.acquisitionNotHeld : ACQUISITION, truncation: info.truncation,
      }, { format, crsMode: 'keep', includeClassification: true, rereads: !streamed, otherPoints: !streamed, countsOpen: true, sample: null });
      expect(before.points).toBeNull();
      const { report } = convertCloud(cloud, { format, crsMode: 'keep', ...ALL, lossPolicy: { baseline: before } });
      expect(report.withheld ?? [], `scan ${seed}, ${format}, ${streamed ? 'stream' : 'full read'}`).toEqual([]);
      if (report.ok) files++;
    }
    expect(files).toBeGreaterThan(600);
  });
});

describe('the list of a LAS header against the conversion of the file', () => {
  const lookup = (): RawRecord => {
    const data = new Uint8Array(256 * 16);
    data.set([2, ...new TextEncoder().encode('Bare earth')], 0);
    data.set([66, ...new TextEncoder().encode('Kerb')], 16);
    return { userId: 'LASF_Spec', recordId: 0, data };
  };
  const wkt = (): RawRecord => ({ userId: 'LASF_Projection', recordId: 2112, data: new TextEncoder().encode('LOCAL_CS["Local grid",UNIT["metre",1]]\0') });
  const legacy: RawPoint[] = [{ cls: 2, angle: 100 }, { cls: 12 }, { cls: 8, flags: 2 }, { cls: 19 }];
  const extended: RawPoint[] = [{ cls: 66, flags: 8, angle: 120, channel: 3 }, { cls: 10, angle: 10.4 }, { cls: 2 }];
  /** Set the return bytes of a built file: number 7 of 7 and number 0 of 0 where the format can hold them. */
  const returns = (bytes: Uint8Array): Uint8Array => {
    const at = new DataView(bytes.buffer).getUint32(96, true);
    bytes[at + 14] = bytes[104] >= 6 ? 0x77 : 0x3f;
    bytes[at + new DataView(bytes.buffer).getUint16(105, true) + 14] = 0;
    return bytes;
  };
  const files: Record<string, Uint8Array> = {
    'format 0 with a class table': returns(buildLas({ version: '1.2', pdrf: 0, points: legacy, vlrs: [lookup()] })),
    'format 3 of LAS 1.1': returns(buildLas({ version: '1.1', pdrf: 3, points: legacy })),
    'format 3 of LAS 1.0': returns(buildLas({ version: '1.0', pdrf: 3, points: legacy })),
    'format 6 with a class table and a WKT': returns(buildLas({ version: '1.4', pdrf: 6, points: extended, vlrs: [lookup(), wkt()], globalEncoding: 0x18 })),
    'format 6 with both in extended records': returns(buildLas({ version: '1.4', pdrf: 6, points: extended, evlrs: [lookup(), wkt()], globalEncoding: 0x11 })),
    'format 3 cut after three records': buildLas({ version: '1.2', pdrf: 3, points: legacy }).slice(0, 227 + 34 * 3),
  };
  for (const [name, bytes] of Object.entries(files)) {
    for (const format of FORMATS) {
      it(`${name} to ${format}`, async () => {
        const buffer = bytes.slice().buffer as ArrayBuffer;
        const cloud = await decodeFull(buffer.slice(0), 's.las');
        for (const crsMode of ['keep', 'assign'] as const) {
          const target = { format, crsMode };
          for (const before of [
            headerLosses(buffer.slice(0, HEADER_CHECK_BYTES), target, bytes.length), headerLosses(buffer.slice(0, HEADER_CHECK_BYTES), target), unreadLosses(target),
          ]) {
            const { file, report } = convertCloud(cloud, { ...target, targetEpsg: crsMode === 'assign' ? 32612 : null, ...ALL, lossPolicy: { baseline: before } });
            expect(report.withheld ?? [], crsMode).toEqual([]);
            expect(file, JSON.stringify(report.log)).not.toBeNull();
          }
        }
      });
    }
  }

  it('counts the records a cut file does not hold from its size, and leaves them open without it', () => {
    const cut = files['format 3 cut after three records'].slice().buffer as ArrayBuffer;
    const missing = (size?: number) => headerLosses(cut, { format: 'las14', crsMode: 'keep' }, size).details.find((d) => d.fieldCode === 'points.not-included');
    expect(missing(cut.byteLength)).toMatchObject({ count: 1, certainty: 'known' });
    expect(missing()).toMatchObject({ count: null, certainty: 'pending' });
    expect(missing(227 + 34 * 4)).toBeUndefined();
  });
});
