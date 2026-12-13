/**
 * A session imported with no scan open says which scan it needs, and its
 * notice offers "Open scan", which opens the scan file picker. Dropping a file
 * is hard or impossible on a phone, so the notice cannot rely on it. The chosen
 * file then goes through the normal open path, where the held restore applies.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { importSession, type SessionIoDeps, type SessionModule } from '../src/app/sessionIo';
import { serializeSession, parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict } from '../src/io/session';
import { clearPendingSessionRestore, replaceWaitingSessions } from '../src/app/pendingSessionRestore';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement } from '../src/render/measure/types';
import type { Viewer } from '../src/render/Viewer';
import { OPEN_SCAN } from '../src/ui/actionNames';

const CURRENT = '0.6.3';
const module: SessionModule = { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict };
const asFile = (text: string, name: string): File => ({ text: async () => text, name, size: text.length }) as unknown as File;

const plain: Measurement = { id: 'm1', kind: 'distance', name: 'D1', points: [[0, 0, 0], [1, 0, 0]] };
const graded: Measurement = { ...plain, trust: { grade: 'green', caption: 'Supported', reasons: [], presentable: true } } as Measurement;

const FOOT_CRS = {
  kind: 'projected', name: 'NAD83 / California zone 1 (ftUS)', epsg: 2225, linearUnit: 'us-survey-foot',
  linearUnitToMetres: 1200 / 3937, source: 'user-override', confidence: 'high', userConfirmed: true,
} as ResolvedCrs;
const METRE_CRS = { ...FOOT_CRS, name: 'WGS 84 / UTM zone 10N', epsg: 32610, linearUnit: 'metre', linearUnitToMetres: 1 } as ResolvedCrs;

function sessionFile(m: Measurement, crs?: ResolvedCrs): File {
  return asFile(serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [m], annotations: [], software: CURRENT,
    ...(crs ? { crs } : {}),
    scanSummary: { fileName: 'site.laz', sourcePoints: 1000, width: 10, depth: 10, height: 3 },
  } as never), 'site.olvsession');
}

/** No scan open: the viewer is empty, as after a session is opened first. */
function scene(extra: Partial<SessionIoDeps> = {}) {
  const showToast = vi.fn();
  const viewer = {
    clouds: () => [] as string[], hasStreamingCloud: false, streamingCloud: null, getCloud: () => undefined,
    measure: { loadMeasurements: vi.fn(), getMeasurements: () => [], unitSystem: 'metric' },
    annotate: { loadAnnotations: vi.fn(), getAnnotations: () => [] },
  };
  const deps: SessionIoDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer as unknown as Viewer, loadSession: async () => module, appVersion: CURRENT,
    getActiveScanId: () => null, getActiveLayerId: () => null, getActiveCloud: () => null, exportOrigin: () => [0, 0, 0],
    bookmarks: { restore: vi.fn(), names: () => [] }, setInspectorViews: vi.fn(), restoreLayerGroups: vi.fn(), refreshMeasurePanel: vi.fn(),
    refreshAnnotationPanel: vi.fn(), applyViewState: vi.fn(), setCrsOverride: vi.fn(() => null), showToast, setDropError: vi.fn(),
    ...extra,
  };
  return { deps, showToast };
}

type Action = { readonly label: string; readonly onClick: () => void };
/** The last toast and its actions, as a list. */
function lastToast(showToast: ReturnType<typeof vi.fn>): { text: string; actions: Action[] } {
  const call = showToast.mock.calls.at(-1)!;
  const a = call[1] as Action | readonly Action[] | undefined;
  return { text: String(call[0]), actions: a === undefined ? [] : 'label' in a ? [a] : [...a] };
}

afterEach(() => {
  replaceWaitingSessions();
  clearPendingSessionRestore();
});

describe('a session imported with no scan open', () => {
  it('offers Open scan beside graded evidence, and the action opens the picker', async () => {
    const openScanPicker = vi.fn();
    const s = scene({ openScanPicker });
    await importSession(sessionFile(graded), {}, s.deps);
    const t = lastToast(s.showToast);
    expect(t.text).toMatch(/^Evidence restored/);
    expect(t.text).toMatch(/open or drop “site\.laz”/i);
    expect(t.actions.map((a) => a.label)).toEqual([OPEN_SCAN]);
    t.actions[0].onClick();
    expect(openScanPicker).toHaveBeenCalledTimes(1);
  });

  it('offers Open scan when no measurement is graded', async () => {
    const openScanPicker = vi.fn();
    const s = scene({ openScanPicker });
    await importSession(sessionFile(plain), {}, s.deps);
    const t = lastToast(s.showToast);
    expect(t.text).toContain('Session restored');
    expect(t.text).toMatch(/open or drop “site\.laz”/i);
    expect(t.actions.map((a) => a.label)).toEqual([OPEN_SCAN]);
    t.actions[0].onClick();
    expect(openScanPicker).toHaveBeenCalledTimes(1);
  });

  it('keeps the coordinate system action and adds Open scan after it', async () => {
    const openScanPicker = vi.fn();
    const s = scene({ openScanPicker, setCrsOverride: vi.fn(() => FOOT_CRS), currentCrs: () => METRE_CRS });
    await importSession(sessionFile(graded, FOOT_CRS), {}, s.deps);
    const t = lastToast(s.showToast);
    expect(t.text).toMatch(/open or drop “site\.laz”/i);
    expect(t.actions.map((a) => a.label)).toEqual(['Keep', OPEN_SCAN]);
    // Open scan is the bright one; the order, and so the focus order, is unchanged.
    expect(t.actions.map((a) => (a as { primary?: boolean }).primary === true)).toEqual([false, true]);
    t.actions[1].onClick();
    expect(openScanPicker).toHaveBeenCalledTimes(1);
  });

  it('offers no picker action when the host has none', async () => {
    const s = scene();
    await importSession(sessionFile(graded), {}, s.deps);
    const t = lastToast(s.showToast);
    expect(t.text).toMatch(/open or drop “site\.laz”/i);
    expect(t.actions).toEqual([]);
  });
});
