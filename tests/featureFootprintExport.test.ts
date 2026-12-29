/**
 * featureFootprintExport.test.ts — the "Export accepted (GeoJSON)" wiring.
 *
 * Pins that the export helper ships ONLY reviewer-accepted footprints, records
 * the CRS + registered method, and returns null when nothing is accepted — the
 * anti-goal being an unreviewed or rejected candidate leaving as a deliverable.
 */

/** Identity converter: the reprojection is exercised in lonLatMapper's own tests. */
const IDENTITY_LL = (p: readonly [number, number, number]): [number, number, number] => [p[0], p[1], p[2]];
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { acceptedFootprintGeoJson, mountFeatureCandidates } from '../src/ui/featureCandidatesMount';
import { CandidateReviewStore } from '../src/features/candidateReview';
import type { BuildingCandidate } from '../src/features/FeatureExtractionService';
import { LonLatConversionError, lonLatMapContext } from '../src/export/lonLatMapper';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

const written = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<object>()),
  triggerDownload: (_blob: Blob, name: string) => { written.files.push(name); },
}));

function building(id: string): BuildingCandidate {
  return {
    kind: 'building',
    id,
    confidence: 'derived',
    areaSource: 42,
    areaM2: 42,
    cellCount: 10,
    cellSizeSource: 2,
    cellSizeM: 2,
    ring: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    centroid: [0.5, 0.5],
    bounds: [0, 0, 1, 1],
  };
}

describe('acceptedFootprintGeoJson', () => {
  it('exports only accepted candidates, never unreviewed or rejected', () => {
    const buildings = [building('a'), building('b'), building('c')];
    const review = new CandidateReviewStore();
    review.accept('a');
    review.reject('b');
    // 'c' left unreviewed.
    const gj = acceptedFootprintGeoJson(buildings, review, 'EPSG:32612', IDENTITY_LL);
    expect(gj).not.toBeNull();
    expect(gj!.features).toHaveLength(1);
    // The one feature is the accepted one (feature-level id per RFC 7946).
    expect(gj!.features[0].id).toBe('a');
  });

  it('returns null when nothing is accepted (no empty file)', () => {
    const buildings = [building('a'), building('b')];
    const review = new CandidateReviewStore();
    review.reject('a'); // reject one, leave one unreviewed
    expect(acceptedFootprintGeoJson(buildings, review, 'EPSG:32612', IDENTITY_LL)).toBeNull();
  });

  it('records the CRS and stamps the registered method; labels features derived', () => {
    const review = new CandidateReviewStore();
    review.accept('a');
    const gj = acceptedFootprintGeoJson([building('a')], review, 'EPSG:3301', IDENTITY_LL)!;
    expect(gj.metadata.extractedFromCrs).toBe('EPSG:3301');
    // The method tag is the registered building-footprint method.
    expect(JSON.stringify(gj)).toContain('olv.feature.building-footprint@1');
    // The exporter's own honest labelling travels (derived candidate).
    const props = gj.features[0].properties as Record<string, unknown>;
    expect(props.source).toBe('derived');
  });

  it('refuses entirely when the frame cannot be converted to lon/lat', () => {
    // Previously this exported with a null CRS, writing the extraction's
    // RENDER-LOCAL coordinates into a format whose positions are defined as
    // WGS 84. A reader placed the building near the projection origin, which
    // for a UTM scan is hundreds of kilometres from the site. No converter now
    // means no file.
    const review = new CandidateReviewStore();
    review.accept('a');
    expect(acceptedFootprintGeoJson([building('a')], review, null, null)).toBeNull();
  });

  it('refuses a footprint across 180 degrees, which a reader would draw round the Earth', () => {
    const review = new CandidateReviewStore();
    review.accept('a');
    const across = (p: readonly [number, number, number]): [number, number, number] => [p[0] > 0.5 ? -179.9999 : 179.9999, -17 + p[1] / 1000, p[2]];
    expect(() => acceptedFootprintGeoJson([building('a')], review, 'EPSG:32760', across)).toThrow(LonLatConversionError);
    expect(() => acceptedFootprintGeoJson([building('a')], review, 'EPSG:32760', across)).toThrow(/^Footprint a crosses the 180° meridian/);
  });

  it('omits the extraction CRS rather than inventing one, when it is unknown', () => {
    const review = new CandidateReviewStore();
    review.accept('a');
    const gj = acceptedFootprintGeoJson([building('a')], review, null, IDENTITY_LL)!;
    expect(gj.metadata.extractedFromCrs).toBeUndefined();
    // RFC 7946 removed the `crs` member; a reader must never have to ask which
    // frame a position is in.
    expect(Object.keys(gj.metadata)).not.toContain('crs');
  });
});

/** Press Extract, accept the one footprint, press Export, and read the status line. */
function exportAtOrigin(origin: [number, number, number]): string {
  written.files.length = 0;
  const ctx = lonLatMapContext(
    { kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false },
    origin,
  );
  // A 20 m by 20 m roof with a point every metre, from the scan origin.
  const positions = new Float32Array(400 * 3);
  for (let i = 0; i < 400; i++) positions.set([i % 20, Math.floor(i / 20), 5], i * 3);
  const [launcherHost, reviewHost] = [new FakeEl('div'), new FakeEl('div')];
  mountFeatureCandidates({
    cloud: { positions, classification: new Uint8Array(400).fill(6), classificationIsDerived: false, derivedClassificationFrameInvalid: false, sourceFormat: 'las', metadata: {} } as never,
    unitToMetres: 1,
    crsLabel: 'EPSG:32612',
    upAxis: 'z',
    toLonLat: ctx.localToLonLat ?? null,
    lonLatRefusal: ctx.lonLatRefusal ?? null,
    launcherHost: launcherHost as unknown as HTMLElement,
    reviewHost: reviewHost as unknown as HTMLElement,
    onLaunch: () => {},
  });
  const press = (root: FakeEl, label: string): void => root.find((e) => e.tagName === 'button' && e.ownText === label)!.fire('click');
  press(launcherHost, 'Extract candidates');
  press(reviewHost, 'Accept');
  press(reviewHost, 'Export accepted (GeoJSON)');
  return reviewHost.find((e) => e.hasClass('olv-feature-export-status'))!.ownText;
}

describe('the Export accepted button says why a footprint has no longitude and latitude', () => {
  beforeAll(installLiveFakeDom);

  it('writes the file for a roof inside the UTM zone', () => {
    expect(exportAtOrigin([500_000, 4_400_000, 0])).toBe('Exported 1 accepted footprint candidate(s).');
    expect(written.files).toEqual(['building-footprint-candidates.geojson']);
  });

  it('gives the grid range when the scan is in a site frame near 0,0', () => {
    expect(exportAtOrigin([0, 0, 0])).toMatch(/^Easting 0, northing 0 is outside the UTM grid range/);
    expect(written.files).toEqual([]);
  });

  it('gives the grid range when the scan is in the zone and the roof runs past its edge', () => {
    expect(exportAtOrigin([1_499_990, 4_400_000, 0])).toMatch(/^Not exported\. Easting 15000\d\d(\.\d+)? is outside the UTM grid range/);
    expect(written.files).toEqual([]);
  });
});
