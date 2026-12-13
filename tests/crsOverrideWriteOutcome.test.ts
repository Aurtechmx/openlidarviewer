/**
 * A CRS override the browser could not store (storage full or blocked) is not
 * reported as saved. The store returns the write outcome, and the CRS panel's
 * save state reads "unsaved" for a choice and for a reset to the detected CRS.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderCrs } from '../src/ui/inspector/renderCrs';
import { FakeEl, findContaining } from './support/measurePanelDom';
import { installInspectorFakeDom } from './helpers/inspectorLazyHarness';
import { CrsService, datasetIdentity, keyForSourceSha256, type CrsOverridePort } from '../src/geo/CrsService';
import {
  _resetSuppressionLatchForTesting,
  clearOverride,
  setOverride,
  type CrsOverride,
} from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';

const UTM12N: CrsInfo = {
  source: 'epsg', name: 'WGS 84 / UTM zone 12N', epsg: 32612,
  linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false,
};

/** A port whose writes succeed until `full` is set. */
function port(): CrsOverridePort & { entries: Map<string, CrsOverride>; full: boolean } {
  const entries = new Map<string, CrsOverride>();
  const p = {
    entries,
    full: false,
    get: (k: string) => entries.get(k),
    set: (k: string, v: Omit<CrsOverride, 'updatedAt'>) => {
      if (p.full) return false;
      entries.set(k, { ...v, updatedAt: 1 });
      return true;
    },
    clear: (k: string) => {
      if (p.full) return false;
      entries.delete(k);
      return true;
    },
    keys: () => [...entries.keys()],
  };
  return p;
}

function tile(sha?: string) {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = {
    name: 'tile.las', pointCount: 1000, sourceOrigin: origin, origin,
    metadata: { crs: UTM12N }, positions: new Float32Array(3),
    bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }),
  };
  const file = new File([new Uint8Array(8)], 'tile.las');
  rememberCloudFile(cloud, file);
  if (sha) markSourceDigestSettled(file, sha);
  return { cloud, file };
}
const SHA = 'c'.repeat(64);
const open = (svc: CrsService, cloud: ReturnType<typeof tile>['cloud']) =>
  svc.resolveForScan({ name: cloud.name, detected: UTM12N, source: 'las-vlr', identity: datasetIdentity(cloud) });
const pick = (svc: CrsService, epsg: number | null, kind: 'projected' | 'detected' = 'projected') =>
  svc.setOverride({ override: { epsg, kind }, detected: UTM12N, source: 'las-vlr' });

describe('the CRS service reports a failed write', () => {
  it('a choice the store refused reads unsaved, and saved once a later write succeeds', () => {
    const p = port();
    const svc = new CrsService(p);
    open(svc, tile(SHA).cloud);
    p.full = true;
    expect(pick(svc, 32613)?.epsg).toBe(32613);
    expect(p.entries.has(keyForSourceSha256(SHA))).toBe(false);
    expect(svc.overrideSaveState()).toBe('unsaved');
    p.full = false;
    pick(svc, 32613);
    expect(svc.overrideSaveState()).toBe('saved');
  });

  it('a reset to the detected CRS whose delete the store refused reads unsaved', () => {
    const p = port();
    const svc = new CrsService(p);
    open(svc, tile(SHA).cloud);
    pick(svc, 32613);
    expect(svc.overrideSaveState()).toBe('saved');
    p.full = true;
    expect(pick(svc, null, 'detected')?.epsg).toBe(32612);
    expect(p.entries.has(keyForSourceSha256(SHA))).toBe(true);
    expect(svc.overrideSaveState()).toBe('unsaved');
  });

  it('a write held for the digest that then fails reads unsaved', () => {
    const p = port();
    const svc = new CrsService(p);
    const { cloud, file } = tile();
    open(svc, cloud);
    pick(svc, 32613);
    expect(svc.overrideSaveState()).toBe('pending');
    p.full = true;
    markSourceDigestSettled(file, SHA);
    svc.flushPendingOverrides();
    expect(svc.overrideSaveState()).toBe('unsaved');
  });
});

describe('the override store returns the write outcome', () => {
  const store = new Map<string, string>();
  let quota = false;
  beforeEach(() => {
    store.clear();
    quota = false;
    _resetSuppressionLatchForTesting();
    vi.stubGlobal('window', {
      location: { search: '' },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (quota) throw new DOMException('full', 'QuotaExceededError');
          store.set(k, v);
        },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    _resetSuppressionLatchForTesting();
  });

  it('true when written, false when the browser refuses the write', () => {
    expect(setOverride('sha256:x', { epsg: 32613, kind: 'projected' })).toBe(true);
    quota = true;
    expect(setOverride('sha256:y', { epsg: 32614, kind: 'projected' })).toBe(false);
  });

  it('a delete the browser refuses is false; nothing to delete is true', () => {
    expect(clearOverride('sha256:none')).toBe(true);
    setOverride('sha256:x', { epsg: 32613, kind: 'projected' });
    quota = true;
    expect(clearOverride('sha256:x')).toBe(false);
  });
});

describe('the CRS panel says a choice was not saved', () => {
  beforeAll(() => installInspectorFakeDom());

  it('for an override and for a reset', () => {
    const p = port();
    const svc = new CrsService(p);
    open(svc, tile(SHA).cloud);
    p.full = true;
    const chosen = pick(svc, 32613)!;
    const body = new FakeEl('div');
    renderCrs(body as unknown as HTMLElement, chosen, () => {}, svc.overrideSaveState());
    expect(findContaining(body, 'This session only: the browser could not save the override')).toBeTruthy();
    const reset = pick(svc, null, 'detected')!;
    const after = new FakeEl('div');
    renderCrs(after as unknown as HTMLElement, reset, () => {}, svc.overrideSaveState());
    expect(findContaining(after, 'This session only: the browser could not remove the saved override')).toBeTruthy();
  });
});
