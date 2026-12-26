/**
 * A waiting session offered to a scan that opens, and a session the user
 * imports while that offer is still running.
 *
 * The offer reads the queued session, matches it, may hash the open files and may
 * ask before replacing work. A session imported meanwhile is the newer request:
 * the offer that it overtook changes nothing and says nothing, whichever step
 * it was at.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { importSession, type SessionIoDeps, type SessionModule } from '../src/app/sessionIo';
import { serializeSession, parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict } from '../src/io/session';
import type { SessionScanSummary } from '../src/io/session';
import {
  clearPendingSessionRestore,
  offerSessionAwaitingScan,
  replaceWaitingSessions,
  sessionRestoreOvertaken,
  sessionRestoreSince,
  takePendingSessionRestore,
} from '../src/app/pendingSessionRestore';
import { requestReplace, type ReplaceOutcome } from '../src/app/discardGuard';
import type { ConfirmChoice } from '../src/ui/Modal';
import type { Viewer } from '../src/render/Viewer';
import type { Measurement } from '../src/render/measure/types';

const CURRENT = '0.6.3';
const asFile = (text: string, name: string): File => ({ text: async () => text, name, size: text.length }) as unknown as File;
const module: SessionModule = { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict };

interface Scan { readonly id: string; readonly name: string; readonly size: number }
const W: Scan = { id: 'w', name: 'w.las', size: 100 };
const X: Scan = { id: 'x', name: 'x.las', size: 10 };

const summaryOf = (s: Scan): SessionScanSummary => ({ fileName: s.name, sourcePoints: 1000, width: s.size, depth: s.size, height: 3 });
const line: Measurement = { id: 'm1', kind: 'distance', name: 'D1', points: [[0, 0, 0], [1, 0, 0]] };
const SHA = 'a'.repeat(64);
const textFor = (s: Scan, name: string | null = 'D1', sha256?: string): string =>
  serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: name === null ? [] : [{ ...line, name }], annotations: [], software: CURRENT,
    scanSummary: { ...summaryOf(s), ...(sha256 ? { sha256 } : {}) },
  });

/** A promise answered from the test. */
function answer<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const QUESTION_OPEN = /^Session not imported because a question about another session is open\. Answer it, then import this session again\.$/;

/** A reader whose second load waits until released: the first is for the drop, the second for the offer. */
function slowOffer() {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const loading = new Promise<void>((r) => { started = r; });
  let loads = 0;
  const loadSession = async (): Promise<SessionModule> => { if (++loads === 2) { started(); await gate; } return module; };
  return { loadSession, release, loading };
}

function scene(extra: Partial<SessionIoDeps> = {}) {
  let open: Scan[] = [];
  let active: Scan | null = null;
  const clouds = new Map<string, object>();
  const cloudOf = (s: Scan): object => {
    if (!clouds.has(s.id)) clouds.set(s.id, { name: s.name, pointCount: 1000, bounds: () => ({ min: [0, 0, 0], max: [s.size, s.size, 3] }), sourceFormat: 'las', metadata: { crs: null } });
    return clouds.get(s.id)!;
  };
  let current: Measurement[] = [];
  const loadMeasurements = vi.fn((m: Measurement[]) => { current = m; });
  const showToast = vi.fn();
  const viewer = {
    clouds: () => open.map((s) => s.id),
    hasStreamingCloud: false,
    streamingCloud: null,
    getCloud: (id: string) => { const s = open.find((o) => o.id === id); return s ? cloudOf(s) : undefined; },
    measure: { loadMeasurements, getMeasurements: () => current, unitSystem: 'metric', reset: () => { current = []; } },
    annotate: { loadAnnotations: vi.fn(), getAnnotations: () => [], reset: vi.fn() },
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
    current: (): string[] => current.map((m) => m.name),
    /** The work the replace question counts, as the app's discard guard reads it. */
    work: () => ({ measurements: current.length, annotations: 0, views: 0, classEdits: false, results: 0 }),
    /** The measurement names of each set the restores loaded, in order. */
    loaded: (): string[][] => loadMeasurements.mock.calls.map((args) => (args[0] as Measurement[]).map((m) => m.name)),
    applied: (): string[] => loadMeasurements.mock.calls.map((args) => (args[0] as Measurement[])[0]!.name),
    open: (s: Scan): void => { open = [...open, s]; active = s; },
    /** The user places a measurement on the open scan. */
    draw: (name: string): void => { current = [...current, { ...line, id: `drawn-${name}`, name }]; },
    drop: (file: File) => importSession(file, {}, deps),
    offer: () => offerSessionAwaitingScan((file, opts) => importSession(file, opts, deps)),
    /** What a scan open does with a session imported with no scan open: apply it again. */
    reapply: () => {
      const file = takePendingSessionRestore()!;
      const since = sessionRestoreSince();
      return { since, done: importSession(file, { reapply: true, since }, deps) };
    },
  };
}

afterEach(() => {
  replaceWaitingSessions();
  clearPendingSessionRestore();
});

describe('a waiting session offered while the user imports another', () => {
  it('a delayed automatic restore cannot replace the manual session just opened for that scan', async () => {
    const old = slowOffer();
    const s = scene({ loadSession: old.loadSession });
    s.open(W);
    expect(await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'))).toBe(false);
    s.open(X);
    const automatic = s.offer();
    await old.loading;
    expect(await s.drop(asFile(textFor(X, 'Revised survey'), 'revised.olvsession'))).toBe(true);
    old.release();
    const oldResult = await automatic;
    expect(s.applied().at(-1)).toBe('Revised survey');
    expect(oldResult).toBe(false);
  });

  it('a revised session with no work stays empty after the older restore resumes', async () => {
    const old = slowOffer();
    const s = scene({ loadSession: old.loadSession });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer();
    await old.loading;
    expect(await s.drop(asFile(textFor(X, null), 'revised.olvsession'))).toBe(true);
    s.showToast.mockClear();
    old.release();
    expect(await automatic).toBe(false);
    expect(s.loaded()).toEqual([[]]);
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('is overtaken while the open file is hashed, and never asks to replace work', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: SHA, note: null }; });
    const asked: string[] = [];
    const confirmReplace = vi.fn(async (req: { name: string }): Promise<ReplaceOutcome> => { asked.push(req.name); return 'replace'; });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true }, confirmReplace });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey', SHA), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer()!;
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    expect(await s.drop(asFile(textFor(X, 'Revised survey', SHA), 'revised.olvsession'))).toBe(true);
    s.showToast.mockClear();
    release();
    expect(await automatic).toBe(false);
    expect(asked).toEqual(['revised.olvsession']);
    expect(s.applied()).toEqual(['Revised survey']);
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('a session dropped while the offer asks to replace work is refused, and the answer applies', async () => {
    const question = answer<ConfirmChoice>();
    // The app's one-question guard, asking only when work would be lost.
    const ask = vi.fn(() => question.promise);
    let s!: ReturnType<typeof scene>;
    s = scene({ confirmReplace: (req) => requestReplace(req, { work: () => s.work(), confirm: ask }) });
    s.open(W);
    expect(await s.drop(asFile(textFor(W, 'On W'), 'w.olvsession'))).toBe(true);
    await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer()!;
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    s.showToast.mockClear();
    expect(await s.drop(asFile(textFor(X, 'Revised survey'), 'revised.olvsession'))).toBe(false);
    expect(s.toasts()).toEqual([expect.stringMatching(QUESTION_OPEN)]);
    expect(ask).toHaveBeenCalledTimes(1);
    question.resolve('confirm');
    expect(await automatic).toBe(true);
    expect(s.current()).toEqual(['Old survey']);
  });

  it('a session dropped while the offer asks about its source file is refused, and the answer applies', async () => {
    const question = answer<boolean>();
    const confirm = vi.fn((req: { items: ReadonlyArray<{ name?: string }> }): Promise<boolean> =>
      req.items.some((x) => x.name === 'Old survey') ? question.promise : Promise.resolve(true));
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: null, note: 'not computed' }), hashForSave: async () => null, confirm: confirm as never } });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer()!;
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    s.showToast.mockClear();
    expect(await s.drop(asFile(textFor(X, 'Revised survey'), 'revised.olvsession'))).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(s.toasts()).toEqual([expect.stringMatching(QUESTION_OPEN)]);
    question.resolve(true);
    expect(await automatic).toBe(true);
    expect(s.applied()).toEqual(['Old survey']);
  });

  it('does not ask while the user\'s import is asking, and does nothing once that import applies', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: SHA, note: null }; });
    const revised = answer<ReplaceOutcome>();
    const asked: string[] = [];
    const confirmReplace = vi.fn((req: { name: string }): Promise<ReplaceOutcome> => {
      asked.push(req.name);
      return req.name === 'revised.olvsession' ? revised.promise : Promise.resolve('replace');
    });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true }, confirmReplace });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey', SHA), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer()!;
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    const dropped = s.drop(asFile(textFor(X, 'Revised survey', SHA), 'revised.olvsession'));
    await vi.waitFor(() => expect(asked).toEqual(['revised.olvsession']));
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(['revised.olvsession']);
    revised.resolve('replace');
    expect(await dropped).toBe(true);
    expect(await automatic).toBe(false);
    expect(asked).toEqual(['revised.olvsession']);
    expect(s.applied()).toEqual(['Revised survey']);
  });

  it('asks once the user\'s import was cancelled, and applies on the answer', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: SHA, note: null }; });
    const revised = answer<ReplaceOutcome>();
    const asked: string[] = [];
    const confirmReplace = vi.fn((req: { name: string }): Promise<ReplaceOutcome> => {
      asked.push(req.name);
      return req.name === 'revised.olvsession' ? revised.promise : Promise.resolve('replace');
    });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true }, confirmReplace });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey', SHA), 'old.olvsession'));
    s.open(X);
    const automatic = s.offer()!;
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    const dropped = s.drop(asFile(textFor(X, 'Revised survey', SHA), 'revised.olvsession'));
    await vi.waitFor(() => expect(asked).toEqual(['revised.olvsession']));
    release();
    revised.resolve('cancel');
    expect(await dropped).toBe(false);
    expect(await automatic).toBe(true);
    expect(asked).toEqual(['revised.olvsession', 'old.olvsession']);
    expect(s.applied()).toEqual(['Old survey']);
  });

  it('a session the user cancels at its replace question leaves the waiting session waiting', async () => {
    const confirmReplace = vi.fn(async (req: { name: string }): Promise<ReplaceOutcome> => (req.name === 'cancelled.olvsession' ? 'cancel' : 'replace'));
    const s = scene({ confirmReplace });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'));
    expect(await s.drop(asFile(textFor(W, 'On W'), 'cancelled.olvsession'))).toBe(false);
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.applied()).toEqual(['Old survey']);
  });

  it('an offer nothing overtook still applies after the question', async () => {
    const confirmReplace = vi.fn(async (): Promise<ReplaceOutcome> => 'replace');
    const s = scene({ confirmReplace });
    s.open(W);
    await s.drop(asFile(textFor(X, 'Old survey'), 'old.olvsession'));
    s.open(X);
    expect(await s.offer()).toBe(true);
    expect(s.applied()).toEqual(['Old survey']);
  });
});

describe('a session imported with no scan open, applied again when a scan opens', () => {
  /** The no-scan import: its work restored as saved, waiting for its scan. */
  async function importedWithNoScan(s: ReturnType<typeof scene>, sha256?: string): Promise<void> {
    expect(await s.drop(asFile(textFor(X, 'Pending survey', sha256), 'pending.olvsession'))).toBe(true);
    s.open(X);
    s.loadMeasurements.mockClear();
    s.showToast.mockClear();
  }

  it('is overtaken while the scan is hashed, and the newer session stays', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: SHA, note: null }; });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true } });
    await importedWithNoScan(s, SHA);
    const r = s.reapply();
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    expect(await s.drop(asFile(textFor(X, 'Revised survey', SHA), 'revised.olvsession'))).toBe(true);
    s.showToast.mockClear();
    release();
    expect(await r.done).toBe(false);
    expect(sessionRestoreOvertaken(r.since)).toBe(true);
    expect(s.current()).toEqual(['Revised survey']);
    expect(s.applied()).toEqual(['Revised survey']);
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('is overtaken while the user\'s import is asking, and never asks its own question', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { if (digest.mock.calls.length === 1) await gate; return { sha256: null, note: 'not computed' }; });
    const confirm = vi.fn(async () => true);
    const revised = answer<ReplaceOutcome>();
    const confirmReplace = vi.fn((req: { name: string }): Promise<ReplaceOutcome> => (req.name === 'revised.olvsession' ? revised.promise : Promise.resolve('replace')));
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: confirm as never }, confirmReplace });
    await importedWithNoScan(s);
    confirmReplace.mockClear();
    const r = s.reapply();
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    const dropped = s.drop(asFile(textFor(X, 'Revised survey'), 'revised.olvsession'));
    await vi.waitFor(() => expect(confirmReplace).toHaveBeenCalledTimes(1));
    release();
    await new Promise((res) => setTimeout(res, 20));
    revised.resolve('replace');
    expect(await dropped).toBe(true);
    expect(await r.done).toBe(false);
    // Asked once, for the user's import; the reapply never asked about its own file.
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(s.current()).toEqual(['Revised survey']);
  });

  it('keeps its question\'s answer when a session is dropped while it asks', async () => {
    const question = answer<boolean>();
    const confirm = vi.fn((req: { items: ReadonlyArray<{ name?: string }> }): Promise<boolean> =>
      req.items.some((x) => x.name === 'Pending survey') ? question.promise : Promise.resolve(true));
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: null, note: 'not computed' }), hashForSave: async () => null, confirm: confirm as never } });
    await importedWithNoScan(s);
    const r = s.reapply();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(await s.drop(asFile(textFor(X, 'Revised survey'), 'revised.olvsession'))).toBe(false);
    expect(s.toasts()).toEqual([expect.stringMatching(QUESTION_OPEN)]);
    question.resolve(true);
    expect(await r.done).toBe(true);
    expect(s.current()).toEqual(['Pending survey']);
  });

  it('keeps work the user placed while the open file was hashed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const digest = vi.fn(async () => { await gate; return { sha256: SHA, note: null }; });
    const s = scene({ sourceIdentity: { digest, hashForSave: async () => null, confirm: async () => true } });
    await importedWithNoScan(s, SHA);
    const r = s.reapply();
    await vi.waitFor(() => expect(digest).toHaveBeenCalledTimes(1));
    s.draw('Drawn meanwhile');
    release();
    expect(await r.done).toBe(true);
    expect(s.current()).toEqual(['Pending survey', 'Drawn meanwhile']);
  });

  it('"Apply anyway" on a partial match asks before replacing work placed since, as a dropped session does', async () => {
    const partial = serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [{ ...line, name: 'Pending survey' }], annotations: [], software: CURRENT,
      scanSummary: { ...summaryOf(X), sourcePoints: 2000 },
    });
    const confirmReplace = vi.fn(async (): Promise<ReplaceOutcome> => 'replace');
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: null, note: 'not computed' }), hashForSave: async () => null, confirm: async () => true }, confirmReplace });
    expect(await s.drop(asFile(partial, 'pending.olvsession'))).toBe(true);
    s.open(X);
    s.showToast.mockClear();
    confirmReplace.mockReset();
    confirmReplace.mockImplementation(async () => 'cancel');
    const r = s.reapply();
    expect(await r.done).toBe(false);
    const toast = s.showToast.mock.calls.find((c) => c[1]?.label === 'Apply anyway');
    expect(toast).toBeTruthy();
    // What a scan open does after a refused reapply: the restored work goes.
    s.deps.getViewer().measure.reset();
    s.draw('Drawn after');
    s.showToast.mockClear();
    (toast![1] as { onClick: () => void }).onClick();
    await vi.waitFor(() => expect(s.toasts()).toContain('Session not imported. Your current work is unchanged.'));
    expect(confirmReplace).toHaveBeenCalledTimes(1);
    expect(s.current()).toEqual(['Drawn after']);
  });

  it('applies when nothing overtook it', async () => {
    const s = scene({ sourceIdentity: { digest: async () => ({ sha256: SHA, note: null }), hashForSave: async () => null, confirm: async () => true } });
    await importedWithNoScan(s, SHA);
    const r = s.reapply();
    expect(await r.done).toBe(true);
    expect(s.current()).toEqual(['Pending survey']);
  });
});
