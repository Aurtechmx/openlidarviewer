/**
 * A user CRS override on a local file belongs to that file: it is bound to the
 * loaded layer at once, and stored under the source's whole-file SHA-256.
 * Two different files with the same name keep separate overrides; a record
 * found only by name or by the sampled fingerprint is a suggestion.
 */
import { describe, expect, it } from 'vitest';
import { CrsService, datasetIdentity, keyForSourceSha256, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { prepareEpochFrames } from '../src/app/epochFramePrep';
import { compareSpatialFrames } from '../src/geo/frameCompatibility';

function memoryPort(): CrsOverridePort & { entries: Map<string, CrsOverride> } {
  const entries = new Map<string, CrsOverride>();
  return {
    entries,
    get: (key) => entries.get(key),
    set: (key, value) => { entries.set(key, { ...value, updatedAt: Date.now() }); },
    clear: (key) => { entries.delete(key); },
  };
}

const UTM12N: CrsInfo = {
  source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612,
  linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false,
};

/** Same sampled fingerprint for every file: same head, tail and size, different interior. */
const SAMPLED = 'olvsrc1-file:aaaa';

/** A loaded `tile.las` with a held File; `sha` settles its whole-file digest when given. */
function tile(sha?: string) {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = {
    name: 'tile.las',
    pointCount: 1000,
    sourceOrigin: origin,
    origin,
    sourceDigest: SAMPLED,
    metadata: { crs: UTM12N },
    positions: new Float32Array(3),
    bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }),
  };
  const file = new File([new Uint8Array(8)], 'tile.las');
  rememberCloudFile(cloud, file);
  if (sha) markSourceDigestSettled(file, sha);
  return { cloud, file };
}

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function open(svc: CrsService, cloud: ReturnType<typeof tile>['cloud']) {
  return svc.resolveForScan({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: datasetIdentity(cloud) });
}
function resolve(svc: CrsService, cloud: ReturnType<typeof tile>['cloud']) {
  return svc.resolveFor({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: datasetIdentity(cloud) });
}
function pick(svc: CrsService, epsg: number) {
  return svc.setOverride({ override: { epsg, kind: 'projected' }, detected: UTM12N, source: 'las-vlr' });
}

describe('same-named local files keep separate CRS overrides', () => {
  it('an override on A leaves B at its header CRS, and Compare refuses the pair', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const a = tile(SHA_A).cloud;
    const b = tile(SHA_B).cloud;
    open(svc, a);
    expect(pick(svc, 32613)?.epsg).toBe(32613);
    expect(resolve(svc, b).epsg).toBe(32612);
    expect(open(svc, b).userConfirmed).not.toBe(true);
    expect(svc.current()?.epsg).toBe(32612);
    expect(resolve(svc, a).epsg).toBe(32613);
    const prepared = prepareEpochFrames(svc, a, b);
    expect(prepared.ctxA.epsg).toBe(32613);
    expect(prepared.ctxB.epsg).toBe(32612);
    expect(compareSpatialFrames(prepared.ctxA, prepared.ctxB).horizontalFrameConflict).toBe(true);
  });

  it('separate overrides for A and B survive switching and a reload', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const a = tile(SHA_A).cloud;
    const b = tile(SHA_B).cloud;
    open(svc, a); pick(svc, 32613);
    open(svc, b); pick(svc, 32614);
    expect(open(svc, a).epsg).toBe(32613);
    expect(open(svc, b).epsg).toBe(32614);
    expect(port.entries.has(keyForSourceSha256(SHA_A))).toBe(true);
    expect(port.entries.has(keyForSourceSha256(SHA_B))).toBe(true);
    // Reload: a new service over the same store, new layer objects.
    const reloaded = new CrsService(port);
    expect(open(reloaded, tile(SHA_A).cloud).epsg).toBe(32613);
    expect(open(reloaded, tile(SHA_B).cloud).epsg).toBe(32614);
  });

  it('reopening the same bytes applies the override automatically', () => {
    const port = memoryPort();
    const first = new CrsService(port);
    open(first, tile(SHA_A).cloud); pick(first, 32613);
    const again = new CrsService(port);
    const crs = open(again, tile(SHA_A).cloud);
    expect(crs.epsg).toBe(32613);
    expect(crs.userConfirmed).toBe(true);
    expect(again.overrideSuggestion()).toBeNull();
  });

  it('files sharing the sampled fingerprint but not the whole-file digest do not share', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    open(svc, tile(SHA_A).cloud); pick(svc, 32613);
    const other = new CrsService(port);
    const b = tile(SHA_B).cloud;
    expect(datasetIdentity(b)?.digest).toBe(SAMPLED);
    expect(open(other, b).epsg).toBe(32612);
  });

  it('a legacy name-keyed record is suggested, not applied', () => {
    const port = memoryPort();
    port.set('tile.las', {
      epsg: 32613, kind: 'projected', detectedEpsg: 32612, detectedEpsgObserved: true,
      identity: { pointCount: 1000, extent: [100, 100, 10], min: [500_000, 4_000_000, 50], digest: SAMPLED },
      identityVersion: 2,
    });
    const svc = new CrsService(port);
    const a = tile(SHA_A).cloud;
    expect(open(svc, a).epsg).toBe(32612);
    expect(svc.overrideSuggestion()).toMatchObject({ epsg: 32613, reason: 'legacy' });
    expect(svc.acceptOverrideSuggestion()?.epsg).toBe(32613);
    expect(port.entries.has(keyForSourceSha256(SHA_A))).toBe(true);
  });

  it('an override set while the digest is pending is kept on the layer and written once it settles', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const { cloud, file } = tile();
    open(svc, cloud);
    expect(pick(svc, 32613)?.epsg).toBe(32613);
    expect(resolve(svc, cloud).epsg).toBe(32613);
    expect(port.entries.size).toBe(0);
    markSourceDigestSettled(file, SHA_A);
    svc.flushPendingOverrides();
    expect(port.entries.get(keyForSourceSha256(SHA_A))?.epsg).toBe(32613);
    expect(open(new CrsService(port), tile(SHA_A).cloud).epsg).toBe(32613);
  });

  it('clearing A leaves B', () => {
    const port = memoryPort();
    const svc = new CrsService(port);
    const a = tile(SHA_A).cloud;
    const b = tile(SHA_B).cloud;
    open(svc, a); pick(svc, 32613);
    open(svc, b); pick(svc, 32614);
    open(svc, a);
    svc.setOverride({ override: { epsg: null, kind: 'detected' }, detected: UTM12N, source: 'las-vlr' });
    expect(resolve(svc, a).epsg).toBe(32612);
    expect(resolve(svc, b).epsg).toBe(32614);
    expect(port.entries.has(keyForSourceSha256(SHA_A))).toBe(false);
  });
});
