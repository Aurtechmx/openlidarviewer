/**
 * A session file carries the sheet style. Opening it shows that style on the
 * page and leaves the style remembered on this device as it was.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as sessionIo from '../src/io/session';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import { setSheetStyle } from '../src/export/sheetKit/sessionStyle';

const BASE: Omit<InspectionSession, 'app' | 'kind' | 'version'> = {
  upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [],
};

function fakeStorage(start: Record<string, string> = {}) {
  const map = new Map(Object.entries(start));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

async function freshStyle() {
  vi.resetModules();
  return import('../src/export/sheetKit/sessionStyle');
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('sheet style in a session file', () => {
  it('round-trips each style', () => {
    for (const sheetStyle of ['light', 'dark', 'classic'] as const) {
      expect(parseSession(serializeSession({ ...BASE, sheetStyle })).sheetStyle).toBe(sheetStyle);
    }
  });

  it('a session without the field reads and writes without it', () => {
    const json = serializeSession(BASE);
    expect(JSON.parse(json)).not.toHaveProperty('sheetStyle');
    expect(parseSession(json)).not.toHaveProperty('sheetStyle');
  });

  it('ignores a value that is not a style and keeps the rest of the file', () => {
    for (const bad of ['sepia', 'DARK', '', 3, null, { style: 'dark' }, ['dark']]) {
      const doc = { ...JSON.parse(serializeSession(BASE)), unitSystem: 'imperial', sheetStyle: bad };
      const s = parseSession(JSON.stringify(doc));
      expect(s, JSON.stringify(bad)).not.toHaveProperty('sheetStyle');
      expect(s.unitSystem).toBe('imperial');
    }
  });

  it('a restored style is shown on the page and not stored on the device', async () => {
    const store = fakeStorage();
    vi.stubGlobal('localStorage', store);
    const page = await freshStyle();
    store.map.set(page.SHEET_STYLE_KEY, 'classic');
    const seen: string[] = [];
    page.onSheetStyleChange((s) => seen.push(s));
    page.restoreSheetStyle('dark');
    expect(page.sheetStyle()).toBe('dark');
    expect(seen).toEqual(['dark']);
    expect(store.map.get(page.SHEET_STYLE_KEY)).toBe('classic');
    expect((await freshStyle()).sheetStyle()).toBe('classic');
  });

  it('a style picked after a restore is remembered', async () => {
    const store = fakeStorage();
    vi.stubGlobal('localStorage', store);
    const page = await freshStyle();
    page.restoreSheetStyle('dark');
    page.setSheetStyle('light');
    expect(store.map.get(page.SHEET_STYLE_KEY)).toBe('light');
  });
});

describe('saving the active session', () => {
  it('writes the sheet style shown on the page', () => {
    const deps: SessionSnapshotDeps = {
      getViewer: () => ({
        clouds: () => [],
        streamingCloud: null,
        measure: { unitSystem: 'metric', getMeasurements: () => [] },
        annotate: { getAnnotations: () => [] },
      }) as never,
      activeCloud: () => null,
      analysedResult: () => null,
      verticalUnitToMetres: () => null,
      captureViewState: () => ({}),
      savedViews: () => [],
      origin: () => [0, 0, 0],
      crs: () => null,
      layerGroups: () => [],
      appVersion: 'test',
    };
    setSheetStyle('dark');
    expect(parseSession(serializeActiveSession(sessionIo, deps)).sheetStyle).toBe('dark');
    setSheetStyle('light');
    expect(parseSession(serializeActiveSession(sessionIo, deps)).sheetStyle).toBe('light');
  });
});
