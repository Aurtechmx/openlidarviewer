/**
 * A local layer whose whole-file SHA-256 could not be computed cannot be
 * matched to a CRS correction stored for its bytes. While the store holds any
 * SHA-keyed correction, such a layer is unverified: the terrain run, Compare
 * and Layer Health do not combine it until the checksum is retried, the user
 * confirms its header CRS, or picks a CRS. Unrelated files with nothing stored
 * stay usable, and nothing is matched by file name.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCrsCoordinator, type CrsIdentityActions, type CrsIdentityCheck } from '../src/app/crsCoordinator';
import { CrsService, keyForSourceSha256, resolveLayerCrs, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { clearSourceDigestFailed, markSourceDigestFailed, markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { terrainRunCrsRefusal } from '../src/app/projectFrame';
import { layerIdentityRefusal } from '../src/app/layerFrames';
import { buildCompatibilityReport, buildLayerHealth } from '../src/app/layerHealth';
import type { Viewer } from '../src/render/Viewer';
import { terrainBlockReason } from '../src/app/terrainAnalysisRunner';
import { UNPROVEN_FRAME_REASON } from '../src/terrain/gatherUpAxis';
import { analysisRows } from '../src/process/analysisStatus';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';

function memoryPort(): CrsOverridePort & { entries: Map<string, CrsOverride> } {
  const entries = new Map<string, CrsOverride>();
  return {
    entries,
    get: (key) => entries.get(key),
    set: (key, value) => { entries.set(key, { ...value, updatedAt: 1 }); },
    clear: (key) => { entries.delete(key); },
    keys: () => [...entries.keys()],
  };
}

const UTM12N: CrsInfo = { source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };
const SHA_SOUTH = 'c'.repeat(64);
const SHA_NORTH = 'd'.repeat(64);

let fileSeq = 0;
function layer(name: string) {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = {
    name, pointCount: 1000, sourceOrigin: origin, origin, metadata: { crs: UTM12N },
    positions: new Float32Array(3), bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }),
  };
  const file = new File([new Uint8Array([fileSeq++])], name);
  rememberCloudFile(cloud, file);
  return { cloud, file };
}

/** The 13N correction the user saved for south.las in an earlier session. */
function storeWithSouthCorrection() {
  const port = memoryPort();
  port.set(keyForSourceSha256(SHA_SOUTH), {
    epsg: 32613, kind: 'projected', detectedEpsg: 32612, detectedEpsgObserved: true,
    identity: { pointCount: 1000, extent: [100, 100, 10], min: [500_000, 4_000_000, 50], sha256: SHA_SOUTH },
    identityVersion: 2,
  });
  return port;
}

function app(port: CrsOverridePort, layers: Map<string, ReturnType<typeof layer>['cloud']>) {
  const service = new CrsService(port);
  let activeId: string | null = null;
  const viewer = { streamingCloud: undefined as unknown, clouds: () => [...layers.keys()], getCloud: (id: string) => layers.get(id), setInspectCoordinateContext: vi.fn() };
  const framesChanged = vi.fn();
  const showIdentityCheck = vi.fn<(c: CrsIdentityCheck | null, a: CrsIdentityActions) => void>();
  const retryDigest = vi.fn((cloud: object) => {
    const f = [...layers.values()].includes(cloud as never) ? files.get(cloud) : undefined;
    if (f) clearSourceDigestFailed(f);
  });
  const files = new Map<object, File>();
  const coordinator = createCrsCoordinator({
    crsService: service, getViewer: () => viewer as unknown as Viewer, isViewerReady: () => true,
    getActiveId: () => activeId, debug: false, onOverrideApplied: framesChanged, showIdentityCheck, retryDigest,
  });
  const activate = (id: string) => { activeId = id; coordinator.refreshCrsForStaticCloud(layers.get(id)!); };
  const terrainViewer = {
    clouds: () => [...layers.keys()], getCloud: (id: string) => layers.get(id) as never,
    gatherReads: () => true, isCloudVisible: () => true, isCloudLocked: () => false,
  };
  const runRefusal = () => terrainRunCrsRefusal(terrainViewer, (activeId ? layers.get(activeId) : null) as never, service);
  return { service, coordinator, framesChanged, showIdentityCheck, retryDigest, files, activate, runRefusal };
}

const UNVERIFIED = /The file checksum of south\.las could not be computed, so a CRS correction saved for it may not have been applied\..*Retry checksum.*Confirm header CRS/;

describe('a layer whose checksum failed while a SHA-keyed correction is stored', () => {
  for (const order of ['north first', 'south first'] as const) {
    it(`refuses the terrain run and Compare (${order})`, () => {
      const north = layer('north.las');
      const south = layer('south.las');
      const layers = new Map(order === 'north first' ? [['n', north.cloud], ['s', south.cloud]] : [['s', south.cloud], ['n', north.cloud]]);
      const a = app(storeWithSouthCorrection(), layers);
      a.activate(order === 'north first' ? 'n' : 's');
      markSourceDigestSettled(north.file, SHA_NORTH);
      markSourceDigestFailed(south.file);
      // The header frame is what resolves: the correction could not be matched.
      expect(resolveLayerCrs(a.service, south.cloud).epsg).toBe(32612);
      expect(a.service.layerIdentityState(south.cloud)).toBe('failed');
      expect(a.service.layerIdentityState(north.cloud)).toBe('verified');
      expect(a.runRefusal()).toMatch(UNVERIFIED);
      expect(a.runRefusal()).toMatch(/run terrain analysis again\.$/);
      expect(layerIdentityRefusal(a.service, [north.cloud, south.cloud], 'compare again')).toMatch(UNVERIFIED);
      expect(layerIdentityRefusal(a.service, [north.cloud, south.cloud], 'compare again')).toMatch(/compare again\.$/);
    });
  }

  it('refuses while the corrected layer is not the active one, and the active one shows no notice', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const a = app(storeWithSouthCorrection(), new Map([['n', north.cloud], ['s', south.cloud]]));
    a.activate('s');
    a.activate('n');
    markSourceDigestSettled(north.file, SHA_NORTH);
    a.framesChanged.mockClear();
    markSourceDigestFailed(south.file);
    // Held results computed from the layers are out of date: the layers were re-judged.
    expect(a.framesChanged).toHaveBeenCalled();
    expect(a.runRefusal()).toMatch(UNVERIFIED);
    expect(a.showIdentityCheck.mock.lastCall![0]).toBeNull();
    // Making south active shows the notice with its two actions.
    a.activate('s');
    expect(a.showIdentityCheck.mock.lastCall![0]).toEqual({ name: 'south.las' });
  });

  it('retrying waits on the new checksum, which then applies the stored correction', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const a = app(storeWithSouthCorrection(), new Map([['n', north.cloud], ['s', south.cloud]]));
    a.files.set(south.cloud, south.file);
    a.activate('s');
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    expect(a.showIdentityCheck.mock.lastCall![0]).toEqual({ name: 'south.las' });
    a.showIdentityCheck.mock.lastCall![1].retry();
    expect(a.retryDigest).toHaveBeenCalledWith(south.cloud);
    expect(a.service.layerIdentityState(south.cloud)).toBe('pending');
    expect(a.runRefusal()).toMatch(/south\.las may still change/);
    expect(a.showIdentityCheck.mock.lastCall![0]).toBeNull();
    markSourceDigestSettled(south.file, SHA_SOUTH);
    expect(a.service.current()?.epsg).toBe(32613);
    expect(a.runRefusal()).toMatch(/different CRS/);
  });

  it('a failure again after a retry refuses again', () => {
    const south = layer('south.las');
    const north = layer('north.las');
    const a = app(storeWithSouthCorrection(), new Map([['n', north.cloud], ['s', south.cloud]]));
    a.files.set(south.cloud, south.file);
    a.activate('s');
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    a.coordinator.retryIdentity(south.cloud);
    markSourceDigestFailed(south.file);
    expect(a.runRefusal()).toMatch(UNVERIFIED);
  });

  it('confirming the header CRS lets the layer combine in its declared frame', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const a = app(storeWithSouthCorrection(), new Map([['n', north.cloud], ['s', south.cloud]]));
    a.activate('s');
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    a.framesChanged.mockClear();
    a.showIdentityCheck.mock.lastCall![1].confirm();
    expect(a.service.layerIdentityState(south.cloud)).toBe('confirmed');
    expect(a.framesChanged).toHaveBeenCalled();
    expect(a.runRefusal()).toBeNull();
    expect(layerIdentityRefusal(a.service, [north.cloud, south.cloud], 'compare again')).toBeNull();
    expect(a.showIdentityCheck.mock.lastCall![0]).toBeNull();
  });

  it('a CRS picked for the layer is its own correction, and is used', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const a = app(storeWithSouthCorrection(), new Map([['n', north.cloud], ['s', south.cloud]]));
    a.activate('s');
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    a.coordinator.handleCrsOverride({ epsg: 32613, kind: 'projected' });
    expect(a.service.correctionUnverified(south.cloud)).toBe(false);
    expect(a.showIdentityCheck.mock.lastCall![0]).toBeNull();
    expect(a.runRefusal()).toMatch(/different CRS/);
  });

  it('a valid pair with no SHA-keyed record stored combines although a checksum failed', () => {
    const one = layer('one.las');
    const two = layer('two.las');
    const a = app(memoryPort(), new Map([['1', one.cloud], ['2', two.cloud]]));
    a.activate('1');
    markSourceDigestSettled(one.file, 'e'.repeat(64));
    markSourceDigestFailed(two.file);
    expect(a.service.layerIdentityState(two.cloud)).toBe('failed');
    expect(a.service.correctionUnverified(two.cloud)).toBe(false);
    expect(a.runRefusal()).toBeNull();
    expect(layerIdentityRefusal(a.service, [one.cloud, two.cloud], 'compare again')).toBeNull();
  });

  it('a record stored under the file name does not make another file unverified', () => {
    const port = memoryPort();
    port.set('south.las', { epsg: 32613, kind: 'projected' });
    const svc = new CrsService(port);
    const south = layer('south.las');
    markSourceDigestFailed(south.file);
    expect(svc.correctionUnverified(south.cloud)).toBe(false);
  });
});

describe('Layer Health shows an unverified layer', () => {
  it('as a warning on its rows, never as verified', () => {
    const rows = buildLayerHealth({
      name: 'south.las', crsName: 'WGS 84 / UTM zone 12N', crsSource: 'las-vlr', horizontalUnit: 'metre', verticalUnit: 'metre',
      verticalDatum: 'NAVD88', compatibility: 'verified', mounted: true, sourceOrigin: null, frameOffset: null,
      precisionMm: null, precisionBasis: null, streaming: false, identityUnverified: true,
    });
    const crs = rows.find((r) => r.label === 'Coordinate system')!;
    expect(crs.status).toBe('warn');
    expect(crs.value).toMatch(/unverified/);
    const compat = rows.find((r) => r.label === 'Compatibility')!;
    expect(compat.status).toBe('warn');
    expect(compat.value).not.toMatch(/^verified/);
  });

  it('and the report does not approve the pair', () => {
    const report = buildCompatibilityReport([
      { name: 'north.las', compatibility: 'verified', verticalDatumKnown: true },
      { name: 'south.las', compatibility: 'verified', verticalDatumKnown: true, identityUnverified: true },
    ]);
    expect(report.verdict).not.toMatch(/can be combined/);
    expect(report.verdict).toMatch(/not combined/);
    expect(report.lines.some((l) => l.status === 'ok')).toBe(false);
    expect(report.lines.some((l) => /south\.las: file checksum not computed/.test(l.text))).toBe(true);
  });
});

describe('the Terrain row while the run is refused', () => {
  const facts = {
    kind: 'static', coverage: 'full', crs: UTM12N, pointCount: 1_000_000,
    hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
    classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
  } as unknown as ScanFacts;
  const row = (reason: string | null) => analysisRows({ facts, view: undefined, produced: new Set<ProductId>(), hasRange: false, hasFeatures: false, noShownScanReason: reason }).find((r) => r.id === 'terrain')!;
  // Both shown and unlocked; the gather combines neither, as the packaged build had it.
  const viewerOf = (layers: Map<string, object>) => ({
    clouds: () => [...layers.keys()], getCloud: (id: string) => layers.get(id) as never, gatherReads: () => false,
    isCloudVisible: () => true, isCloudLocked: () => false, hasStreamingCloud: false,
  });

  it('is Blocked with the identity refusal when a shown layer is unverified', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const svc = new CrsService(storeWithSouthCorrection());
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    const reason = terrainBlockReason(viewerOf(new Map([['n', north.cloud], ['s', south.cloud]])) as never, north.cloud as never, svc);
    expect(reason).toMatch(UNVERIFIED);
    expect(row(reason).status).toBe('blocked');
    expect(row(reason).reason).not.toMatch(/Nothing blocks/);
  });

  it('is Blocked with the unproven-frame reason when no shown layer combines', () => {
    const one = layer('one.las');
    const two = layer('two.las');
    const svc = new CrsService(memoryPort());
    const reason = terrainBlockReason(viewerOf(new Map([['1', one.cloud], ['2', two.cloud]])) as never, one.cloud as never, svc);
    expect(reason).toBe(UNPROVEN_FRAME_REASON);
    expect(row(reason).status).toBe('blocked');
  });
});

describe('the Compare refusal after the layers\' frames change', () => {
  it('is cleared once the header CRS is confirmed', async () => {
    const { compareLoadedLayers, refreshCompareRefusal } = await import('../src/app/compareExport');
    const north = layer('north.las');
    const south = layer('south.las');
    const svc = new CrsService(storeWithSouthCorrection());
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    const results: string[][] = [];
    const inspector = {
      beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'n', afterId: 's' }),
      setDifferenceAvailable: vi.fn(), setCompareResult: (l: readonly string[]) => { results.push([...l]); },
    };
    const clouds = new Map<string, object>([['n', north.cloud], ['s', south.cloud]]);
    compareLoadedLayers({ inspector: inspector as never, viewer: { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) as never }, crsService: svc });
    expect(results.at(-1)![0]).toMatch(UNVERIFIED);
    // Nothing changed: the refusal stays.
    const n = results.length;
    refreshCompareRefusal();
    expect(results.length).toBe(n);
    svc.confirmHeaderCrs(south.cloud);
    refreshCompareRefusal();
    expect(results.at(-1)).toEqual([]);
  });
});

describe('the Inspector checksum notice through the layer-frames-changed path', () => {
  it('shows Retry checksum and Confirm header CRS for the unverified active layer', async () => {
    const { installInspectorFakeDom, fakeCallbacks } = await import('./helpers/inspectorLazyHarness');
    installInspectorFakeDom();
    const { Inspector } = await import('../src/ui/Inspector');
    const inspector = new Inspector(fakeCallbacks());
    const north = layer('north.las');
    const south = layer('south.las');
    const layers = new Map([['n', north.cloud], ['s', south.cloud]]);
    const service = new CrsService(storeWithSouthCorrection());
    let activeId = 'n';
    const viewer = { streamingCloud: undefined, clouds: () => [...layers.keys()], getCloud: (id: string) => layers.get(id as 'n'), setInspectCoordinateContext: vi.fn() };
    const framesChanged = vi.fn();
    const coordinator = createCrsCoordinator({
      crsService: service, getViewer: () => viewer as unknown as Viewer, isViewerReady: () => true, getActiveId: () => activeId, debug: false,
      onOverrideApplied: framesChanged, showIdentityCheck: (c, a) => inspector.setCrsIdentityCheck(c, a),
    });
    coordinator.refreshCrsForStaticCloud(north.cloud);
    activeId = 's';
    coordinator.refreshCrsForStaticCloud(south.cloud);
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    expect(framesChanged).toHaveBeenCalled();
    const root = (inspector as unknown as { element: { querySelectorAll(s: string): Array<{ textContent: string }> } }).element;
    const labels = root.querySelectorAll('button').map((b) => b.textContent);
    expect(labels).toContain('Retry checksum');
    expect(labels).toContain('Confirm header CRS');
  });
});

describe('layers that overlay in plan only, after Confirm header CRS', () => {
  it('say their heights are not combined for want of a vertical datum, and what to do', async () => {
    const { UNPROVEN_HEIGHTS_REASON, gatherDeclineCause } = await import('../src/terrain/gatherUpAxis');
    const north = layer('north.las');
    const south = layer('south.las');
    const svc = new CrsService(storeWithSouthCorrection());
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestFailed(south.file);
    svc.confirmHeaderCrs(south.cloud);
    const layers = new Map<string, object>([['n', north.cloud], ['s', south.cloud]]);
    const viewer = {
      clouds: () => [...layers.keys()], getCloud: (id: string) => layers.get(id) as never, gatherReads: () => false,
      isCloudVisible: () => true, isCloudLocked: () => false, hasStreamingCloud: false,
      cloudCompatibility: () => 'horizontal-only',
    };
    const reason = terrainBlockReason(viewer as never, north.cloud as never, svc);
    expect(reason).toBe(UNPROVEN_HEIGHTS_REASON);
    expect(reason).toMatch(/vertical datum is not declared on every one.*Hide or lock all but one layer, then run\.$/);
    expect(gatherDeclineCause(UNPROVEN_HEIGHTS_REASON)).toMatch(/^The visible layers share a horizontal CRS/);
  });
});
