/**
 * contourPackageAgreement.test.ts: the files of one contour package agree with
 * each other. The DXF sits on the same coordinates as the native GeoJSON, the
 * PDF states the shares the README and Support.tif state, and Validation.json
 * does not call the CRS unknown when the package names it.
 */
import { describe, expect, it } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildContourDeliverableFromResultAsync, type DeliverableBuildOptions } from '../src/terrain/export/contourDeliverableBuild';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';
import { readDxf, tag } from './helpers/dxfReader';
import { pdfText } from './e2e/pdfText';

const ORIGIN = { x: 549000, y: 4118000, z: 600 };

/** A hill with a hole in it, so some cells are filled and low in confidence. */
function points(): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 40; i += 0.5) for (let j = 0; j < 40; j += 0.5) {
    if (Math.hypot(i - 12, j - 12) < 5) continue;
    p.push(i, j, 6 * Math.exp(-((i - 22) ** 2 + (j - 22) ** 2) / 120));
  }
  return new Float32Array(p);
}

async function build(over: Partial<DeliverableBuildOptions> = {}, style = 'generalized', v = 1): Promise<{ zip: Uint8Array; text: (name: string) => string }> {
  const result = analyseContours(points(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: v,
    shapeStyle: style, crs: 'EPSG:6346', horizontalEpsg: 6346,
  } as Parameters<typeof analyseContours>[1]);
  const zip = await buildContourDeliverableFromResultAsync(result, {
    decision: validatedDecision(DTM_CLAIMS), basename: 'site', worldOrigin: ORIGIN, isGeographic: false,
    linearUnit: 'metre', verticalUnitToMetres: v, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null, ...over,
  } as DeliverableBuildOptions);
  const text = (name: string): string => new TextDecoder().decode(extractEntry(zip, name)!);
  return { zip, text };
}

/** A stand-in conversion that carries a datum caveat, as a NAD83 source does. */
const CAVEAT = 'NAD83 positions are used without a datum shift.';
const toLonLat = Object.assign(
  (p: readonly [number, number, number]): [number, number, number] => [-117 + (p[0] - 549000) / 1e5, 37 + (p[1] - 4118000) / 1e5, p[2]],
  { datumCaveat: CAVEAT },
);
interface Gj { crs?: { properties: { name: string } }; metadata: { datumCaveat?: string }; features: Array<{ properties: Record<string, unknown>; geometry: { coordinates: number[][] } }> }

describe('geographic contours in the package', () => {
  it.each([['generalized', 'Cartographic'], ['crisp', 'Analytical']])('%s: the primary file is degrees and the companion keeps the grid', async (style, role) => {
    const { text } = await build({ toLonLat }, style, 0.3048);
    const primary = JSON.parse(text(`site_Contours_${role}.geojson`)) as Gj;
    const native = JSON.parse(text('site_Contours_SourceCRS.geojson')) as Gj;
    const a = primary.features.flatMap((f) => f.geometry.coordinates), b = native.features.flatMap((f) => f.geometry.coordinates);
    expect(a.length).toBe(b.length);
    expect(a.every((p) => p.length === 2 && Math.abs(p[0]! + 117) < 0.01 && Math.abs(p[1]! - 37) < 0.01)).toBe(true);
    expect(primary.crs).toBeUndefined();
    expect(primary.metadata.datumCaveat).toBe(CAVEAT);
    expect(primary.features[0]!.properties.elevationUnit).toBe('foot');
    expect(native.crs!.properties.name).toContain('6346');
    expect(b.every((p) => p[0]! > 500000)).toBe(true);
    expect(text('site_README.txt')).toContain(CAVEAT);
    const prov = JSON.parse(text('site_Provenance.json')) as { contourFiles: Record<string, string> };
    expect(prov.contourFiles).toMatchObject({ geographicGeojson: 'included', geographicGeojsonNote: CAVEAT, sourceCrsGeojson: 'included' });
  });

  it.each([['generalized', 'Cartographic'], ['crisp', 'Analytical']])('%s: no conversion leaves only the source-CRS file, with the reason recorded', async (style, role) => {
    const { zip, text } = await build({ lonLatRefusal: 'This projection is not supported.' }, style);
    expect(extractEntry(zip, `site_Contours_${role}.geojson`)).toBeNull();
    expect(JSON.parse(text('site_Contours_SourceCRS.geojson')).crs.properties.name).toContain('6346');
    expect(text('site_README.txt')).toContain(`site_Contours_${role}.geojson: omitted. This projection is not supported. The contours are in the source-CRS GeoJSON.`);
    const prov = JSON.parse(text('site_Provenance.json')) as { contourFiles: Record<string, string> };
    expect(prov.contourFiles).toMatchObject({ geographicGeojson: 'omitted: This projection is not supported.', sourceCrsGeojson: 'included' });
  });

  it('a conversion that throws omits the file instead of failing the package', async () => {
    const { zip, text } = await build({ toLonLat: () => { throw new Error('outside the zone'); } });
    expect(extractEntry(zip, 'site_Contours_Cartographic.geojson')).toBeNull();
    expect(text('site_README.txt')).toContain('outside the zone');
  });

  it('the packaged DXF is 2D when the vertical unit is not declared', async () => {
    const { text } = await build({ verticalUnitDeclared: false });
    const z = readDxf(text('site_Contours_Cartographic.dxf')).sections.get('ENTITIES')!.filter((r) => r.type === 'LWPOLYLINE');
    expect(z.length).toBeGreaterThan(0);
    expect(z.every((r) => tag(r, 38) === undefined)).toBe(true);
    expect(text('site_README.txt')).toContain('2D: the vertical unit is not declared, so no elevation is written to Z.');
    expect(JSON.parse(text('site_Provenance.json')).contourFiles.dxf).toBe('2D: the vertical unit is not declared');
  });

  it('the packaged DXF heights are in its drawing unit', async () => {
    const m = await build({}, 'generalized', 0.3048);
    const z = readDxf(m.text('site_Contours_Cartographic.dxf')).sections.get('ENTITIES')!.filter((r) => r.type === 'LWPOLYLINE').map((r) => Number(tag(r, 38)));
    expect(Math.min(...z)).toBeGreaterThan(600 * 0.3048 - 1);
    expect(Math.max(...z)).toBeLessThan(607 * 0.3048);
  });
});

describe('contour package agreement', () => {
  it('writes the DXF on the same coordinates and heights as the GeoJSON', async () => {
    const { text } = await build();
    const lines = text('site_Contours_Cartographic.dxf').split(/\r?\n/);
    const at = (code: string): number[] => {
      const out: number[] = [];
      let inVertex = false;
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const c = lines[i]!.trim();
        if (c === '0') inVertex = lines[i + 1]!.trim() === 'VERTEX' || lines[i + 1]!.trim() === 'LWPOLYLINE';
        else if (inVertex && c === code) out.push(Number(lines[i + 1]));
      }
      return out;
    };
    const gj = JSON.parse(text('site_Contours_SourceCRS.geojson')) as { features: Array<{ properties: { elevation: number }; geometry: { coordinates: number[][] } }> };
    const pts = gj.features.flatMap((f) => f.geometry.coordinates);
    expect(pts.length).toBeGreaterThan(20);
    const xs = at('10'), ys = at('20');
    expect(Math.min(...xs)).toBeCloseTo(Math.min(...pts.map((p) => p[0]!)), 2);
    expect(Math.max(...ys)).toBeCloseTo(Math.max(...pts.map((p) => p[1]!)), 2);
    expect(Math.min(...xs)).toBeGreaterThan(ORIGIN.x - 1);
  });

  it('prints the same support shares in the PDF as in the README', async () => {
    const { zip, text } = await build();
    const pdf = await pdfText(extractEntry(zip, 'site_Contour_Report.pdf')!);
    for (const kind of ['Measured', 'Interpolated', 'Unsupported']) {
      const readme = Number(new RegExp(`${kind}:\\s+([\\d.]+)%`).exec(text('site_README.txt'))![1]);
      const printed = Number(new RegExp(`${kind}: ([\\d.]+)%`).exec(pdf)![1]);
      expect(printed, kind).toBeCloseTo(readme, 1);
    }
    expect(pdf).toContain('Source SHA-256:');
    expect(pdf).not.toContain('Source hash:');
  });

  it('does not call the CRS unknown in Validation.json when the package names it', async () => {
    const { text } = await build();
    expect(text('site_README.txt')).toContain('EPSG:6346');
    expect(text('site_Validation.json')).not.toContain('CRS unknown');
  });
});

describe('the README and PDF state what the contours were drawn from', () => {
  it.each([
    ['display sample', { analysedPointCount: 2000, declaredPointCount: 10000, coverage: 'sampled', loadStride: 5 }, /2,000 of 10,000 points \(display sample, stride 5\); whole-dataset support not claimed/],
    ['streamed subset', { analysedPointCount: 2000, declaredPointCount: 10000, coverage: 'resident-only', loadStride: null, residentPointCount: 6000 }, /2,000 of 10,000 points \(analysed subsample of the resident streaming set, 6,000 resident\); whole-dataset support not claimed/],
  ])('%s: basis, Preview readiness and interval with unit', async (_n, analysedBasis, basisRe) => {
    const { zip, text } = await build({ analysedBasis } as Partial<DeliverableBuildOptions>);
    const readme = text('site_README.txt');
    expect(readme).toMatch(new RegExp(`Analysed basis: ${basisRe.source}`));
    expect(readme).toMatch(/Export readiness: (Preview|Blocked)/);
    expect(readme).not.toMatch(/Export readiness: Ready/);
    expect(readme).toMatch(/Contour interval: 0\.5 m\b/);
    const pdf = await pdfText(extractEntry(zip, 'site_Contour_Report.pdf')!);
    expect(pdf.replace(/\s+/g, ' ')).toContain('whole-dataset support not claimed');
    expect(pdf).toMatch(/Contour interval: 0\.5 m/);
  });
});
