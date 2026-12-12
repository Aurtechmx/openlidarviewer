/**
 * terrainRunCrs.test.ts: a terrain run takes its CRS, units and vertical datum
 * from the active scan. When the gather would leave the active scan out and a
 * scan it reads resolves to another CRS, the run is refused, so no export
 * stamps one scan's surface with another scan's CRS, unit or datum.
 *
 * The reason says why the active scan is left out (hidden, locked or isolated
 * away, or shown but not combined with the other shown layers) and what
 * differs (the CRS, the unit, or only the vertical datum or unit), and its
 * step leads to a run. The layers here hold the state the Viewer holds, and
 * the gather rule is the Viewer's own (`gatherReadsLayer`).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { terrainRunCrsRefusal } from '../src/app/projectFrame';
import { createTerrainAnalysisRunner, terrainBlockReason } from '../src/app/terrainAnalysisRunner';
import { analysisRows } from '../src/process/analysisStatus';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { CrsService, datasetIdentity, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { crsFromEpsg, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { gatherReadsLayer } from '../src/render/integrableClouds';
import type { LayerCompatibility } from '../src/model/layerCompatibility';

/** EPSG:6346 with NAVD88 heights, metres. */
const UTM_NAVD88 = crsFromEpsg(6346, { verticalEpsg: 5703 });
/** EPSG:6346 with no vertical datum, metres, as a WKT VLR declares it. */
const UTM_NO_VERTICAL = crsFromWkt('PROJCS["NAD83(2011) / UTM zone 17N",GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","1116"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","6318"]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-81],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","6346"]]');
/** A plant grid in feet with no EPSG code. */
const PLANT_GRID_FT = crsFromWkt('PROJCS["Plant grid LCC ft",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["latitude_of_origin",41.75],PARAMETER["central_meridian",-120.5],PARAMETER["standard_parallel_1",43],PARAMETER["standard_parallel_2",45.5],PARAMETER["false_easting",1312335.958],PARAMETER["false_northing",0],UNIT["foot",0.3048],AXIS["Easting",EAST],AXIS["Northing",NORTH]]');
/** UTM zone 10N with NAVD88 heights, metres: another CRS in the same unit. */
const UTM10_NAVD88 = crsFromEpsg(32610, { verticalEpsg: 5703 });

/** One loaded layer, holding what the Viewer holds for it. */
interface Layer {
  cloud: { name: string; pointCount: number; metadata: { crs: CrsInfo } };
  mesh: { visible: boolean };
  locked?: boolean;
  compatibility?: LayerCompatibility;
  mounted?: boolean;
}

const layer = (name: string, crs: CrsInfo, state: Partial<Omit<Layer, 'cloud'>> = {}): Layer => ({
  cloud: { name, pointCount: 40_000, metadata: { crs } },
  mesh: { visible: true },
  compatibility: 'verified',
  mounted: true,
  ...state,
});

/** The Viewer's answers over `layers`, as Viewer.ts gives them. */
function viewerOver(layers: Map<string, Layer>) {
  return {
    clouds: () => [...layers.keys()],
    getCloud: (id: string) => layers.get(id)?.cloud as never,
    gatherReads: (id: string) => gatherReadsLayer(layers, id, null),
    isCloudVisible: (id: string) => layers.get(id)?.mesh.visible === true,
    isCloudLocked: (id: string) => layers.get(id)?.locked === true,
  };
}

function overridePort(): CrsOverridePort {
  const m = new Map<string, CrsOverride>();
  return { get: (k) => m.get(k), set: (k, o) => void m.set(k, { ...o, updatedAt: 1 }), clear: (k) => void m.delete(k) };
}

/** The refusal for a run with `activeId` active, the CRS service resolving it as the app does. */
function refusal(layers: Map<string, Layer>, activeId: string): string | null {
  const active = layers.get(activeId)!.cloud;
  const crs = new CrsService(overridePort());
  crs.resolveForScan({ name: active.name, detected: active.metadata.crs, source: 'las-vlr', identity: datasetIdentity(active) });
  return terrainRunCrsRefusal(viewerOver(layers), active as never, crs);
}

const AWAY_STEP = 'Make the scan to analyse the active scan, then run terrain analysis again.';
const NOT_COMBINED_STEP = 'Hide or lock the other layers to analyse the active scan alone, then run terrain analysis again.';

describe('a run that would leave the active scan out and read another CRS', () => {
  it('says the active scan is hidden, locked or isolated away, and that the scan read has another CRS and unit', () => {
    // C (plant grid, feet) is active and hidden; the run would read west (UTM, metres).
    const layers = new Map([['w', layer('west.las', UTM_NAVD88)], ['c', layer('C.las', PLANT_GRID_FT, { mesh: { visible: false } })]]);
    expect(refusal(layers, 'c')).toBe(
      'The active scan is hidden, locked or isolated away, and the scan the run would read has a different CRS and unit, '
      + `so its figures would use the wrong CRS and units. ${AWAY_STEP}`,
    );
    // Locked reads the same, and following the step (west made the active scan) runs.
    layers.get('c')!.mesh.visible = true;
    layers.get('c')!.locked = true;
    expect(refusal(layers, 'c')).toContain('The active scan is hidden, locked or isolated away, and');
    expect(refusal(layers, 'w')).toBeNull();
  });

  it('says the active scan is not combined with the other shown layers when it is shown and unlocked, and hiding them runs', () => {
    // C is shown, unlocked and active, but not mounted in the project frame, so
    // the gather combines west alone and leaves C out.
    const layers = new Map([
      ['w', layer('west.las', UTM_NAVD88)],
      ['c', layer('C.las', PLANT_GRID_FT, { compatibility: 'incompatible', mounted: false })],
    ]);
    const text = refusal(layers, 'c');
    expect(text).toBe(
      'The active scan is shown but not combined with the other shown layers, and the scan the run would read has a different CRS and unit, '
      + `so its figures would use the wrong CRS and units. ${NOT_COMBINED_STEP}`,
    );
    expect(text).not.toContain('hidden, locked or isolated away');
    // The step leads to a run of C: with west hidden, or locked, C is read alone.
    layers.get('w')!.mesh.visible = false;
    expect(refusal(layers, 'c')).toBeNull();
    layers.get('w')!.mesh.visible = true;
    layers.get('w')!.locked = true;
    expect(refusal(layers, 'c')).toBeNull();
  });

  it('names the vertical datum, not another CRS or unit, when only the vertical datum differs', () => {
    // west (EPSG:6346 + NAVD88) is active and hidden; F (EPSG:6346, no vertical datum) is read.
    const layers = new Map([
      ['w', layer('west.las', UTM_NAVD88, { mesh: { visible: false } })],
      ['f', layer('F.las', UTM_NO_VERTICAL, { compatibility: 'horizontal-only', mounted: false })],
    ]);
    const text = refusal(layers, 'w');
    expect(text).toBe(
      'The active scan is hidden, locked or isolated away, and the scan the run would read has the same CRS and unit but a different vertical datum, '
      + `so its heights would use the wrong vertical datum. ${AWAY_STEP}`,
    );
    expect(text).not.toMatch(/different CRS|wrong CRS|units/);
    // Following the step: F made the active scan runs.
    expect(refusal(layers, 'f')).toBeNull();
  });

  it('names the vertical datum when the active scan is shown but not combined', () => {
    // F is active, shown and unlocked; horizontal-only, so it is not combined with west.
    const layers = new Map([
      ['w', layer('west.las', UTM_NAVD88)],
      ['f', layer('F.las', UTM_NO_VERTICAL, { compatibility: 'horizontal-only', mounted: false })],
    ]);
    expect(refusal(layers, 'f')).toBe(
      'The active scan is shown but not combined with the other shown layers, and the scan the run would read has the same CRS and unit but a different vertical datum, '
      + `so its heights would use the wrong vertical datum. ${NOT_COMBINED_STEP}`,
    );
    layers.get('w')!.mesh.visible = false;
    expect(refusal(layers, 'f')).toBeNull();
  });

  it('names another CRS, and not the unit, when the horizontal CRS differs in the same unit', () => {
    // west and east (EPSG:6346 + NAVD88) are combined; utm10 (EPSG:32610 + NAVD88,
    // metres) is active, shown and unlocked but incompatible, so it is left out.
    const layers = new Map([
      ['w', layer('west.las', UTM_NAVD88)],
      ['e', layer('east.las', UTM_NAVD88)],
      ['u', layer('utm10.las', UTM10_NAVD88, { compatibility: 'incompatible', mounted: false })],
    ]);
    expect(refusal(layers, 'u')).toBe(
      'The active scan is shown but not combined with the other shown layers, and the scans the run would read have a different CRS, '
      + `so their figures would use the wrong CRS. ${NOT_COMBINED_STEP}`,
    );
    // The same scans with utm10 hidden: the other cause, the same difference.
    layers.get('u')!.mesh.visible = false;
    expect(refusal(layers, 'u')).toBe(
      'The active scan is hidden, locked or isolated away, and the scans the run would read have a different CRS, '
      + `so their figures would use the wrong CRS. ${AWAY_STEP}`,
    );
    // Following the shown-but-not-combined step: west and east hidden, utm10 alone runs.
    layers.get('u')!.mesh.visible = true;
    layers.get('w')!.mesh.visible = false;
    layers.get('e')!.mesh.visible = false;
    expect(refusal(layers, 'u')).toBeNull();
  });

  it('reads the layer state the Viewer gives', () => {
    const viewer = readFileSync(new URL('../src/render/Viewer.ts', import.meta.url), 'utf8');
    expect(viewer).toContain('isCloudVisible(id: string): boolean { return this._clouds.get(id)?.mesh.visible === true; }');
    expect(viewer).toContain('isCloudLocked(id: string): boolean { return this._clouds.get(id)?.locked === true; }');
    expect(viewer).toMatch(/gatherReads\(id: string, shown\?: \(k: string\) => boolean\): boolean \{ return gatherReadsLayer\(this\._clouds, id, /);
  });
});

describe('what differs, with the CRS facts given directly', () => {
  const UTM = { kind: 'projected', name: 'NAD83(2011) / UTM zone 17N', epsg: 6346, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false, verticalEpsg: 5703 } as ResolvedCrs;
  const west = { name: 'west.las', metadata: { crs: { epsg: 6346 } } };
  const east = { name: 'east.las', metadata: { crs: { epsg: 6346 } } };
  /** east hidden and active, west read; the service resolves east as `eastCrs`. */
  const refusedWith = (eastCrs: ResolvedCrs) => terrainRunCrsRefusal(
    { clouds: () => ['w', 'e'], getCloud: (id) => (id === 'w' ? west : east) as never, gatherReads: (id) => id === 'w', isCloudVisible: (id) => id === 'w', isCloudLocked: () => false },
    east as never,
    { current: () => eastCrs, resolveFor: () => UTM },
  );

  it('names the unit when only the unit differs', () => {
    expect(refusedWith({ ...UTM, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 })).toBe(
      `The active scan is hidden, locked or isolated away, and the scan the run would read has a different unit, so its figures would use the wrong units. ${AWAY_STEP}`,
    );
  });

  it('names the vertical unit when only the vertical unit differs', () => {
    expect(refusedWith({ ...UTM, verticalUnitToMetres: 1200 / 3937 })).toBe(
      'The active scan is hidden, locked or isolated away, and the scan the run would read has the same CRS, unit and vertical datum but a different vertical unit, '
      + `so its heights would use the wrong vertical unit. ${AWAY_STEP}`,
    );
  });

  it('runs when the CRS read is the active scan\'s', () => {
    expect(refusedWith(UTM)).toBeNull();
  });
});

describe('a run that reads the active scan, or nothing', () => {
  it('runs when the active scan is read, when nothing is read, and for a streamed active scan', () => {
    const layers = new Map([['w', layer('west.las', UTM_NAVD88)], ['e', layer('east.las', UTM_NAVD88)]]);
    // Both verified, mounted and in one CRS: the gather combines them and reads east.
    expect(refusal(layers, 'e')).toBeNull();
    layers.get('w')!.mesh.visible = false;
    layers.get('e')!.mesh.visible = false;
    expect(refusal(layers, 'e')).toBeNull();
    expect(terrainRunCrsRefusal(viewerOver(layers), null, new CrsService(overridePort()))).toBeNull();
  });

  it('the runner shows the refusal and does not run', async () => {
    const layers = new Map([['w', layer('west.las', UTM_NAVD88)], ['c', layer('C.las', PLANT_GRID_FT, { compatibility: 'incompatible', mounted: false })]]);
    const expected = refusal(layers, 'c');
    expect(expected).toContain('not combined with the other shown layers');
    const statuses: string[] = [];
    const update = vi.fn();
    const panel = {
      isVisible: () => true, setBusy: vi.fn(), setStatus: (t: string) => { statuses.push(t); }, update, setContourFrame: vi.fn(),
      setDatasetStory: vi.fn(), levelOriginZ: () => undefined, resultRef: () => null, setStaleNotice: vi.fn(),
    };
    const positions = new Float32Array(20 * 20 * 3);
    for (let i = 0; i < 400; i++) positions.set([i % 20, Math.floor(i / 20), Math.sin(i)], i * 3);
    const gather = vi.fn(() => ({ positions, groundIsDerived: true, residentOnly: false, sampled: false, totalPoints: 400, sourceUpAxis: 'z', verticalAxisHint: 'z', withheldExcluded: true, withheldExcludedCount: 0 }));
    const viewer = {
      gatherTerrainPositions: gather, terrainGatherDecline: null, clouds: () => ['w', 'c'], getCloud: () => null,
      layerProjectOffset: () => null, streamingCloud: null, getClip: () => null,
    };
    const runner = createTerrainAnalysisRunner({
      getViewer: () => viewer as never,
      getAnalysePanel: () => panel as never,
      getActiveId: () => 'c',
      crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as never,
      runCrsRefusal: () => refusal(layers, 'c'),
    });
    await runner.run();
    expect(statuses.at(-1)).toBe(expected);
    expect(update).not.toHaveBeenCalled();
  });
});

describe('the Terrain row while the run is refused for its CRS', () => {
  it('reads Blocked with the refusal, never Ready with Nothing blocks', () => {
    const layers = new Map([['w', layer('west.las', UTM_NAVD88)], ['c', layer('C.las', PLANT_GRID_FT, { mesh: { visible: false } })]]);
    const active = layers.get('c')!.cloud;
    const crs = new CrsService(overridePort());
    crs.resolveForScan({ name: active.name, detected: active.metadata.crs, source: 'las-vlr', identity: datasetIdentity(active) });
    const reason = terrainBlockReason({ ...viewerOver(layers), hasStreamingCloud: false } as never, active as never, crs);
    expect(reason).toBe(refusal(layers, 'c'));
    const facts = {
      kind: 'static', coverage: 'full', crs: UTM_NAVD88, pointCount: 1_000_000,
      hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
      classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
    } as unknown as ScanFacts;
    const row = analysisRows({ facts, view: undefined, produced: new Set<ProductId>(), hasRange: false, hasFeatures: false, noShownScanReason: reason })
      .find((r) => r.id === 'terrain')!;
    expect(row.status).toBe('blocked');
    expect(row.reason).toBe(reason);
    expect(row.reason).not.toMatch(/Nothing blocks/);
  });

  it('is null when the run would go ahead', () => {
    const layers = new Map([['w', layer('west.las', UTM_NAVD88)]]);
    const active = layers.get('w')!.cloud;
    const crs = new CrsService(overridePort());
    crs.resolveForScan({ name: active.name, detected: active.metadata.crs, source: 'las-vlr', identity: datasetIdentity(active) });
    expect(terrainBlockReason({ ...viewerOver(layers), hasStreamingCloud: false } as never, active as never, crs)).toBeNull();
  });
});

describe('a click on Run while the layers are refused', () => {
  it('states the block reason, not the gather\'s own decline, and does not gather', async () => {
    const reason = 'The file checksum of south.las could not be computed, so a CRS correction saved for it may not have been applied.';
    const statuses: string[] = [];
    const panel = {
      isVisible: () => true, setBusy: vi.fn(), setStatus: (t: string) => { statuses.push(t); }, update: vi.fn(), setContourFrame: vi.fn(),
      setDatasetStory: vi.fn(), levelOriginZ: () => undefined, resultRef: () => null, setStaleNotice: vi.fn(),
    };
    // The gather declines with the unproven-frame message, as it does for an unverified layer.
    const viewer = {
      terrainGatherDecline: null as string | null, clouds: () => ['n', 's'], getCloud: () => null,
      layerProjectOffset: () => null, streamingCloud: null, getClip: () => null,
      gatherTerrainPositions: vi.fn(() => { viewer.terrainGatherDecline = 'Terrain analysis combines every visible, unlocked layer, and these layers have not proven they share a frame. Hide or lock all but one layer, then run.'; return null; }),
    };
    const runner = createTerrainAnalysisRunner({
      getViewer: () => viewer as never,
      getAnalysePanel: () => panel as never,
      getActiveId: () => 'n',
      crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as never,
      runCrsRefusal: () => reason,
    });
    await runner.run();
    expect(statuses.at(-1)).toBe(reason);
    expect(viewer.gatherTerrainPositions).not.toHaveBeenCalled();
  });
});

describe('a run refusal after the layers\' frames change', () => {
  function setup(reason: { now: string | null }) {
    const statuses: string[] = [];
    const panel = {
      isVisible: () => true, setBusy: vi.fn(), setStatus: (t: string) => { statuses.push(t); }, update: vi.fn(), setContourFrame: vi.fn(),
      setDatasetStory: vi.fn(), levelOriginZ: () => undefined, resultRef: () => null, setStaleNotice: vi.fn(),
    };
    const viewer = { terrainGatherDecline: null, clouds: () => ['n', 's'], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: null, getClip: () => null, gatherTerrainPositions: vi.fn(() => null) };
    const runner = createTerrainAnalysisRunner({
      getViewer: () => viewer as never, getAnalysePanel: () => panel as never, getActiveId: () => 'n',
      crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as never,
      runCrsRefusal: () => reason.now,
    });
    return { runner, statuses };
  }

  it('is cleared once it no longer holds', async () => {
    const reason = { now: 'The file checksum of south.las could not be computed.' as string | null };
    const t = setup(reason);
    await t.runner.run();
    expect(t.statuses.at(-1)).toBe(reason.now);
    reason.now = null;
    t.runner.refreshRunRefusal();
    expect(t.statuses.at(-1)).toBe('');
  });

  it('is replaced by the refusal that holds now, and left alone while unchanged', async () => {
    const reason = { now: 'first' as string | null };
    const t = setup(reason);
    await t.runner.run();
    const n = t.statuses.length;
    t.runner.refreshRunRefusal();
    expect(t.statuses.length).toBe(n);
    reason.now = 'second';
    t.runner.refreshRunRefusal();
    expect(t.statuses.at(-1)).toBe('second');
  });
});
