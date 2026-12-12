/**
 * A CRS choice or a "Use detected" reset made while the file's whole-file
 * SHA-256 is still being computed waits for the digest. Closing the layer in
 * that window must not lose it: the write is kept against the source File (not
 * the point cloud) and completes once the digest settles. A newer choice for
 * the same bytes, made before the first completes, wins.
 */
import { describe, expect, it } from 'vitest';
import { CrsService, datasetIdentity, keyForSourceSha256, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestFailed, markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';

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
const SHA = 'c'.repeat(64);
const KEY = keyForSourceSha256(SHA);

/** A loaded south.las declaring 12N; a new File each call, as a reopen gives. */
function south() {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = {
    name: 'south.las', pointCount: 1000, sourceOrigin: origin, origin,
    metadata: { crs: UTM12N }, positions: new Float32Array(3),
    bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }),
  };
  const file = new File([new Uint8Array(4)], 'south.las');
  rememberCloudFile(cloud, file);
  return { cloud, file };
}

/** A store holding a 13N correction for these bytes from an earlier session. */
function corrected() {
  const port = memoryPort();
  port.set(KEY, {
    epsg: 32613, kind: 'projected', detectedEpsg: 32612, detectedEpsgObserved: true,
    identity: { pointCount: 1000, extent: [100, 100, 10], min: [500_000, 4_000_000, 50], sha256: SHA },
    identityVersion: 2,
  });
  return port;
}

const open = (svc: CrsService, cloud: ReturnType<typeof south>['cloud']) =>
  svc.resolveForScan({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: datasetIdentity(cloud) });
const resolve = (svc: CrsService, cloud: ReturnType<typeof south>['cloud']) =>
  svc.resolveFor({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: datasetIdentity(cloud) });
const pick = (svc: CrsService, epsg: number | null, kind: 'projected' | 'detected' = 'projected') =>
  svc.setOverride({ override: { epsg, kind }, detected: UTM12N, source: 'las-vlr' });
const settle = (svc: CrsService, file: File) => { markSourceDigestSettled(file, SHA); svc.flushPendingOverrides(); };

describe('closing a layer while its write waits for the digest', () => {
  it('a reset completes after the layer is closed', () => {
    const port = corrected();
    const svc = new CrsService(port);
    const first = south();
    open(svc, first.cloud);
    expect(pick(svc, null, 'detected')?.epsg).toBe(32612);
    svc.forgetLayer(first.cloud);
    expect(port.entries.has(KEY)).toBe(true);
    settle(svc, first.file);
    expect(port.entries.has(KEY)).toBe(false);
    expect(svc.pendingWriteCount()).toBe(0);
    // Reopening the same bytes reads the file's own declaration.
    const again = south();
    markSourceDigestSettled(again.file, SHA);
    expect(open(new CrsService(port), again.cloud).epsg).toBe(32612);
  });

  it('a choice completes after the layer is closed', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const first = south();
    open(svc, first.cloud);
    pick(svc, 32614);
    svc.forgetLayer(first.cloud);
    settle(svc, first.file);
    expect(port.entries.get(KEY)?.epsg).toBe(32614);
    expect(port.entries.get(KEY)?.identity?.sha256).toBe(SHA);
  });

  it('a reopen before the reset completes waits, then reads the declaration', () => {
    const port = corrected();
    const svc = new CrsService(port);
    const first = south();
    open(svc, first.cloud);
    pick(svc, null, 'detected');
    svc.forgetLayer(first.cloud);
    const again = south();
    open(svc, again.cloud);
    markSourceDigestSettled(again.file, SHA);
    svc.flushPendingOverrides();
    // The closed layer's reset has not completed: the reopened layer may still change.
    expect(svc.correctionPending(again.cloud)).toBe(true);
    settle(svc, first.file);
    expect(svc.correctionPending(again.cloud)).toBe(false);
    expect(resolve(svc, again.cloud).epsg).toBe(32612);
    expect(port.entries.has(KEY)).toBe(false);
  });

  it('a newer choice on the reopened file wins over the closed layer\'s reset (digest known)', () => {
    const port = corrected();
    const svc = new CrsService(port);
    const first = south();
    open(svc, first.cloud);
    pick(svc, null, 'detected');
    svc.forgetLayer(first.cloud);
    const again = south();
    markSourceDigestSettled(again.file, SHA);
    open(svc, again.cloud);
    pick(svc, 32614);
    expect(port.entries.get(KEY)?.epsg).toBe(32614);
    settle(svc, first.file);
    expect(port.entries.get(KEY)?.epsg).toBe(32614);
  });

  for (const order of ['reopened first', 'closed first'] as const) {
    it(`a newer choice made while both digests are pending wins (${order})`, () => {
      const port = corrected();
      const svc = new CrsService(port);
      const first = south();
      open(svc, first.cloud);
      pick(svc, null, 'detected');
      svc.forgetLayer(first.cloud);
      const again = south();
      open(svc, again.cloud);
      pick(svc, 32614);
      if (order === 'reopened first') { settle(svc, again.file); settle(svc, first.file); }
      else { settle(svc, first.file); settle(svc, again.file); }
      expect(port.entries.get(KEY)?.epsg).toBe(32614);
      expect(svc.pendingWriteCount()).toBe(0);
    });
  }

  it('a closed layer whose digest fails drops the write', () => {
    const port = corrected();
    const svc = new CrsService(port);
    const first = south();
    open(svc, first.cloud);
    pick(svc, null, 'detected');
    svc.forgetLayer(first.cloud);
    markSourceDigestFailed(first.file);
    svc.flushPendingOverrides();
    expect(svc.pendingWriteCount()).toBe(0);
    expect(port.entries.has(KEY)).toBe(true);
  });

  const gc = (globalThis as { gc?: () => void }).gc;
  it.runIf(typeof gc === 'function')('the closed layer is released while its write waits', async () => {
    const svc = new CrsService(corrected());
    let ref: WeakRef<object>;
    (() => {
      const first = south();
      ref = new WeakRef(first.cloud);
      open(svc, first.cloud);
      pick(svc, null, 'detected');
      svc.forgetLayer(first.cloud);
      svc.clear();
    })();
    for (let i = 0; i < 10 && ref!.deref(); i++) { await new Promise((r) => setTimeout(r, 0)); gc!(); }
    expect(ref!.deref()).toBeUndefined();
    expect(svc.pendingWriteCount()).toBe(1);
  });
});
