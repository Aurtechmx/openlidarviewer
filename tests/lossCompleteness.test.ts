/**
 * Every change a conversion makes is in its list, strict mode stops on each one
 * that cannot be undone, and a list names no change the conversion does not
 * make. The coordinate system cases start from the bytes of a LAS file.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import type { LossDetail } from '../src/convert/lossDetails';
import { loadedLosses, type LoadedRequest } from '../src/convert/lossPreflight';
import { hasLossLabel, remedyText } from '../src/convert/lossText';
import type { ConvertFormat, ConvertOptions } from '../src/convert/types';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { PointCloud, type PointCloudOptions } from '../src/model/PointCloud';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { buildLas, readLas, type RawRecord } from './helpers/rawLas';

const LAS: readonly ConvertFormat[] = ['las', 'las14'];
const ASCII: readonly ConvertFormat[] = ['xyz', 'asc'];
const find = (list: readonly LossDetail[] | undefined, code: string): LossDetail | undefined => list?.find((d) => d.fieldCode === code);
const codes = (list: readonly LossDetail[] | undefined): string[] => (list ?? []).map((d) => d.fieldCode);
const warnings = (log: readonly { level: string; message: string }[]): string => log.filter((l) => l.level === 'warn').map((l) => l.message).join(' ');

/** GeoKey records: a number is a SHORT value, a text goes in the ASCII parameters. */
function geoKeys(keys: readonly (readonly [number, number | string])[]): RawRecord[] {
  let text = '';
  const words = [1, 1, 0, keys.length];
  for (const [id, value] of keys) {
    if (typeof value === 'number') words.push(id, 0, 1, value);
    else { words.push(id, 34737, value.length + 1, text.length); text += `${value}|`; }
  }
  return [
    { userId: 'LASF_Projection', recordId: 34735, data: new Uint8Array(Uint16Array.from(words).buffer) },
    ...(text ? [{ userId: 'LASF_Projection', recordId: 34737, data: new TextEncoder().encode(`${text}\0`) }] : []),
  ];
}
const wkt = (text: string): RawRecord => ({ userId: 'LASF_Projection', recordId: 2112, data: new TextEncoder().encode(`${text}\0`) });

/** A user-defined grid in US survey feet, with heights in US survey feet. */
const LOCAL_GRID = geoKeys([[1024, 1], [3072, 32767], [3073, 'NY Local Grid ftUS'], [3076, 9003], [4096, 6360], [4099, 9003]]);
const DATUM_NAME = geoKeys([[1024, 1], [3072, 32612], [3076, 9001], [4097, 'Local mean sea level 1956'], [4099, 9001]]);

const read = (vlrs: readonly RawRecord[], version: '1.2' | '1.4' = '1.2', angles = [0, 0], offset: readonly [number, number, number] = [0, 0, 0]): Promise<PointCloud> =>
  decodeFull(buildLas({
    offset, version, pdrf: version === '1.4' ? 6 : 3, points: angles.map((angle) => ({ cls: 2, angle })), vlrs, ...(version === '1.4' ? { globalEncoding: 0x11 } : { globalEncoding: 1 }),
  }).slice().buffer as ArrayBuffer, 's.las');
/** Every "Allow" box is ticked, so only the list and strict mode decide. */
const ALL = {
  allowLegacyClassWrap: true, allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
  allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true, allowSpectralLoss: true,
} as const;
const convert = (cloud: PointCloud, opts: ConvertOptions, strict = false) => convertCloud(cloud, { ...ALL, ...opts, lossPolicy: { strict } });
const crsBlocks = (cloud: PointCloud, opts: ConvertOptions): string[] =>
  (convert(cloud, opts, true).report.withheld ?? []).map((b) => b.fieldCode ?? '').filter((c) => c.startsWith('crs'));

describe('a source CRS known only from GeoKeys', () => {
  it('is listed as not recorded in LAS 1.2, with a warning, and stops a strict write', async () => {
    const cloud = await read(LOCAL_GRID);
    expect(cloud.metadata?.crs).toMatchObject({ name: 'NY Local Grid ftUS', linearUnit: 'us-survey-foot', verticalEpsg: 6360 });
    const { file, report } = convert(cloud, { format: 'las' });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    expect(find(report.losses, 'crs.record.omitted')).toMatchObject({ kind: 'dropped', reversible: false, certainty: 'known', remedy: 'keep-source' });
    // The source is a LAS 1.2 file, so the limit is the output's own.
    expect(warnings(report.log)).toContain(
      'The LAS 1.2 output records a coordinate system by its EPSG code only, and the source gives none: the file states x and y in US survey feet, heights in US survey feet and the vertical CRS EPSG:6360, and no coordinate system.',
    );
    const again = await decodeFull(file!.bytes.slice().buffer as ArrayBuffer, 's.las');
    expect(again.metadata?.crs).toMatchObject({ name: 'Unknown CRS', linearUnit: 'us-survey-foot', verticalEpsg: 6360, verticalLinearUnit: 'us-survey-foot' });
    expect(convert(cloud, { format: 'las' }, true)).toMatchObject({ file: null, report: { withheld: expect.arrayContaining([expect.objectContaining({ fieldCode: 'crs.record.omitted' })]) } });
  });

  it('is listed in XYZ and ASC by the unit and the vertical code their header does not hold', async () => {
    const cloud = await read(LOCAL_GRID);
    for (const format of ASCII) {
      const { file, report } = convert(cloud, { format });
      const head = new TextDecoder().decode(file!.bytes).split('\n').filter((l) => l.startsWith('#')).join('\n');
      expect(head).toContain('# crs: NY Local Grid ftUS');
      expect(head).not.toContain('vertical-crs');
      expect(codes(report.losses), format).toEqual(expect.arrayContaining(['crs.unit.omitted', 'crs.vertical.assumed']));
      expect(crsBlocks(cloud, { format }), format).toEqual(expect.arrayContaining(['crs.unit.omitted', 'crs.vertical.assumed']));
    }
  });

  it('is listed as replaced when a code is assigned over it', async () => {
    const cloud = await read(LOCAL_GRID);
    for (const format of ['las', 'las14', 'xyz'] as const) {
      const opts = { format, crsMode: 'assign', targetEpsg: 2263 } as const;
      const { report } = convert(cloud, opts);
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(find(report.losses, 'crs.replaced'), format).toMatchObject({ eventId: 'crs-assigned', reversible: false, remedy: 'keep-crs' });
      expect(find(report.losses, 'crs.assigned'), format).toBeUndefined();
      expect(crsBlocks(cloud, opts), format).toContain('crs.replaced');
    }
  });
});

describe('a source that names no coordinate system', () => {
  it('has no coordinate system entry in any format, and an assigned code can be undone', async () => {
    const cloud = await read([]);
    for (const format of ['las', 'las14', 'xyz', 'asc'] as const) {
      expect(codes(convert(cloud, { format }).report.losses).filter((c) => c.startsWith('crs')), format).toEqual([]);
      expect(find(convert(cloud, { format, crsMode: 'assign', targetEpsg: 32612 }).report.losses, 'crs.assigned'), format).toMatchObject({ reversible: true });
    }
  });

  it('has none for a name that only says so', () => {
    for (const name of ['unnamed', 'Unknown CRS', 'Unknown CRS (truncated GeoTIFF keys)', 'CRS unknown', 'Local coordinates (no CRS)']) {
      const crs = { source: 'geotiff', name, linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: false } as never;
      const cloud = small({ metadata: { crs } });
      for (const format of ['las', 'xyz'] as const) expect(codes(convert(cloud, { format }).report.losses).filter((c) => c.startsWith('crs')), name).toEqual([]);
      // With the height unit stated the code can be assigned, and it replaces nothing.
      const metres = small({ metadata: { crs: { ...(crs as object), verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as never } });
      expect(codes(convert(metres, { format: 'las', crsMode: 'assign', targetEpsg: 32612 }).report.losses), name).toContain('crs.assigned');
    }
  });
});

describe('the name of a source system beside its EPSG code', () => {
  const NAMED = geoKeys([[1024, 1], [3072, 32612], [3073, 'Site calibrated UTM12 v7'], [3076, 9001], [4099, 9001]]);

  it('is listed in every format when it says more than the code', async () => {
    const cloud = await read(NAMED);
    expect(cloud.metadata?.crs?.name).toBe('Site calibrated UTM12 v7 (EPSG:32612)');
    for (const format of [...LAS, ...ASCII]) {
      for (const opts of [{ format }, { format, crsMode: 'assign', targetEpsg: 32612 }] as const) {
        const { file, report } = convert(cloud, opts);
        expect(new TextDecoder('latin1').decode(file!.bytes)).not.toContain('Site calibrated');
        expect(find(report.losses, 'crs.name.omitted'), format).toMatchObject({ kind: 'dropped', certainty: 'known', reversible: false, countBasis: 'file', remedy: 'keep-source' });
        expect(warnings(report.log), format).toContain('"Site calibrated UTM12 v7"');
        expect(crsBlocks(cloud, opts), format).toEqual(['crs.name.omitted']);
      }
    }
    expect(hasLossLabel('crs.name.omitted')).toBe(true);
  });

  it('is not listed when the code is replaced or the points are moved to another system', async () => {
    const cloud = await read(NAMED);
    for (const crsMode of ['assign', 'reproject'] as const) expect(codes(convert(cloud, { format: 'las14', crsMode, targetEpsg: 32613 }).report.losses)).not.toContain('crs.name.omitted');
  });

  const listed = (epsg: number, name: string, unit = 9001): Promise<boolean> =>
    read(geoKeys([[1024, 1], [3072, epsg], [3073, name], [3076, unit]])).then((cloud) => {
      expect(cloud.metadata?.crs?.name).toBe(`${name} (EPSG:${epsg})`);
      return codes(convert(cloud, { format: 'las' }).report.losses).includes('crs.name.omitted');
    });

  it('is not listed when it spells the name of the code another way', async () => {
    for (const [epsg, name, unit] of [
      [32612, 'WGS 84 / UTM zone 12N', 9001], [32612, 'WGS_1984_UTM_Zone_12N', 9001], [32612, 'PCS Name = WGS_1984_UTM_Zone_12N', 9001], [32612, 'UTM zone 12, Northern Hemisphere', 9001],
      [32612, 'WGS84 UTM 12N (metres)', 9001], [32605, 'WGS 84 / UTM zone 05N', 9001], [2263, 'NAD_1983_StatePlane_New_York_Long_Island_FIPS_3104_Feet', 9003], [2263, 'NAD83 / New York Long Island (ftUS)', 9003],
    ] as const) expect(await listed(epsg, name, unit), name).toBe(false);
  });

  it('is listed when it names another datum, realisation, zone or unit', async () => {
    for (const [epsg, name] of [
      [26912, 'NAD83(2011) / UTM zone 12N'], [26911, 'NAD83(2011) / UTM zone 11N'], [32612, 'NAD27 / UTM zone 12N'], [32612, 'WGS 84 / UTM zone 13N'], [32612, 'UTM zone 12, Southern Hemisphere'],
      [32612, 'WGS 84 / UTM zone 12N (ftUS)'],
    ] as const) expect(await listed(epsg, name), name).toBe(true);
    const cyrillic = small({ metadata: { crs: { ...(UTM as object), name: '\u041c\u0421\u041a-77' } as never } });
    expect(codes(convert(cyrillic, { format: 'las' }).report.losses)).toContain('crs.name.omitted');
  });

  it('is not listed for the words of a vertical code that is written, and is for a height system that is not', async () => {
    const withHeights = async (name: string, vertical: Parameters<typeof geoKeys>[0]): Promise<string[]> => {
      const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3073, name], [3076, 9001], ...vertical]));
      expect(cloud.metadata?.crs?.name).toBe(`${name} (EPSG:32612)`);
      return [...LAS, ...ASCII].filter((format) => codes(convert(cloud, { format }).report.losses).includes('crs.name.omitted'));
    };
    const all = [...LAS, ...ASCII];
    expect(await withHeights('WGS 84 / UTM zone 12N + NAVD88 height', [[4096, 5703], [4099, 9001]])).toEqual([]);
    expect(await withHeights('WGS 84 / UTM zone 12N + NAVD88 height', [[4099, 9001]])).toEqual(all);
    expect(await withHeights('WGS 84 / UTM zone 12N + EGM96 height', [[4096, 5703], [4099, 9001]])).toEqual(all);
    expect(await withHeights('WGS 84 / UTM zone 12N + NAVD88 height - Geoid18', [[4096, 5703], [4099, 9001]])).toEqual(all);
  });

  it('is not listed for a file that gives the code alone', async () => {
    for (const epsg of [32612, 32760, 26912, 2263, 2056, 27700, 28356, 6350, 7856, 25832, 31370, 3006]) {
      const cloud = await read(geoKeys([[1024, 1], [3072, epsg]]));
      for (const format of ['las', 'xyz'] as const) expect(codes(convert(cloud, { format }).report.losses).filter((c) => c.startsWith('crs')), `${epsg} ${cloud.metadata?.crs?.name}`).toEqual([]);
    }
    const degrees = await read(geoKeys([[1024, 2], [2048, 4326], [2049, 'GCS_WGS_1984']]));
    expect(codes(convert(degrees, { format: 'las' }).report.losses)).not.toContain('crs.name.omitted');
  });
});

describe('a source system without a code that a typed code stands in for', () => {
  const typed = (format: ConvertFormat, targetEpsg: number): ConvertOptions => ({ format, crsMode: 'reproject', sourceEpsg: 32612, targetEpsg });

  it('is listed as replaced, whether or not the points move', async () => {
    const cloud = await read(geoKeys([[1024, 1], [3072, 32767], [3073, 'Site calibrated grid'], [3076, 9001]]), '1.2', [0, 0], [500000, 4000000, 0]);
    for (const format of [...LAS, ...ASCII]) for (const target of [32612, 32613]) {
      const { report } = convert(cloud, typed(format, target));
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(find(report.losses, 'crs.replaced'), `${format} ${target}`).toMatchObject({ reversible: false, remedy: 'keep-crs' });
      expect(warnings(report.log)).toContain('Site calibrated grid');
      expect(crsBlocks(cloud, typed(format, target)), `${format} ${target}`).toContain('crs.replaced');
    }
  });

  it('is listed as assigned when the source states none and the points do not move', () => {
    // The file gives the height unit and nothing of the horizontal system.
    const cloud = small({ metadata: { crs: { source: 'geotiff', name: 'Unknown CRS', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: false, verticalLinearUnit: 'metre', verticalUnitToMetres: 1 } as never } });
    expect(find(convert(cloud, typed('las', 32612)).report.losses, 'crs.assigned')).toMatchObject({ reversible: true });
    expect(codes(convert(cloud, typed('las', 32613)).report.losses).filter((c) => c.startsWith('crs'))).toEqual([]);
  });
});

describe('a source code typed over the code of the scan', () => {
  it('is listed once as a replacement under its own event, and stops a strict write', () => {
    const cloud = small({ origin: [500000, 4000000, 0], metadata: { crs: UTM } });
    for (const format of [...LAS, ...ASCII]) for (const target of [32611, 32613]) {
      const opts: ConvertOptions = { format, crsMode: 'reproject', sourceEpsg: 32611, sourceEpsgReplaces: true, targetEpsg: target };
      const { report } = convert(cloud, opts);
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(codes(report.losses).filter((c) => c.startsWith('event.') || c === 'crs.replaced' || c === 'crs.assigned'), `${format} ${target}`).toEqual(['crs.replaced']);
      expect(find(report.losses, 'crs.replaced'), `${format} ${target}`).toMatchObject({ eventId: 'crs-source-replaced', reversible: false, remedy: 'keep-crs', countBasis: 'file' });
      expect(crsBlocks(cloud, opts), `${format} ${target}`).toContain('crs.replaced');
    }
    // The code of the scan itself replaces nothing.
    const own = convert(cloud, { format: 'las', crsMode: 'reproject', sourceEpsg: 32612, sourceEpsgReplaces: true, targetEpsg: 32613 });
    expect(codes(own.report.losses)).not.toContain('crs.replaced');
  });
});

describe('a vertical code LAS writes as another one', () => {
  it('is listed with both codes in the log, and stops a strict write', async () => {
    for (const [code, unit, out] of [[5703, 9003, 6360], [5715, 9002, 8051], [5715, 9003, 8053]] as const) {
      const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001], [4096, code], [4099, unit]]));
      expect(cloud.metadata?.crs?.verticalEpsg).toBe(code);
      for (const format of LAS) {
        const { file, report } = convert(cloud, { format });
        expect((await decodeFull(file!.bytes.slice().buffer as ArrayBuffer, 'o.las')).metadata?.crs?.verticalEpsg).toBe(out);
        expect(find(report.losses, 'crs.vertical.code-replaced'), `${format} ${code}`).toMatchObject({ kind: 'reinterpreted', reversible: false, remedy: 'keep-source' });
        expect(find(report.losses, 'crs.vertical.assumed'), `${format} ${code}`).toBeUndefined();
        expect(warnings(report.log)).toContain(`EPSG:${code}`);
        expect(warnings(report.log)).toContain(`EPSG:${out}`);
        expect(crsBlocks(cloud, { format }), `${format} ${code}`).toEqual(['crs.vertical.code-replaced']);
      }
      for (const format of ASCII) expect(find(convert(cloud, { format }).report.losses, 'crs.vertical.assumed'), format).toMatchObject({ remedy: 'keep-source' });
    }
    expect(hasLossLabel('crs.vertical.code-replaced')).toBe(true);
  });

  it('is not listed for the unit of the code', async () => {
    for (const [code, unit] of [[5703, 9001], [6360, 9003]] as const) {
      const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001], [4096, code], [4099, unit]]));
      for (const format of LAS) expect(codes(convert(cloud, { format }).report.losses).filter((c) => c.startsWith('crs')), `${format} ${code}`).toEqual([]);
    }
  });
});

describe('vertical GeoKeys beside a compound WKT', () => {
  const compound = compoundWkt(wktForEpsg(32612)!, 5703)!;
  const beside = (keys: readonly (readonly [number, number | string])[]): Promise<PointCloud> => read([wkt(compound), ...geoKeys(keys)], '1.4');

  it('are listed when they state a geoid model the written WKT does not', async () => {
    const cloud = await beside([[1024, 1], [3072, 32612], [4096, 5703], [4097, 'NAVD88 - Geoid09 (Meters)'], [4099, 9001]]);
    expect(cloud.metadata?.crs?.verticalGeoid).toBe('Geoid09');
    for (const format of [...LAS, ...ASCII]) {
      const { report } = convert(cloud, { format });
      expect(find(report.losses, 'crs.vertical.assumed'), format).toMatchObject({ reversible: false, remedy: 'keep-source' });
      expect(warnings(report.log), format).toContain('Geoid09');
      expect(crsBlocks(cloud, { format }), format).toEqual(['crs.vertical.assumed']);
    }
  });

  it('are named in the log beside a height unit that is assumed', async () => {
    const cloud = await beside([[1024, 1], [3072, 32612], [4096, 5703], [4097, 'NAVD88 - Geoid09 (Meters)']]);
    const plain = small({ metadata: { crs: { ...cloud.metadata!.crs!, wkt: undefined, verticalLinearUnit: undefined, verticalUnitToMetres: undefined } } });
    const { report } = convert(plain, { format: 'las', crsMode: 'assign', targetEpsg: 32612 });
    expect(warnings(report.log)).toContain('assumed from the horizontal unit');
    expect(warnings(report.log)).toContain('Geoid09');
  });

  it('are named as the lost record when they contradict it, and the kept datum name is not', async () => {
    const cloud = await beside([[1024, 1], [3072, 4326], [4096, 3855], [4097, 'NAVD88 - Geoid09 (Meters)'], [4099, 9001]]);
    expect(cloud.metadata?.crs?.verticalReferenceConflict).toContain('EPSG:3855');
    for (const opts of [{ format: 'las14' }, { format: 'las14', crsMode: 'assign', targetEpsg: 32612 }] as const) {
      const { file, report } = convert(cloud, opts);
      const back = (await decodeFull(file!.bytes.slice().buffer as ArrayBuffer, 'o.las')).metadata?.crs;
      expect(back).toMatchObject({ verticalDatum: cloud.metadata!.crs!.verticalDatum, verticalEpsg: 5703 });
      expect(back?.verticalReferenceConflict).toBeUndefined();
      expect(find(report.losses, 'crs.vertical.assumed')).toMatchObject({ reversible: false });
      expect(warnings(report.log)).toContain('EPSG:3855');
      expect(warnings(report.log)).not.toContain(`the vertical datum name "${cloud.metadata!.crs!.verticalDatum}"`);
    }
  });
});

describe('a vertical datum the source gives by name', () => {
  it('is listed in every format when the output holds no code for it', async () => {
    const cloud = await read(DATUM_NAME);
    expect(cloud.metadata?.crs).toMatchObject({ epsg: 32612, verticalDatum: 'Local mean sea level 1956' });
    for (const format of [...LAS, ...ASCII]) {
      const { report } = convert(cloud, { format });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      expect(find(report.losses, 'crs.vertical.assumed'), format).toMatchObject({ reversible: false, remedy: 'keep-source' });
      expect(report.losses!.filter((d) => d.fieldCode === 'crs.vertical.assumed'), format).toHaveLength(1);
      expect(warnings(report.log), format).toContain('Local mean sea level 1956');
      expect(crsBlocks(cloud, { format }), format).toContain('crs.vertical.assumed');
    }
  });

  it('is not listed when its code is written, or when a compound source WKT is', async () => {
    const coded = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001], [4096, 5703], [4097, 'NAVD88 height'], [4099, 9001]]));
    for (const format of [...LAS, ...ASCII]) expect(find(convert(coded, { format }).report.losses, 'crs.vertical.assumed'), format).toBeUndefined();
    const utm = wktForEpsg(32612)!;
    const compound = `COMPD_CS["Site",${utm},VERT_CS["Site heights",VERT_DATUM["Site datum",2005],UNIT["metre",1]]]`;
    const named = await read([wkt(compound)], '1.4');
    for (const format of ['las14', ...ASCII] as const) expect(find(convert(named, { format }).report.losses, 'crs.vertical.assumed'), format).toBeUndefined();
    expect(find(convert(named, { format: 'las' }).report.losses, 'crs.vertical.assumed')).toMatchObject({ remedy: 'use-las14' });
  });

  it('is listed when the name states a geoid model the code does not', async () => {
    const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001], [4096, 5703], [4097, 'NAVD88 - Geoid09 (Meters)'], [4099, 9001]]));
    expect(cloud.metadata?.crs?.verticalGeoid).toBeDefined();
    for (const format of [...LAS, ...ASCII]) expect(crsBlocks(cloud, { format }), format).toContain('crs.vertical.assumed');
  });
});

describe('a source WKT the output does not hold', () => {
  const WKT2 = 'PROJCRS["My UTM 12N custom",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]]],CONVERSION["UTM zone 12N",METHOD["Transverse Mercator"],PARAMETER["Latitude of natural origin",0],PARAMETER["Longitude of natural origin",-111],PARAMETER["Scale factor at natural origin",0.9996],PARAMETER["False easting",500000],PARAMETER["False northing",0]],CS[Cartesian,2],AXIS["(E)",east],AXIS["(N)",north],LENGTHUNIT["metre",1],REMARK["site calibration 7"],ID["EPSG",32612]]';

  it('is listed when LAS 1.4 writes the stored definition with a vertical CRS in its place', async () => {
    const cloud = await read([wkt(WKT2), ...geoKeys([[1024, 1], [3072, 32612], [4096, 5703], [4099, 9001]])], '1.4');
    const { file, report } = convert(cloud, { format: 'las14' });
    expect(new TextDecoder('latin1').decode(file!.bytes)).not.toContain('My UTM 12N custom');
    expect(find(report.losses, 'crs.wkt.replaced')).toMatchObject({ kind: 'reinterpreted', reversible: false });
    expect(warnings(report.log)).toContain('source WKT');
    expect(crsBlocks(cloud, { format: 'las14' })).toEqual(['crs.wkt.replaced']);
  });

  it('is listed when LAS 1.2 records its EPSG code, and when its own code is assigned', async () => {
    const cloud = await read([wkt(WKT2)], '1.4');
    expect(find(convert(cloud, { format: 'las' }).report.losses, 'crs.wkt.replaced')).toMatchObject({ reversible: false, remedy: 'use-las14' });
    for (const format of [...LAS, ...ASCII]) {
      const { report } = convert(cloud, { format, crsMode: 'assign', targetEpsg: 32612 });
      expect(find(report.losses, 'crs.wkt.replaced'), format).toMatchObject({ remedy: 'keep-crs' });
      expect(find(report.losses, 'crs.replaced'), format).toBeUndefined();
    }
  });

  it('is not listed when it is written as it is, or says what the code says', async () => {
    const custom = await read([wkt(WKT2)], '1.4');
    for (const format of ['las14', ...ASCII] as const) expect(find(convert(custom, { format }).report.losses, 'crs.wkt.replaced'), format).toBeUndefined();
    for (const text of [wktForEpsg(32612)!, compoundWkt(wktForEpsg(32612)!, 5703)!]) {
      const stored = await read([wkt(text)], '1.4');
      for (const format of [...LAS, ...ASCII]) expect(codes(convert(stored, { format }).report.losses).filter((c) => c.startsWith('crs')), format).toEqual([]);
    }
  });
});

function small(o: Partial<PointCloudOptions> = {}): PointCloud {
  return new PointCloud({ positions: Float32Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2), origin: [0, 0, 0], sourceFormat: 'e57', name: 's.e57', ...o });
}
const UTM = { source: 'epsg', name: 'EPSG:32612', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as never;

/** The list the Export panel makes of a loaded scan. */
function listOf(cloud: PointCloud, format: ConvertFormat, more: Partial<LoadedRequest> = {}): readonly LossDetail[] {
  const info = exportClassFacts(cloud);
  return loadedLosses({
    pointCount: cloud.pointCount, hasRgb: cloud.colors != null, hasClassification: info.classProvenance !== 'none', hasCrs: cloud.metadata?.crs != null,
    columns: info.columns, spectral: info.spectral, acquisitionNotHeld: info.acquisitionNotHeld, truncation: info.truncation,
  }, { format, crsMode: 'keep', includeClassification: true, rereads: false, sample: null, ...more }).details;
}

describe('the list of a scan that holds its stored values', () => {
  const ply = (): Promise<PointCloud> => {
    const head = 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty ushort red\nproperty ushort green\nproperty ushort blue\nproperty float intensity\nend_header\n';
    return decodeFull(new TextEncoder().encode(`${head}0 0 0 1000 2000 3000 12.5\n1 1 1 257 514 771 -4.25\n2 2 2 65535 1 2 900.75\n`).buffer as ArrayBuffer, 's.ply');
  };

  it('claims no loss of 16-bit RGB or measured intensity that the conversion does not make', async () => {
    const cloud = await ply();
    expect(cloud.rgb16).toBeDefined();
    expect(cloud.sourceIntensity).toBeDefined();
    for (const format of [...LAS, ...ASCII]) {
      const listed = listOf(cloud, format);
      const { report } = convertCloud(cloud, { format, allowSpectralLoss: true, lossPolicy: { baseline: { details: listed, basis: 'loaded' } } });
      expect(report.ok, `${format} ${JSON.stringify(report.log)}`).toBe(true);
      const known = listed.filter((d) => d.certainty === 'known');
      const made = codes(report.losses);
      expect(known.map((d) => d.fieldCode).filter((c) => !made.includes(c)), format).toEqual([]);
      for (const code of ['spectral.rgb.depth-reduced', 'intensity.measured.reduced', 'intensity.measured.extra-bytes']) {
        expect(find(listed, code) !== undefined, `${format} ${code}`).toBe(made.includes(code));
      }
    }
  });

  it('leaves the points whose RGB loses detail in XYZ open until they are counted', async () => {
    const cloud = await ply();
    expect(find(listOf(cloud, 'xyz'), 'spectral.rgb.depth-reduced')).toMatchObject({ certainty: 'pending', count: null, requiresApproval: true });
    expect(find(convertCloud(cloud, { format: 'xyz', allowSpectralLoss: true, lossPolicy: {} }).report.losses, 'spectral.rgb.depth-reduced')).toMatchObject({ count: 2 });
  });
});

describe('return numbers above 15', () => {
  const many = (o: Partial<PointCloudOptions> = {}): PointCloud =>
    small({ returnNumber: Uint8Array.of(20, 1, 15), returnCount: Uint8Array.of(22, 16, 15), metadata: { crs: UTM }, ...o });

  it('are counted and stop a strict LAS 1.4 write, which writes them as 15', () => {
    const { file, report } = convert(many(), { format: 'las14' });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const at = new DataView(file!.bytes.buffer, file!.bytes.byteOffset).getUint32(96, true);
    expect(file!.bytes[at + 14]).toBe(0xff);
    expect(find(report.losses, 'returns.number.clamped-15')).toMatchObject({ kind: 'clipped', level: 'warn', count: 2, reversible: false, remedy: 'keep-source' });
    expect(warnings(report.log)).toContain('2 points');
    expect(convert(many(), { format: 'las14' }, true).report.withheld).toContainEqual({ code: 'loss.strict', fieldCode: 'returns.number.clamped-15', after: 2 });
  });

  it('are open in the list of a scan that can hold them, and absent for a LAS source', () => {
    expect(find(listOf(many(), 'las14'), 'returns.number.clamped-15')).toMatchObject({ certainty: 'pending' });
    expect(find(listOf(many({ sourceFormat: 'las', metadata: { crs: UTM, pointFormat: 6 } }), 'las14'), 'returns.number.clamped-15')).toBeUndefined();
    expect(convertCloud(many(), { format: 'las14', lossPolicy: { baseline: { details: listOf(many(), 'las14'), basis: 'loaded' } } }).file).not.toBeNull();
  });
});

describe('a channel only some scans of a merged file carry', () => {
  const merged = (): PointCloud => small({
    metadata: { crs: UTM, spectral: { channelGaps: [{ channel: 'return numbers', measured: 2, without: 1 }, { channel: 'normals', measured: 1, without: 2 }] } },
  });

  it('is listed in every format, before and after the conversion', () => {
    for (const format of [...LAS, ...ASCII]) {
      const { report } = convert(merged(), { format });
      for (const list of [report.losses, listOf(merged(), format)]) {
        expect(find(list, 'normals.omitted'), format).toMatchObject({ kind: 'dropped', count: 1, remedy: 'keep-source', certainty: 'known' });
        expect(find(list, 'returns.omitted'), format).toMatchObject({ kind: 'dropped', count: 2, remedy: 'keep-source', certainty: 'known' });
      }
      const blocked = convert(merged(), { format }, true).report.withheld!.map((b) => b.fieldCode);
      expect(blocked, format).toEqual(expect.arrayContaining(['normals.omitted', 'returns.omitted']));
    }
  });

  it('has no count when the points are not all those the counts were made of', () => {
    const cut = small({ metadata: { spectral: { channelGaps: [{ channel: 'normals', measured: 5, without: 2 }] } } });
    for (const list of [convert(cut, { format: 'xyz' }).report.losses, listOf(cut, 'xyz')]) expect(find(list, 'normals.omitted')).toMatchObject({ count: null, certainty: 'known' });
  });
});

describe('the class descriptions of a source', () => {
  const classLookup = [{ code: 2, description: 'Bare earth' }, { code: 66, description: 'Kerb' }];
  const described = (o: Partial<PointCloudOptions> = {}): PointCloud =>
    small({ sourceFormat: 'las', classification: Uint8Array.of(2, 2, 66), metadata: { crs: UTM, pointFormat: 6, classLookup }, ...o });

  it('are listed when no record of them is written', () => {
    for (const [format, omit, remedy] of [
      ['xyz', false, 'use-las14'], ['asc', false, 'use-las14'], ['xyz', true, 'use-las14-with-classes'], ['asc', true, 'use-las14-with-classes'], ['las14', true, 'include-classification'], ['las', true, 'include-classification'],
    ] as const) {
      const { report } = convert(described(), { format, omitClassification: omit });
      for (const list of [report.losses, listOf(described(), format, { includeClassification: !omit })]) {
        expect(find(list, 'classification.description'), `${format} ${omit}`).toMatchObject({ kind: 'dropped', count: 2, countBasis: 'records', certainty: 'known', remedy });
      }
    }
    expect(codes(convert(described(), { format: 'las14' }).report.losses).filter((c) => c.startsWith('classification.description'))).toEqual([]);
  });

  it('advise an output that keeps them, as the class codes do', () => {
    // XYZ and ASC hold no classes, so including them does not keep the codes there.
    for (const format of ASCII) {
      const { report } = convert(described(), { format, omitClassification: true });
      for (const list of [report.losses, listOf(described(), format, { includeClassification: false })]) {
        expect(find(list, 'classification.codes.omitted'), format).toMatchObject({ remedy: 'use-las14-with-classes' });
      }
      const none = described({ classification: undefined });
      for (const list of [convert(none, { format }).report.losses, listOf(none, format)]) expect(find(list, 'classification.description'), format).toMatchObject({ remedy: 'keep-source' });
    }
    expect(remedyText('use-las14-with-classes')).toBe('LAS 1.4 keeps it when the classification is included.');
  });

  it('are listed one by one when an entry for a class without points is left out', () => {
    const list = convert(described({ classification: Uint8Array.of(2, 2, 2) }), { format: 'las' }).report.losses;
    expect(find(list, 'classification.description.class-66')).toMatchObject({ eventId: null, count: 1, countBasis: 'records', remedy: 'use-las14' });
    expect(find(list, 'classification.description.class-2')).toBeUndefined();
  });
});

describe('scan angles in LAS 1.4', () => {
  it('are listed as a change that can be undone when the source holds whole degrees', async () => {
    const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001]]), '1.2', [10, -7, 0]);
    const { file, report } = convert(cloud, { format: 'las14' }, true);
    expect(file, JSON.stringify(report.log)).not.toBeNull();
    expect(readLas(file!.bytes).angle.map((a) => Math.round(a * 1000) / 1000)).toEqual([10.002, -7.002, 0]);
    expect(find(report.losses, 'acquisition.scan-angle.stepped')).toMatchObject({ kind: 'quantised', level: 'info', count: 2, reversible: true, remedy: 'none' });
    expect(find(listOf(cloud, 'las14'), 'acquisition.scan-angle.stepped')).toMatchObject({ certainty: 'pending', reversible: true });
  });

  it('are not listed when the source already has these steps', async () => {
    const cloud = await read(geoKeys([[1024, 1], [3072, 32612], [3076, 9001]]), '1.4', [10.4, -7, 33.33]);
    expect(codes(convert(cloud, { format: 'las14' }).report.losses).filter((c) => c.includes('scan-angle'))).toEqual([]);
    expect(find(listOf(cloud, 'las14'), 'acquisition.scan-angle.stepped')).toBeUndefined();
  });

  it('stop a strict write when a finer angle is rounded or one past 180 degrees is clipped', () => {
    const cloud = small({ scanAngle: Float32Array.of(10.4, 200, 0), metadata: { crs: UTM } });
    const { report } = convert(cloud, { format: 'las14' }, true);
    expect(report.withheld?.map((b) => b.fieldCode)).toEqual(expect.arrayContaining(['acquisition.scan-angle.stepped', 'acquisition.scan-angle.clipped-180']));
    expect(find(report.losses, 'acquisition.scan-angle.clipped-180')).toMatchObject({ kind: 'clipped', count: 1, reversible: false });
    expect(convertCloud(cloud, { format: 'las14', lossPolicy: { baseline: { details: listOf(cloud, 'las14'), basis: 'loaded' } } }).file).not.toBeNull();
  });
});

describe('the words for the entries', () => {
  it('exist for every field code used here', () => {
    for (const code of ['crs.unit.omitted', 'returns.number.clamped-15', 'acquisition.scan-angle.stepped', 'acquisition.scan-angle.clipped-180']) expect(hasLossLabel(code), code).toBe(true);
  });
});
