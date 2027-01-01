/**
 * A session dropped on the wrong scan waits for its own.
 *
 * The refused import keeps the file. Each scan that opens afterwards is offered
 * it, through the same match a dropped session meets, until its own scan opens
 * and it applies, once. Closing the wrong scan does not forget it; another
 * session dropped meanwhile replaces it.
 *
 * The scene here is a list of static scans with one active, the way a scan
 * opened beside another becomes the active one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { importSession, type SessionIoDeps, type SessionModule } from '../src/app/sessionIo';
import { serializeSession, parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict } from '../src/io/session';
import type { SessionScanSummary } from '../src/io/session';
import {
  clearPendingSessionRestore,
  markPendingSessionRestore,
  offerSessionAwaitingScan,
  replaceWaitingSessions,
  takePendingSessionRestore,
} from '../src/app/pendingSessionRestore';
import { setCloudUpResolver } from '../src/render/layerUpRegistry';
import { activateCommittedStreamingCloud, type OpenStreamingDeps } from '../src/app/openStreaming';
import type { Viewer } from '../src/render/Viewer';
import type { Measurement } from '../src/render/measure/types';

const CURRENT = '0.6.3';
const asFile = (text: string, name: string): File => ({ text: async () => text, name, size: text.length }) as unknown as File;
const module: SessionModule = { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict };

interface Scan { readonly id: string; readonly name: string; readonly size: number }
const W: Scan = { id: 'w', name: 'w.las', size: 100 };
const X: Scan = { id: 'x', name: 'x.las', size: 10 };
const Y: Scan = { id: 'y', name: 'y.las', size: 50 };
/** X's extents under another name: a partial match for a session saved over X. */
const X_COPY: Scan = { id: 'x-copy', name: 'x-copy.las', size: 10 };
/** A COPC streamed rather than opened whole. */
const XC: Scan = { id: 'xc', name: 'x.copc.laz', size: 10 };

const SHA = 'a'.repeat(64);
const summaryOf = (s: Scan): SessionScanSummary => ({ fileName: s.name, sourcePoints: 1000, width: s.size, depth: s.size, height: 3 });
const line: Measurement = { id: 'm1', kind: 'distance', name: 'D1', points: [[0, 0, 0], [1, 0, 0]] };
const sessionFor = (s: Scan, name = 'site.olvsession', extra: { upAxis?: 'y' | 'z'; summary?: Partial<SessionScanSummary> } = {}): File =>
  asFile(serializeSession({ upAxis: extra.upAxis ?? 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [line], annotations: [], software: CURRENT, scanSummary: { ...summaryOf(s), ...extra.summary } }), name);

/** The streaming source a COPC open attaches. */
const streamOf = (s: Scan) => ({ kind: 'copc' as const, name: s.name, sourcePointCount: 1000, dataBounds: () => [0, 0, 0, s.size, s.size, 3] as const, crs: () => null });

/** The collaborators a committed stream publishes to; only the toast is read. */
const streamingDeps = (showToast: (m: string) => void): OpenStreamingDeps => {
  const viewer = { measure: { reset: vi.fn() }, annotate: { reset: vi.fn() } };
  return new Proxy({ showToast, getViewer: () => viewer, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn(), stage: { hideEmptyState: vi.fn() } } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : new Proxy(vi.fn(), { get: () => vi.fn() })),
  }) as unknown as OpenStreamingDeps;
};

function scene(extra: Partial<SessionIoDeps> = {}) {
  let open: Scan[] = [];
  let active: Scan | null = null;
  let streaming: ReturnType<typeof streamOf> | null = null;
  // One object per scan, as the viewer holds: the import checks the active scan is still the one it matched.
  const clouds = new Map<string, object>();
  const cloudOf = (s: Scan): object => {
    if (!clouds.has(s.id)) clouds.set(s.id, { name: s.name, pointCount: 1000, bounds: () => ({ min: [0, 0, 0], max: [s.size, s.size, 3] }), sourceFormat: 'las', metadata: { crs: null } });
    return clouds.get(s.id)!;
  };
  const loadMeasurements = vi.fn();
  const showToast = vi.fn();
  const viewer = {
    clouds: () => open.map((s) => s.id),
    get hasStreamingCloud() { return streaming !== null; },
    get streamingCloud() { return streaming; },
    getCloud: (id: string) => { const s = open.find((o) => o.id === id); return s ? cloudOf(s) : undefined; },
    measure: { loadMeasurements, getMeasurements: () => [], unitSystem: 'metric' },
    annotate: { loadAnnotations: vi.fn(), getAnnotations: () => [] },
  };
  const deps: SessionIoDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer as unknown as Viewer, loadSession: async () => module, appVersion: CURRENT,
    getActiveScanId: () => active?.id ?? null, getActiveLayerId: () => null,
    getActiveCloud: () => (active ? cloudOf(active) : null) as never, exportOrigin: () => [0, 0, 0],
    bookmarks: { restore: vi.fn(), names: () => [] }, setInspectorViews: vi.fn(), restoreLayerGroups: vi.fn(), refreshMeasurePanel: vi.fn(),
    refreshAnnotationPanel: vi.fn(), applyViewState: vi.fn(), setCrsOverride: vi.fn(), showToast, setDropError: vi.fn(),
    ...extra,
  };
  return {
    deps, loadMeasurements, showToast,
    toasts: (): string[] => showToast.mock.calls.map((c) => String(c[0])),
    /** A scan opened beside the others becomes the active one; a static open closes a stream. */
    open: (s: Scan): void => { open = [...open, s]; active = s; streaming = null; },
    /** A streamed open: the stream replaces the static scans and is published as a streaming open does. */
    stream: (s: Scan): void => {
      open = []; active = null; streaming = streamOf(s);
      activateCommittedStreamingCloud(streaming, streamingDeps(showToast));
    },
    closeAll: (): void => { open = []; active = null; clearPendingSessionRestore(); },
    drop: (file: File) => importSession(file, {}, deps),
    /** What an opening scan does: offer the waiting session to it. */
    offer: () => offerSessionAwaitingScan((file, opts) => importSession(file, opts, deps)),
  };
}

afterEach(() => {
  replaceWaitingSessions();
  clearPendingSessionRestore();
});

describe('a session dropped on the wrong scan', () => {
  it('is refused, and the toast says it will apply when its scan opens', async () => {
    const s = scene();
    s.open(W);
    expect(await s.drop(sessionFor(X))).toBe(false);
    expect(s.loadMeasurements).not.toHaveBeenCalled();
    const said = s.showToast.mock.calls.map((c) => String(c[0])).find((t) => t.includes('different scan'));
    expect(said).toMatch(/^This session was captured over a different scan \(.+\), so it was not applied\. It will be applied when “x\.las” opens\.$/);
  });

  it('applies when its scan is opened beside the wrong one, and only once', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(s.offer()).toBeNull();
  });

  it('still waits after the wrong scan is closed, then applies on its own scan', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    s.closeAll();
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
  });

  it('is not applied to a different scan, and keeps waiting quietly', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    s.showToast.mockClear();
    s.open(Y);
    expect(await s.offer()).toBe(false);
    expect(s.loadMeasurements).not.toHaveBeenCalled();
    expect(s.showToast).not.toHaveBeenCalled();
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
  });

  it('is replaced by another session dropped meanwhile', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X, 'first.olvsession'));
    // The second session belongs to Y: it now waits, and the first is gone.
    await s.drop(sessionFor(Y, 'second.olvsession'));
    s.open(X);
    expect(await s.offer()).toBe(false);
    expect(s.loadMeasurements).not.toHaveBeenCalled();
    s.open(Y);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
  });

  it('is forgotten when another session is applied', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    expect(await s.drop(sessionFor(W))).toBe(true);
    s.open(X);
    expect(s.offer()).toBeNull();
  });

  it('is not left behind by a waiting retry that a newer drop overtook', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X, 'first.olvsession'));
    s.open(Y);
    const retry = s.offer();
    // A new session, Y's own, lands while the first is still being checked against Y.
    expect(await s.drop(sessionFor(Y, 'second.olvsession'))).toBe(true);
    expect(await retry).toBe(false);
    s.open(X);
    expect(s.offer()).toBeNull();
  });

  it('does not take the slot of a session imported with no scan open', async () => {
    const s = scene();
    await s.drop(sessionFor(X));
    expect(s.offer()).toBeNull();
    expect(takePendingSessionRestore()).not.toBeNull();
  });
});

describe('a streamed scan opened while a session waits for its own scan', () => {
  it('applies the session when the stream is its own scan, and nothing says it was dropped', async () => {
    const s = scene();
    s.open(W);
    expect(await s.drop(sessionFor(XC))).toBe(false);
    expect(s.toasts().join(' ')).toContain('It will be applied when “x.copc.laz” opens.');
    s.showToast.mockClear();
    s.stream(XC);
    await vi.waitFor(() => expect(s.loadMeasurements).toHaveBeenCalledTimes(1));
    expect(s.toasts().join(' ')).not.toMatch(/streamed scan|Import it again/);
    expect(s.toasts().at(-1)).toMatch(/^Session restored/);
    expect(s.offer()).toBeNull();
  });

  it('keeps the session quietly when the stream is not its scan', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    s.showToast.mockClear();
    s.stream(Y);
    // Waits for the stream's own offer, then offers it once more here.
    expect(await s.offer()).toBe(false);
    expect(s.loadMeasurements).not.toHaveBeenCalled();
    expect(s.showToast).not.toHaveBeenCalled();
    s.open(X);
    expect(await s.offer()).toBe(true);
  });

  it('still drops a session imported with no scan open, and says so', () => {
    const s = scene();
    markPendingSessionRestore(sessionFor(XC));
    s.stream(XC);
    expect(s.toasts()).toEqual([expect.stringContaining('its work was cleared')]);
    expect(takePendingSessionRestore()).toBeNull();
  });
});

describe('an offered session refused on a scan the user did not pick', () => {
  it('is kept quietly after a partial match, and applies on its own scan', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X));
    s.showToast.mockClear();
    s.open(X_COPY);
    expect(await s.offer()).toBe(false);
    expect(s.showToast).not.toHaveBeenCalled();
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
  });

  it('asks as for a dropped session when the partial match is the scan it names', async () => {
    const s = scene();
    s.open(W);
    await s.drop(sessionFor(X, 'site.olvsession', { summary: { sourcePoints: 2000 } }));
    s.showToast.mockClear();
    s.open(X);
    expect(await s.offer()).toBe(false);
    expect(s.toasts()).toHaveLength(1);
    expect(s.toasts()[0]).toMatch(/couldn't be fully verified/);
    expect(s.showToast.mock.calls[0]![1]).toMatchObject({ label: 'Apply anyway' });
  });

  it('is kept quietly after a spatial refusal on another file, and the refusal is said on its own scan', async () => {
    const sourceIdentity = { digest: vi.fn(async () => ({ sha256: SHA, note: null })), hashForSave: async () => null, confirm: vi.fn(async () => true) };
    const s = scene({ sourceIdentity });
    s.open(W);
    // Saved Y-up: the same bytes under another name match, then meet the scan's Z-up frame.
    await s.drop(sessionFor(X, 'site.olvsession', { upAxis: 'y', summary: { sha256: SHA } }));
    s.showToast.mockClear();
    s.open(X_COPY);
    expect(await s.offer()).toBe(false);
    expect(s.showToast).not.toHaveBeenCalled();
    s.open(X);
    expect(await s.offer()).toBe(false);
    expect(s.toasts()).toHaveLength(1);
    expect(s.toasts()[0]).toMatch(/spatial metadata conflicts with this scan/);
    expect(s.loadMeasurements).not.toHaveBeenCalled();
  });

  it('is kept quietly when the source question is declined, and offered again', async () => {
    const confirm = vi.fn(async () => false);
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: null, note: 'not computed' }), hashForSave: async () => null, confirm } });
    s.open(W);
    await s.drop(sessionFor(X));
    s.showToast.mockClear();
    s.open(X);
    expect(await s.offer()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(s.showToast).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    expect(await s.offer()).toBe(true);
    expect(s.loadMeasurements).toHaveBeenCalledTimes(1);
  });

  it('asks about the source with heights along the axis the open scan is read along', async () => {
    const confirm = vi.fn(async (_req: { readonly upAxis: 'y' | 'z' }) => false);
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: null, note: 'not computed' }), hashForSave: async () => null, confirm } });
    s.open(X);
    for (const axis of ['z', 'y'] as const) {
      setCloudUpResolver(() => (axis === 'z' ? [0, 0, 1] : [0, 1, 0]));
      await s.drop(sessionFor(X));
      expect(confirm.mock.calls.at(-1)![0].upAxis).toBe(axis);
    }
    setCloudUpResolver(null);
  });

  it('is kept quietly when the active scan changes during the offer, and offered to the next scan', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: SHA, note: null }; });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true } });
    s.open(W);
    await s.drop(sessionFor(X, 'site.olvsession', { summary: { sha256: SHA } }));
    s.showToast.mockClear();
    s.open(X);
    const first = s.offer()!;
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    // Another scan opens while X's file is hashed: it waits for the first offer.
    s.open(Y);
    const next = s.offer();
    expect(next).not.toBeNull();
    release();
    expect(await first).toBe(false);
    expect(await next).toBe(false);
    expect(s.showToast).not.toHaveBeenCalled();
    expect(s.loadMeasurements).not.toHaveBeenCalled();
    s.open(X);
    expect(await s.offer()).toBe(true);
  });
});

describe('a session whose own scan is open but not active', () => {
  it('says to make that scan active, not that it will apply when it opens', async () => {
    const s = scene();
    s.open(X);
    s.open(W);
    expect(await s.drop(sessionFor(X))).toBe(false);
    const said = s.toasts().find((t) => t.includes('different scan'))!;
    expect(said).toMatch(/“x\.las” is open but is not the active scan\. Make it the active scan, then import the session again\.$/);
    expect(said).not.toMatch(/will be applied/);
    expect(said).not.toMatch(/—/);
  });
});
