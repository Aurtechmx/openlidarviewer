/**
 * sessionUnitSystem.test.ts
 *
 * A session file records the unit system its figures were read in. Opening it
 * puts that unit system back, so a distance saved as 107.52 ft reads so again,
 * and the next save records it.
 */
import { describe, expect, it, vi } from 'vitest';
import { importSession, type SessionIoDeps } from '../src/app/sessionIo';
import * as sessionModule from '../src/io/session';
import type { UnitSystem } from '../src/render/measure/types';

async function open(saved: UnitSystem, onScreen: UnitSystem) {
  const measure = {
    unitSystem: onScreen,
    setUnitSystem: vi.fn((u: UnitSystem) => { measure.unitSystem = u; }),
    loadMeasurements: vi.fn(),
    getMeasurements: () => [],
  };
  const viewer = { clouds: () => [], hasStreamingCloud: false, streamingCloud: null, getCloud: () => undefined, measure, annotate: { loadAnnotations: vi.fn(), getAnnotations: () => [] } };
  const setDropError = vi.fn();
  const deps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer, loadSession: async () => sessionModule, appVersion: '0.0.0',
    getActiveScanId: () => null, getActiveLayerId: () => null, getActiveCloud: () => null, exportOrigin: () => [0, 0, 0],
    bookmarks: { restore: vi.fn(), names: () => [] }, setInspectorViews: vi.fn(), restoreLayerGroups: vi.fn(),
    refreshMeasurePanel: vi.fn(), refreshAnnotationPanel: vi.fn(), applyViewState: vi.fn(), setCrsOverride: vi.fn(), showToast: vi.fn(), setDropError,
  } as unknown as SessionIoDeps;
  const json = sessionModule.serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: saved, views: [], measurements: [], annotations: [] });
  await importSession({ text: async () => json } as unknown as File, {}, deps);
  expect(setDropError).not.toHaveBeenCalled();
  return measure;
}

describe('the unit system of an opened session', () => {
  it.each([['imperial', 'metric'], ['metric', 'imperial']] as const)('is %s again when the page reads %s', async (saved, onScreen) => {
    expect((await open(saved, onScreen)).unitSystem).toBe(saved);
  });

  it('is left alone when the page already reads it', async () => {
    expect((await open('imperial', 'imperial')).setUnitSystem).not.toHaveBeenCalled();
  });
});
