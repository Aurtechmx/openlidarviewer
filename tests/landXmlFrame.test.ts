/**
 * landXmlFrame.test.ts: the declared and confirmed frame of a LandXML file
 * against the terrain, the rows made from its points beside the rows of an
 * equal CSV file, and the record written with the results.
 */
import { describe, it, expect } from 'vitest';
import { scanLandXml, type LandXmlSurvey } from '../src/validation/landXmlCheckpoints';
import {
  confirmationRefusal, convertSurvey, declaredFrame, declaredFrameRefusal, surveyCheckpointRows, SURVEY_UNIT_METRES,
  type DeclaredFrame, type FrameRefusal, type SurveyConfirmation, type SurveyScanFrame, type SurveyUnit,
} from '../src/validation/landXmlFrame';
import { surveyPointsEntry, surveySourceNote, type SurveySource } from '../src/validation/landXmlRecord';
import { mapCheckpointRows, guessCheckpointColumns, readCheckpointTable, type CheckpointRow } from '../src/validation/checkpointCsv';
import { compareCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import { checkpointV2Csv, summaryOf } from '../src/validation/checkpointExport';
import type { CheckpointUsage } from '../src/validation/checkpointAccuracy';
import { UNIT_FACTORS } from '../src/units/units';
import { landXml, METRE_UNITS, TWO_POINTS } from './helpers/landXml';

function read(xml: string): LandXmlSurvey {
  const scan = scanLandXml(xml);
  for (;;) {
    const step = scan.next();
    if (step.done) return step.value;
  }
}
const SCAN: SurveyScanFrame = { crs: 'NAD83 / UTM zone 19N (EPSG:26919)', crsNamed: true, verticalReference: 'NAVD88 height', unit: 'm' };
const YES: SurveyConfirmation = { horizontal: 'scan', vertical: 'scan', axes: 'northing-first', xyUnit: 'm', zUnit: 'm' };
const NOTHING: SurveyConfirmation = { horizontal: null, vertical: null, axes: null, xyUnit: null, zUnit: null };
const system = (attributes: string): string => `<CoordinateSystem ${attributes}/>`;
function unitsOf(linear: string, elevation: string | null, kind = 'Imperial'): string {
  const heights = elevation === null ? '' : ` elevationUnit="${elevation}"`;
  return `<Units><${kind} linearUnit="${linear}"${heights}/></Units>`;
}
const frameOf = (head: string): DeclaredFrame | FrameRefusal => declaredFrame(read(landXml(TWO_POINTS, head)));
function declared(head: string): DeclaredFrame {
  const f = frameOf(head);
  if ('code' in f) throw new Error(f.detail);
  return f;
}
const text = (r: FrameRefusal | null): string | null => r && `${r.code} ${r.detail}`;

/** The definition of a UTM zone as an attribute value. */
const wkt = (code: string | null, datum = 'NAD83', unit = 'UNIT[&quot;metre&quot;,1]', vertical = ''): string => {
  const authority = code === null ? '' : `,AUTHORITY[&quot;EPSG&quot;,&quot;${code}&quot;]`;
  const horizontal = `PROJCS[&quot;UTM zone&quot;,GEOGCS[&quot;${datum}&quot;,DATUM[&quot;D&quot;,SPHEROID[&quot;S&quot;,6378137,298.257]],UNIT[&quot;degree&quot;,0.0174532925199433]],PROJECTION[&quot;Transverse_Mercator&quot;],${unit}${authority}]`;
  return vertical === '' ? horizontal : `COMPD_CS[&quot;both&quot;,${horizontal},${vertical}]`;
};

describe('LandXML frame: what the file declares', () => {
  it('lists the declarations as written', () => {
    expect(declared(`${METRE_UNITS}${system('name="Site" epsgCode="26919" verticalDatum="NAVD88"')}`)).toEqual({
      xy: { written: 'meter', units: ['m'], said: 'X and Y in "meter"' }, z: { written: 'meter', units: ['m'], said: 'heights in "meter"' },
      epsg: 26919, kind: 'projected', datum: { name: 'NAD83', where: 'EPSG:26919' }, verticalReferences: [{ verticalDatum: 'NAVD88' }],
      facts: [['Units', 'Metric'], ['linearUnit', 'meter'], ['elevationUnit', 'meter'], ['name', 'Site'], ['epsgCode', '26919'], ['verticalDatum', 'NAVD88']],
    });
    const none = { written: null, units: null, said: null };
    expect(declared('')).toEqual({ xy: none, z: none, epsg: null, kind: 'unknown', datum: null, verticalReferences: [], facts: [] });
  });

  it('reads feet of heights as either foot', () => {
    expect(declared(unitsOf('USSurveyFoot', 'feet'))).toMatchObject({ xy: { units: ['US ft'] }, z: { units: ['ft', 'US ft'] } });
    // A file that names no unit of heights is still in the units of its system.
    expect(declared(unitsOf('foot', null))).toMatchObject({ xy: { units: ['ft'] }, z: { written: null, units: ['ft', 'US ft'] } });
  });

  it.each([
    ['millimetres', unitsOf('millimeter', 'meter', 'Metric'), 'units.unknown The file declares X and Y in "millimeter". Metres, international feet and US survey feet are read.'],
    ['inches', unitsOf('inch', null), 'units.unknown The file declares X and Y in "inch". Metres, international feet and US survey feet are read.'],
    ['heights in miles', unitsOf('foot', 'miles'), 'units.unknown The file declares heights in "miles". Metres, international feet and US survey feet are read.'],
    ['a unit named as an object property', unitsOf('constructor', null), 'units.unknown The file declares X and Y in "constructor". Metres, international feet and US survey feet are read.'],
    ['metric and imperial units', METRE_UNITS + unitsOf('foot', 'feet'), 'frame.conflict The file declares both Metric and Imperial units.'],
    ['two linear units', unitsOf('foot', null) + unitsOf('USSurveyFoot', null), 'frame.conflict The file declares more than one unit for X and Y: foot, USSurveyFoot.'],
    ['metric units with a foot', unitsOf('foot', 'feet', 'Metric'), 'frame.conflict The file declares Metric units and X and Y in "foot".'],
    ['imperial units with a metre', unitsOf('meter', 'meter'), 'frame.conflict The file declares Imperial units and X and Y in "meter".'],
    ['metric units with heights in feet', unitsOf('meter', 'feet', 'Metric'), 'frame.conflict The file declares Metric units and heights in "feet".'],
    ['imperial units with heights in metres', unitsOf('foot', 'meter'), 'frame.conflict The file declares Imperial units and heights in "meter".'],
    ['units of a system with another name', '<Units><Nautical linearUnit="meter"/></Units>', 'units.unknown The file declares "Nautical" units. Metric and Imperial units are read.'],
    ['a code in one foot beside a unit in the other', unitsOf('foot', 'feet') + system('epsgCode="2263"'), 'frame.conflict The file declares EPSG:2263, which is in US survey feet (US ft), and X and Y in "foot".'],
    ['a system in a unit that is not read, with no unit beside it', system('epsgCode="2314"'), 'units.unknown The file declares EPSG:2314, whose unit is not the metre, the international foot or the US survey foot.'],
    ['two vertical references', system('verticalDatum="NAVD88" verticalCoordinateSystemName="NGVD29 height"'), 'frame.conflict The file declares two vertical references: "NAVD88" and "NGVD29 height".'],
    ['two horizontal datums', system('horizontalDatum="NAD27" name="NAD83 / UTM zone 19N"'), 'frame.conflict The file declares two horizontal datums: NAD83 in name and NAD27 in horizontalDatum.'],
    ['a datum other than that of its code', system('epsgCode="26919" horizontalDatum="NAD27"'), 'frame.conflict The file declares two horizontal datums: NAD83 in EPSG:26919 and NAD27 in horizontalDatum.'],
    ['a code and a definition with another', system(`epsgCode="26919" ogcWktCode="${wkt('26918')}"`), 'frame.conflict The file declares EPSG:26919 in epsgCode and EPSG:26918 in ogcWktCode.'],
    ['two codes', system('epsgCode="26919"') + system('epsgCode="26918"'), 'frame.conflict The file declares two values for epsgCode: "26919" and "26918".'],
  ])('refuses %s', (_what, head, why) => {
    const f = frameOf(head);
    expect('code' in f ? text(f) : f).toBe(why);
  });

  it('refuses point groups in two zones', () => {
    const f = declaredFrame(read(landXml('<CgPoints zoneNumber="18"><CgPoint name="a">1 2 3</CgPoint></CgPoints><CgPoints zoneNumber="19"><CgPoint name="b">1 2 3</CgPoint></CgPoints>')));
    expect(f).toEqual({ code: 'frame.conflict', detail: 'The point groups of the file are in more than one zone: 18, 19.' });
  });

  it('refuses points in two zones inside one group, and shows a zone they share', () => {
    const group = (a: string, b: string) => declaredFrame(read(landXml(`<CgPoints><CgPoint name="a" ${a}>1 2 3</CgPoint><CgPoint name="b" ${b}>1 2 3</CgPoint></CgPoints>`)));
    for (const key of ['zone', 'zoneNumber']) {
      expect(group(`${key}="18"`, `${key}="19"`)).toEqual({ code: 'frame.conflict', detail: 'The points of the file are in more than one zone: 18, 19.' });
      expect(group(`${key}="18"`, `${key}="18"`)).toMatchObject({ facts: expect.arrayContaining([['zone of the points', '18']]) });
    }
  });
});

describe('LandXML frame: the file against the scan', () => {
  it.each([
    ['another projected system', 'epsgCode="26918"', 'frame.conflict The file declares EPSG:26918 and the scan is in NAD83 / UTM zone 19N (EPSG:26919). Coordinates are not transformed between them.'],
    ['a geographic system', 'epsgCode="EPSG:4326"', 'frame.unsupported The file declares EPSG:4326, a geographic coordinate system. Points in a projected coordinate system are read.'],
    ['another vertical datum', 'epsgCode="26919" verticalDatum="NGVD29"', 'vertical.conflict The file declares heights in NGVD29 and the scan\'s are in NAVD88 height. Heights are not transformed between them.'],
  ])('refuses %s', (_what, attributes, why) => {
    const d = declared(METRE_UNITS + system(attributes));
    expect(text(declaredFrameRefusal(d, SCAN))).toBe(why);
    // Confirming it does not lift the refusal.
    expect(text(confirmationRefusal(d, SCAN, YES))).toBe(why);
  });

  it('leaves names, compound codes and a scan with no code to the operator', () => {
    for (const attributes of ['name="NAD83 UTM 19"', 'epsgCode="5498"', 'epsgCode=""', 'verticalDatum="site bench mark"']) {
      expect(declaredFrameRefusal(declared(METRE_UNITS + system(attributes)), SCAN)).toBeNull();
    }
    expect(declaredFrameRefusal(declared(METRE_UNITS + system('epsgCode="26918"')), { ...SCAN, crs: 'Site grid' })).toBeNull();
  });

  it('takes a unit beside a code in the same foot, and metres beside a code in feet', () => {
    const scan = { ...SCAN, crs: 'EPSG:2263', unit: 'US ft' as const };
    expect(declaredFrameRefusal(declared(unitsOf('USSurveyFoot', 'feet') + system('epsgCode="2263"')), scan)).toBeNull();
    expect(declaredFrameRefusal(declared(METRE_UNITS + system('epsgCode="2263"')), scan)).toBeNull();
  });

  it.each([
    ['a datum given by name', 'horizontalDatum="NAD27"', 'NAD27 in horizontalDatum'],
    ['a datum written out', 'horizontalDatum="North American Datum of 1927"', 'NAD27 in horizontalDatum'],
    ['a datum in a file name style', 'datum="D_WGS_1984"', 'WGS84 in datum'],
    ['a datum in the name of the system', 'name="NAD27 / UTM zone 19N"', 'NAD27 in name'],
    ['a datum in the name of the horizontal system', 'horizontalCoordinateSystemName="WGS 84 / UTM zone 19N"', 'WGS84 in horizontalCoordinateSystemName'],
    ['a datum in a definition with no code', `ogcWktCode="${wkt(null, 'NAD27')}"`, 'NAD27 in ogcWktCode'],
  ])('refuses %s that differs from the scan\'s', (_what, attributes, where) => {
    const why = `frame.conflict The file declares the horizontal datum ${where}, and the scan is in ${SCAN.crs}, on NAD83. Coordinates are not transformed between them.`;
    expect(text(declaredFrameRefusal(declared(METRE_UNITS + system(attributes)), SCAN))).toBe(why);
  });

  it('reads the datum of the scan from its code when its label is only a code', () => {
    const d = declared(METRE_UNITS + system('horizontalDatum="NAD27"'));
    expect(text(declaredFrameRefusal(d, { ...SCAN, crs: 'EPSG:26919' }))).toContain('the scan is in EPSG:26919, on NAD83.');
    expect(declaredFrameRefusal(d, { ...SCAN, crs: 'Site grid' })).toBeNull();
  });

  it('takes two names of one datum, a realisation of it, and a name that states none or two', () => {
    for (const attributes of ['horizontalDatum="NAD83(2011)"', 'horizontalDatum="NAD_1983_HARN" name="NAD83 / UTM zone 19N"', 'horizontalDatum="Site 1983"', 'name="NAD83, moved from NAD27"', 'datum="NAVD88"', `ogcWktCode="${wkt('26919')}"`]) {
      expect(declaredFrameRefusal(declared(METRE_UNITS + system(attributes)), SCAN)).toBeNull();
    }
    expect(declaredFrameRefusal(declared(METRE_UNITS + system('horizontalDatum="ETRS89"')), { ...SCAN, crs: 'RGF93 / Lambert-93 (EPSG:2154)' })).toBeNull();
  });

  it.each([
    'epsgCode="26918"', 'epsgCode="EPSG:26918"', 'epsgCode="EPSG 26918"', 'epsgCode="EPSG::26918"', 'epsgCode="urn:ogc:def:crs:EPSG::26918"', 'epsgCode="urn:ogc:def:crs:EPSG:9.8.1:26918"',
    'epsgCode="http://www.opengis.net/def/crs/EPSG/0/26918"', `ogcWktCode="${wkt('26918')}"`, 'ogcWktCode="EPSG:26918"',
  ])('refuses another code however it is written: %s', (attributes) => {
    expect(text(declaredFrameRefusal(declared(METRE_UNITS + system(attributes)), SCAN))).toMatch(/^frame\.conflict The file declares EPSG:26918 and the scan is in NAD83/);
  });

  it('refuses a definition of a geographic system with no code', () => {
    const d = declared(METRE_UNITS + system('ogcWktCode="GEOGCS[&quot;Site&quot;,DATUM[&quot;D&quot;,SPHEROID[&quot;S&quot;,6378137,298.257]],UNIT[&quot;degree&quot;,0.0174532925199433]]"'));
    expect(text(declaredFrameRefusal(d, SCAN))).toBe('frame.unsupported The file declares a geographic coordinate system in ogcWktCode. Points in a projected coordinate system are read.');
  });

  it.each([
    ['a vertical system beside the same datum name', 'verticalDatum="North American Vertical" verticalCoordinateSystemName="NGVD29 height"', 'NGVD29 height'],
    ['a vertical system alone', 'verticalCoordinateSystemName="NGVD29 height"', 'NGVD29 height'],
    ['the code of the vertical part of a definition', `ogcWktCode="${wkt('26919', 'NAD83', undefined, 'VERT_CS[&quot;site heights&quot;,VERT_DATUM[&quot;V&quot;,2005],UNIT[&quot;metre&quot;,1],AUTHORITY[&quot;EPSG&quot;,&quot;5702&quot;]]')}"`, 'site heights'],
    ['the vertical part of a definition', `ogcWktCode="${wkt('26919', 'NAD83', undefined, 'VERT_CS[&quot;NGVD29 height&quot;,VERT_DATUM[&quot;V&quot;,2005],UNIT[&quot;metre&quot;,1],AUTHORITY[&quot;EPSG&quot;,&quot;5702&quot;]]')}"`, 'NGVD29 height'],
  ])('refuses %s that differs from the scan\'s', (_what, attributes, name) => {
    expect(text(declaredFrameRefusal(declared(METRE_UNITS + system(attributes)), SCAN))).toMatch(new RegExp(`^vertical\\.conflict The file declares heights in ${name}.* and the scan's are in NAVD88 height\\.`));
  });
});

describe('LandXML frame: what the operator confirms', () => {
  const d = declared(METRE_UNITS);
  it('names everything that is not confirmed', () => {
    expect(text(confirmationRefusal(d, SCAN, NOTHING))).toBe('confirmation.missing Confirm the horizontal system, the vertical reference, the order of the values, the unit of X and Y and the unit of heights of the file.');
    expect(text(confirmationRefusal(d, SCAN, { ...YES, zUnit: null }))).toBe('confirmation.missing Confirm the unit of heights of the file.');
    expect(confirmationRefusal(d, SCAN, YES)).toBeNull();
  });

  it.each([
    [{ horizontal: 'other' }, /^frame\.unsupported Points in another horizontal system/],
    [{ vertical: 'other' }, /^vertical\.conflict Points with another vertical reference/],
    [{ axes: 'other' }, /^frame\.unsupported LandXML holds northing, easting and elevation, in that order/],
    [{ xyUnit: 'ft' }, /^frame\.conflict The file declares X and Y in "meter", and International feet \(ft\) is chosen\.$/],
    [{ zUnit: 'US ft' }, /^frame\.conflict The file declares heights in "meter", and US survey feet \(US ft\) is chosen\.$/],
  ] as ReadonlyArray<readonly [Partial<SurveyConfirmation>, RegExp]>)('refuses %o', (over, why) => {
    expect(text(confirmationRefusal(d, SCAN, { ...YES, ...over }))).toMatch(why);
  });

  it('takes any of the three units for a file that declares none', () => {
    for (const u of ['m', 'ft', 'US ft'] as const) expect(confirmationRefusal(declared(''), SCAN, { ...YES, xyUnit: u, zUnit: u })).toBeNull();
  });
});

describe('LandXML frame: a unit the file does not state in so many words', () => {
  const at = (head: string, over: Partial<SurveyConfirmation>, scan = SCAN): string | null => text(confirmationRefusal(declared(head), scan, { ...YES, ...over }));
  const NY: SurveyScanFrame = { ...SCAN, crs: 'EPSG:2263', unit: 'US ft' };
  const code = system('epsgCode="2263"');

  it('holds the chosen unit of X and Y to that of the code', () => {
    // The two feet put an easting of 6,000,000 ft 12 ft apart.
    expect(convertSurvey(6_000_000, 'US ft', 'ft') - 6_000_000).toBeCloseTo(12, 4);
    expect(at(code, { xyUnit: 'ft', zUnit: 'ft' }, NY)).toBe('frame.conflict The file declares EPSG:2263, which is in US survey feet (US ft), and International feet (ft) is chosen.');
    expect(at(code, { xyUnit: 'm' }, NY)).toBe('frame.conflict The file declares EPSG:2263, which is in US survey feet (US ft), and Metres (m) is chosen.');
    // The code says nothing about the unit of heights.
    for (const zUnit of ['m', 'ft', 'US ft'] as const) expect(at(code, { xyUnit: 'US ft', zUnit }, NY)).toBeNull();
    expect(at(system('epsgCode="26919"'), { xyUnit: 'ft' })).toMatch(/^frame\.conflict The file declares EPSG:26919, which is in Metres \(m\)/);
  });

  it('holds it to the unit of a definition with no code', () => {
    const feet = system(`ogcWktCode="${wkt(null, 'NAD83', 'UNIT[&quot;Foot_US&quot;,0.3048006096012192]')}"`);
    expect(at(feet, { xyUnit: 'ft' })).toBe('frame.conflict The file declares a system in ogcWktCode, which is in US survey feet (US ft), and International feet (ft) is chosen.');
    expect(at(feet, { xyUnit: 'US ft' })).toBeNull();
  });

  it('holds both units to the system of units when it names no unit', () => {
    const metric = '<Units><Metric areaUnit="squareMeter"/></Units>';
    const imperial = '<Units><Imperial/></Units>';
    expect(at(metric, { xyUnit: 'ft' })).toBe('frame.conflict The file declares Metric units, and International feet (ft) is chosen.');
    expect(at(metric, { zUnit: 'US ft' })).toBe('frame.conflict The file declares Metric units, and US survey feet (US ft) is chosen.');
    expect(at(metric, {})).toBeNull();
    expect(at(imperial, {})).toBe('frame.conflict The file declares Imperial units, and Metres (m) is chosen.');
    for (const u of ['ft', 'US ft'] as const) expect(at(imperial, { xyUnit: u, zUnit: u })).toBeNull();
    // With a code, only the foot of the code is left.
    expect(at(imperial + code, { xyUnit: 'ft', zUnit: 'ft' }, NY)).toMatch(/^frame\.conflict The file declares EPSG:2263, which is in US survey feet/);
    expect(at(imperial + code, { xyUnit: 'US ft', zUnit: 'ft' }, NY)).toBeNull();
  });
});

describe('LandXML rows', () => {
  const points = read(landXml(TWO_POINTS)).points;
  const none: Array<CheckpointUsage | null> = [null, null];
  const rows = (over: Partial<Parameters<typeof surveyCheckpointRows>[1]> = {}, from = points): CheckpointRow[] =>
    surveyCheckpointRows(from, { xyUnit: 'm', zUnit: 'm', unit: 'm', roles: none, meaning: 'unknown', ...over });

  it('maps P17 to X 512345.75, Y 3210000.25, Z 82.125, with an unknown role and no uncertainty', () => {
    expect(rows()[0]).toEqual({ line: 1, id: 'P17', x: 512345.75, y: 3210000.25, z: 82.125, usage: null, usageText: 'not stated', stratum: null, sigma: null, problem: null });
  });

  it('uses the factors 1, 0.3048 and 1200/3937', () => {
    expect(SURVEY_UNIT_METRES).toEqual({ m: 1, ft: 0.3048, 'US ft': 1200 / 3937 });
    expect([UNIT_FACTORS.M_PER_FT, UNIT_FACTORS.M_PER_US_FT]).toEqual([0.3048, 1200 / 3937]);
    const [r] = rows({ xyUnit: 'ft', zUnit: 'US ft' });
    expect([r!.x, r!.y, r!.z]).toEqual([512345.75 * 0.3048, 3210000.25 * 0.3048, 82.125 * (1200 / 3937)]);
    // The two feet put this northing about 2 m apart.
    expect(3210000.25 * (1200 / 3937) - 3210000.25 * 0.3048).toBeCloseTo(1.957, 3);
    // Coordinates already in the terrain's unit keep every bit.
    expect(rows({ xyUnit: 'US ft', zUnit: 'US ft', unit: 'US ft' })[0]).toMatchObject({ x: 512345.75, y: 3210000.25, z: 82.125 });
    expect(convertSurvey(1, 'm', 'ft')).toBe(1 / 0.3048);
  });

  it('keeps a point whose coordinates are too large to convert, with the reason', () => {
    const p = read(landXml('<CgPoint name="a">1 2 1e308</CgPoint>')).points;
    expect(rows({}, p)[0]!.problem).toBeNull();
    expect(rows({ unit: 'ft' }, p)[0]!.problem).toBe('Its coordinates are too large to convert.');
  });

  it('takes no role from a name, and never makes a point with no name independent', () => {
    const named = read(landXml('<CgPoint name="CHECK independent" desc="checkpoint">1 2 3</CgPoint><CgPoint desc="independent">4 5 6</CgPoint>')).points;
    expect(rows({}, named).map((r) => [r.id, r.usage, r.usageText])).toEqual([['CHECK independent', null, 'not stated'], ['(no name, point 2)', null, 'not stated']]);
    expect(rows({ roles: ['independent', 'independent'] }, named).map((r) => [r.usage, r.usageText])).toEqual([['independent', 'independent'], [null, 'independent, with no name']]);
    expect(rows({ roles: ['control', 'control'] }, named).map((r) => r.usage)).toEqual(['control', 'control']);
  });

  it('uses a standard error only with a meaning, in the unit of the terrain', () => {
    const p = read(landXml('<CgPoint name="a" elevationStdError="0.5">1 2 3</CgPoint><CgPoint name="b" elevationStdError="-1">1 2 3</CgPoint><CgPoint name="c">1 2 3</CgPoint><CgPoint name="d" elevationStdError="2 cm">1 2 3</CgPoint>')).points;
    expect(rows({ zUnit: 'ft' }, p).map((r) => [r.sigma, r.problem])).toEqual([[null, null], [null, null], [null, null], [null, null]]);
    const used = rows({ zUnit: 'ft', meaning: 'standard-deviation' }, p);
    expect(used.map((r) => r.sigma)).toEqual([0.5 * 0.3048, -0.3048, null, NaN]);
    expect(used.map((r) => r.problem)).toEqual([null, 'The reference uncertainty is not a number of zero or more.', null, 'The reference uncertainty is not a number of zero or more.']);
  });
});

/** Unequal coordinates, feet, a repeated ID, one that is also control, a point with no height and one outside. */
describe('LandXML and CSV with the same content', () => {
  const GRID: CheckpointGrid = { z: new Float32Array([0, 1, 2, 3]), coverage: new Uint8Array([2, 1, 2, 0]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0 };
  const ORIGIN = { x: 1000, y: 4000, z: 50 };
  /** [id, easting, northing, height, role], in metres. */
  const DATA: ReadonlyArray<readonly [string, number, number, string, CheckpointUsage | null]> = [
    ['a', 1005.25, 4005.5, '50.125', 'independent'], ['b', 1015.5, 4002.75, '50.9', 'independent'], ['twin', 1003, 4012, '52.5', 'independent'],
    ['twin', 1004, 4013, '52', 'control'], ['gap', 1015, 4015, '53', 'independent'], ['away', 2000, 4001, '50', 'registration'], ['a', 1001, 4001, '', 'independent'], ['later', 1002, 4002, '50', null],
  ];
  const inUnit = (v: number, u: SurveyUnit): string => String(v / SURVEY_UNIT_METRES[u]);
  const csvRows = (u: SurveyUnit): CheckpointRow[] => {
    const back = (v: number): string => String(Number(inUnit(v, u)) * SURVEY_UNIT_METRES[u]);
    const t = readCheckpointTable(['id,x,y,z,usage', ...DATA.map(([id, e, n, z, r]) => `${id},${back(e)},${back(n)},${z === '' ? '' : back(Number(z))},${r ?? 'not stated'}`)].join('\n'));
    if ('refusal' in t) throw new Error(t.refusal);
    return mapCheckpointRows(t, guessCheckpointColumns(t.header), null);
  };
  const xmlRows = (u: SurveyUnit): CheckpointRow[] => surveyCheckpointRows(
    read(landXml(DATA.map(([id, e, n, z]) => `<CgPoint name="${id}">${inUnit(n, u)} ${inUnit(e, u)} ${z === '' ? '' : inUnit(Number(z), u)}</CgPoint>`).join('\n'), '')).points,
    { xyUnit: u, zUnit: u, unit: 'm', roles: DATA.map((x) => x[4]), meaning: 'unknown' },
  );

  it.each(['m', 'ft', 'US ft'] as const)('gives the same comparison, results and summary in %s', (u) => {
    // The line of a table counts its header, and the reason a row is not read names what is missing in that format.
    const align = (rows: CheckpointRow[], first: number): CheckpointRow[] => rows.map((r) => ({ ...r, line: r.line - first, problem: r.problem && 'not read' }));
    const csv = compareCheckpoints(GRID, ORIGIN, align(csvRows(u), 1), 0.2, 'unknown');
    const xml = compareCheckpoints(GRID, ORIGIN, align(xmlRows(u), 0), 0.2, 'unknown');
    expect(xml).toEqual(csv);
    expect(checkpointV2Csv(xml)).toBe(checkpointV2Csv(csv));
    const frame = { sourceId: 's', terrainId: 't', crs: 'EPSG:26919', unit: 'm' };
    expect(summaryOf(xml, frame)).toEqual(summaryOf(csv, frame));
    // An ID on a point that was not read still disputes the point that was.
    expect(xml.summary).toMatchObject({ total: 8, rejected: 1, outside: 1, eligible: 4, returned: 3, toleranceDispute: { reason: 'leakage' }, accuracy: { status: 'refused' } });
  });

  it('refuses a repeated ID when its other point was not read, and one whose other point has no role', () => {
    const of = (role: CheckpointUsage | null) => compareCheckpoints(GRID, ORIGIN, surveyCheckpointRows(
      read(landXml('<CgPoint name="P">4005 1005 50</CgPoint><CgPoint name="P">4005 1005</CgPoint>')).points, { xyUnit: 'm', zUnit: 'm', unit: 'm', roles: ['independent', role], meaning: 'unknown' }), 0.2, 'unknown').summary;
    expect(of('independent')).toMatchObject({ rejected: 1, toleranceDispute: { reason: 'duplicate-id', offendingIds: ['P'] } });
    expect(of(null)).toMatchObject({ rejected: 1, toleranceDispute: { reason: 'unknown-usage', offendingIds: ['P'] } });
  });
});

describe('LandXML record', () => {
  const xml = landXml('<CgPoint name="P17" desc="pin">3210000.25  512345.75 82.125</CgPoint><CgPoint>1 2</CgPoint>', unitsOf('foot', 'feet') + system('name="Site"'), '<Surfaces/>');
  const survey = read(xml);
  const source: SurveySource = { fileName: 'site.xml', fileSha256: 'a'.repeat(64), survey, declared: declared(unitsOf('foot', 'feet') + system('name="Site"')), xyUnit: 'ft', zUnit: 'US ft', roles: ['independent', null], meaning: 'rmse' };

  it('keeps the declarations, the confirmation, the factors and the points as written apart', () => {
    const entry = surveyPointsEntry(source, SCAN);
    expect(entry.name).toBe('survey-points.json');
    expect(JSON.parse(new TextDecoder().decode(entry.bytes))).toEqual({
      schemaVersion: 1,
      format: 'LandXML 1.2',
      fileName: 'site.xml',
      fileSha256: 'a'.repeat(64),
      declaredByFile: { Units: 'Imperial', linearUnit: 'foot', elevationUnit: 'feet', name: 'Site' },
      confirmedByOperator: {
        horizontalSystem: { sameAsScan: true, name: 'NAD83 / UTM zone 19N (EPSG:26919)' }, verticalReference: { sameAsScan: true, name: 'NAVD88 height' },
        coordinateOrder: ['northing', 'easting', 'elevation'], xyUnit: 'ft', zUnit: 'US ft', uncertaintyMeaning: null,
      },
      conversion: { unit: 'm', xyFactor: 0.3048, zFactor: 1200 / 3937, metresPerUnit: { xy: 0.3048, z: 1200 / 3937, result: 1 } },
      notRead: [{ name: 'Surfaces', count: 1 }],
      points: [
        { point: 1, name: 'P17', description: 'pin', coordinates: '3210000.25 512345.75 82.125', elevationStdError: null, role: 'independent', problem: null },
        { point: 2, name: null, description: null, coordinates: '1 2', elevationStdError: null, role: null, problem: 'It has no elevation.' },
      ],
    });
  });

  it('leaves local paths and private web addresses out of the declarations and the descriptions', () => {
    const LEFT_OUT = 'not recorded: a location or a private address';
    const head = system('name="Site" fileLocation="site.csmap" desc="from C:\\jobs\\private\\site.dwg" localCoordinateSystemName="D:/jobs/private" ellipsoidName="https://example.test/e?key=1"');
    const home = ['', 'Users', 'someone', 'pin.jpg'].join('/');
    const s = read(landXml(`<CgPoint name="a" desc="${home}">1 2 3</CgPoint><CgPoint name="b" desc="kerb 1/2">1 2 3</CgPoint>`, head));
    const saved = new TextDecoder().decode(surveyPointsEntry({ ...source, survey: s, declared: declared(head) }, SCAN).bytes);
    expect(JSON.parse(saved).declaredByFile).toEqual({ name: 'Site', fileLocation: LEFT_OUT, desc: LEFT_OUT, localCoordinateSystemName: LEFT_OUT, ellipsoidName: LEFT_OUT });
    expect(JSON.parse(saved).points.map((p: { description: string }) => p.description)).toEqual([LEFT_OUT, 'kerb 1/2']);
    expect(saved).not.toMatch(/private\\|someone|csmap|key=1/);
  });

  it('says in one sentence what was converted', () => {
    expect(surveySourceNote(source, SCAN)).toBe('The checkpoints come from a LandXML file with X and Y in ft and heights in US ft, converted to m. The operator confirmed its horizontal system and vertical reference as the scan\'s.');
    expect(surveySourceNote({ ...source, xyUnit: 'm', zUnit: 'm' }, SCAN)).toMatch(/with X, Y and heights in m\. The operator/);
  });
});
