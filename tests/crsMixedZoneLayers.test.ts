/**
 * Layers in different UTM zones, where one zone comes from a stored CRS
 * correction keyed by the file's whole-file SHA-256. The correction applies
 * only once the digest settles, which can happen while another layer is
 * active. Every check that combines layers (Layer Health, the terrain run and
 * its exports, Compare) must see each layer's own resolved frame, refresh
 * when it changes, and wait while a correction is still pending.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createCrsCoordinator } from '../src/app/crsCoordinator';
import { CrsService, datasetIdentity, keyForSourceSha256, resolveLayerCrs, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestFailed, markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { terrainRunCrsRefusal } from '../src/app/projectFrame';
import { prepareEpochFrames } from '../src/app/epochFramePrep';
import { pendingCorrectionRefusal } from '../src/app/layerFrames';
import type { Viewer } from '../src/render/Viewer';

function memoryPort(): CrsOverridePort & { entries: Map<string, CrsOverride> } {
  const entries = new Map<string, CrsOverride>();
  return {
    entries,
    get: (key) => entries.get(key),
    set: (key, value) => { entries.set(key, { ...value, updatedAt: Date.now() }); },
    clear: (key) => { entries.delete(key); },
    keys: () => [...entries.keys()],
  };
}

const UTM12N: CrsInfo = { source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };

let fileSeq = 0;
/** A loaded local static layer declaring 12N. Its digest settles only when the test says so. */
function layer(name: string) {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = {
    name,
    pointCount: 1000,
    sourceOrigin: origin,
    origin,
    metadata: { crs: UTM12N },
    positions: new Float32Array(3),
    bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }),
  };
  const file = new File([new Uint8Array([fileSeq++])], name);
  rememberCloudFile(cloud, file);
  return { cloud, file };
}

const SHA_SOUTH = 'c'.repeat(64);
const SHA_NORTH = 'd'.repeat(64);

/** A store holding the 13N correction the user made for south.las in an earlier session. */
function storeWithSouthCorrection() {
  const port = memoryPort();
  port.set(keyForSourceSha256(SHA_SOUTH), {
    epsg: 32613, kind: 'projected', detectedEpsg: 32612, detectedEpsgObserved: true,
    identity: { pointCount: 1000, extent: [100, 100, 10], min: [500_000, 4_000_000, 50], sha256: SHA_SOUTH },
    identityVersion: 2,
  });
  return port;
}

/** The viewer, coordinator and service as the shell wires them, over `layers`. */
function app(port: CrsOverridePort, layers: Map<string, ReturnType<typeof layer>['cloud']>) {
  const service = new CrsService(port);
  let activeId: string | null = null;
  const viewer = {
    streamingCloud: undefined as unknown,
    clouds: () => [...layers.keys()],
    getCloud: (id: string) => layers.get(id),
    setInspectCoordinateContext: vi.fn(),
  };
  const framesChanged = vi.fn();
  const coordinator = createCrsCoordinator({
    crsService: service,
    getViewer: () => viewer as unknown as Viewer,
    isViewerReady: () => true,
    getActiveId: () => activeId,
    debug: false,
    onOverrideApplied: framesChanged,
  });
  const activate = (id: string) => { activeId = id; coordinator.refreshCrsForStaticCloud(layers.get(id)!); };
  // The terrain gather reads every layer (both shown, unlocked and, as the stale flags had it, compatible).
  const terrainViewer = {
    clouds: () => [...layers.keys()],
    getCloud: (id: string) => layers.get(id) as never,
    gatherReads: () => true,
    isCloudVisible: () => true,
    isCloudLocked: () => false,
  };
  const runRefusal = () => terrainRunCrsRefusal(terrainViewer, (activeId ? layers.get(activeId) : null) as never, service);
  return { service, coordinator, framesChanged, activate, runRefusal };
}

describe('a stored correction that settles for one of two layers', () => {
  for (const order of ['north first', 'south first'] as const) {
    it(`re-judges the layers and refuses the mixed terrain run (${order})`, () => {
      const north = layer('north.las');
      const south = layer('south.las');
      const layers = new Map(order === 'north first' ? [['n', north.cloud], ['s', south.cloud]] : [['s', south.cloud], ['n', north.cloud]]);
      const a = app(storeWithSouthCorrection(), layers);
      a.activate(order === 'north first' ? 'n' : 's');
      a.activate('s');
      // Hashing: south's correction could still apply, so the combination waits.
      expect(resolveLayerCrs(a.service, south.cloud).epsg).toBe(32612);
      expect(a.runRefusal()).toMatch(/may still change/);
      markSourceDigestSettled(north.file, SHA_NORTH);
      expect(a.runRefusal()).toMatch(/south\.las may still change/);
      const before = a.service.crsRevision();
      a.framesChanged.mockClear();
      markSourceDigestSettled(south.file, SHA_SOUTH);
      // The active scan picked up 13N, the layers were re-judged, and the revision moved.
      expect(a.service.current()?.epsg).toBe(32613);
      expect(resolveLayerCrs(a.service, south.cloud).epsg).toBe(32613);
      expect(resolveLayerCrs(a.service, north.cloud).epsg).toBe(32612);
      expect(a.framesChanged).toHaveBeenCalled();
      expect(a.service.crsRevision()).toBeGreaterThan(before);
      // The active scan is among the layers read, and the run is still refused.
      expect(a.runRefusal()).toMatch(/^The layers the run would read have a different CRS/);
    });
  }

  it('a correction that settles while another layer is active reaches the non-active layer', () => {
    const north = layer('north.las');
    const south = layer('south.las');
    const layers = new Map([['n', north.cloud], ['s', south.cloud]]);
    const a = app(storeWithSouthCorrection(), layers);
    a.activate('s');
    // Switch while south is hashing.
    a.activate('n');
    markSourceDigestSettled(north.file, SHA_NORTH);
    const rev = a.service.crsRevision();
    a.framesChanged.mockClear();
    markSourceDigestSettled(south.file, SHA_SOUTH);
    // north stays active and 12N; the Layer Health resolve for south shows 13N.
    expect(a.service.current()?.epsg).toBe(32612);
    expect(resolveLayerCrs(a.service, south.cloud).epsg).toBe(32613);
    expect(a.framesChanged).toHaveBeenCalledTimes(1);
    // A terrain result computed before (stamped `rev`) is out of date now.
    expect(a.service.crsRevision()).not.toBe(rev);
    expect(a.runRefusal()).toMatch(/different CRS/);
  });

  it('a valid pair in one zone still combines', () => {
    const one = layer('one.las');
    const two = layer('two.las');
    const layers = new Map([['1', one.cloud], ['2', two.cloud]]);
    const a = app(memoryPort(), layers);
    a.activate('1');
    // No SHA-keyed record in the store: nothing could still apply, so nothing waits.
    expect(a.runRefusal()).toBeNull();
    markSourceDigestSettled(one.file, 'e'.repeat(64));
    markSourceDigestSettled(two.file, 'f'.repeat(64));
    expect(a.runRefusal()).toBeNull();
    const prepared = prepareEpochFrames(a.service, one.cloud as never, two.cloud as never);
    expect(prepared.frameRefusal).toBeNull();
  });
});

describe('Compare reads each layer on its own', () => {
  it('refuses the mixed pair, and waits while a correction is pending', () => {
    const port = storeWithSouthCorrection();
    const svc = new CrsService(port);
    const north = layer('north.las');
    const south = layer('south.las');
    expect(pendingCorrectionRefusal(svc, [north.cloud, south.cloud], 'compare again')).toMatch(/north\.las, south\.las may still change.*compare again\.$/);
    markSourceDigestSettled(north.file, SHA_NORTH);
    markSourceDigestSettled(south.file, SHA_SOUTH);
    expect(pendingCorrectionRefusal(svc, [north.cloud, south.cloud], 'compare again')).toBeNull();
    const prepared = prepareEpochFrames(svc, north.cloud as never, south.cloud as never);
    expect(prepared.comparable).toBe(false);
    expect(prepared.frameRefusal).toBe('the epochs are in different coordinate systems (EPSG:32612 vs EPSG:32613).');
  });
});

describe('the last action before the digest wins', () => {
  const pick = (svc: CrsService, epsg: number | null, kind: 'projected' | 'detected' = 'projected') =>
    svc.setOverride({ override: { epsg, kind }, detected: UTM12N, source: 'las-vlr' });
  const open = (svc: CrsService, cloud: ReturnType<typeof layer>['cloud']) =>
    svc.resolveForScan({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: identityOf(cloud) });

  it('a reset while hashing deletes the stored record once the digest settles', () => {
    const port = storeWithSouthCorrection();
    const svc = new CrsService(port);
    const south = layer('south.las');
    open(svc, south.cloud);
    expect(pick(svc, null, 'detected')?.epsg).toBe(32612);
    expect(port.entries.has(keyForSourceSha256(SHA_SOUTH))).toBe(true);
    markSourceDigestSettled(south.file, SHA_SOUTH);
    svc.flushPendingOverrides();
    expect(port.entries.has(keyForSourceSha256(SHA_SOUTH))).toBe(false);
    // The next open of the same bytes reads the file's own declaration.
    expect(open(new CrsService(port), withSha(layer('south.las'), SHA_SOUTH).cloud).epsg).toBe(32612);
  });

  it('set, reset, set while hashing stores the last set', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const south = layer('south.las');
    open(svc, south.cloud);
    pick(svc, 32613);
    pick(svc, null, 'detected');
    pick(svc, 32614);
    expect(svc.overrideSaveState()).toBe('pending');
    markSourceDigestSettled(south.file, SHA_SOUTH);
    svc.flushPendingOverrides();
    expect(port.entries.get(keyForSourceSha256(SHA_SOUTH))?.epsg).toBe(32614);
    expect(svc.overrideSaveState()).toBe('saved');
    expect(svc.pendingWriteCount()).toBe(0);
  });

  it('set then reset while hashing leaves nothing stored', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const south = layer('south.las');
    open(svc, south.cloud);
    pick(svc, 32613);
    pick(svc, null, 'detected');
    markSourceDigestSettled(south.file, SHA_SOUTH);
    svc.flushPendingOverrides();
    expect(port.entries.size).toBe(0);
  });
});

describe('pending writes do not hold closed layers', () => {
  it('a failed digest drops the pending write and keeps the override for this session', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const south = layer('south.las');
    svc.resolveForScan({ name: south.cloud.name, detected: UTM12N, source: 'las-vlr', identity: identityOf(south.cloud) });
    svc.setOverride({ override: { epsg: 32613, kind: 'projected' }, detected: UTM12N, source: 'las-vlr' });
    expect(svc.pendingWriteCount()).toBe(1);
    markSourceDigestFailed(south.file);
    svc.flushPendingOverrides();
    expect(svc.pendingWriteCount()).toBe(0);
    expect(svc.overrideSaveState()).toBe('session');
    expect(svc.current()?.epsg).toBe(32613);
    expect(port.entries.size).toBe(0);
    // Nothing is pending for a layer whose digest failed.
    expect(svc.correctionPending(south.cloud)).toBe(false);
  });

  it('closing a layer keeps its pending write against the file; clear() forgets the active identity', () => {
    const svc = new CrsService(memoryPort());
    const south = layer('south.las');
    svc.resolveForScan({ name: south.cloud.name, detected: UTM12N, source: 'las-vlr', identity: identityOf(south.cloud) });
    svc.setOverride({ override: { epsg: 32613, kind: 'projected' }, detected: UTM12N, source: 'las-vlr' });
    expect(svc.pendingWriteCount()).toBe(1);
    svc.forgetLayer(south.cloud);
    expect(svc.pendingWriteCount()).toBe(1);
    markSourceDigestFailed(south.file);
    svc.flushPendingOverrides();
    expect(svc.pendingWriteCount()).toBe(0);
    svc.clear();
    expect(svc.overrideSaveState()).toBeNull();
    expect((svc as unknown as { _currentIdentity: unknown })._currentIdentity).toBeUndefined();
  });

  const gc = (globalThis as { gc?: () => void }).gc;
  it.runIf(typeof gc === 'function')('a pending write does not keep a dropped layer alive', async () => {
    const svc = new CrsService(memoryPort());
    let ref: WeakRef<object>;
    (() => {
      const south = layer('south.las');
      ref = new WeakRef(south.cloud);
      svc.resolveForScan({ name: south.cloud.name, detected: UTM12N, source: 'las-vlr', identity: identityOf(south.cloud) });
      svc.setOverride({ override: { epsg: 32613, kind: 'projected' }, detected: UTM12N, source: 'las-vlr' });
      svc.clear();
    })();
    for (let i = 0; i < 10 && ref!.deref(); i++) { await new Promise((r) => setTimeout(r, 0)); gc!(); }
    expect(ref!.deref()).toBeUndefined();
    expect(svc.pendingWriteCount()).toBe(0);
  });
});

describe('a local COPC file keeps its correction across a reload', () => {
  const fixture = new URL('./fixtures/copc/terrain-access-utm.copc.laz', import.meta.url);
  const bytes = readFileSync(fixture);
  const sha = createHash('sha256').update(bytes).digest('hex');

  /** A streamed cloud over the local fixture file, as openStreaming holds it. */
  function stream() {
    const file = new File([bytes], 'terrain-access-utm.copc.laz');
    const cloud = {
      name: 'terrain-access-utm.copc.laz',
      kind: 'copc' as const,
      renderOrigin: [500_000, 4_000_000, 0] as [number, number, number],
      sourcePointCount: 5000,
      crs: () => UTM12N,
      dataBounds: () => [0, 0, 0, 100, 100, 10],
    };
    rememberCloudFile(cloud, file);
    return { cloud, file };
  }
  function session(port: CrsOverridePort, s: ReturnType<typeof stream>) {
    const service = new CrsService(port);
    const viewer = { streamingCloud: s.cloud, clouds: () => [], getCloud: () => undefined, setInspectCoordinateContext: vi.fn() };
    const coordinator = createCrsCoordinator({ crsService: service, getViewer: () => viewer as unknown as Viewer, isViewerReady: () => true, getActiveId: () => null, debug: false });
    coordinator.refreshCrsForStreamingCloud(s.cloud);
    return { service, coordinator };
  }

  it('is saved under the file SHA-256 and restored once the digest settles on reopen', () => {
    const port = memoryPort();
    const first = stream();
    const a = session(port, first);
    a.coordinator.handleCrsOverride({ epsg: 32613, kind: 'projected' });
    expect(a.service.current()?.epsg).toBe(32613);
    expect(a.service.overrideSaveState()).toBe('pending');
    markSourceDigestSettled(first.file, sha);
    expect(port.entries.get(keyForSourceSha256(sha))?.epsg).toBe(32613);
    expect(a.service.overrideSaveState()).toBe('saved');
    // Reload: a new session over the same store and a new File of the same bytes.
    const again = stream();
    const b = session(port, again);
    expect(b.service.current()?.epsg).toBe(32612);
    markSourceDigestSettled(again.file, sha);
    expect(b.service.current()?.epsg).toBe(32613);
    expect(b.service.current()?.userConfirmed).toBe(true);
  });

  it('openStreaming hashes a local file and never a remote one', () => {
    const src = readFileSync(new URL('../src/app/openStreaming.ts', import.meta.url), 'utf8');
    expect(src).toContain('if (localFile) { rememberCloudFile(cloud, localFile); prefetchDigestWhenIdle(cloud); }');
  });
});

/** The identity the shell passes for a static layer. */
function identityOf(cloud: ReturnType<typeof layer>['cloud']) {
  return datasetIdentity(cloud);
}
function withSha(l: ReturnType<typeof layer>, sha: string) {
  markSourceDigestSettled(l.file, sha);
  return l;
}
