/**
 * analysisBoundary.test.ts
 *
 * The GeoJSON boundary reader: what it accepts, and the feature and vertex it
 * names for everything it refuses.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  BOUNDARY_MAX_BYTES, BOUNDARY_MAX_DEPTH, BOUNDARY_MAX_VERTICES, FALLBACK_LABEL, parseAnalysisBoundary, readBoundaryFile, type AnalysisBoundary, type BoundaryRefusal,
} from '../src/io/analysisBoundary';

const RING = [[-111, 0], [-110.999, 0], [-110.999, 0.001], [-111, 0.001], [-111, 0]];
const polygon = (ring: unknown = RING): Record<string, unknown> => ({ type: 'Polygon', coordinates: [ring] });
const feature = (geometry: unknown = polygon(), properties: unknown = null): Record<string, unknown> => ({ type: 'Feature', properties, geometry });
const collection = (...features: unknown[]): Record<string, unknown> => ({ type: 'FeatureCollection', features });
const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
const read = (v: unknown): AnalysisBoundary => {
  const r = parseAnalysisBoundary(bytes(v));
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};
const refused = (v: unknown): BoundaryRefusal => {
  const r = parseAnalysisBoundary(v instanceof Uint8Array ? v : bytes(v));
  if (!('refusal' in r)) throw new Error('was read');
  return r;
};

describe('what is read', () => {
  it('a polygon, a feature holding it and a collection of that one feature give the same ring and digest', () => {
    const all = [polygon(), feature(), collection(feature())].map(read);
    for (const b of all) {
      expect(b.ring).toEqual(RING.slice(0, 4));
      expect(b.geometrySha256).toBe(all[0]!.geometrySha256);
      expect(b.geometrySha256).toMatch(/^[0-9a-f]{64}$/);
      expect(b.label).toBe(FALLBACK_LABEL);
    }
  });

  it('either winding, with the digest of the geometry as written', () => {
    const back = read(polygon([...RING].reverse()));
    expect(back.ring).toEqual([...RING].reverse().slice(0, 4));
    expect(back.geometrySha256).not.toBe(read(polygon()).geometrySha256);
  });

  it('coordinates as doubles, and the smallest ring of three vertices', () => {
    const lon = -110.12345678901234;
    expect(read(polygon([[lon, 1], [lon + 0.1, 1], [lon, 1.1], [lon, 1]])).ring[0]).toEqual([lon, 1]);
  });

  it('a byte order mark, a supplied bounding box left unused, and a CRS84 declaration', () => {
    expect(read(`\ufeff${JSON.stringify(polygon())}`).ring).toHaveLength(4);
    expect(read({ ...polygon(), bbox: [1, 2, 3, 4] })).toEqual(read(polygon()));
    for (const name of ['urn:ogc:def:crs:OGC:1.3:CRS84', 'urn:ogc:def:crs:OGC::CRS84', 'OGC:CRS84']) {
      expect(read({ ...collection(feature()), crs: { type: 'name', properties: { name } } }).ring).toHaveLength(4);
    }
  });

  it('a label from the name or the id, as plain text of limited length', () => {
    expect(read(feature(polygon(), { name: 'North pad' })).label).toBe('North pad');
    expect(read(feature(polygon(), { title: 'Pad 2' })).label).toBe('Pad 2');
    expect(read({ ...feature(polygon(), { name: 3 }), id: 'z-7' }).label).toBe('z-7');
    expect(read({ ...feature(), id: 12 }).label).toBe('12');
    expect(read(feature(polygon(), { name: ' a\u0000\n\tb\u202e  c\u200b ' })).label).toBe('a b c');
    expect(read(feature(polygon(), { name: '<img src=x>' })).label).toBe('<img src=x>');
    expect([...read(feature(polygon(), { name: '\u{1f30b}'.repeat(300) })).label]).toHaveLength(80);
    expect(read(feature(polygon(), { name: '\u0007 ' })).label).toBe(FALLBACK_LABEL);
  });
});

describe('what is refused', () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ['text that is not JSON', '{"type":', /not JSON/],
    ['a value that is not an object', '[1,2]', /not a GeoJSON object/],
    ['null', 'null', /not a GeoJSON object/],
    ['an unknown type', { type: 'Topology' }, /type "Topology"/],
    ['no type', { coordinates: [RING] }, /states no type/],
    ['a hole', { type: 'Polygon', coordinates: [RING, RING] }, /polygon has 1 hole/],
    ['two holes in a feature', feature({ type: 'Polygon', coordinates: [RING, RING, RING] }), /Feature 1: the polygon has 2 holes/],
    ['no ring', { type: 'Polygon', coordinates: [] }, /has no outline/],
    ['coordinates that are not a list', { type: 'Polygon', coordinates: 'x' }, /has no outline/],
    ['a multipolygon', { type: 'MultiPolygon', coordinates: [[RING]] }, /MultiPolygon/],
    ['a line', feature({ type: 'LineString', coordinates: RING }), /Feature 1: .*LineString/],
    ['a geometry collection', { type: 'GeometryCollection', geometries: [polygon()] }, /GeometryCollection/],
    ['a feature with no geometry', feature(null), /Feature 1: .*no geometry/],
    ['two features', collection(feature(), feature()), /2 features/],
    ['two features of which one has no geometry', collection(feature(), feature(null)), /2 features/],
    ['no features', collection(), /no features/],
    ['a collection with no list', { type: 'FeatureCollection' }, /no list of features/],
    ['a feature that is a bare polygon', collection(polygon()), /Feature 1: .*not a Feature/],
    ['a collection that also carries a geometry', { ...collection(feature()), geometry: polygon() }, /also holds "geometry"/],
    ['a polygon that also carries features', { ...polygon(), features: [] }, /also holds "features"/],
    ['a feature that also carries coordinates', { ...feature(), coordinates: [] }, /also holds "coordinates"/],
    ['an open ring', polygon(RING.slice(0, 4)), /not closed: vertex 4 differs from vertex 1/],
    ['a ring closed only nearly', polygon([...RING.slice(0, 4), [-111, 1e-12]]), /not closed: vertex 5/],
    ['too few positions', polygon([[0, 0], [1, 1], [0, 0]]), /at least 4 positions/],
    ['two distinct vertices', polygon([[0, 0], [1, 1], [0, 0], [1, 1], [0, 0]]), /2 distinct vertices/],
    ['three numbers in a position', polygon(RING.map((p, i) => (i === 2 ? [...p, 9] : p))), /vertex 3 has 3 numbers/],
    ['one number in a position', polygon(RING.map((p, i) => (i === 1 ? [p[0]] : p))), /vertex 2 has 1 number\b/],
    ['text in a position', polygon(RING.map((p, i) => (i === 1 ? ['1', 2] : p))), /vertex 2 .*not a finite number/],
    ['a position that is not a list', polygon([[0, 0], null, [1, 1], [0, 0]]), /vertex 2 is not a position/],
    ['a number past the double range', '{"type":"Polygon","coordinates":[[[0,0],[1e999,0],[1,1],[0,0]]]}', /vertex 2 .*not a finite number/],
    ['a repeated vertex', polygon([RING[0], RING[1], RING[1], RING[2], RING[0]]), /vertex 3 repeats vertex 2/],
    ['a repeated closing vertex', polygon([...RING, RING[0]]), /vertex 5 repeats vertex 1/],
    ['a latitude out of range', polygon([[0, 89], [1, 89], [1, 90.5], [0, 89]]), /vertex 3 has latitude 90.5/],
    ['a longitude out of range', polygon([[179, 0], [181, 0], [181, 1], [179, 0]]), /vertex 2 has longitude 181/],
    ['reversed axes', polygon(RING.map(([a, b]) => [b, a])), /vertex 1 has latitude -111.*longitude, then latitude/],
    ['an edge across the antimeridian', polygon([[179, 0], [-179, 0], [-179, 1], [179, 1], [179, 0]]), /edge from vertex 1 to vertex 2 .*180/],
    ['an EPSG:4326 declaration', { ...polygon(), crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::4326' } } }, /coordinate system/],
    ['a projected declaration on the feature', feature({ ...polygon(), crs: { type: 'name', properties: { name: 'EPSG:32612' } } }), /EPSG:32612/],
    ['a null declaration', { ...polygon(), crs: null }, /coordinate system/],
    ['a linked declaration', { ...polygon(), crs: { type: 'link', properties: { href: 'x' } } }, /coordinate system/],
    ['a repeated key', '{"type":"Polygon","coordinates":[[]],"coordinates":[[]]}', /"coordinates" twice/],
    ['a repeated key written with an escape', '{"type":"Polygon","\\u0074ype":"Polygon"}', /"type" twice/],
  ];
  for (const [what, input, says] of cases) {
    it(what, () => {
      const r = refused(input);
      expect(r.refusal).toMatch(says);
      expect(r.code).toMatch(/^(schema\.unsupported|geometry\.invalid|frame\.unsupported)$/);
    });
  }

  const NAD83 = 'EPSG:26913';
  const stated: Array<[string, unknown, RegExp]> = [
    ['beside the coordinates', { ...polygon(), coordinateSystem: NAD83 }, /^The polygon states a coordinate system under "coordinateSystem" \(EPSG:26913\)/],
    ['in the properties', feature(polygon(), { name: 'Pad', crs: NAD83 }), /^Feature 1 states a coordinate system under "crs" \(EPSG:26913\)/],
    ['as a number in the properties', feature(polygon(), { SRID: 26913 }), /under "SRID" \(26913\)/],
    ['on the feature', { ...feature(), 'proj:epsg': 26913 }, /^Feature 1 states .*"proj:epsg"/],
    ['on the collection, as an object', { ...collection(feature()), spatialReference: { wkid: 26913 } }, /^The file states .*"spatialReference" \(\{"wkid":26913\}\)/],
    ['inside another member', { ...collection(feature()), metadata: { source: [{ coordinate_reference_system: NAD83 }] } }, /"coordinate_reference_system"/],
    ['on the geometry of a feature', feature({ ...polygon(), srs: NAD83 }), /^Feature 1: the polygon states .*"srs"/],
    ['as a datum', feature(polygon(), { datum: 'NAD83(2011)' }), /"datum" \(NAD83\(2011\)\)/],
    ['as a projection string', { ...polygon(), projection: '+proj=utm +zone=13 +datum=NAD83' }, /"projection"/],
    ['as latitude and longitude', feature(polygon(), { epsg: 4326 }), /"epsg" \(4326\)/],
  ];
  for (const [what, input, says] of stated) {
    it(`a coordinate system stated ${what}`, () => {
      expect(refused(input)).toEqual({ code: 'frame.unsupported', refusal: expect.stringMatching(says) });
      expect(refused(input).refusal).toMatch(/without a coordinate system entry\.$/);
    });
  }

  it('a coordinate system under each spelling of the member', () => {
    for (const key of ['CRS', 'srs', 'srsName', 'SRID', 'epsg_code', 'EPSG', 'wkid', 'coord_sys', 'coordinateSystem', 'coordinateReferenceSystem', 'coordinate_system_name', 'spatial_ref', 'spatialReference', 'proj:epsg', 'proj:wkt2', 'proj4']) {
      expect(refused(feature(polygon(), { [key]: 'EPSG:26913' })).code, key).toBe('frame.unsupported');
    }
  });

  it('but not a column that states none, nor one that names WGS 84 longitude and latitude', () => {
    for (const p of [{ crs: null }, { srid: '' }, { Datum: '2026-03-04' }, { projection: 'sales, second quarter' }, { crs: 'OGC:CRS84' }, { datum: 'WGS 84' }, { crossing: 'EPSG' }, { coordinates: 'east gate' }, { project: 'UTM survey' }, { description: 'surveyed in EPSG:26913' }]) {
      expect(read(feature(polygon(), p)).ring, JSON.stringify(p)).toHaveLength(4);
    }
  });

  it('bytes that are not UTF-8', () => {
    expect(refused(Uint8Array.of(0x7b, 0xff, 0x7d)).refusal).toMatch(/not UTF-8/);
  });
});

describe('limits', () => {
  it('reads nesting to the limit and refuses one level more before parsing', () => {
    // The outer object is level 1, so `n` lists reach level n + 1.
    const nested = (n: number): string => JSON.stringify(polygon()).replace('{', `{"x":${'['.repeat(n)}${']'.repeat(n)},`);
    expect(read(nested(BOUNDARY_MAX_DEPTH - 1)).ring).toHaveLength(4);
    const parse = vi.spyOn(JSON, 'parse');
    const r = refused(nested(BOUNDARY_MAX_DEPTH));
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
    expect(r).toMatchObject({ code: 'budget.exceeded' });
    expect(r.refusal).toMatch(/32 levels/);
    expect(refused('['.repeat(500_000)).code).toBe('budget.exceeded');
  });

  it('does not count brackets inside text', () => {
    expect(read(feature(polygon(), { name: `${'['.repeat(40)}"\\` })).label).toBe(`${'['.repeat(40)}"\\`);
  });

  it('reads 1,024 vertices and refuses 1,025', () => {
    const circle = (n: number): number[][] => {
      const r = Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n)]);
      return [...r, r[0]!];
    };
    expect(BOUNDARY_MAX_VERTICES).toBe(1024);
    expect(read(polygon(circle(1024))).ring).toHaveLength(1024);
    expect(refused(polygon(circle(1025)))).toMatchObject({ code: 'budget.exceeded', refusal: expect.stringMatching(/1,025 vertices.*1,024/) });
  });

  it('refuses a file over 2 MiB without reading it', async () => {
    const arrayBuffer = vi.fn(async () => bytes(polygon()).buffer as ArrayBuffer);
    expect(BOUNDARY_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(await readBoundaryFile({ size: BOUNDARY_MAX_BYTES + 1, arrayBuffer })).toMatchObject({ code: 'budget.exceeded', refusal: expect.stringMatching(/2 MiB/) });
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(await readBoundaryFile({ size: BOUNDARY_MAX_BYTES, arrayBuffer })).toHaveProperty('ring');
    expect(refused(new Uint8Array(BOUNDARY_MAX_BYTES + 1)).code).toBe('budget.exceeded');
  });

  it('says so when the file cannot be read', async () => {
    const r = await readBoundaryFile({ size: 10, arrayBuffer: () => Promise.reject(new Error('gone')) });
    expect(r).toMatchObject({ refusal: expect.stringMatching(/could not be read: gone/) });
  });
});
