/**
 * exportWriters.test.ts — GeoJSON / SVG / DXF serialisers.
 */

import { describe, it, expect } from 'vitest';
import { toGeoJSON, geojsonString } from '../src/terrain/contour/geojsonContours';
import { svgContours } from '../src/terrain/contour/svgContours';
import { svgContoursStyled } from '../src/terrain/contour/svgContoursStyled';
import { sheetTokens } from '../src/export/sheetKit/tokens';
import { dxfContours } from '../src/terrain/contour/dxfContours';
import type {
  ContourFeature,
  ContourFeatureModel,
} from '../src/terrain/contour/contourFeatureModel';
import type { ExportProvenance } from '../src/terrain/export/exportProvenance';

/** A complete provenance fixture, the shared object every export stamps. */
const PROV: ExportProvenance = {
  software: 'OpenLiDARViewer',
  softwareVersion: '9.9.9',
  build: '9.9.9 (testtest) · test · built 1970-01-01T00:00:00.000Z',
  metricVersion: 'v0.4.1',
  generated: '2026-06-05T00:00:00.000Z',
  source: 'site',
  horizontalCrs: 'EPSG:32610',
  crsKnown: true,
  verticalDatum: 'EPSG:5703',
  datumKnown: true,
  coverageMode: 'full',
  gridExtent: 'full', analysedBasis: null, analysedBasisLine: 'unknown', sourceInterpretation: { interpretationLevel: 'not-recorded', dataBasis: 'unknown' }, sourceSha256: null, sourceSha256Note: 'not recorded by this export path', analysisInputSha256: null, crsOrigin: { source: 'unknown', name: 'unknown', epsg: 'unknown', verticalDatum: 'unknown', verticalSource: 'unknown' },
  contourIntervalM: 1,
  contourRequestedIntervalM: null,
  contourStyle: 'smooth',
  contourStyleLabel: 'Smooth',
  contourMethod: null, contourGeneralizeToleranceCells: null, deliverablePurpose: null,
  surfaceQuality: 'Good',
  exportReadiness: 'Ready',
  exportReason: '',
  accuracy: { rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, usgsDensityReferenceFloor: 'QL2' },
  complexity: null,
  pointDensityPerM2: 4.2,
  measuredCells: 90,
  totalCells: 100,
  classScope: null,
  warnings: [],
  notSurveyGrade: 'Suitability: not survey-grade unless validated against ground-truth control.',
  exportPermit: null,
};

function feat(
  grade: ContourFeature['grade'],
  coordinates: Array<[number, number]>,
  value = 10,
  isIndex = false,
  closed = false,
  provBits?: number,
): ContourFeature {
  return { value, isIndex, grade, meanConfidence: grade === 'solid' ? 90 : 40, closed, coordinates, provBits };
}

function model(features: ContourFeature[], crs: string | null = 'EPSG:32610'): ContourFeatureModel {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const f of features)
    for (const [x, y] of f.coordinates) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  return {
    features,
    crs,
    verticalUnitToMetres: 1,
    verticalDatum: 'EPSG:5703',
    intervalM: 1,
    contourStyle: 'smooth',
    bbox: features.length ? { minX, minY, maxX, maxY } : null,
    interpolatedFraction: 0.2,
    coverageMode: 'full',
    warnings: ['CRS unknown — test'],
  };
}

describe('toGeoJSON', () => {
  it('exports the pooled run score as presentationSupport, not meanConfidence', () => {
    const gj = toGeoJSON(model([feat('solid', [[0, 0], [1, 1]], 10, true)])) as any;
    const p = gj.features[0].properties;
    expect(p.presentationSupport).toBe(90);
    expect('meanConfidence' in p).toBe(false);
  });

  const m = model([
    feat('solid', [[0, 0], [1, 1]], 10, true, false, 1 /* PROV_M: measured */),
    feat('dashed', [[1, 1], [2, 1]], 11, false, false, 2 /* PROV_I: interpolated */),
  ]);

  it('produces a valid FeatureCollection with per-run properties', () => {
    const gj = toGeoJSON(m) as any;
    expect(gj.type).toBe('FeatureCollection');
    expect(gj.features).toHaveLength(2);
    expect(gj.features[0].geometry.type).toBe('LineString');
    // Elevation rides in the coordinate Z (3D position), not only the property,
    // so 3D-aware GIS/CAD don't import the contours flat at Z=0.
    expect(gj.features[0].geometry.coordinates[0]).toEqual([0, 0, 10]);
    expect(gj.features[1].geometry.coordinates[0]).toEqual([1, 1, 11]);
    expect(gj.features[0].properties.elevation).toBe(10);
    expect(gj.features[0].properties.index).toBe(true);
    expect(gj.features[1].properties.grade).toBe('dashed');
    // Source PROVENANCE comes from typed evidence (the DTM cell states carried
    // through the pipeline), NOT from the display grade. The fabricated
    // `evidenceGrade` field is gone.
    expect(gj.features[0].properties.evidenceGrade).toBeUndefined();
    expect(gj.features[0].properties.provenance).toBe('measured');
    expect(gj.features[1].properties.provenance).toBe('interpolated');
    expect(gj.features[0].properties.interval).toBe(1);
    expect(gj.features[0].properties.coverageMode).toBe('full');
  });

  it('fails closed: a solid-grade feature carrying NO evidence serializes provenance as unavailable, not measured', () => {
    // The defect was reading provenance off stroke style. A solid line with no
    // typed evidence must NOT become "measured" — it is unavailable.
    const gj = toGeoJSON(model([feat('solid', [[0, 0], [1, 1]], 10, true)])) as any;
    expect(gj.features[0].properties.grade).toBe('solid');
    expect(gj.features[0].properties.provenance).toBe('unavailable');
    expect(gj.metadata.coverageMode).toBe('full');
    expect(Array.isArray(gj.metadata.warnings)).toBe(true);
  });

  it('emits the legacy CRS member as an OGC URN', () => {
    const gj = toGeoJSON(m) as any;
    expect(gj.crs.properties.name).toBe('urn:ogc:def:crs:EPSG::32610');
  });

  it('omits the CRS member and the file stays valid JSON when CRS unknown', () => {
    const gj = toGeoJSON(model([feat('solid', [[0, 0], [1, 0]])], null)) as any;
    expect(gj.crs).toBeUndefined();
    expect(() => JSON.parse(geojsonString(model([feat('solid', [[0, 0], [1, 0]])], null)))).not.toThrow();
  });

  it('carries the not-survey-grade provenance', () => {
    const gj = toGeoJSON(m) as any;
    expect(String(gj.metadata.notSurveyGrade)).toMatch(/not survey-grade/i);
  });

  it('merges the unified provenance into metadata as a superset (no regression)', () => {
    const gj = toGeoJSON(m, PROV) as any;
    // Existing model-derived keys are preserved.
    expect(gj.metadata.contourStyle).toBe('smooth');
    expect(gj.metadata.coverageMode).toBe('full');
    expect(Array.isArray(gj.metadata.warnings)).toBe(true);
    // The unified provenance adds the fields the file used to lack.
    expect(gj.metadata.horizontalCrs).toBe('EPSG:32610');
    expect(gj.metadata.verticalDatum).toBe('EPSG:5703');
    expect(gj.metadata.softwareVersion).toBe('9.9.9');
    expect(gj.metadata.metricVersion).toBe('v0.4.1');
    expect(gj.metadata.exportReadiness).toBe('Ready');
    expect(gj.metadata.surfaceQuality).toBe('Good');
    expect(gj.metadata.accuracy.usgsDensityReferenceFloor).toBe('QL2');
    expect(gj.metadata.generated).toBe('2026-06-05T00:00:00.000Z');
  });
});

describe('svgContours', () => {
  it('renders paths and dashes the uncertain runs', () => {
    const svg = svgContours(
      model([feat('solid', [[0, 0], [10, 0]], 10, true), feat('dashed', [[0, 5], [10, 5]], 11)]),
    );
    expect(svg).toMatch(/<svg/);
    expect(svg).toMatch(/viewBox=/);
    expect(svg.match(/<path/g) || []).toHaveLength(2);
    expect(svg).toMatch(/stroke-dasharray/); // the dashed feature
    expect(svg).toMatch(/data-elevation="10"/);
  });

  it('returns a tiny placeholder SVG for an empty model', () => {
    const svg = svgContours(model([]));
    expect(svg).toMatch(/<svg/);
    expect(svg).not.toMatch(/<path/);
  });

  it('stamps the unified provenance in a <metadata> block when supplied', () => {
    const svg = svgContours(
      model([feat('solid', [[0, 0], [10, 0]], 10, true)]),
      { provenance: PROV },
    );
    expect(svg).toMatch(/<metadata>/);
    expect(svg).toMatch(/Horizontal CRS\s+EPSG:32610/);
    expect(svg).toMatch(/Export readiness\s+Ready/);
    expect(svg).toMatch(/Software\s+OpenLiDARViewer 9\.9\.9/);
    expect(svg).toMatch(/not survey-grade/i);
  });

  it('keeps the provenance comment well-formed when a source name holds "--"', () => {
    // XML forbids "--" inside a comment and a comment ending in "-".
    const svg = svgContours(model([feat('solid', [[0, 0], [10, 0]], 10, true)]), {
      provenance: { ...PROV, source: 'site--a---b-' },
    });
    const bodies = [...svg.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).not.toContain('--');
      expect(body.endsWith('-')).toBe(false);
    }
    // The first "-->" closes the metadata comment, so nothing leaks out of it.
    expect(svg).toMatch(/<metadata><!--[\s\S]*?--><\/metadata>/);
    expect(svg).toContain('site- -a- - -b-');
  });

  it('drops XML-illegal control characters from the title and provenance in every SVG style', () => {
    // XML 1.0 forbids these code points even when escaped, so one stray byte in
    // a CRS name or a source label would make the whole SVG unreadable.
    const prov = { ...PROV, source: 'site\u0001a', horizontalCrs: 'WGS 84\u001b / UTM\uffff', verticalDatum: 'NAVD88\u000b' };
    const m = model([feat('solid', [[0, 0], [10, 0]], 10, true)], 'WGS 84\u001b / UTM\uffff');
    const outputs = [
      svgContours(m, { provenance: prov }),
      svgContoursStyled(m, { tokens: sheetTokens('light'), provenance: prov }),
      svgContoursStyled(m, { tokens: sheetTokens('dark'), provenance: prov }),
    ];
    for (const svg of outputs) {
      expect(svg).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
      expect(svg).toContain('sitea');
      expect(svg).toContain('WGS 84 / UTM');
      for (const body of [...svg.matchAll(/<!--([\s\S]*?)-->/g)].map((x) => x[1])) {
        expect(body).not.toContain('--');
      }
    }
  });

  it('labels the vertical RMSEz in metres even on a feet-unit sheet', () => {
    // rmseZM is metre-denominated (the *M contract; holdoutRmse scales by
    // verticalUnitToMetres), while unitLabel is the sheet's linear unit. A
    // foot-CRS sheet stamping "0.10 ft" on a 0.10 m figure overstates the
    // accuracy 3.28× — the title block must say metres.
    const svg = svgContours(model([feat('solid', [[0, 0], [10, 0]], 10, true)]), {
      provenance: {
        ...PROV,
        accuracy: { rmseZM: 0.1, nvaM: 0.2, vvaM: 0.3, usgsDensityReferenceFloor: 'QL2' },
      },
      unitLabel: 'ft',
    });
    expect(svg).toContain('Random hold-out RMSEz: 0.10 m');
    expect(svg).not.toContain('Random hold-out RMSEz: 0.10 ft');
  });

  it('flips Y so larger world-Y maps nearer the top (smaller svg-Y)', () => {
    // Two horizontal lines at world y=0 and y=10. North-up means the y=10
    // line renders at a SMALLER svg-Y (nearer the top) than the y=0 line.
    const svg = svgContours(
      model([feat('solid', [[0, 0], [10, 0]]), feat('solid', [[0, 10], [10, 10]])]),
      { padding: 0 },
    );
    // Collect the start-Y of each contour <path> M command (skip marginalia).
    const ys = [...svg.matchAll(/<path d="M[\d.]+ ([\d.]+)/g)].map((m) => parseFloat(m[1]));
    expect(ys).toHaveLength(2);
    const [yAtWorld0, yAtWorld10] = ys; // features emitted in input order
    expect(yAtWorld10).toBeLessThan(yAtWorld0);
  });
});

describe('dxfContours', () => {
  const m = model([
    feat('solid', [[0, 0], [1, 0], [1, 1]], 10, true, false),
    feat('gap', [[0, 5], [5, 5]], 12),
    feat('solid', [[0, 0], [2, 0], [2, 2], [0, 2]], 5, false, true),
  ]);
  const dxf = dxfContours(m);

  it('is a well-formed minimal DXF (a 999 provenance comment then SECTION)', () => {
    // Leads with a group-code-999 comment (ignored by CAD readers) naming the
    // contour shape style, immediately followed by the first SECTION.
    expect(dxf).toMatch(/^(999\n[^\n]*\n)+0\nSECTION/);
    expect(dxf).toMatch(/\nENTITIES\n/);
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });

  it('stamps the contour shape style in a 999 comment', () => {
    expect(dxf).toMatch(/999\nOpenLiDARViewer contour style: Smooth/);
  });

  it('defines the honesty layers and routes features to them', () => {
    expect(dxf).toMatch(/CONTOUR_INDEX/);
    expect(dxf).toMatch(/CONTOUR_INTER/);
    expect(dxf).toMatch(/CONTOUR_UNCERTAIN/);
  });

  it('carries elevation as group code 38 and vertex count as 90', () => {
    expect(dxf).toMatch(/\n38\n10\n/); // elevation 10 on the index feature
    expect(dxf).toMatch(/\n90\n3\n/); // 3-vertex feature
  });

  it('marks the closed ring with the closed flag (70=1)', () => {
    // The 4-vertex closed ring at elevation 5.
    expect(dxf).toMatch(/LWPOLYLINE/);
    expect(dxf).toMatch(/\n90\n4\n70\n1\n38\n5\n/);
  });

  it('emits the unified provenance as leading 999 comments when supplied', () => {
    const withProv = dxfContours(m, PROV);
    // Same provenance lines every other export carries, as 999 comments.
    expect(withProv).toMatch(/999\nSoftware\s+OpenLiDARViewer 9\.9\.9/);
    expect(withProv).toMatch(/999\nHorizontal CRS\s+EPSG:32610/);
    expect(withProv).toMatch(/999\nExport readiness\s+Ready/);
    expect(withProv).toMatch(/999\nNote\s+.*not survey-grade/i);
    // Still a well-formed DXF: comments precede the first SECTION.
    expect(withProv).toMatch(/999\nNote[\s\S]*0\nSECTION/);
    expect(withProv.trimEnd().endsWith('EOF')).toBe(true);
  });
});

/**
 * Every writer carries the run's basis: measured, sparse (measured-only ground
 * below the solid threshold), interpolated, gap, or unavailable. A dashed line
 * is not by itself interpolated.
 */
describe('contour basis in every writer', () => {
  const M = 1;
  const I = 2;
  const split = model([
    feat('solid', [[0, 0], [10, 0]], 10, false, false, M),
    feat('dashed', [[0, 2], [10, 2]], 11, false, false, M),
    feat('dashed', [[0, 4], [10, 4]], 12, false, false, M | I),
    feat('gap', [[0, 6], [10, 6]], 13, false, false, I),
    feat('dashed', [[0, 8], [10, 8]], 14),
  ]);

  it('GeoJSON: a basis per feature, and the split shares beside the unchanged non-solid share', () => {
    const gj = toGeoJSON(split) as any;
    expect(gj.features.map((f: any) => f.properties.basis)).toEqual(['measured', 'sparse', 'interpolated', 'gap', 'unavailable']);
    // Provenance stays the raw union; the sparse run is measured ground.
    expect(gj.features[1].properties.provenance).toBe('measured');
    expect(gj.features[1].properties.grade).toBe('dashed');
    // The fixture's own non-solid figure is carried as it was.
    expect(gj.metadata.interpolatedFraction).toBe(0.2);
    expect(gj.metadata.interpolatedLengthFraction).toBe(0.2);
    expect(gj.metadata.sparseLengthFraction).toBe(0.2);
    expect(gj.metadata.gapLengthFraction).toBe(0.2);
    expect(gj.metadata.lengthFractionNote).toMatch(/interpolatedFraction is everything below the solid threshold/);
  });

  it('GeoJSON (RFC 7946): the basis survives the lon/lat writer', async () => {
    const { toGeoJSONWgs84 } = await import('../src/terrain/contour/geojsonContours');
    const gj = toGeoJSONWgs84(split, ([x, y, z]) => [x / 1e5, y / 1e5, z]) as any;
    expect(gj.features.map((f: any) => f.properties.basis)).toEqual(['measured', 'sparse', 'interpolated', 'gap', 'unavailable']);
  });

  it('SVG: a data-basis per path, sparse ground continuous and lighter, interpolated dashed', () => {
    const svg = svgContours(split);
    const paths = [...svg.matchAll(/<path [^>]*>/g)].map((m) => m[0]);
    expect(paths.map((p) => p.match(/data-basis="(\w+)"/)?.[1])).toEqual(['measured', 'sparse', 'interpolated', 'gap', 'unavailable']);
    expect(paths[1]).not.toMatch(/stroke-dasharray/);
    expect(paths[1]).toMatch(/stroke-opacity="0.6"/);
    expect(paths[2]).toMatch(/stroke-dasharray/);
    // Without provenance a dashed run is drawn as interpolated, never as sparse ground.
    expect(paths[4]).toMatch(/stroke-dasharray/);
    for (const label of ['Sparse ground (measured)', 'Interpolated', 'Low-confidence gap']) expect(svg).toContain(`>${label}</text>`);
    expect(svg).toContain('20% interpolated \u00b7 20% sparse ground \u00b7 20% gap (by contour length)');
  });

  it('DXF: sparse intermediate ground on its own layer, interpolated and gap stay uncertain', () => {
    const dxf = dxfContours(split);
    expect(dxf).toMatch(/\n2\nCONTOUR_SPARSE\n70\n0\n62\n9\n/);
    const layers = [...dxf.matchAll(/\n0\nLWPOLYLINE\n[^]*?\n8\n(\w+)\n/g)].map((m) => m[1]);
    expect(layers).toEqual(['CONTOUR_INTER', 'CONTOUR_SPARSE', 'CONTOUR_UNCERTAIN', 'CONTOUR_UNCERTAIN', 'CONTOUR_UNCERTAIN']);
  });
});
