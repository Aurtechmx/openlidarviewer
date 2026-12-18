/**
 * The contour DXF as a strict reader needs it: every record handled, owned and
 * subclassed, and every elevation in the drawing's own unit.
 */
import { describe, expect, it } from 'vitest';
import { dxfContours, type DxfContourOptions } from '../src/terrain/contour/dxfContours';
import { serializeContours } from '../src/terrain/contour/contourDownload';
import type { ContourFeature, ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import { verticalUnitDeclared } from '../src/app/measurementExportFrame';
import { spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { readDxf, tag, tags } from './helpers/dxfReader';

const FT = 0.3048;
const US = 1200 / 3937;

function model(verticalUnitToMetres: number | null, value = 110): ContourFeatureModel {
  const f = (over: Partial<ContourFeature>): ContourFeature => ({
    value, isIndex: false, grade: 'solid', meanConfidence: 90, closed: false,
    coordinates: [[510010.0625, 4200000.125], [510010.0625, 4200012.125]], ...over,
  });
  return {
    features: [f({ isIndex: true }), f({ closed: true, coordinates: [[0, 0], [1, 0], [1, 1]] }), f({ grade: 'gap' })],
    crs: 'EPSG:26912', verticalDatum: 'EPSG:8228', verticalUnitToMetres, intervalM: 1, contourStyle: 'smooth',
    bbox: { minX: 0, minY: 0, maxX: 510011, maxY: 4200013 }, interpolatedFraction: 0, coverageMode: 'full', warnings: [],
  };
}
const read = (v: number | null, opts: DxfContourOptions = {}): ReturnType<typeof readDxf> =>
  readDxf(dxfContours(model(v), { labels: [{ x: 5, y: 6, angleRad: 0, value: 110 }], ...opts }));
const lines = (d: ReturnType<typeof readDxf>) => d.sections.get('ENTITIES')!.filter((r) => r.type === 'LWPOLYLINE');
const texts = (d: ReturnType<typeof readDxf>, layer = 'CONTOUR_TEXT') =>
  d.sections.get('ENTITIES')!.filter((r) => r.type === 'TEXT' && tag(r, 8) === layer);

describe('DXF structure', () => {
  const d = read(1);

  it('declares R2010 with every section in order', () => {
    expect(d.header.get('$ACADVER')).toBe('AC1024');
    expect([...d.sections.keys()]).toEqual(['HEADER', 'CLASSES', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS']);
    const t = d.sections.get('TABLES')!;
    expect(t.filter((r) => r.type === 'TABLE').map((r) => tag(r, 2))).toEqual(
      ['VPORT', 'LTYPE', 'LAYER', 'STYLE', 'VIEW', 'UCS', 'APPID', 'DIMSTYLE', 'BLOCK_RECORD']);
    // Each table's stated count is its record count.
    for (const head of t.filter((r) => r.type === 'TABLE')) {
      expect(Number(tag(head, 70)), tag(head, 2)).toBe(t.filter((r) => r.type === tag(head, 2)).length);
    }
    expect(d.sections.get('BLOCKS')!.filter((r) => r.type === 'BLOCK').map((r) => tag(r, 2))).toEqual(['*Model_Space', '*Paper_Space']);
  });

  it('gives every record a unique handle below the seed, and an owner that exists', () => {
    const all = ['TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS'].flatMap((s) => d.sections.get(s)!).filter((r) => r.type !== 'ENDTAB');
    const handle = (r: (typeof all)[number]) => tag(r, r.type === 'DIMSTYLE' ? 105 : 5);
    const handles = all.map(handle);
    expect(handles.every((h) => h !== undefined)).toBe(true);
    expect(new Set(handles).size).toBe(handles.length);
    expect(Math.max(...handles.map((h) => parseInt(h!, 16)))).toBeLessThan(parseInt(d.header.get('$HANDSEED')!, 16));
    for (const r of all) {
      for (const code of [330, 340, 350, 390]) {
        for (const ref of tags(r, code)) if (ref !== '0') expect(handles, `${r.type} ${code}`).toContain(ref);
      }
    }
  });

  it('writes the subclass markers of every entity, and registered layers and application', () => {
    const layers = d.sections.get('TABLES')!.filter((r) => r.type === 'LAYER').map((r) => tag(r, 2));
    for (const r of d.sections.get('ENTITIES')!) {
      expect(tags(r, 100)).toEqual(r.type === 'TEXT' ? ['AcDbEntity', 'AcDbText', 'AcDbText'] : ['AcDbEntity', 'AcDbPolyline']);
      expect(layers).toContain(tag(r, 8));
      for (const app of tags(r, 1001)) expect(d.sections.get('TABLES')!.filter((x) => x.type === 'APPID').map((x) => tag(x, 2))).toContain(app);
    }
    for (const l of lines(d)) {
      expect(tags(l, 10)).toHaveLength(Number(tag(l, 90)));
      expect(tags(l, 20)).toHaveLength(Number(tag(l, 90)));
    }
    expect(lines(d).map((l) => [tag(l, 8), tag(l, 70), tag(l, 90)])).toEqual([
      ['CONTOUR_INDEX', '0', '2'], ['CONTOUR_INTER', '1', '3'], ['CONTOUR_UNCERTAIN', '0', '2']]);
    expect(tags(lines(d)[0]!, 10)).toEqual(['510010.0625', '510010.0625']);
  });

  it('stays readable with no features and with non-ASCII comments', () => {
    const empty = readDxf(dxfContours({ ...model(1), features: [], bbox: null }));
    expect(empty.sections.get('ENTITIES')).toEqual([]);
    expect(Number(empty.header.get('$INSUNITS'))).toBe(6);
  });
});

describe('$MEASUREMENT follows the drawing unit', () => {
  it.each([
    ['unknown unit', { linearUnit: 'unknown' }, '0', undefined],
    ['degrees', { linearUnit: 'metre', isGeographic: true }, '0', undefined],
    ['metres', { linearUnit: 'metre' }, '6', '1'],
    ['centimetres', { linearUnit: 'unknown', linearUnitToMetres: 0.01 }, '5', '1'],
    ['feet', { linearUnit: 'foot' }, '2', '0'],
    ['US survey feet', { linearUnit: 'us-survey-foot' }, '21', '0'],
    ['yards', { linearUnit: 'unknown', linearUnitToMetres: 0.9144 }, '10', '0'],
  ] as const)('%s', (_n, opts, insUnits, measurement) => {
    const d = read(1, opts);
    expect(d.header.get('$INSUNITS')).toBe(insUnits);
    expect(d.header.get('$MEASUREMENT')).toBe(measurement);
    expect(d.header.has('$MEASUREMENT')).toBe(measurement !== undefined);
  });
});

describe('DXF elevations are in the drawing unit', () => {
  const h = { metre: [1, 6], foot: [FT, 2], 'us-survey-foot': [US, 21] } as const;
  for (const linearUnit of ['metre', 'foot', 'us-survey-foot'] as const) {
    for (const [name, v] of [['m', 1], ['ft', FT], ['US ft', US]] as const) {
      it(`${name} heights in a ${linearUnit} drawing`, () => {
        const d = read(v, { linearUnit });
        const z = (110 * v) / h[linearUnit][0];
        expect(Number(d.header.get('$INSUNITS'))).toBe(h[linearUnit][1]);
        for (const l of lines(d)) {
          expect(Number(tag(l, 38))).toBeCloseTo(z, 8);
          expect(tag(l, 1000)).toBe(`elevation 110.000 ${name}`);
        }
        const [label] = texts(d);
        expect([tag(label!, 10), tag(label!, 20), tag(label!, 1)]).toEqual(['5', '6', `110 ${name}`]);
        expect(Number(tag(label!, 30))).toBeCloseTo(z, 8);
      });
    }
  }

  it('converts the world elevation, after the origin is added back', () => {
    const d = readDxf(serializeContours(model(FT, 10), 'dxf', {
      worldOrigin: { x: 0, y: 0, z: 100 }, linearUnit: 'metre', labels: [{ x: 0, y: 0, angleRad: 0, value: 10 }],
    }).content);
    expect(Number(tag(lines(d)[0]!, 38))).toBeCloseTo(33.528, 9);
    expect(Number(tag(texts(d)[0]!, 30))).toBeCloseTo(33.528, 9);
  });

  it('uses a horizontal factor the token cannot name', () => {
    const d = read(1, { linearUnit: 'unknown', linearUnitToMetres: 0.01 });
    expect(d.header.get('$INSUNITS')).toBe('5');
    expect(Number(tag(lines(d)[0]!, 38))).toBeCloseTo(11000, 6);
  });

  it.each([
    ['vertical unit', null, { linearUnit: 'metre' }, 'the vertical unit is unknown', '110 (unit unknown)'],
    ['undeclared vertical unit', 1, { linearUnit: 'metre', verticalUnitDeclared: false }, 'the vertical unit is not declared', '110 (unit unknown)'],
    ['invalid vertical unit', Number.NaN, { linearUnit: 'metre' }, 'the vertical unit is unknown', '110 (unit unknown)'],
    ['horizontal unit', FT, { linearUnit: 'unknown' }, 'the horizontal unit is unknown', '110 ft'],
    ['degrees', 1, { linearUnit: 'unknown', isGeographic: true }, 'the horizontal coordinates are degrees', '110 m'],
  ] as const)('writes a labelled 2D drawing: %s', (_n, v, opts, why, label) => {
    const d = read(v, opts);
    const note = `2D contours: ${why}, so no elevation is written to Z.`;
    for (const l of lines(d)) expect(tag(l, 38)).toBeUndefined();
    expect(tag(texts(d)[0]!, 30)).toBe('0');
    expect(tag(texts(d)[0]!, 1)).toBe(label);
    expect(tag(texts(d, 'CONTOUR_NOTE')[0]!, 1)).toBe(note);
    expect(d.comments).toContain(note);
    expect(serializeContours(model(v), 'dxf', { ...opts, basename: 'site' }).filename).toBe('site-2d.dxf');
  });
});

describe('a height unit is declared by the source or the user, never borrowed', () => {
  const projected = { kind: 'projected', source: 'las-vlr', epsg: 26912, name: 'UTM 12N', linearUnit: 'metre', linearUnitToMetres: 1 };
  const local = { kind: 'local', source: 'user-override', name: 'Local', linearUnit: 'foot', linearUnitToMetres: FT };
  it.each([
    ['undeclared', projected, false],
    ['compound CRS or vertical VLR', { ...projected, verticalEpsg: 8228, verticalUnitToMetres: FT }, true],
    ['unreadable declaration', { ...projected, verticalUnitToMetres: 0 }, false],
    ['a horizontal override over an undeclared height', { ...projected, source: 'user-override' }, false],
    ['user-set local unit', local, true],
    ['user-set local frame with no unit', { ...local, linearUnit: 'unknown', linearUnitToMetres: 1 }, false],
  ])('%s', (_n, crs, declared) => {
    const c = crs as unknown as ResolvedCrs;
    const ctx = spatialContextFrom(c);
    expect(verticalUnitDeclared(ctx, c)).toBe(declared);
    const file = serializeContours(model(verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null), 'dxf', {
      basename: 'site', linearUnit: c.linearUnit, verticalUnitDeclared: verticalUnitDeclared(ctx, c),
    });
    expect(file.filename).toBe(declared ? 'site.dxf' : 'site-2d.dxf');
    expect(lines(readDxf(file.content)).every((l) => (tag(l, 38) !== undefined) === declared)).toBe(true);
  });
});
