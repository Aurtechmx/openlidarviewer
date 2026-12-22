/**
 * mercatorGridSurfaces.test.ts: what each surface says about a horizontal
 * length, area, density or volume on a grid whose metre is not a ground metre.
 *
 * World Mercator (EPSG:3395) and Web Mercator (EPSG:3857) grids declare metres,
 * and 100 grid metres at 60° N are 50.1 m on the ground. Every surface here
 * withholds the figure or gives it in source units, and keeps the height unit
 * the file declares. UTM zone 32N is the control: it reads in metres.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { FakeEl } from './support/objectPanelDom';

const crsOf = (epsg: number, name: string, over: Partial<ResolvedCrs> = {}): ResolvedCrs => ({
  kind: 'projected', name, epsg, linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false, ...over,
});
const WORLD = crsOf(3395, 'WGS 84 / World Mercator');
const WEB = crsOf(3857, 'WGS 84 / Pseudo-Mercator');
const PDC = crsOf(3832, 'WGS 84 / PDC Mercator');
const M41 = crsOf(3994, 'WGS 84 / Mercator 41');
const UTM = crsOf(32632, 'WGS 84 / UTM zone 32N');
const FOOT_HEIGHT = 0.3048;

const GRIDS = [['World Mercator', WORLD], ['Web Mercator', WEB], ['PDC Mercator', PDC], ['Mercator 41', M41]] as const;
const ctxOf = (crs: ResolvedCrs) => spatialContextFrom(crs, undefined, { upAxis: 'z' });

/** A room with a floor, a ceiling and four walls. */
function room(w = 12, d = 8, h = 2.8, step = 0.25): Float32Array {
  const t: number[] = [];
  for (let x = 0; x <= w; x += step) for (let y = 0; y <= d; y += step) t.push(x, y, 0, x, y, h);
  for (let z = 0; z <= h; z += step) {
    for (let x = 0; x <= w; x += step) t.push(x, 0, z, x, d, z);
    for (let y = 0; y <= d; y += step) t.push(0, y, z, w, y, z);
  }
  return Float32Array.from(t);
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new FakeEl(tag) };
});

describe('profile dock', () => {
  it.each(GRIDS)('%s gives no metre factor for chainage, span and corridor', async (_n, crs) => {
    const { profileMetresPerUnit } = await import('../src/app/measurePanelMount');
    expect(profileMetresPerUnit(ctxOf(crs))).toBeNull();
    expect(profileMetresPerUnit(ctxOf(UTM))).toBe(1);
  });

  it('the ground comparison names the Mercator grid before any other frame reason', async () => {
    const { groundCompareRefusal } = await import('../src/app/profileGroundCompare');
    expect(groundCompareRefusal({
      sources: ['static'], owners: 1, cloud: { pointCount: 1, classification: new Uint8Array([2]) }, classes: 'source',
      frameHeld: true, geographic: true, mercator: true, elevation: 'noVertical', lineLength: 0,
    } as never)).toBe('mercator');
  });
});

describe('Dataset Story footprint area', () => {
  it.each(GRIDS)('%s states no area in square metres', async (_n, crs) => {
    const { footprintAreaM2 } = await import('../src/intelligence/scanStory');
    expect(footprintAreaM2(204.7, 193.9, crs)).toBeUndefined();
    expect(footprintAreaM2(100, 100, UTM)).toBe(10_000);
    expect(footprintAreaM2(100, 100, crsOf(2263, 'NAD83 / New York Long Island (ftUS)', { linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 })))
      .toBeCloseTo(929.03, 1);
  });
});

describe('space and object report', () => {
  async function measured(crs: ResolvedCrs, spaceKind: 'interior' | 'object' = 'interior') {
    const { routeUnitFrame } = await import('../src/app/scanRouteCoordinator');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const f = routeUnitFrame(() => ctxOf(crs));
    const groundGrid = f.groundGrid?.() ?? undefined;
    return {
      groundGrid,
      space: spaceMetrics(room(12, 8, 2.8 / f.verticalUnitToMetres()), {
        upAxis: 'z', spaceKind, unitToMetres: f.linearUnitToMetres(), verticalUnitToMetres: f.verticalUnitToMetres(), unitKnown: f.linearUnitKnown(), groundGrid,
      }),
    };
  }

  it.each(GRIDS)('%s: plan figures carry no metre, the volume is withheld, heights stay metres', async (name, crs) => {
    const { groundGrid, space } = await measured({ ...crs, verticalUnitToMetres: FOOT_HEIGHT });
    expect(groundGrid).toBe(name);
    expect(space.linearUnit.known).toBe(false);
    expect(space.groundGrid).toBe(name);
    expect(space.dims.lengthM).toBeCloseTo(12, 1);
    expect(space.dims.heightM).toBeCloseTo(2.8, 1);
    expect(space.ceilingHeightM).toBeCloseTo(2.8, 0);
    expect(space.enclosedVolumeM3).toBeNull();
    expect(space.reasons.join(' ')).toContain(`${name} grid units are not ground metres`);
    expect(space.reasons.join(' ')).not.toContain('Coordinate units are unverified');
  });

  it('an unreadable height unit keeps the unconfirmed-unit report', async () => {
    const { groundGrid, space } = await measured({ ...WORLD, verticalUnitToMetres: Number.NaN });
    expect(groundGrid).toBeUndefined();
    expect(space.reasons.join(' ')).toContain('Coordinate units are unverified');
  });

  it('a local survey grid reads as before', async () => {
    const { groundGrid, space } = await measured(UTM);
    expect(groundGrid).toBeUndefined();
    expect(space.linearUnit).toEqual({ known: true, metresPerUnit: 1 });
    expect(space.enclosedVolumeM3).toBeGreaterThan(200);
    expect(space.groundGrid).toBeUndefined();
  });

  it('the interior panel labels the plan in source units and the height in metres', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { space } = await measured(WORLD);
    const panel = new ObjectPanel();
    panel.showSpace(space, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('12.00 × 8.00 (source units) × 2.80 m');
    expect(text).toMatch(/Ceiling height\s*2\.\d m \(\d\.\d ft\)/);
    expect(text).toMatch(/Footprint area\s*\d+ \(square source units\)/);
    expect(text).toMatch(/Enclosed volume\s*—/);
    expect(text).not.toMatch(/m²|m³|\d cm/);
    const lead = findClass(panel.element as unknown as FakeEl, 'is-lead')!;
    expect(lead.textContent).toContain('World Mercator grid units are not ground metres');
  });

  it('the object panel gives every figure of the box in source units', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const { space } = await measured(WEB, 'object');
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(room()), space, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toMatch(/Envelope volume\s*[\d.,]+ \(cubic source units\)/);
    expect(text).toMatch(/Bounding surface area\s*[\d.,]+ \(square source units\)/);
    expect(text).not.toMatch(/m²|m³|\d cm|\d m\b/);
  });

  it('the report says so in all five languages', async () => {
    const { buildSpaceReportContent } = await import('../src/terrain/space/spaceReportLayout');
    const { space } = await measured(WORLD);
    const NOTE: Record<string, string> = {
      en: 'World Mercator grid units are not ground metres',
      es: 'Las unidades de la cuadrícula World Mercator no son metros sobre el terreno',
      pt: 'As unidades da grade World Mercator não são metros no terreno',
      fr: 'Les unités de la grille World Mercator ne sont pas des mètres au sol',
      de: 'Die Rastereinheiten von World Mercator sind keine Meter im Gelände',
    };
    for (const lang of ['en', 'es', 'pt', 'fr', 'de'] as const) {
      const c = buildSpaceReportContent({ space, unitToMetres: 1, locale: { lang, numberStyle: 'point' } as never });
      const rows = c.sections.flatMap((s) => s.rows.map((r) => r.value)).join('\n');
      expect(rows, lang).not.toMatch(/m²|m³|\d cm|pts\/m/);
      expect(rows, lang).toMatch(/12\.00 x 8\.00 \([^)]*\) x 2\.80 m/);
      expect(c.caveats.join(' '), lang).toContain(NOTE[lang]);
      expect(c.provenance.units, lang).toContain('Mercator');
    }
  });

  it('the coordinator hands the grid to the report and its export', async () => {
    const { createScanRouteCoordinator, routeUnitFrame } = await import('../src/app/scanRouteCoordinator');
    const { createScanRouteService } = await import('../src/app/ScanRouteService');
    const { classifyScanShape } = await import('../src/terrain/scanShape');
    const positions = room();
    let frame = ctxOf(WORLD);
    let rev = 1;
    const noop = (): void => undefined;
    const c = createScanRouteCoordinator({
      routing: createScanRouteService({ scanRoute: { overridden: false, typeOverride: 'auto' } } as never),
      geometry: { gatherForRouting: () => ({ positions, residentOnly: false, totalPoints: positions.length / 3 }), residentPointTotal: () => positions.length / 3, hasRgb: () => false },
      frame: { ...routeUnitFrame(() => frame), exportTargetId: () => 'a', crsRevision: () => rev, basename: () => 'room' },
      verdict: { get: () => null, set: noop },
      view: { setObjectScanType: noop, setAnalyseScanType: noop, showSpace: noop, showObject: noop, setObjectVisible: noop, setAnalyseVisible: noop, setDockAnalyse: noop, expandAnalyseAndRunTerrain: noop },
      classify: classifyScanShape,
    });
    c.beginScan(true);
    c.setTypeOverride('interior');
    expect(c.spaceExport()!.groundGrid).toBe('World Mercator');
    expect(c.spaceExport()!.space.enclosedVolumeM3).toBeNull();
    // The frame carries the same factors; only the grid differs.
    frame = ctxOf(UTM);
    rev = 2;
    c.remeasureForFrame();
    expect(c.spaceExport()!.groundGrid).toBeUndefined();
    expect(c.spaceExport()!.space.enclosedVolumeM3).toBeGreaterThan(200);
    frame = ctxOf({ ...WORLD, verticalUnitToMetres: FOOT_HEIGHT });
    c.setTypeOverride('object');
    expect(c.spaceExport()!.object!.obb.lengthM).toBeCloseTo(Math.hypot(12, 0), 0);
  });

  it('no floor plan is drawn, and the reason names the grid in all five languages', async () => {
    const { extractFloorPlan } = await import('../src/terrain/space/floorplan/extractFloorPlan');
    const { englishPlanWords, planNoteText } = await import('../src/terrain/space/floorplan/floorPlanSvg');
    const { FLOOR_PLAN_TEXT } = await import('../src/i18n/deliverables/floorPlan');
    const plan = extractFloorPlan(room(), { upAxis: 'z', unitToMetres: 1, unitKnown: true, groundGrid: 'Web Mercator' });
    expect(plan.reasons[0]).toContain('Web Mercator grid units are not ground metres, so no floor plan was extracted.');
    expect(planNoteText(plan.notes![0]!, englishPlanWords())).toBe(plan.reasons[0]);
    for (const cat of Object.values(FLOOR_PLAN_TEXT)) expect((cat as Record<string, string>).gridNotGround).toContain('{grid}');
    expect(extractFloorPlan(room(), { upAxis: 'z', unitToMetres: 1, unitKnown: true }).reasons.join(' ')).not.toContain('Mercator');
  });
});

/** The first element under `root` that has `cls`. */
function findClass(root: FakeEl, cls: string): FakeEl | null {
  if (String((root as unknown as { className?: string }).className ?? '').split(' ').includes(cls)) return root;
  for (const c of root.children) { const hit = findClass(c, cls); if (hit) return hit; }
  return null;
}

describe('feature candidates', () => {
  it.each(GRIDS)('%s: the unit is unknown and the declared height unit is kept', async (_n, crs) => {
    const { buildFeatureExtractionInput } = await import('../src/app/featureExtractionInput');
    const cloud = (c: unknown) => ({
      positions: new Float32Array([0, 0, 3, 5, 5, 3]), classification: new Uint8Array([6, 14]),
      classificationIsDerived: false, sourceFormat: 'las', metadata: { crs: c },
    }) as never;
    const info = { source: 'epsg', epsg: crs.epsg, name: crs.name, isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1 };
    const input = buildFeatureExtractionInput(cloud(info))!;
    expect(input.unit.known).toBe(false);
    expect(input.verticalUnit).toEqual({ known: true, metresPerUnit: 1 });
    expect(buildFeatureExtractionInput(cloud({ ...info, epsg: 32632, name: UTM.name }))!.unit).toEqual({ known: true, metresPerUnit: 1 });
  });

  it('a figure with no metric value names source units and no metre', async () => {
    const { measureText } = await import('../src/ui/featureCandidatesMount');
    expect(measureText(12, null, 'm²')).toBe('12.00 (square source units)');
    expect(measureText(3.5, null, 'm')).toBe('3.50 (source units)');
    expect(measureText(12, 12, 'm²')).toBe('12.00 m²');
  });
});

describe('cursor readout and point card', () => {
  it.each(GRIDS)('%s: X and Y carry no metre, the height does', async (name, crs) => {
    const { worldCoordLabels, cameraDistanceText, probeCoordText } = await import('../src/render/pointInfo');
    const l = worldCoordLabels(crs);
    expect([l.xUnit, l.yUnit, l.zUnit]).toEqual(['', '', ' m']);
    expect(worldCoordLabels({ ...crs, verticalUnitToMetres: FOOT_HEIGHT }).zUnit).toBe(' ft');
    expect(cameraDistanceText(12.5, crs)).toBe('12.5 render units');
    expect(probeCoordText({ x: 1, y: 2, z: 3 }, crs)[0]).not.toMatch(/ m\b/);
    const { cursorReadout } = await import('../src/geo/cursorReadout');
    const r = cursorReadout({ upAxis: 'z', crs: { active: crs } } as never);
    expect(r.unit).toMatchObject({ metresPerUnit: null, label: null, suffix: '', known: false });
    expect(r.unitNote).toBe(`${name} grid units, not ground metres`);
  });

  it('a local survey grid reads in metres', async () => {
    const { worldCoordLabels, cameraDistanceText } = await import('../src/render/pointInfo');
    const { cursorReadout } = await import('../src/geo/cursorReadout');
    expect(worldCoordLabels(UTM)).toMatchObject({ xUnit: ' m', yUnit: ' m', zUnit: ' m' });
    expect(cameraDistanceText(12.5, UTM)).toBe('12.5 m');
    const r = cursorReadout({ upAxis: 'z', crs: { active: UTM } } as never);
    expect(r.unit).toMatchObject({ metresPerUnit: 1, label: 'm', suffix: ' m', known: true });
    expect(r.unitNote).toBeNull();
  });
});

describe('KML', () => {
  async function site(crs: ResolvedCrs): Promise<string> {
    const { exportSiteKml } = await import('../src/app/kmlActions');
    const { loadKmlExport } = await import('../src/lazyChunks');
    const files: string[] = [];
    const ctx = ctxOf(crs);
    await exportSiteKml({
      hasViewer: () => true, geo: () => ({ origin: [1201319, 8357182, 0], crsName: crs.name, name: 'site.laz' }),
      crsCurrent: () => crs, upAxis: () => 'z', annotations: () => [], viewpoints: () => [], worldUp: () => [0, 0, 1],
      measurements: () => [
        { id: 'h', kind: 'height', name: 'Mast', visible: true, points: [[0, 0, 0], [0, 0, 7]] },
        { id: 'd', kind: 'distance', name: 'Span', visible: true, points: [[0, 0, 0], [30, 40, 0]] },
      ] as never,
      unitToMetres: () => 1, isGeographic: () => ctx.horizontalMetricRefused, verticalRefused: () => ctx.verticalMetricRefused,
      scanExtent: () => null, scanHullPositions: () => null, baseName: (n: string) => n,
      downloadText: (_n: string, t: string) => void files.push(t), setError: (m: string) => { throw new Error(m); }, loadKmlExport,
    } as never);
    return files.join('');
  }

  it.each([['World Mercator', WORLD], ['Web Mercator', WEB]] as const)('%s: the header names the grid and a height is in source units', async (name, crs) => {
    const kml = await site(crs);
    expect(kml).toContain(`Units: source units (${name} grid units are not ground metres).`);
    expect(kml).not.toMatch(/Units: m\./);
    expect(kml).toContain('vertical_source=7');
    expect(kml).not.toMatch(/length_m=|distance_m=|horizontal_m=/);
  });

  it('a local survey grid reads in metres', async () => {
    const kml = await site({ ...UTM, verticalUnitToMetres: 1 });
    expect(kml).toContain('Units: m.');
    expect(kml).toContain('vertical_m=7');
  });
});

describe('Observatory', () => {
  it.each(GRIDS)('%s: no metre factor, and the voxel edge is in source units', async (_n, crs) => {
    const { observatoryLiveDeps } = await import('../src/app/observatoryLiveDeps');
    const opts = (c: ResolvedCrs) => observatoryLiveDeps({ activeCloud: () => null, activeId: null }, { crsRevision: () => 1, context: () => ctxOf(c) }, 't').buildOptions();
    expect(opts(crs).metresPerUnit).toBeNull();
    expect(opts(UTM).metresPerUnit).toBe(1);
  });

  it('the field names the unit the edge is applied in', async () => {
    const { voxelEdgeUnit, resolveVoxelEdgeInput } = await import('../src/ui/observatory/observatoryPanel');
    expect(voxelEdgeUnit(1)).toBe('m');
    expect(voxelEdgeUnit(null)).toBe('source units');
    expect(resolveVoxelEdgeInput('0', 'source units').error).toBe('Enter a voxel edge from 0.05 to 10 source units. Using the default, 0.1 source units.'
      .replace('0.1', (await import('../src/app/observatoryRunner')).DEFAULT_VOXEL_EDGE.toString()));
  });
});

describe('storage history', () => {
  it.each(GRIDS)('%s is tested as a source-unit grid', async (_n, crs) => {
    const { storageHistoryRequest } = await import('../src/app/storageHistoryReport');
    const { PointCloud } = await import('../src/model/PointCloud');
    const cloud = new PointCloud({
      positions: new Float32Array(30), origin: [0, 0, 0], sourceFormat: 'las', name: 's',
      metadata: { sourceQuantisation: { scale: [0.001, 0.001, 0.001], offset: [0, 0, 0] } },
    } as never);
    expect(storageHistoryRequest(cloud, ctxOf(crs))!.unitToMetres).toBeNull();
    expect(storageHistoryRequest(cloud, ctxOf(UTM))!.unitToMetres).toBe(1);
  });
});

describe('process capabilities and quality checks', () => {
  const facts = (crs: ResolvedCrs) => ({
    kind: 'static', coverage: 'full', crs: { ...crs, verticalDatum: 'EGM2008' }, pointCount: 1_000_000, hasRgb: true, hasIntensity: true, hasGpsTime: true,
    hasReturnNumber: true, hasPointSourceId: false, classification: 'partial', classificationProvenance: 'producer',
    groundClassified: true, hasBuildingClass: true, medianSpacing: undefined,
  }) as never;

  it.each(GRIDS)('%s', async (name, crs) => {
    const { evaluateCapabilities, capabilityFor } = await import('../src/process/processCapabilities');
    const plan = evaluateCapabilities({ scans: [facts(crs)] });
    const two = evaluateCapabilities({ scans: [facts(crs), facts(crs)], projectFrameCompatible: true });
    const get = (p: string) => capabilityFor(plan, p as never)!;
    const surface = name === 'Web Mercator' ? 'review' : 'blocked';
    for (const p of ['dtm', 'dsm', 'contours']) {
      expect(get(p), p).toMatchObject({ readiness: surface, reasonCode: p === 'contours' ? (surface === 'review' ? 'DTM_REVIEW' : 'NO_DTM') : 'GRID_NOT_GROUND' });
    }
    expect(get('dtm').reason).toContain(`${name} grid units are not ground metres`);
    expect(get('building-footprints')).toMatchObject({ readiness: 'blocked', reasonCode: 'GRID_NOT_GROUND' });
    expect(get('classify-gaps')).toMatchObject({ readiness: 'review', reasonCode: 'GRID_NOT_GROUND' });
    for (const p of ['cross-epoch-change', 'volume-cut-fill']) {
      expect(capabilityFor(two, p as never), p).toMatchObject({ readiness: 'blocked', reasonCode: 'GRID_NOT_GROUND' });
    }
  });

  it('a local survey grid is judged as before', async () => {
    const { evaluateCapabilities, capabilityFor } = await import('../src/process/processCapabilities');
    const plan = evaluateCapabilities({ scans: [facts(UTM)] });
    for (const p of ['dtm', 'dsm', 'contours', 'building-footprints', 'classify-gaps']) expect(capabilityFor(plan, p as never)!.readiness, p).toBe('ready');
  });

  it.each(GRIDS)('%s: the quality checks do not pass the spatial reference, and say why there is no spacing', async (name, crs) => {
    const { runQaChecks } = await import('../src/qa/qaChecks');
    const { dualCompletenessOf } = await import('../src/process/dualCompleteness');
    const of = (c: ResolvedCrs, id: string) => runQaChecks(facts(c)).find((k) => k.id === id)!;
    expect(of(crs, 'SPATIAL_REFERENCE').status).toBe('review');
    expect(of(crs, 'SPATIAL_REFERENCE').reason).toContain(`${name} grid units are not ground metres`);
    expect(of(crs, 'CLOUD_QUALITY').reason).toBe(`Point spacing is not given: ${name} grid units are not ground metres.`);
    expect(of(UTM, 'SPATIAL_REFERENCE').status).toBe('pass');
    expect(dualCompletenessOf(facts(crs)).supportComplete).toBe(false);
    expect(dualCompletenessOf(facts(UTM)).supportComplete).toBe(true);
  });

  it.each(GRIDS)('%s: no median spacing in metres', async (_n, crs) => {
    const { signalsFromLive } = await import('../src/app/processStudioMount');
    const positions = room();
    const read = (c: ResolvedCrs) => signalsFromLive({
      hasStreamingSource: () => false, getStreamingPointCount: () => null, getActivePointCount: () => positions.length / 3,
      getResolvedCrs: () => c, getPresentClassCodes: () => [], getClassificationDerived: () => false,
      getActiveCloudData: () => ({ positions, declaredPointCount: positions.length / 3 }),
    } as never)!.medianSpacing;
    expect(read(crs)).toBeUndefined();
    expect(read(UTM)).toBeGreaterThan(0);
  });
});

describe('capture type', () => {
  it.each(GRIDS)('%s: the capture signals get no metre factor', async (_n, crs) => {
    const { captureMetresPerUnit } = await import('../src/app/inspectorCardRefreshers');
    expect(captureMetresPerUnit(crs)).toBeNull();
    expect(captureMetresPerUnit(UTM)).toBe(1);
    expect(captureMetresPerUnit(null)).toBeNull();
  });
});

describe('scan report storage step', () => {
  it.each(GRIDS)('%s: the in-memory step is in source units and says why, for a loaded and a streamed scan', async (name, crs) => {
    const { streamingStructureRows } = await import('../src/app/streamingScanReport');
    const { scanReport } = await import('../src/analysis/modules/scanReport');
    const { PointCloud } = await import('../src/model/PointCloud');
    const want = new RegExp(`\\(source units\\) worst case: ${name} grid units are not ground metres, not graded$`);
    const streamed = (c: ResolvedCrs) => streamingStructureRows({
      renderOrigin: [1201300, 8357100, 0], metadata: { header: { min: [1201200, 8357000, 0], max: [1201400, 8357200, 40] } },
    } as never, ctxOf(c)).find((r) => r.label === 'In-memory resolution')!.value;
    expect(streamed(crs)).toMatch(want);
    expect(streamed(UTM)).not.toMatch(/source units/);
    const cloud = new PointCloud({ positions: room(), origin: [1201300, 8357100, 0], sourceFormat: 'las', name: 's' } as never);
    const loaded = (c: ResolvedCrs) => JSON.stringify(scanReport.run(cloud, undefined, { spatialContext: ctxOf(c) }).rows);
    expect(loaded(crs)).toContain(`${name} grid units are not ground metres, not graded`);
    expect(loaded(crs)).not.toContain('no linear unit declared');
    expect(loaded(UTM)).not.toContain('not graded');
  });
});

describe('scan report draw bound', () => {
  it.each(GRIDS)('%s: the ungraded bound names the grid as the reason', async (name, crs) => {
    const { scanReport } = await import('../src/analysis/modules/scanReport');
    const { PointCloud } = await import('../src/model/PointCloud');
    const cloud = new PointCloud({ positions: room(), origin: [0, 0, 0], sourceFormat: 'las', name: 's' } as never);
    const modelView64 = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1]);
    const drawPrecision = { modelView64, backend: 'webgpu', path: 'instanced-quad-highp' };
    const bound = (c: ResolvedCrs) => scanReport.run(cloud, undefined, { spatialContext: ctxOf(c), drawPrecision } as never)
      .rows.find((r) => r.value.includes('at this view'))!.value;
    expect(bound(crs)).toContain(`(source units) at this view; ${name} grid units are not ground metres, not graded`);
    expect(bound(UTM)).not.toContain('source units');
  });
});
