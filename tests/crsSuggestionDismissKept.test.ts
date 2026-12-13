/**
 * A remembered CRS offered as a suggestion and dismissed stays dismissed for
 * the same loaded layer: the file's digest settling re-resolves the layer and
 * must not offer it again. A new layer of the same name, or a different
 * suggestion, is offered as before.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCrsCoordinator, type CrsSuggestionActions } from '../src/app/crsCoordinator';
import { CrsService, datasetIdentity, type CrsOverridePort, type OverrideSuggestion } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import type { Viewer } from '../src/render/Viewer';

const UTM15N: CrsInfo = { source: 'epsg', name: 'NAD83(2011) / UTM zone 15N', epsg: 6344, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false };

function port(): CrsOverridePort & { entries: Map<string, CrsOverride> } {
  const entries = new Map<string, CrsOverride>();
  // A legacy record for this name: offered, never applied.
  entries.set('points.las', { epsg: 32615, kind: 'projected', updatedAt: 1 });
  return { entries, get: (k) => entries.get(k), set: (k, v) => void entries.set(k, { ...v, updatedAt: 1 }), clear: (k) => void entries.delete(k), keys: () => [...entries.keys()] };
}

let seq = 0;
function layer() {
  const origin: [number, number, number] = [500_000, 4_000_000, 50];
  const cloud = { name: 'points.las', pointCount: 1000, sourceOrigin: origin, origin, metadata: { crs: UTM15N }, bounds: () => ({ min: [0, 0, 0], max: [100, 100, 10] }) };
  const file = new File([new Uint8Array([seq++])], 'points.las');
  rememberCloudFile(cloud, file);
  return { cloud, file };
}

function setup() {
  const p = port();
  const service = new CrsService(p);
  let current = layer();
  const viewer = { streamingCloud: undefined, clouds: () => ['a'], getCloud: () => current.cloud, setInspectCoordinateContext: vi.fn() };
  const showSuggestion = vi.fn<(s: OverrideSuggestion | null, a: CrsSuggestionActions) => void>();
  const coordinator = createCrsCoordinator({
    crsService: service, getViewer: () => viewer as unknown as Viewer, isViewerReady: () => true,
    getActiveId: () => 'a', debug: false, notify: vi.fn(), showSuggestion,
  });
  const openLayer = (l = layer()) => { current = l; coordinator.refreshCrsForStaticCloud(l.cloud); return l; };
  return { p, service, showSuggestion, openLayer };
}

describe('a dismissed CRS suggestion', () => {
  it('does not come back when the digest settles', () => {
    const t = setup();
    const l = t.openLayer();
    expect(t.service.overrideSuggestion()?.epsg).toBe(32615);
    t.showSuggestion.mock.lastCall![1].dismiss();
    expect(t.showSuggestion.mock.lastCall![0]).toBeNull();
    markSourceDigestSettled(l.file, 'a'.repeat(64));
    expect(t.service.overrideSuggestion()).toBeNull();
    expect(t.showSuggestion.mock.lastCall![0]).toBeNull();
    expect(t.service.current()?.epsg).toBe(6344);
    // Switching back to the same layer does not offer it either.
    t.openLayer(l);
    expect(t.service.overrideSuggestion()).toBeNull();
  });

  it('is offered again for a new layer of the same name', () => {
    const t = setup();
    t.openLayer();
    t.showSuggestion.mock.lastCall![1].dismiss();
    t.openLayer();
    expect(t.service.overrideSuggestion()?.epsg).toBe(32615);
  });

  it('a different suggestion for the same layer is offered', () => {
    const t = setup();
    const l = t.openLayer();
    t.showSuggestion.mock.lastCall![1].dismiss();
    t.p.entries.set('points.las', { epsg: 32616, kind: 'projected', updatedAt: 2 });
    t.service.resolveForScan({ name: l.cloud.name, detected: UTM15N, source: 'las-vlr', identity: datasetIdentity(l.cloud) });
    expect(t.service.overrideSuggestion()?.epsg).toBe(32616);
  });
});
