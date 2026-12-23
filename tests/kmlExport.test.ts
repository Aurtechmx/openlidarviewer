/**
 * kmlExport.test.ts — the pure KML 2.2 exporter. We avoid DOMParser (not
 * guaranteed in Node) and instead sanity-check well-formedness via balanced
 * tag counts plus targeted substring/regex assertions: one Placemark per
 * annotation, lon,lat,alt coordinate order, the not-survey-grade caveat in
 * every description, the CRS name in the Document description, and correct XML
 * escaping of a hostile title.
 */

import { describe, it, expect } from 'vitest';
import proj4 from 'proj4';
import { epsgToProj4 } from '../src/convert/epsg';
import { trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import { trueBearingFromGrid } from '../src/render/measure/format';
import { buildKml, type KmlExportInput, type KmlViewpoint, kmlAltitudeMode } from '../src/export/kmlExport';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';

const CAVEAT = 'Estimates only — not survey-grade.';

/** A fixed-offset transform: local [x,y,z] → [x+100, y+50, z]. Deterministic. */
const toLonLat = (p: readonly [number, number, number]): [number, number, number] => [
  p[0] + 100,
  p[1] + 50,
  p[2],
];

function annotation(over: Partial<Annotation> = {}): Annotation {
  return {
    id: 'a1',
    title: 'Crack',
    note: 'A note',
    type: 'issue',
    createdAt: 0,
    updatedAt: 0,
    localPosition: { x: 1, y: 2, z: 3 },
    ...over,
  };
}

const polyline: Measurement = {
  id: 'm1',
  kind: 'polyline',
  name: 'Path',
  points: [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
  ],
};

const area: Measurement = {
  id: 'm2',
  kind: 'area',
  name: 'Plot',
  closed: true,
  points: [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
  ],
};

const viewpoint: KmlViewpoint = {
  name: 'Overview',
  position: [5, 5, 50],
  target: [5, 5, 0],
};

function input(over: Partial<KmlExportInput> = {}): KmlExportInput {
  return {
    annotations: [annotation(), annotation({ id: 'a2', title: 'Note 2' })],
    measurements: [polyline, area],
    viewpoints: [viewpoint],
    crsName: 'WGS 84 / UTM zone 12N',
    unitLabel: 'm',
    up: [0, 0, 1],
    unitToMetres: 1,
    toLonLat,
    notSurveyGradeNote: CAVEAT,
    ...over,
  };
}

/** Count occurrences of a substring. */
function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('buildKml — structure', () => {
  it('emits a well-formed KML 2.2 document with balanced tags', () => {
    const kml = buildKml(input());
    expect(kml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    expect(kml).toContain('<kml xmlns="http://www.opengis.net/kml/2.2">');
    expect(kml).toContain('<Document>');
    expect(kml.trimEnd().endsWith('</kml>')).toBe(true);

    // Balanced container tags.
    for (const tag of ['kml', 'Document', 'Placemark', 'Point', 'LineString', 'Polygon', 'LookAt', 'description', 'coordinates', 'name']) {
      expect(count(kml, `<${tag}>`) + count(kml, `<${tag} `)).toBe(count(kml, `</${tag}>`));
    }
  });

  it('one Placemark per annotation (plus the measurement + viewpoint placemarks)', () => {
    const kml = buildKml(input());
    // 2 annotations + 1 polyline + 1 area + 1 viewpoint = 5 placemarks.
    expect(count(kml, '<Placemark>')).toBe(5);
    expect(count(kml, '<Point>')).toBe(2);
    expect(count(kml, '<LineString>')).toBe(1);
    expect(count(kml, '<Polygon>')).toBe(1);
    expect(count(kml, '<LookAt>')).toBe(1);
  });

  it('the not-survey-grade caveat appears in every description', () => {
    const kml = buildKml(input());
    // 1 Document description + 5 feature descriptions = 6 occurrences.
    expect(count(kml, CAVEAT)).toBe(6);
    expect(count(kml, '<description>')).toBe(6);
  });

  it('the CRS name appears in the Document description', () => {
    const kml = buildKml(input());
    const docDesc = kml.slice(kml.indexOf('<Document>'), kml.indexOf('<Placemark>'));
    expect(docDesc).toContain('WGS 84 / UTM zone 12N');
    expect(docDesc).toContain(CAVEAT);
  });
});

describe('buildKml — coordinates', () => {
  // These fix coordinate ORDER, which needs a third ordinate present to be
  // observable — so they declare a proven metric orthometric datum. Without
  // one the geometry is 2D by policy; that case is covered by the
  // "omits the third ordinate" test below.
  it('annotation coordinates are lon,lat,alt in that order', () => {
    const kml = buildKml(input({ measurements: [], viewpoints: [], annotations: [annotation()], verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    // local (1,2,3) → (101, 52, 3) = lon,lat,alt.
    expect(kml).toContain('<coordinates>101,52,3</coordinates>');
  });

  it('polyline coordinates are a space-separated lon,lat,alt list, closed not applied', () => {
    const kml = buildKml(input({ annotations: [], viewpoints: [], measurements: [polyline], verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    expect(kml).toContain('<coordinates>100,50,0 110,50,0 110,60,0</coordinates>');
  });

  it('area polygon ring is closed (first vertex repeated last)', () => {
    const kml = buildKml(input({ annotations: [], viewpoints: [], measurements: [area], verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    expect(kml).toContain(
      '<coordinates>100,50,0 110,50,0 110,60,0 100,60,0 100,50,0</coordinates>',
    );
    expect(kml).toContain('<outerBoundaryIs>');
    expect(kml).toContain('<LinearRing>');
  });

  it('viewpoint emits a LookAt at the target with lon/lat/alt', () => {
    const kml = buildKml(input({ annotations: [], measurements: [], viewpoints: [viewpoint] }));
    expect(kml).toContain('<longitude>105</longitude>');
    expect(kml).toContain('<latitude>55</latitude>');
    expect(kml).toContain('<altitude>0</altitude>');
  });
});

describe('a saved view keeps its camera angles', () => {
  /** The written heading and tilt of a view from `position` to `target`, both offsets from a point in a UTM zone. */
  const angles = (epsg: number, lon: number, lat: number, position: [number, number, number], target: [number, number, number], over: Partial<KmlExportInput> = {}) => {
    const utm = proj4(epsgToProj4(epsg)!);
    const [x, y] = utm.forward([lon, lat]);
    const kml = buildKml(input({
      annotations: [], measurements: [], viewpoints: [{ name: 'V', position, target }],
      toLonLat: ([dx, dy, z]) => [...utm.inverse([x! + dx, y! + dy]), z] as [number, number, number], ...over,
    }));
    return { heading: Number(/<heading>(.*?)<\/heading>/.exec(kml)![1]), tilt: Number(/<tilt>(.*?)<\/tilt>/.exec(kml)![1]), x: x!, y: y! };
  };

  it.each([
    ['north', [0, -100, 100], 0], ['east', [-100, 0, 100], 90], ['south', [0, 100, 100], 180], ['west', [100, 0, 100], 270],
  ] as const)('looking %s and down at 45 degrees', (_n, position, heading) => {
    expect(angles(32612, -111, 40, [...position], [0, 0, 0])).toMatchObject({ heading, tilt: 45 });
  });

  it('looking straight down is tilt 0', () => {
    expect(angles(32612, -111, 40, [0, 0, 100], [0, 0, 0])).toMatchObject({ heading: 0, tilt: 0 });
    // The orbit camera stops a hair short of the pole, which still gives it a direction.
    expect(angles(32612, -111, 40, [-1e-4, 0, 100], [0, 0, 0])).toMatchObject({ heading: 90, tilt: 0 });
  });

  it('a view along or above the horizon is tilt 90', () => {
    expect(angles(32612, -111, 40, [0, -100, 0], [0, 0, 0]).tilt).toBe(90);
    expect(angles(32612, -111, 40, [0, -100, 0], [0, 0, 80]).tilt).toBe(90);
    expect(angles(32612, -111, 40, [0, 0, 0], [0, 0, 80]).tilt).toBe(90);
  });

  it.each([[32612, -108.2, 40], [32612, -113.8, 40], [32712, -108.2, -40]])('the heading is from true north: EPSG:%i at %f, %f', (epsg, lon, lat) => {
    const a = angles(epsg, lon, lat, [-100, 0, 100], [0, 0, 0]);
    const convergence = trueNorthFromGridDeg(epsg, a.x, a.y)!;
    expect(Math.abs(convergence)).toBeGreaterThan(1.5);
    expect(a.heading).toBeCloseTo(trueBearingFromGrid(90, convergence), 1);
  });

  it.each([[1, 270], [50, 270], [-1, 90]])('a target 1 m inside longitude 180 with the eye %i m east has heading %i', (dx, heading) => {
    const mapper = resolveLocalToLonLat({ kind: 'projected', epsg: 32660, name: 'WGS 84 / UTM zone 60N', linearUnit: 'metre', linearUnitToMetres: 1 } as never, [833900, 0, 0]);
    if (!mapper.ok) throw new Error(mapper.reason);
    const kml = buildKml(input({ annotations: [], measurements: [], viewpoints: [{ name: 'V', position: [dx, 0, 10], target: [0, 0, 0] }], toLonLat: mapper.map }));
    expect(Number(/<heading>(.*?)<\/heading>/.exec(kml)![1])).toBeCloseTo(heading, 0);
  });

  describe('beside longitude 180 in a projection that wraps the longitude', () => {
    /** A view from `dx` map units east of the target, which lies at `lon`, `lat`. */
    const angles = (epsg: number, lon: number, lat: number, dx: number) => {
      const [x, y] = proj4(epsgToProj4(epsg)!).forward([lon, lat]);
      const mapper = resolveLocalToLonLat({ kind: 'projected', epsg, name: `EPSG:${epsg}`, linearUnit: 'metre', linearUnitToMetres: 1 } as never, [x!, y!, 0]);
      if (!mapper.ok) throw new Error(mapper.reason);
      const kml = buildKml(input({ annotations: [], measurements: [], viewpoints: [{ name: 'V', position: [dx, 0, 10], target: [0, 0, 0] }], toLonLat: mapper.map }));
      const read = (tag: string): number => Number(new RegExp(`<${tag}>(.*?)</${tag}>`).exec(kml)![1]);
      return { heading: read('heading'), tilt: read('tilt'), range: read('range') };
    };

    it.each([
      [3857, 179.99999, 1, 0.5, 270], [3857, -179.99999, 1, -0.5, 90],
      [2193, 179.99999, -40, 0.5, 270], [2193, -179.99999, -40, -0.5, 90],
    ])('EPSG:%i, target at %f, %f with the eye %f units east has heading %i', (epsg, lon, lat, dx, heading) => {
      // Grid north of EPSG:2193 is 4.5 degrees from true north there.
      expect(Math.abs(angles(epsg, lon, lat, dx).heading - heading)).toBeLessThan(5);
    });

    it.each([[3857, 1], [2193, -40]])('EPSG:%i: an eye across the meridian keeps its heading, tilt and range', (epsg, lat) => {
      const across = angles(epsg, 179.99999, lat, 50);
      const inland = angles(epsg, 179.9, lat, 50);
      expect(across.heading).toBeCloseTo(inland.heading, 0);
      expect(across.tilt).toBeCloseTo(inland.tilt, 0);
      expect(across.range).toBeCloseTo(inland.range, 0);
    });
  });

  it('a step that leaves the range on both sides falls back to the eye-to-target offset', () => {
    const toLonLatNarrow = ([x, y, z]: readonly [number, number, number]): [number, number, number] => {
      if (Math.abs(x) > 20) throw new Error('outside');
      return [x / 111_320, y / 111_320, z];
    };
    const kml = buildKml(input({ annotations: [], measurements: [], viewpoints: [{ name: 'V', position: [-10, 0, 10], target: [0, 0, 0] }], toLonLat: toLonLatNarrow }));
    expect(kml).toContain('<heading>90</heading>');
  });

  it('heights in feet over metres horizontally are converted', () => {
    expect(angles(32612, -111, 40, [0, -100, 100 / 0.3048], [0, 0, 0], { verticalUnitToMetres: 0.3048 }).tilt).toBe(45);
  });

  describe('the range is the eye-to-target distance in metres', () => {
    const range = (position: [number, number, number], over: Partial<KmlExportInput> = {}) => {
      const metresPerDegree = 111_320;
      const kml = buildKml(input({
        annotations: [], measurements: [], viewpoints: [{ name: 'V', position, target: [0, 0, 0] }],
        toLonLat: ([x, y, z]) => [10 + x / metresPerDegree, y / metresPerDegree, z], ...over,
      }));
      return Number(/<range>(.*?)<\/range>/.exec(kml)![1]);
    };

    it('combines the plan distance and the height difference', () => {
      // 300 across and 400 up: 500, within the 1 % the length of a degree varies.
      expect(Math.abs(range([300, 0, 400]) - 500)).toBeLessThan(3);
    });

    it('converts heights in feet', () => {
      expect(range([0, 0, 1000], { verticalUnitToMetres: 0.3048 })).toBeCloseTo(304.8, 6);
      expect(range([0, 0, 1000], { unitToMetres: 0.3048 })).toBeCloseTo(304.8, 6);
    });

    it('is a number when the vertical unit cannot be read, and at least 1 m', () => {
      expect(range([0, 0, 1000], { verticalUnitToMetres: Number.NaN, verticalScaleInvalid: true })).toBe(1000);
      expect(range([0, 0, 0])).toBe(1);
    });
  });

  it('a scan in longitude and latitude', () => {
    const kml = buildKml(input({
      annotations: [], measurements: [], geographic: true, toLonLat: (p) => [10 + p[0], 60 + p[1], p[2]],
      viewpoints: [{ name: 'V', position: [-0.002, -0.001, 0], target: [0, 0, 0] }],
    }));
    // At 60 degrees north a degree of longitude is half as long as one of latitude.
    expect(Number(/<heading>(.*?)<\/heading>/.exec(kml)![1])).toBeCloseTo(45, 0);
    expect(kml).toContain('<tilt>90</tilt>');
  });
});

describe('buildKml — polygon styling', () => {
  // A <Polygon> with no <PolyStyle> is drawn with the reader's default, which in
  // Google Earth is an opaque white fill that hides the map. The export declares
  // its own outline plus a translucent fill instead.
  it('an area polygon references a declared, non-opaque style', () => {
    const kml = buildKml(input({ annotations: [], viewpoints: [], measurements: [area], verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    expect(count(kml, '<Style id="olv-area">')).toBe(1);
    expect(kml).toContain('<styleUrl>#olv-area</styleUrl>');
    // aabbggrr: the fill's alpha byte is 0x26, not the 0xff of an opaque fill.
    expect(kml).toContain('<PolyStyle><color>26f8bd38</color>');
    expect(kml).not.toContain('ffffffff');
  });

  it('a points-and-lines export declares no unused polygon style', () => {
    const kml = buildKml(input({ annotations: [annotation()], viewpoints: [], measurements: [polyline] }));
    expect(kml).not.toContain('<Style id="olv-area">');
    expect(kml).not.toContain('<styleUrl>');
  });
});

describe('buildKml — measured values', () => {
  it('reports metres, scaling render units by unitToMetres (foot scan)', () => {
    // polyline render-unit length = 10 + 10 = 20; at 0.3048 m/unit → 6.096 m.
    const kml = buildKml(
      input({ annotations: [], viewpoints: [], measurements: [polyline], unitToMetres: 0.3048 }),
    );
    expect(kml).toContain('length_m=6.096');
  });

  it('reports raw metres for a metric scan (unitToMetres = 1)', () => {
    const kml = buildKml(input({ annotations: [], viewpoints: [], measurements: [polyline], verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    expect(kml).toContain('length_m=20');
  });
});

describe('buildKml: a scan whose unit is not verified', () => {
  const volume = {
    ...area, id: 'v', kind: 'volume', points: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]],
    volume: { cut: 2, fill: 10, net: 8, referenceZ: 0, footprintArea: 100, pointsInPolygon: 100, densityNative: 1, confidence: 'medium' },
  } as unknown as Measurement;
  const written = (over: Partial<KmlExportInput>): string => buildKml(input({ annotations: [], viewpoints: [], measurements: [volume], unitLabel: 'source units (scale unverified)', ...over }));

  it('names the figures by their source-unit keys', () => {
    const kml = written({ unitsVerified: false });
    expect(kml).toContain('area_source2=100, cut_source3=2, fill_source3=10, net_source3=8');
    expect(kml).not.toMatch(/_m[23]?\b/);
  });

  it('names the figures that are not resolved by the same keys', () => {
    const kml = written({ unitsVerified: false, positionSteps: () => ({ x: 50, y: 50, z: 50 }) });
    expect(kml).toMatch(/area_source2, cut_source3, fill_source3, net_source3 not resolved/);
    expect(kml).not.toMatch(/_m[23]?\b/);
  });

  it('keeps the source values when a height factor is known', () => {
    expect(written({ unitsVerified: false, verticalUnitToMetres: 0.3048 })).toContain('cut_source3=2,');
  });

  it('keeps the metre keys when the unit is verified', () => {
    expect(written({ unitsVerified: true, unitLabel: 'm' })).toContain('Measured (m): area_m2=100, cut_m3=2');
  });
});

describe('buildKml — escaping', () => {
  it('escapes & < > " in a title', () => {
    const hostile = 'A & B < C > D "E"';
    const kml = buildKml(
      input({
        annotations: [annotation({ title: hostile })],
        measurements: [],
        viewpoints: [],
      }),
    );
    expect(kml).toContain('A &amp; B &lt; C &gt; D &quot;E&quot;');
    expect(kml).not.toContain('<name>A & B');
  });
});

describe('buildKml — XML 1.0 illegal characters', () => {
  it('strips control characters a strict parser would reject, keeping tab, newline and CR', () => {
    const dirty = 'A\u0000B\u0008C\u000BD\u000CE\u001FF\uFFFEG\uFFFFH\tI';
    const kml = buildKml(
      input({ annotations: [annotation({ title: dirty })], measurements: [], viewpoints: [] }),
    );
    expect(kml).toContain('ABCDEFGH\tI');
    // eslint-disable-next-line no-control-regex
    expect(kml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
  });
});

describe('buildKml — empty input', () => {
  it('produces a minimal valid kml/Document with no placemarks', () => {
    const kml = buildKml(
      input({ annotations: [], measurements: [], viewpoints: [], crsName: null }),
    );
    expect(kml).toContain('<kml xmlns="http://www.opengis.net/kml/2.2">');
    expect(kml).toContain('<Document>');
    expect(kml).toContain('</Document>');
    expect(kml.trimEnd().endsWith('</kml>')).toBe(true);
    expect(count(kml, '<Placemark>')).toBe(0);
    // The caveat still rides along in the Document description.
    expect(count(kml, '<description>')).toBe(1);
    expect(kml).toContain(CAVEAT);
    expect(kml).toContain('unknown CRS');
  });
});

/**
 * A KML <coordinates> element is geographic by specification, so a value the
 * exporter cannot express as a real longitude/latitude has no honest
 * representation. Substituting '0' placed the feature at 0°N 0°E — Null Island,
 * in the Gulf of Guinea — which reads as a successful export of a real place.
 *
 * The sibling defect (the mapper returning raw easting/northing when conversion
 * failed) was closed separately; this is the same class one layer down, where
 * the number is already non-finite by the time it reaches formatting.
 */
describe('buildKml — a coordinate it cannot express is refused', () => {
  const nonFinite = (bad: number) => (): [number, number, number] => [bad, 40, 100];

  it('refuses NaN rather than writing 0,0', () => {
    expect(() => buildKml(input({ toLonLat: nonFinite(NaN) }))).toThrow(/coordinate/i);
  });

  it('refuses Infinity', () => {
    expect(() => buildKml(input({ toLonLat: nonFinite(Infinity) }))).toThrow(/coordinate/i);
  });

  it('never emits the Null Island coordinate for a bad input', () => {
    let text = '';
    try {
      text = buildKml(input({ toLonLat: nonFinite(NaN) }));
    } catch {
      text = '';
    }
    expect(text).not.toContain('0,0,');
  });

  it('still builds normally when every coordinate is finite', () => {
    expect(buildKml(input())).toContain('<kml');
  });

  it('refuses a longitude outside the geographic domain', () => {
    // An easting that slipped through as a longitude is finite but impossible;
    // the domain check is what catches that shape.
    expect(() => buildKml(input({ toLonLat: () => [500000, 40, 0] }))).toThrow(/longitude/i);
  });

  it('refuses a latitude outside the geographic domain', () => {
    expect(() => buildKml(input({ toLonLat: () => [-111, 4400000, 0] }))).toThrow(/latitude/i);
  });
});

/**
 * KML geometries must state how their altitude is treated.
 *
 * With no `<altitudeMode>` a reader applies the default — `clampToGround` —
 * and the altitude in `<coordinates>` is silently discarded onto whatever
 * terrain the viewer happens to have. Nothing told the reader the heights
 * were dropped. And `absolute` is a specific claim: metres above sea level.
 * Claiming it for an undeclared datum, or for heights in feet, places every
 * feature at a height it does not have.
 */
describe('KML altitude mode', () => {
  it('claims absolute only for a declared metric vertical datum', () => {
    expect(kmlAltitudeMode('EPSG:5773', 1).mode).toBe('absolute');
    // This line used to assert that an UNDECLARED vertical unit still counted
    // as metres. It encoded the defect: absence of a unit is not evidence of
    // one, and the value can arrive via a path that substitutes the
    // horizontal factor.
    expect(kmlAltitudeMode('EPSG:5703', undefined).mode).toBe('clampToGround');
  });

  it('clamps when no vertical datum is declared', () => {
    expect(kmlAltitudeMode(null, 1).mode).toBe('clampToGround');
    expect(kmlAltitudeMode(undefined, 1).mode).toBe('clampToGround');
    expect(kmlAltitudeMode('   ', 1).mode).toBe('clampToGround');
  });

  it('clamps when the vertical unit is not metres', () => {
    // KML absolute altitude is defined in metres; a foot height written as
    // absolute is out by a factor of three.
    expect(kmlAltitudeMode('EPSG:6360', 0.3048).mode).toBe('clampToGround');
  });

  it('always explains the treatment in words', () => {
    expect(kmlAltitudeMode(null, 1).reason).toMatch(/no vertical datum|not authoritative/i);
    expect(kmlAltitudeMode('EPSG:6360', 0.3048).reason).toMatch(/metres/i);
    expect(kmlAltitudeMode('EPSG:5773', 1).reason).toContain('EPSG:5773');
  });
});

describe('KML viewpoint follows the same altitude policy', () => {
  it('does not claim absolute for the camera when the features are clamped', () => {
    // A file whose measurements are clamped because the vertical reference is
    // unproven must not place its camera on a sea-level altitude.
    const clamped = buildKml(input({ verticalDatum: null }));
    const declared = buildKml(input({ verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    if (clamped.includes('<LookAt>')) {
      expect(clamped.split('<LookAt>')[1]).toContain('clampToGround');
      expect(declared.split('<LookAt>')[1]).toContain('absolute');
    }
    // Geometry and camera must never disagree about the same file.
    expect(clamped).not.toContain('<altitudeMode>absolute</altitudeMode>');
  });
});

/**
 * `absolute` is a claim about MEAN SEA LEVEL, not about "a datum exists".
 *
 * The gate used to be "some vertical datum string is present AND the unit
 * factor is 1", which a WGS 84 ellipsoidal height passes — and an ellipsoidal
 * height is not a sea-level height, it differs from one by the geoid
 * separation, tens of metres in places. A depth axis passes the same gate and
 * is sign-flipped on top of that. Only a recognised metric orthometric
 * reference may be claimed, and everything else must not merely be labelled
 * clamped: the unproven altitude must not be written into the geometry at all.
 */
describe('KML altitude — only proven sea-level heights are claimed', () => {
  it('claims absolute only for the EGM96 geoid KML is defined against', () => {
    expect(kmlAltitudeMode('EPSG:5773', 1).mode).toBe('absolute');
  });

  it('clamps other metric orthometric heights: no conversion to EGM96 is applied', () => {
    for (const d of ['EPSG:5703', 'NAVD88', 'EPSG:5714', 'EPSG:3855']) {
      const r = kmlAltitudeMode(d, 1);
      expect(r.mode).toBe('clampToGround');
      expect(r.reason).toMatch(/EGM96/);
      expect(r.reason).toMatch(/no conversion/);
    }
  });

  it('keeps the source elevation, unit and datum in the description when it clamps', () => {
    const kml = buildKml(input({ annotations: [annotation()], measurements: [], viewpoints: [], verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1 }));
    expect(kml).toContain('<altitudeMode>clampToGround</altitudeMode>');
    expect(kml).not.toContain('<altitudeMode>absolute</altitudeMode>');
    expect(kml).toMatch(/Source elevation: 3 .*vertical datum: EPSG:5703/);
  });

  it('does NOT claim absolute for a WGS 84 ellipsoidal height', () => {
    expect(kmlAltitudeMode('EPSG:4979', 1).mode).toBe('clampToGround');
  });

  it('does NOT claim absolute for a depth axis', () => {
    expect(kmlAltitudeMode('EPSG:5715', 1).mode).toBe('clampToGround');
  });

  it('does NOT claim absolute for an unrecognised datum label', () => {
    expect(kmlAltitudeMode('Site benchmark A', 1).mode).toBe('clampToGround');
  });

  it('omits the third ordinate entirely when the vertical reference is unproven', () => {
    const kml = buildKml(input({ verticalDatum: null }));
    expect(kml).toContain('<altitudeMode>clampToGround</altitudeMode>');
    // 2D geometry: "lon,lat" pairs only, never a third ordinate.
    for (const m of kml.matchAll(/<coordinates>([^<]*)<\/coordinates>/g)) {
      for (const tuple of m[1].split(' ')) {
        expect(tuple.split(',')).toHaveLength(2);
      }
    }
  });

  it('keeps the third ordinate only for a EGM96 geoid height', () => {
    const kml = buildKml(input({ verticalDatum: 'EPSG:5773', verticalUnitToMetres: 1 }));
    expect(kml).toContain('<altitudeMode>absolute</altitudeMode>');
    expect(kml).toContain('<coordinates>101,52,3</coordinates>');
  });

  it('discloses the source elevation with its unit and datum in every description', () => {
    const undeclared = buildKml(input({ verticalDatum: null }));
    expect(undeclared).toMatch(/Source elevation/);
    expect(undeclared).toMatch(/undeclared/i);

    const feet = buildKml(input({ verticalDatum: 'EPSG:6360', verticalUnitToMetres: 0.3048 }));
    expect(feet).toMatch(/Source elevation/);
    expect(feet).toContain('0.3048');
    expect(feet).toContain('EPSG:6360');

    const ortho = buildKml(input({ verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1 }));
    expect(ortho).toMatch(/Source elevation/);
    expect(ortho).toContain('EPSG:5703');
  });
});

/**
 * An unstated vertical unit is not a metre.
 *
 * `metric` read `verticalUnitToMetres === undefined || ≈1`, so a source that
 * declared a recognised orthometric datum but never declared its vertical UNIT
 * satisfied it and was written as absolute metres above sea level. Absence of
 * a unit is not evidence of metres — and the value reaching this function came
 * through a path that falls back to the HORIZONTAL factor, so a foot-based
 * scan could arrive looking metric.
 *
 * Fail closed: the unit must be present, finite and one.
 */
describe('KML absolute requires a stated metric vertical unit', () => {
  it('refuses absolute when the vertical unit is undeclared', () => {
    expect(kmlAltitudeMode('EPSG:5703', undefined).mode).toBe('clampToGround');
  });

  it('refuses absolute for a non-finite or absurd unit', () => {
    expect(kmlAltitudeMode('EPSG:5703', Number.NaN).mode).toBe('clampToGround');
    expect(kmlAltitudeMode('EPSG:5703', 0).mode).toBe('clampToGround');
  });

  it('still allows absolute when metres are explicitly stated', () => {
    expect(kmlAltitudeMode('EPSG:5773', 1).mode).toBe('absolute');
  });

  it('says the unit was the reason, not the datum', () => {
    expect(kmlAltitudeMode('EPSG:5703', undefined).reason).toMatch(/unit/i);
  });
});

/**
 * An unknown vertical scale must not become "metres" in the description.
 *
 * The altitude MODE already fails closed for an undeclared unit — geometry
 * goes 2D and clamps. But the description that discloses the omitted height
 * ran `f === undefined || ≈1 ? 'metres' : ...`, so the very case where the
 * scale is unknown printed "Source elevation: 12.5 metres". The geometry was
 * honest and the prose beside it was not, which is worse than either alone:
 * a reader takes the number and the unit together.
 */
describe('KML description never invents a vertical unit', () => {
  it('says the scale is unknown when it is', () => {
    const kml = buildKml(input({ verticalDatum: 'EPSG:5703', verticalUnitToMetres: undefined }));
    expect(kml).toMatch(/scale unknown/i);
    // Scoped to the elevation clause itself. The clamp REASON legitimately
    // says "absolute altitude is defined in metres", and a looser pattern
    // reached across into it — the test would have failed on correct code.
    const clause = /Source elevation:[^.]*\./i.exec(kml)?.[0] ?? '';
    expect(clause).not.toMatch(/\bmetres\b/i);
  });

  it('says metres only when metres are stated', () => {
    const kml = buildKml(input({ verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1 }));
    expect(kml).toMatch(/Source elevation:[^<]*metres/i);
  });

  it('states the conversion factor for a non-metre unit', () => {
    const kml = buildKml(input({ verticalDatum: 'EPSG:6360', verticalUnitToMetres: 0.3048 }));
    expect(kml).toMatch(/1 unit = 0\.3048 m/);
  });
});

/**
 * Google Earth and other readers render <description> as HTML. A note is user
 * text, so after XML decoding it must still carry no markup of its own.
 */
describe('KML description is inert HTML', () => {
  const xmlDecode = (s: string): string =>
    s
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&');

  it('an apostrophe decodes to an HTML 4 reference, not &apos;', () => {
    const kml = buildKml(input({ annotations: [annotation({ note: "the surveyor's mark" })], measurements: [], viewpoints: [] }));
    const descriptions = [...kml.matchAll(/<description>([\s\S]*?)<\/description>/g)].map((m) => xmlDecode(m[1]));
    const placemark = descriptions.find((d) => d.includes('surveyor'));
    expect(placemark).toContain('surveyor&#39;s mark');
    expect(placemark).not.toContain('&apos;');
  });

  it('a note holding a tag decodes to escaped text, with only <br> line breaks', () => {
    const kml = buildKml(
      input({
        annotations: [annotation({ note: '<img src=x onerror=alert(1)>\nsecond line & "quoted"' })],
        measurements: [],
        viewpoints: [],
      }),
    );
    const descriptions = [...kml.matchAll(/<description>([\s\S]*?)<\/description>/g)].map((m) => xmlDecode(m[1]));
    const placemark = descriptions.find((d) => d.includes('onerror'));
    expect(placemark).toBeDefined();
    expect(placemark).not.toMatch(/<img/i);
    expect(placemark).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(placemark).toContain('<br>second line &amp; &quot;quoted&quot;');
    for (const d of descriptions) expect(d.replaceAll('<br>', '')).not.toMatch(/</);
  });
});
