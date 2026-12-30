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
import type { CrsInfo } from '../src/io/crs';
import { installRecordingDom } from './helpers/recordingDom';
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
    const heightUnitAssumed = f.heightUnitAssumed?.() ?? false;
    return {
      groundGrid,
      space: spaceMetrics(room(12, 8, 2.8 / f.verticalUnitToMetres()), {
        upAxis: 'z', spaceKind, unitToMetres: f.linearUnitToMetres(), verticalUnitToMetres: f.verticalUnitToMetres(), unitKnown: f.linearUnitKnown(), groundGrid, heightUnitAssumed,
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

  it('the note says the height unit is assumed when the file declares none, in all five languages', async () => {
    const { buildSpaceReportContent } = await import('../src/terrain/space/spaceReportLayout');
    const bare: ResolvedCrs = { ...WORLD };
    delete (bare as { verticalUnitToMetres?: number }).verticalUnitToMetres;
    const ASSUMED: Record<string, [string, string]> = {
      en: ['The file declares no height unit, so heights assume the unit of the grid and are given in metres.', 'Heights are in metres.'],
      es: ['El archivo no declara la unidad de altura, así que las alturas suponen la unidad de la cuadrícula y se dan en metros.', 'Las alturas están en metros.'],
      pt: ['O arquivo não declara a unidade de altura, então as alturas supõem a unidade da grade e são dadas em metros.', 'As alturas estão em metros.'],
      fr: ["Le fichier ne déclare pas d'unité de hauteur : les hauteurs supposent l'unité de la grille et sont données en mètres.", 'Les hauteurs sont en mètres.'],
      de: ['Die Datei gibt keine Höheneinheit an, daher wird für Höhen die Einheit des Rasters angenommen; sie sind in Metern angegeben.', 'Höhen sind in Metern.'],
    };
    const assumed = (await measured(bare)).space, declared = (await measured(WORLD)).space;
    for (const [lang, [yes, no]] of Object.entries(ASSUMED)) {
      const note = (space: typeof assumed): string => buildSpaceReportContent({ space, unitToMetres: 1, locale: { lang, numberStyle: 'point' } as never }).caveats.join(' ');
      expect(note(assumed), lang).toContain(yes);
      expect(note(assumed), lang).not.toContain(no);
      expect(note(declared), lang).toContain(no);
      expect(note(declared), lang).not.toContain(yes);
    }
    expect(assumed.reasons.join(' ')).toContain(ASSUMED.en![0]);
    expect(assumed.dims.heightM).toBeCloseTo(2.8, 1);
    expect((await measured(bare, 'object')).space.reasons.join(' ')).not.toContain('height unit');
    const localBare: ResolvedCrs = { ...UTM };
    delete (localBare as { verticalUnitToMetres?: number }).verticalUnitToMetres;
    expect((await measured(localBare)).space.reasons).toEqual((await measured(UTM)).space.reasons);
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
    // The same factors, the height unit declared or not: the note follows.
    const bare: ResolvedCrs = { ...WORLD };
    delete (bare as { verticalUnitToMetres?: number }).verticalUnitToMetres;
    for (const [i, [crs, said]] of ([[WORLD, false], [bare, true], [WORLD, false]] as const).entries()) {
      frame = ctxOf(crs);
      rev = 10 + i;
      c.remeasureForFrame();
      expect(c.spaceExport()!.space.reasons.join(' ').includes('declares no height unit')).toBe(said);
    }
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
  async function site(crs: ResolvedCrs, origin = [1201319, 8357182, 0]): Promise<string> {
    const { exportSiteKml } = await import('../src/app/kmlActions');
    const { loadKmlExport } = await import('../src/lazyChunks');
    const files: string[] = [];
    const ctx = ctxOf(crs);
    await exportSiteKml({
      hasViewer: () => true, geo: () => ({ origin, crsName: crs.name, name: 'site.laz' }),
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
    // The same place in zone 32N coordinates.
    const kml = await site({ ...UTM, verticalUnitToMetres: 1 }, [600_503, 6_631_421, 0]);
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

  /** One run through the live options of `crs`: the panel text, the package README and the sealed source. */
  async function run(crs: ResolvedCrs | null) {
    const { observatoryLiveDeps } = await import('../src/app/observatoryLiveDeps');
    const { runObservatoryOverCloud } = await import('../src/app/observatoryFromCloud');
    const { createObservatoryRunner } = await import('../src/app/observatoryRunner');
    const { renderObservatoryPanel } = await import('../src/ui/observatory/observatoryPanel');
    const { buildObservatoryPackage } = await import('../src/export/observatoryPackage');
    const positions = new Float32Array([5, 0.2, 0.2, 5, 0.21, 0.2, 5, 0.19, 0.2, 5, 0.2, 0.21, 5, 0.2, 0.19, 2, 0, 0]);
    const cloud = {
      name: 'room.ptx', positions, sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, -1, -1], max: [6, 1, 1] }),
      acquisitionStations: { kind: 'acquisition-stations', stations: [{ id: 's1', source: 'ptx-block', pose: { worldTranslation: [0, 0, 0], localPositionSource: 'not-applicable' }, recordRange: { start: 0, end: 6 }, originStatus: 'DECLARED' }] },
    } as never;
    const live = observatoryLiveDeps({ activeCloud: () => cloud, activeId: 'a' }, { crsRevision: () => 1, context: () => spatialContextFrom(crs) }, 't', () => 0.5);
    const runner = createObservatoryRunner({ ...live, compute: runObservatoryOverCloud });
    const state = runner.run();
    if (state.phase !== 'committed' || state.outcome.status !== 'ok') throw new Error('the run did not finish');
    const o = state.outcome;
    const zip = new TextDecoder('latin1').decode(buildObservatoryPackage(o.record, o.rows, o.frontier.frontierVoxelKeys, { basename: 'o', generationDateIso: '2026-01-01T00:00:00.000Z' }));
    const g = globalThis as unknown as Record<string, unknown>;
    const { document, HTMLInputElement, HTMLAnchorElement } = g;
    installRecordingDom();
    g.HTMLInputElement = class {};
    g.HTMLAnchorElement = class {};
    const panel = (renderObservatoryPanel(state, { run: () => undefined, onExport: () => undefined }) as unknown as FakeEl).textContent;
    Object.assign(g, { document, HTMLInputElement, HTMLAnchorElement });
    return { panel, zip, source: o.record.source };
  }

  it.each(GRIDS)('%s: the panel and the package name the grid as the reason, not an unknown unit', async (name, crs) => {
    const r = await run(crs);
    const why = `${name} grid units are not ground metres`;
    expect(r.panel).toContain(`Frontier area: unresolved (${why})`);
    expect(r.panel).not.toContain('unknown linear unit');
    expect(r.zip).toContain(`Metres/unit    none (${why}; metric figures withheld)`);
    expect(r.zip).toContain(`voxels, area withheld (${why})`);
    expect(r.zip).not.toMatch(/unit unknown|Metres\/unit {4}unknown/);
    expect(r.source).toMatchObject({ metresPerUnit: null, metresWithheld: why });
  });

  it('a local survey grid gives the area, and a scan with no CRS says the unit is unknown', async () => {
    const utm = await run(UTM);
    expect(utm.panel).toMatch(/Frontier area: \d+\.\d\d m²/);
    expect(utm.zip).toContain('Metres/unit    1\n');
    expect(utm.source).not.toHaveProperty('metresWithheld');
    const none = await run(null);
    expect(none.panel).toContain('Frontier area: unresolved (unknown linear unit)');
    expect(none.zip).toContain('Metres/unit    unknown (metric figures withheld)');
    expect(none.source).not.toHaveProperty('metresWithheld');
  });

  it('heights in another unit than X and Y give no area, and the reason is stated', async () => {
    const at = (verticalUnitToMetres: number, linearUnitToMetres = 1) => crsOf(32632, 'WGS 84 / UTM zone 32N', { linearUnitToMetres, verticalUnitToMetres });
    const mixed = await run(at(FOOT_HEIGHT));
    const why = 'heights are in another unit than X and Y';
    expect(mixed.panel).toContain(`Frontier area: unresolved (${why})`);
    expect(mixed.zip).toContain(`voxels, area withheld (${why})`);
    expect(mixed.source).toMatchObject({ metresPerUnit: null, metresWithheld: why });
    expect((await run(at(Number.NaN))).source).toMatchObject({ metresPerUnit: null, metresWithheld: 'the height unit could not be read' });
    // One unit on all three axes, declared or in feet: the area stays.
    expect((await run(at(1))).source).toMatchObject({ metresPerUnit: 1 });
    expect((await run(at(1200 / 3937, FOOT_HEIGHT))).source).toMatchObject({ metresPerUnit: FOOT_HEIGHT });
  });

  it('the field names the unit the edge is applied in', async () => {
    const { voxelEdgeUnit, resolveVoxelEdgeInput } = await import('../src/ui/observatory/observatoryPanel');
    expect(voxelEdgeUnit(1)).toBe('m');
    expect(voxelEdgeUnit(null)).toBe('source units');
    // A scan in feet: 0.5 in the field is half a foot.
    expect(voxelEdgeUnit(0.3048)).toBe('source units');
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

  const PARTIAL = [
    ['resident-only', 'RESIDENT_ONLY', { kind: 'streaming', coverage: 'resident-only' }],
    ['sampled', 'SAMPLED', { coverage: 'sampled' }],
    ['truncated', 'TRUNCATED', { coverage: 'partial' }],
    ['no stated total', 'POINT_TOTAL_UNSTATED', { kind: 'streaming', coverage: 'resident-only', pointCount: null }],
  ] as const;
  describe.each(PARTIAL)('%s', (_c, code, over) => {
    it.each(GRIDS)('%s: a grid terrain analysis refuses blocks the surfaces, Web Mercator names the grid beside the coverage', async (name, crs) => {
      const { evaluateCapabilities, capabilityFor } = await import('../src/process/processCapabilities');
      const of = (c: ResolvedCrs, p: string) => capabilityFor(evaluateCapabilities({ scans: [{ ...(facts(c) as object), ...over } as never] }), p as never)!;
      for (const p of ['dtm', 'dsm']) {
        const local = of(UTM, p);
        expect(local).toMatchObject({ readiness: 'review', reasonCode: code });
        expect(local.reason).not.toContain('Mercator');
        const got = of(crs, p);
        if (name === 'Web Mercator') {
          expect(got).toMatchObject({ readiness: 'review', reasonCode: code });
          expect(got.reason).toBe(`${local.reason} Web Mercator grid units are not ground metres. Distances on the surface are scaled to the ground at the scan's latitude.`);
        } else {
          expect(got).toMatchObject({ readiness: 'blocked', reasonCode: 'GRID_NOT_GROUND' });
          expect(got.reason).toContain(`${name} grid units are not ground metres, so terrain analysis does not run on this grid.`);
        }
      }
      expect(of(crs, 'contours').readiness).toBe(name === 'Web Mercator' ? 'review' : 'blocked');
      expect(of(UTM, 'contours')).toMatchObject({ readiness: 'review', reasonCode: 'DTM_REVIEW' });
    });
  });

  it('an empty scan on a refused grid says it has no points', async () => {
    const { evaluateCapabilities, capabilityFor } = await import('../src/process/processCapabilities');
    const plan = evaluateCapabilities({ scans: [{ ...(facts(WORLD) as object), pointCount: 0 } as never] });
    expect(capabilityFor(plan, 'dtm')).toMatchObject({ readiness: 'blocked', reasonCode: 'NO_POINTS' });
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

describe('derived classification', () => {
  async function derive(crs: ResolvedCrs) {
    const { classifierOptions } = await import('../src/render/class/classifierCues');
    const { deriveClassification } = await import('../src/render/class/deriveClassification');
    const t: number[] = [];
    for (let x = 0; x <= 100; x += 2) for (let y = 0; y <= 100; y += 2) t.push(x, y, 0.01 * x);
    const positions = Float32Array.from(t);
    return deriveClassification(positions, t.length / 3, classifierOptions({}, ctxOf(crs)));
  }

  it.each(GRIDS)('%s: the cell size is in source units and the first warning says how the thresholds were applied', async (name, crs) => {
    const r = await derive(crs);
    expect(r.warnings[0]).toBe(`${name} grid units are not ground metres. Horizontal thresholds set in metres were applied in grid units, so the same object can classify differently at another latitude.`);
    expect(r.warnings.join(' ')).toMatch(/Coarse classification grid \(\d\.\d source units\)/);
    expect(r.provenance).toMatch(/height-above-ground on a grid of \d\.\d\d source units/);
    expect(r.provenance + r.warnings.join(' ')).not.toMatch(/\d m\b/);
    expect(r.classifier.cues).toContain('grid-units-not-ground-metres');
    expect(r.classifier.cues).not.toContain('linear-unit-assumed');
    const utm = await derive(UTM);
    expect(Array.from(r.codes)).toEqual(Array.from(utm.codes));
  });

  it('a scan in feet states the cell in metres and gets the warnings of the same ground in metres', async () => {
    const { classifierOptions } = await import('../src/render/class/classifierCues');
    const { deriveClassification } = await import('../src/render/class/deriveClassification');
    const ft = 1200 / 3937;
    const FT = crsOf(2263, 'NAD83 / New York Long Island (ftUS)', { linearUnit: 'us-survey-foot', linearUnitToMetres: ft, verticalUnitToMetres: ft } as never);
    for (const step of [2, 0.5]) {
      const ground = (unit: number): Float32Array => {
        const t: number[] = [];
        for (let x = 0; x <= 60; x += step) for (let y = 0; y <= 60; y += step) t.push(x / unit, y / unit, (0.01 * x) / unit);
        return Float32Array.from(t);
      };
      const m = ground(1), f = ground(ft);
      const metres = deriveClassification(m, m.length / 3, classifierOptions({}, ctxOf(UTM)));
      const feet = deriveClassification(f, f.length / 3, classifierOptions({}, ctxOf(FT)));
      expect(feet.warnings).toEqual(metres.warnings);
      expect(feet.provenance).toBe(metres.provenance);
      expect(feet.confidence).toBeCloseTo(metres.confidence, 3);
      expect(metres.warnings.some((w) => w.startsWith('Coarse classification grid'))).toBe(step === 2);
    }
  });

  it('a scan with no known unit states the cell in source units', async () => {
    const { deriveClassification } = await import('../src/render/class/deriveClassification');
    const { classifierParamsForFrame } = await import('../src/render/class/classifierFrame');
    const t: number[] = [];
    for (let x = 0; x <= 100; x += 2) for (let y = 0; y <= 100; y += 2) t.push(x, y, 0);
    const r = deriveClassification(Float32Array.from(t), t.length / 3, classifierParamsForFrame({ linearUnitToMetres: null, verticalUnitToMetres: null }));
    expect(r.warnings.join(' ')).toMatch(/Coarse classification grid \(\d\.\d source units\)/);
    expect(r.provenance).toMatch(/on a grid of \d\.\d\d source units/);
  });

  it('a local survey grid states metres and no grid warning', async () => {
    const r = await derive(UTM);
    expect(r.provenance).toMatch(/height-above-ground at \d\.\d\d m grid/);
    expect(r.warnings.join(' ')).toMatch(/Coarse classification grid \(\d\.\d m\)/);
    expect(r.warnings.join(' ')).not.toMatch(/Mercator|grid units/);
    expect(r.classifier.cues).toEqual([]);
  });
});

describe('capture type', () => {
  /** The card's facts for a 200 x 200 unit scan, read through the frame the app resolves. */
  async function card(crs: ResolvedCrs, pointCount: number, streamed = false): Promise<{ label: string; text: string }> {
    const { CrsService } = await import('../src/geo/CrsService');
    const { createInspectorCardRefreshers } = await import('../src/app/inspectorCardRefreshers');
    const { captureProvenance } = await import('../src/diagnostics/captureProvenance');
    const info: CrsInfo = { source: 'epsg', epsg: crs.epsg, name: crs.name, isGeographic: false, linearUnit: crs.linearUnit, linearUnitToMetres: crs.linearUnitToMetres, verticalUnitToMetres: 1 };
    const service = new CrsService({ get: () => undefined, set: () => undefined, clear: () => undefined });
    service.resolveForScan({ name: 'scan.las', detected: info, source: 'las-vlr' });
    expect(service.context().epsg).toBe(crs.epsg);
    captureProvenance.clear();
    const shown: { label: string; signals: readonly string[] }[] = [];
    const cards = createInspectorCardRefreshers({ setProvenance: (f: never) => shown.push(f), clearProvenance: () => undefined } as never, () => service.context());
    if (streamed) cards.refreshProvenanceFromStreaming({ kind: 'copc', sourcePointCount: pointCount, dataBounds: () => [0, 0, 0, 200, 200, 30], crs: () => info } as never);
    else cards.refreshProvenance({ sourceFormat: 'las', pointCount, bounds: () => ({ min: [0, 0, 0], max: [200, 200, 30] }), metadata: { crs: info } } as never, 'a');
    captureProvenance.clear();
    return { label: shown.at(-1)!.label, text: shown.at(-1)!.signals.join(' ') };
  }

  it.each(GRIDS)('%s: the card states no density, no area and no type read from them', async (_n, crs) => {
    for (const streamed of [false, true]) for (const n of [4_000_000, 1_200_000]) {
      const c = await card(crs, n, streamed);
      expect(c.text).not.toMatch(/pts\/m²| ha\b/);
      // A COPC file is read as airborne by its format alone.
      expect(c.label).toBe(streamed ? 'Aerial / airborne LiDAR (ALS)' : 'Unknown capture type');
    }
  });

  it('a local survey grid keeps its density, area and capture type', async () => {
    expect(await card(UTM, 4_000_000)).toMatchObject({ label: 'Drone-mounted LiDAR (UAV ALS)', text: expect.stringContaining('100.0 pts/m² over a 4.0 ha') });
    expect(await card(UTM, 1_200_000)).toMatchObject({ label: 'Aerial / airborne LiDAR (ALS)', text: expect.stringContaining('30.0 pts/m² over a 4.0 ha') });
    const ft = crsOf(2263, 'NAD83 / New York Long Island (ftUS)', { linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 });
    expect((await card(ft, 400_000)).text).toContain('pts/m²');
  });

  /** The card and the CRS, wired and called in the order an open uses. */
  async function wired() {
    const { CrsService } = await import('../src/geo/CrsService');
    const { createCrsCoordinator } = await import('../src/app/crsCoordinator');
    const { createInspectorCardRefreshers } = await import('../src/app/inspectorCardRefreshers');
    const { captureProvenance } = await import('../src/diagnostics/captureProvenance');
    const store = new Map<string, never>();
    const service = new CrsService({
      get: (k) => store.get(k),
      set: (k, o) => { store.set(k, { ...o, updatedAt: 1 } as never); },
      clear: (k) => { store.delete(k); },
    });
    captureProvenance.clear();
    const cards = createInspectorCardRefreshers({ setProvenance: () => undefined, clearProvenance: () => undefined } as never, () => service.context());
    let active: object;
    const coordinator = createCrsCoordinator({
      crsService: service,
      getViewer: () => ({ streamingCloud: null, getCloud: () => active, setInspectCoordinateContext: () => undefined }) as never,
      isViewerReady: () => true, getActiveId: () => 'a', debug: false,
      onFrameChange: [(src) => cards.refreshProvenanceForFrame(src)],
    });
    /** The order an open uses: the capture card first, then the CRS. */
    const open = (crs: ResolvedCrs | null): string => {
      const cloud = {
        name: `${crs?.epsg ?? 'none'}.las`, sourceFormat: 'las', pointCount: 4_000_000, bounds: () => ({ min: [0, 0, 0], max: [200, 200, 30] }),
        metadata: crs === null ? {} : { crs: { source: 'epsg', epsg: crs.epsg, name: crs.name, isGeographic: crs.kind === 'geographic', linearUnit: crs.linearUnit, linearUnitToMetres: crs.linearUnitToMetres, verticalUnitToMetres: 1 } },
      };
      active = cloud;
      cards.refreshProvenance(cloud as never, 'a');
      coordinator.refreshCrsForStaticCloud(cloud as never);
      return text();
    };
    const text = (): string => captureProvenance.fingerprint()!.signals.join(' ');
    return { open, text, coordinator, captureProvenance };
  }
  const DENSITY = '100.0 pts/m² over a 4.0 ha';

  it('follows the CRS of the scan that opens, and a corrected CRS, across a grid and a local system', async () => {
    const { open, text, coordinator, captureProvenance } = await wired();
    const first = open(UTM);
    expect(open(crsOf(32633, 'WGS 84 / UTM zone 33N'))).toContain(DENSITY);
    expect(open(WORLD)).not.toContain('pts/m²');
    expect(open(UTM)).toContain(DENSITY);
    captureProvenance.setVerdict('object');
    coordinator.handleCrsOverride({ epsg: 3857, kind: 'projected' });
    expect(text()).not.toContain('pts/m²');
    expect(captureProvenance.verdict()).toBe('object');
    coordinator.handleCrsOverride({ epsg: null, kind: 'detected' });
    expect(text()).toContain(DENSITY);
    captureProvenance.clear();
    expect(first).toContain(DENSITY);
  });

  it('reads the unit of the scan that opens, not the unit of the scan before it', async () => {
    const { open, captureProvenance } = await wired();
    const FT = crsOf(2263, 'NAD83 / New York Long Island (ftUS)', { linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 });
    const DEGREES = crsOf(4326, 'WGS 84', { kind: 'geographic', linearUnit: 'unknown', linearUnitToMetres: 1 } as never);
    const NO_CRS = null;
    const all = [UTM, FT, DEGREES, NO_CRS, WORLD];
    const expected = new Map<ResolvedCrs | null, string | null>([[UTM, DENSITY], [FT, '1076.4 pts/m² over a 0.4 ha'], [DEGREES, null], [NO_CRS, null], [WORLD, null]]);
    for (const before of all) for (const crs of all) {
      open(before);
      const text = open(crs);
      const want = expected.get(crs)!;
      if (want === null) expect(text, `${crs?.epsg} after ${before?.epsg}`).not.toContain('pts/m²');
      else expect(text, `${crs?.epsg} after ${before?.epsg}`).toContain(want);
    }
    captureProvenance.clear();
  });
});

describe('streaming panel', () => {
  it.each(GRIDS)('%s: the COPC root spacing stays in source units when the panel is given the CRS of the file', async (_n, crs) => {
    const { spacingRowFor } = await import('../src/ui/StreamingPanel');
    const info = (c: ResolvedCrs): CrsInfo => ({ source: 'epsg', epsg: c.epsg, name: c.name, isGeographic: false, linearUnit: c.linearUnit, linearUnitToMetres: c.linearUnitToMetres });
    expect(spacingRowFor('copc', 2.5, info(crs)).value).toBe('2.50 (source units)');
    expect(spacingRowFor('copc', 2.5, info(UTM)).value).toBe('2.50 m');
  });
});

describe('the grid lookups', () => {
  it('take only the object they can read', async () => {
    const { mercatorGridOfCrs } = await import('../src/geo/CrsValidation');
    const { mercatorGridOfContext } = await import('../src/geo/SpatialContext');
    const { captureMetresPerUnit } = await import('../src/app/inspectorCardRefreshers');
    const { observatoryMetresPerUnit } = await import('../src/app/observatoryLiveDeps');
    const { profileMetresPerUnit } = await import('../src/app/measurePanelMount');
    const ctx = ctxOf(WORLD);
    expect(mercatorGridOfCrs(WORLD)).toBe('World Mercator');
    expect(mercatorGridOfContext(ctx)).toBe('World Mercator');
    expect(captureMetresPerUnit(ctx)).toBeNull();
    // Each call below passes the wrong object. The compiler refuses it.
    const wrong = (): unknown[] => [
      // @ts-expect-error a spatial context has no CRS name
      mercatorGridOfCrs(ctx),
      // @ts-expect-error a unit record names no CRS
      mercatorGridOfCrs({ linearUnit: 'metre' }),
      // @ts-expect-error a resolved CRS carries no verdict
      mercatorGridOfContext(WORLD),
      // @ts-expect-error a resolved CRS carries no verdict
      captureMetresPerUnit(WORLD),
      // @ts-expect-error a resolved CRS carries no verdict
      profileMetresPerUnit(WORLD),
      // @ts-expect-error a frame must say whether it refuses horizontal metres
      observatoryMetresPerUnit({ crsRevision: () => 1, context: () => ({ linearUnitToMetres: 1, linearUnitKnown: true }) }),
    ];
    expect(wrong).toBeTypeOf('function');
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
