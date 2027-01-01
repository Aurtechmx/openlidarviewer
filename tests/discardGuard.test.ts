/**
 * The shared replace guard: which work counts as at risk, what Save / Replace /
 * Cancel do, and that a streamed scan opened over existing work never keeps it
 * under the new scan's identity.
 */
import { describe, it, expect, vi } from 'vitest';
import { requestReplace, wouldLoseWork, workAtRisk, type ReplaceGuardDeps } from '../src/app/discardGuard';
import type { DiscardableWork } from '../src/app/closeScanGuard';
import { guardReplacedWork, preparedWorkMessage, settleReplacedWork } from '../src/app/openStreaming';
import { createViewBookmarks } from '../src/app/viewBookmarks';
import type { AppContext, StoredView } from '../src/app/appContext';
import { LoadCancelledError } from '../src/io/loadFile';
import { measurementsOwnedByActive, partitionSessionWork, RETIRED_SCAN_OWNER, type OwnershipView } from '../src/app/measurementOwnership';
import { exportMeasurementIntegrityReport, exportMeasurementsFile, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import * as measurementExport from '../src/export/measurementExport';
import * as measurementReport from '../src/export/measurementReport';
import { UTM13 } from './helpers/geoJsonLonLat';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import * as sessionIo from '../src/io/session';
import { parseSession } from '../src/io/session';

const none: DiscardableWork = { measurements: 0, annotations: 0, views: 0, classEdits: false, results: 0 };
const some = (over: Partial<DiscardableWork> = {}): DiscardableWork => ({ ...none, measurements: 2, ...over });

function guardDeps(work: DiscardableWork, over: Partial<ReplaceGuardDeps> = {}) {
  const confirm = vi.fn();
  const saveSession = vi.fn(async () => true);
  const snapshot = vi.fn(async () => true);
  const notify = vi.fn();
  const deps: ReplaceGuardDeps = { work: () => work, confirm, saveSession, snapshot, notify, ...over };
  return { deps, confirm, saveSession, snapshot, notify };
}

describe('work detection', () => {
  it('counts measurements, annotations, views and class edits for a scan replacement', () => {
    expect(wouldLoseWork(none, { kind: 'scan', name: 'a' })).toBe(false);
    expect(wouldLoseWork({ ...none, annotations: 1 }, { kind: 'scan', name: 'a' })).toBe(true);
    expect(wouldLoseWork({ ...none, views: 1 }, { kind: 'scan', name: 'a' })).toBe(true);
    expect(wouldLoseWork({ ...none, classEdits: true }, { kind: 'scan', name: 'a' })).toBe(true);
  });
  it('ignores computed results, which a replacement does not discard', () => {
    expect(wouldLoseWork({ ...none, results: 3 }, { kind: 'scan', name: 'a' })).toBe(false);
  });
  it('counts only measurements, annotations and views for an import', () => {
    expect(workAtRisk(some({ classEdits: true, results: 1 }), 'import')).toEqual({ ...none, measurements: 2 });
    expect(wouldLoseWork({ ...none, classEdits: true }, { kind: 'import', name: 'a' })).toBe(false);
  });
  it('asks nothing when the file holds the work already open', () => {
    expect(wouldLoseWork(some(), { kind: 'import', name: 'a', identical: true })).toBe(false);
  });
});

describe('requestReplace', () => {
  const held = { measurements: 1, annotations: 2, views: 0, names: ['b.las'] };
  it('keeps a copy of waiting work that the saved file cannot hold', async () => {
    const stream = guardDeps(some());
    stream.confirm.mockResolvedValueOnce('alternate').mockResolvedValue('confirm');
    expect(await requestReplace({ kind: 'import', name: 'n', held, noScan: true }, stream.deps)).toBe('replace');
    expect(stream.saveSession).toHaveBeenCalledOnce();
    expect(stream.snapshot).toHaveBeenCalledWith(true);
    const scan = guardDeps(some());
    scan.confirm.mockResolvedValueOnce('alternate').mockResolvedValue('confirm');
    await requestReplace({ kind: 'import', name: 'n', held }, scan.deps);
    expect(scan.snapshot).not.toHaveBeenCalled();
  });
  it('asks about work that waits for another scan, with nothing in the viewer, and keeps a copy', async () => {
    const { deps, confirm, snapshot, notify } = guardDeps(none);
    confirm.mockResolvedValue('confirm');
    expect(await requestReplace({ kind: 'import', name: 'n.olvsession', held }, deps)).toBe('replace');
    expect(confirm.mock.calls[0]![0].message).toBe('Importing n.olvsession replaces 1 measurement, 2 annotations waiting for “b.las”.\nSave the current session first to keep it.');
    expect(snapshot).toHaveBeenCalledWith(true);
    expect(notify).toHaveBeenCalledWith('The replaced work is kept for recovery in this browser.');
  });
  it('names both the work in the viewer and the work that waits', async () => {
    const { deps, confirm } = guardDeps(some());
    confirm.mockResolvedValue('cancel');
    expect(await requestReplace({ kind: 'import', name: 'n', held }, deps)).toBe('cancel');
    expect(confirm.mock.calls[0]![0].message).toContain('replaces 2 measurements in the viewer, and 1 measurement, 2 annotations waiting for “b.las”.');
  });
  it('leaves out work in the viewer that the file brings back', async () => {
    const { deps, confirm } = guardDeps(some());
    confirm.mockResolvedValue('cancel');
    await requestReplace({ kind: 'import', name: 'n', identical: true, held }, deps);
    expect(confirm.mock.calls[0]![0].message).not.toContain('in the viewer,');
  });
  it('offers no save with no scan open, and still keeps a copy', async () => {
    const { deps, confirm, snapshot } = guardDeps(none);
    confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'import', name: 'n', held, noScan: true }, deps);
    expect(confirm.mock.calls[0]![0].alternateLabel).toBeUndefined();
    expect(snapshot).toHaveBeenCalledWith(true);
  });
  it('asks nothing and answers none when no work is at risk', async () => {
    const { deps, confirm } = guardDeps(none);
    expect(await requestReplace({ kind: 'scan', name: 'a.copc.laz' }, deps)).toBe('none');
    expect(confirm).not.toHaveBeenCalled();
  });
  it('Cancel changes nothing: no save, no snapshot', async () => {
    const { deps, confirm, saveSession, snapshot } = guardDeps(some());
    confirm.mockResolvedValue('cancel');
    expect(await requestReplace({ kind: 'scan', name: 'a' }, deps)).toBe('cancel');
    expect(saveSession).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
  });
  it('Replace keeps a recovery snapshot, then lets the caller discard', async () => {
    const { deps, confirm, saveSession, snapshot, notify } = guardDeps(some());
    confirm.mockResolvedValue('confirm');
    expect(await requestReplace({ kind: 'scan', name: 'a' }, deps)).toBe('replace');
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(saveSession).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('kept for recovery'));
  });
  it('Replace does not claim a snapshot that was not stored', async () => {
    const { deps, confirm, notify } = guardDeps(some(), { snapshot: async () => false });
    confirm.mockResolvedValue('confirm');
    expect(await requestReplace({ kind: 'scan', name: 'a' }, deps)).toBe('replace');
    expect(notify).not.toHaveBeenCalled();
  });
  it('Save runs the session save first and only then answers replace', async () => {
    const order: string[] = [];
    const { deps, confirm } = guardDeps(some(), { saveSession: async () => { order.push('save'); return true; } });
    confirm.mockResolvedValueOnce('alternate').mockImplementationOnce(async () => { order.push('asked'); return 'confirm'; });
    const out = await requestReplace({ kind: 'import', name: 'a' }, deps);
    order.push(out);
    expect(order).toEqual(['save', 'asked', 'replace']);
  });
  it('replaces nothing when the user says the saved file did not arrive', async () => {
    for (const kind of ['scan', 'import'] as const) {
      const { deps, confirm, saveSession, snapshot } = guardDeps(some());
      confirm.mockResolvedValueOnce('alternate').mockResolvedValueOnce('cancel');
      expect(await requestReplace({ kind, name: 'a' }, deps)).toBe('cancel');
      expect(saveSession).toHaveBeenCalledOnce();
      expect(snapshot).not.toHaveBeenCalled();
      expect(confirm.mock.calls[1]![0]).toMatchObject({ title: 'Is the session file saved?', confirmLabel: 'Replace', cancelLabel: 'Keep current work' });
    }
  });
  it('counts a shape being drawn for a scan, which clears it, and not for an import, which keeps it', async () => {
    expect(wouldLoseWork({ ...none, openShape: true }, { kind: 'scan', name: 'a' })).toBe(true);
    expect(wouldLoseWork({ ...none, openShape: true }, { kind: 'import', name: 'a' })).toBe(false);
    const { deps, confirm, notify } = guardDeps(some({ openShape: true }));
    confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'scan', name: 'a' }, deps);
    expect(confirm.mock.calls[0]![0].message).toContain('The session file does not hold the unfinished measurement.');
    expect(notify).toHaveBeenCalledWith('The replaced work is kept for recovery in this browser, without the unfinished measurement.');
  });
  it('a failed save cancels and says so', async () => {
    const { deps, confirm, notify } = guardDeps(some(), { saveSession: async () => false });
    confirm.mockResolvedValue('alternate');
    expect(await requestReplace({ kind: 'scan', name: 'a' }, deps)).toBe('cancel');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('not saved'));
  });
  it('offers Save when only class edits are at risk, since the session stores them', async () => {
    const { deps, confirm } = guardDeps({ ...none, classEdits: true });
    confirm.mockResolvedValue('cancel');
    await requestReplace({ kind: 'scan', name: 'a' }, deps);
    expect(confirm.mock.calls[0]![0]).toHaveProperty('alternateLabel', 'Save session, then replace');
    expect(confirm.mock.calls[0]![0].message).toContain('Save session stores class changes when they fit in the file');
  });
  it('asks about the waiting session when a scan replaces one, and offers no save', async () => {
    const { deps, confirm, saveSession } = guardDeps(some({ annotations: 1 }));
    confirm.mockResolvedValue('confirm');
    expect(await requestReplace({ kind: 'scan', name: 'b.copc.laz', noSave: true }, deps)).toBe('replace');
    expect(confirm.mock.calls[0]![0]).toMatchObject({
      title: 'Replace the waiting session?',
      message: 'Opening b.copc.laz clears the session that waits for its scan: 2 measurements, 1 annotation.\nThe file it came from keeps the work it holds, without edits made since.',
    });
    expect(confirm.mock.calls[0]![0]).not.toHaveProperty('alternateLabel');
    expect(saveSession).not.toHaveBeenCalled();
  });
  it('calls edits to a waiting session edits, which its file does not hold', async () => {
    const { deps, confirm } = guardDeps(some());
    confirm.mockResolvedValue('cancel');
    expect(await requestReplace({ kind: 'scan', name: 'b.las', noSave: true, editsOnly: true }, deps)).toBe('cancel');
    expect(confirm.mock.calls[0]![0]).toMatchObject({
      title: 'Discard the edits to the waiting session?',
      message: 'Opening b.las discards the edits made to the session that waits for its scan: 2 measurements.\nThis cannot be undone from the viewer.',
    });
  });
  it.each(['scan', 'import'] as const)('says that attached files are not in the session file (%s)', async (kind) => {
    const { deps, confirm, notify } = guardDeps(some({ annotations: 1, attachedFiles: 1 }));
    confirm.mockResolvedValue('confirm');
    await requestReplace({ kind, name: 'a' }, deps);
    expect(confirm.mock.calls[0]![0].message).toContain('\nAttached files are not in the session file. Create a review package to keep them.');
    expect(notify).toHaveBeenCalledWith('The replaced work is kept for recovery in this browser, without its attached files.');
    const none = guardDeps(some({ annotations: 1, attachedFiles: 0 }));
    none.confirm.mockResolvedValue('cancel');
    await requestReplace({ kind, name: 'a' }, none.deps);
    expect(none.confirm.mock.calls[0]![0].message).not.toContain('Attached files');
  });
  it.each(['scan', 'import'] as const)('says how many items a session cannot hold, before and after a Replace (%s)', async (kind) => {
    const { deps, confirm, notify } = guardDeps(some({ annotations: 1, withoutScan: 2 }));
    confirm.mockResolvedValue('confirm');
    await requestReplace({ kind, name: 'a' }, deps);
    expect(confirm.mock.calls[0]![0].message).toContain('\n2 items are on a scan that is not open. The session file does not hold them.');
    expect(notify).toHaveBeenCalledWith('The replaced work is kept for recovery in this browser, without 2 items on a scan that is not open.');
    const both = guardDeps(some({ annotations: 1, attachedFiles: 1, withoutScan: 1 }));
    both.confirm.mockResolvedValue('confirm');
    await requestReplace({ kind, name: 'a' }, both.deps);
    expect(both.confirm.mock.calls[0]![0].message).toContain('\n1 item is on a scan that is not open. The session file does not hold it.');
    expect(both.notify).toHaveBeenCalledWith('The replaced work is kept for recovery in this browser, without its attached files and 1 item on a scan that is not open.');
  });
  it('says that class edits and an open annotation edit are not kept for recovery', async () => {
    const deps = guardDeps(some({ classEdits: true, classEditLayers: ['site.las'] }));
    deps.confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'scan', name: 'a' }, deps.deps);
    expect(deps.notify.mock.calls).toEqual([['The replaced work is kept for recovery in this browser, without its class edits.']]);
    const all = guardDeps(some({ annotations: 1, attachedFiles: 1, classEdits: true, withoutScan: 2 }));
    all.confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'scan', name: 'a' }, all.deps);
    expect(all.notify.mock.calls).toEqual([['The replaced work is kept for recovery in this browser, without its attached files, its class edits and 2 items on a scan that is not open.']]);
    const draft = guardDeps(some({ annotations: 1, draft: true }));
    draft.confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'scan', name: 'a' }, draft.deps);
    expect(draft.notify.mock.calls).toEqual([['The replaced work is kept for recovery in this browser, without the unsaved annotation edit.']]);
    // An import leaves the class edits on the scan.
    const imported = guardDeps(some({ classEdits: true }));
    imported.confirm.mockResolvedValue('confirm');
    await requestReplace({ kind: 'import', name: 'a' }, imported.deps);
    expect(imported.notify.mock.calls).toEqual([['The replaced work is kept for recovery in this browser.']]);
  });
  it('counts the attached files of the stream alone when the layers beside it stay open', async () => {
    const { staticWorkScope } = await import('../src/app/heavyReplace');
    const on = (id: string, layerId: string, files: number) => ({ id, owner: { layerId, frame: 'project' }, attachments: Array.from({ length: files }, () => ({})) });
    const notes = [on('a', 'layer', 3), on('b', 'preview-1', 2)];
    const viewer = { measure: { getMeasurements: () => [] }, annotate: { getAnnotations: () => notes, attachments: { has: () => true } } };
    const scoped = staticWorkScope(viewer as never, ['layer'])(some({ attachedFiles: 5 }));
    expect(scoped).toMatchObject({ annotations: 1, attachedFiles: 2 });
  });
  it('counts the shape being drawn when it is on the stream, and not when it is on a layer that stays open', async () => {
    const { staticWorkScope } = await import('../src/app/heavyReplace');
    const scoped = (draftLayers: string[]) => staticWorkScope({ measure: { getMeasurements: () => [], draftLayers }, annotate: { getAnnotations: () => [] } } as never, ['layer'])(some({ openShape: true })).openShape;
    expect([scoped(['preview-1']), scoped(['layer']), scoped(['preview-1', 'layer'])]).toEqual([true, false, false]);
  });
  it('a second request while the dialog is open is refused instead of stacking', async () => {
    let release: (v: 'confirm') => void = () => {};
    const { deps, confirm } = guardDeps(some());
    confirm.mockReturnValue(new Promise((r) => { release = r; }));
    const first = requestReplace({ kind: 'scan', name: 'a' }, deps);
    expect(await requestReplace({ kind: 'import', name: 'b' }, deps)).toBe('cancel');
    expect(confirm).toHaveBeenCalledTimes(1);
    release('confirm');
    expect(await first).toBe('replace');
  });
});

// A viewer whose work stores behave as the real ones do for the calls used here.
function fakeViewer(initial: Array<{ id: string; owner?: { layerId: string; frame: 'project' } }>) {
  const measurements = initial.map((m) => ({ ...m }));
  const annotations = initial.map((m) => ({ ...m, id: `n${m.id}` }));
  const claim = (list: Array<{ owner?: unknown }>) => (layerId: string) => { for (const i of list) if (!i.owner) i.owner = { layerId, frame: 'project' }; };
  return {
    measurements, annotations,
    measure: { reset: vi.fn(() => { measurements.length = 0; }), claimUnowned: claim(measurements) },
    annotate: { reset: vi.fn(() => { annotations.length = 0; }), resetHistory: vi.fn(), claimUnowned: claim(annotations) },
  };
}

describe('a streamed scan opened over existing work', () => {
  it('Cancel stops the open before anything changes', async () => {
    const v = fakeViewer([{ id: 'm1' }]);
    const bookmarks = { clear: vi.fn() };
    const replaceGuard = vi.fn(async () => 'cancel' as const);
    await expect(guardReplacedWork({ replaceGuard }, 'big.copc.laz')).rejects.toBeInstanceOf(LoadCancelledError);
    expect(v.measurements).toHaveLength(1);
    expect(bookmarks.clear).not.toHaveBeenCalled();
  });
  it('Replace clears measurements, annotations and saved views once the scan is committed', async () => {
    const v = fakeViewer([{ id: 'm1' }]);
    const bookmarks = { clear: vi.fn() };
    const refreshViewsUI = vi.fn();
    const out = await guardReplacedWork({ replaceGuard: async () => 'replace' }, 'x');
    settleReplacedWork({ getViewer: () => v as never, bookmarks, refreshViewsUI }, out);
    expect(v.measurements).toHaveLength(0);
    expect(v.annotations).toHaveLength(0);
    expect(bookmarks.clear).toHaveBeenCalled();
    expect(refreshViewsUI).toHaveBeenCalled();
  });
  it('with no guard wired, nothing is asked and leftover work is marked as belonging to the retired scan', async () => {
    const v = fakeViewer([{ id: 'm1' }]);
    const out = await guardReplacedWork({}, 'x');
    expect(out.outcome).toBe('none');
    settleReplacedWork({ getViewer: () => v as never, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn() }, out);
    expect(v.measurements[0]!.owner).toEqual({ layerId: RETIRED_SCAN_OWNER, frame: 'project' });
    expect(v.annotations[0]!.owner).toEqual({ layerId: RETIRED_SCAN_OWNER, frame: 'project' });
  });
});

describe('a streamed scan that replaces the open scene', () => {
  const settleDeps = (v: object, retireSceneState: () => void) => ({ getViewer: () => v as never, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn(), retireSceneState });

  it.each([
    ['static layers', { clouds: () => ['a', 'b'], hasStreamingCloud: false }],
    ['a stream', { clouds: () => [], hasStreamingCloud: true }],
  ])('retires the clip box and filters of the scene it replaces (%s)', async (_label, scene) => {
    const v = { ...fakeViewer([]), ...scene };
    const retire = vi.fn();
    const decision = await guardReplacedWork({ getViewer: () => v as never }, 'next.copc.laz');
    expect(decision.replacesScene).toBe(true);
    settleReplacedWork(settleDeps(v, retire), decision);
    expect(retire).toHaveBeenCalledTimes(1);
  });

  it('retires nothing when the viewer was empty', async () => {
    const v = { ...fakeViewer([]), clouds: () => [], hasStreamingCloud: false };
    const retire = vi.fn();
    const decision = await guardReplacedWork({ getViewer: () => v as never }, 'first.copc.laz');
    expect(decision.replacesScene).toBe(false);
    settleReplacedWork(settleDeps(v, retire), decision);
    expect(retire).not.toHaveBeenCalled();
  });

  it('reads the scene before the question, not after the commit', async () => {
    let open = ['a'];
    const v = { ...fakeViewer([]), clouds: () => open, hasStreamingCloud: false };
    const decision = await guardReplacedWork({ getViewer: () => v as never, replaceGuard: async () => { open = []; return 'none' as const; } }, 'x');
    expect(v.clouds()).toEqual([]);
    expect(decision.replacesScene).toBe(true);
  });
});

// A viewer whose stores also list and remove items, so work placed while the
// replacement prepares can be told apart from the work the dialog covered.
function listingViewer(initial: string[]) {
  type Item = { id: string; owner?: { layerId: string; frame: 'project' }; pickLayers?: string[] };
  const measurements: Item[] = initial.map((id) => ({ id }));
  const annotations: Item[] = initial.map((id) => ({ id: `n${id}` }));
  const claim = (list: Item[]) => (layerId: string) => { for (const i of list) if (!i.owner) i.owner = { layerId, frame: 'project' }; };
  const drop = (list: Item[]) => (id: string) => { const k = list.findIndex((i) => i.id === id); if (k >= 0) list.splice(k, 1); return null; };
  return {
    measurements, annotations,
    measure: { reset: vi.fn(() => { measurements.length = 0; }), claimUnowned: claim(measurements), getMeasurements: () => measurements, removeMeasurement: drop(measurements) },
    annotate: { reset: vi.fn(() => { annotations.length = 0; }), resetHistory: vi.fn(), claimUnowned: claim(annotations), getAnnotations: () => annotations, remove: drop(annotations) },
  };
}

describe('work placed while a streamed scan prepares', () => {
  const streamView: OwnershipView = { layers: [], activeViewerId: null };

  it('Replace discards only the work the dialog named, and the later work is kept, not adopted by the new scan', async () => {
    const v = listingViewer(['seen']);
    const showToast = vi.fn();
    const deps = { getViewer: () => v as never, replaceGuard: async () => 'replace' as const, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn(), showToast };
    const decision = await guardReplacedWork(deps, 'big.copc.laz');
    v.measurements.push({ id: 'later' });
    settleReplacedWork(deps, decision);
    expect(v.measurements.map((m) => m.id)).toEqual(['later']);
    expect(v.annotations).toHaveLength(0);
    expect(partitionSessionWork(v.measurements, streamView).keep).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('1 measurement placed while big.copc.laz was opening'));
  });

  it('with nothing at risk when asked, work placed afterwards is not silently given to the new scan', async () => {
    const v = listingViewer([]);
    const showToast = vi.fn();
    const deps = { getViewer: () => v as never, replaceGuard: async () => 'none' as const, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn(), showToast };
    const decision = await guardReplacedWork(deps, 'big.copc.laz');
    v.measurements.push({ id: 'later' });
    settleReplacedWork(deps, decision);
    expect(v.measurements.map((m) => m.id)).toEqual(['later']);
    expect(partitionSessionWork(v.measurements, streamView).keep).toHaveLength(0);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('1 measurement placed while big.copc.laz was opening'));
  });

  /** A stream on screen with the app's list of saved views, and the answer to the question. */
  function savingViews(outcome: 'replace' | 'none', scene: object = { clouds: () => [], hasStreamingCloud: true }) {
    const v = listingViewer([]);
    const bookmarks = createViewBookmarks({ viewBookmarks: { savedViews: [], viewCounter: 0 } } as unknown as AppContext);
    const save = (): void => { bookmarks.add({ pose: { position: [150, 150, 60], target: [50, 50, 10] } } as unknown as StoredView); };
    const showToast = vi.fn(), refreshViewsUI = vi.fn();
    const deps = { getViewer: () => Object.assign(v, scene) as never, replaceGuard: async () => outcome, bookmarks, refreshViewsUI, showToast };
    return { v, bookmarks, save, showToast, refreshViewsUI, deps };
  }

  it('a view saved after Replace was chosen goes with the replaced scan, and the notice says so', async () => {
    const t = savingViews('replace');
    t.save();
    const decision = await guardReplacedWork(t.deps, 'big.copc.laz');
    t.save();
    settleReplacedWork(t.deps, decision);
    expect(t.bookmarks.names()).toEqual([]);
    expect(t.showToast.mock.calls).toEqual([['1 view saved while big.copc.laz was opening belongs to the replaced scan and is removed.']]);
  });

  it('with nothing asked, a view saved afterwards goes with the replaced scan too, and the notice says so', async () => {
    const t = savingViews('none');
    const decision = await guardReplacedWork(t.deps, 'big.copc.laz');
    t.save();
    settleReplacedWork(t.deps, decision);
    expect(t.bookmarks.names()).toEqual([]);
    expect(t.refreshViewsUI).toHaveBeenCalled();
    expect(t.showToast.mock.calls).toEqual([['1 view saved while big.copc.laz was opening belongs to the replaced scan and is removed.']]);
  });

  it('counts the views beside the work that is kept', async () => {
    const t = savingViews('replace');
    const decision = await guardReplacedWork(t.deps, 'big.copc.laz');
    t.v.measurements.push({ id: 'later' });
    t.save(); t.save();
    settleReplacedWork(t.deps, decision);
    expect(t.v.measurements).toEqual([{ id: 'later', owner: { layerId: RETIRED_SCAN_OWNER, frame: 'project' } }]);
    expect(t.bookmarks.names()).toEqual([]);
    expect(t.showToast.mock.calls).toEqual([['1 measurement placed while big.copc.laz was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of big.copc.laz. Delete it if not needed. 2 views saved in that time belong to the replaced scan and are removed.']]);
  });

  it('the views the question named go without a notice, renamed since or not', async () => {
    const t = savingViews('replace');
    t.save();
    const decision = await guardReplacedWork(t.deps, 'big.copc.laz');
    t.bookmarks.rename(0, 'North scarp');
    settleReplacedWork(t.deps, decision);
    expect(t.bookmarks.names()).toEqual([]);
    expect(t.showToast).not.toHaveBeenCalled();
  });

  it('a view restored while no scan is open stays, since no scan is replaced', async () => {
    const t = savingViews('none', { clouds: () => [], hasStreamingCloud: false });
    const decision = await guardReplacedWork(t.deps, 'big.copc.laz');
    t.save();
    settleReplacedWork(t.deps, decision);
    expect(t.bookmarks.names()).toEqual(['View 1']);
    expect(t.showToast).not.toHaveBeenCalled();
  });

  it.each([
    [1, 0, 0, '1 measurement placed while a.laz was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of a.laz. Delete it if not needed.'],
    [0, 2, 0, '2 annotations placed while a.laz was opening were taken on the replaced scan. They are kept, but left out of sessions and exports of a.laz. Delete them if not needed.'],
    [0, 0, 1, '1 view saved while a.laz was opening belongs to the replaced scan and is removed.'],
    [0, 0, 2, '2 views saved while a.laz was opening belong to the replaced scan and are removed.'],
    [1, 0, 1, '1 measurement placed while a.laz was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of a.laz. Delete it if not needed. 1 view saved in that time belongs to the replaced scan and is removed.'],
    [0, 1, 2, '1 annotation placed while a.laz was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of a.laz. Delete it if not needed. 2 views saved in that time belong to the replaced scan and are removed.'],
    [2, 1, 1, '2 measurements and 1 annotation placed while a.laz was opening were taken on the replaced scan. They are kept, but left out of sessions and exports of a.laz. Delete them if not needed. 1 view saved in that time belongs to the replaced scan and is removed.'],
  ])('the notice for %i measurements, %i annotations and %i views', (m, n, views, text) => {
    expect(preparedWorkMessage(m, n, 'a.laz', views)).toBe(text);
  });

  it('says nothing when no work was placed while the scan prepared', async () => {
    const v = listingViewer(['seen']);
    const showToast = vi.fn();
    const deps = { getViewer: () => v as never, replaceGuard: async () => 'replace' as const, bookmarks: { clear: vi.fn() }, refreshViewsUI: vi.fn(), showToast };
    settleReplacedWork(deps, await guardReplacedWork(deps, 'x'));
    expect(v.measure.reset).toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('the session and every export of a streamed scan agree on the records they hold', () => {
  const streamView: OwnershipView = { layers: [], activeViewerId: null };
  const retired = { id: 'old', kind: 'distance' as const, name: 'Distance old', points: [[0, 0, 0], [5, 0, 0]] as Array<[number, number, number]>, owner: { layerId: RETIRED_SCAN_OWNER, frame: 'project' as const } };
  const current = { id: 'new', kind: 'distance' as const, name: 'Distance new', points: [[1, 1, 0], [4, 1, 0]] as Array<[number, number, number]> };

  it('holds the work on the stream and leaves out the work on the replaced scan, in the session, CSV, GeoJSON, KML and PDF, and the integrity report refuses rather than drop a record', async () => {
    const ms = [retired, current];
    const session = parseSession(serializeActiveSession(sessionIo, {
      getViewer: () => ({
        clouds: () => [], streamingCloud: { name: 'new.copc.laz', sourcePointCount: 10, dataBounds: () => [0, 0, 0, 1, 1, 1], crs: () => null },
        measure: { unitSystem: 'metric', getMeasurements: () => ms },
        annotate: { getAnnotations: () => [] },
      }) as never,
      activeCloud: () => null, analysedResult: () => null, verticalUnitToMetres: () => null,
      captureViewState: () => ({}) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [],
      appVersion: 'test', ownershipView: () => streamView,
    }));
    const sessionIds = session.measurements.map((m) => m.id);

    const files: Record<string, string> = {};
    const refusals: string[] = [];
    const deps: MeasurementExportActionDeps = {
      measure: { getMeasurements: () => ms, worldUp: [0, 0, 1], unitToMetres: 1, verticalUnitToMetres: 1, crsKnown: true, geographicCrs: false },
      geo: () => ({ origin: [500_000, 4_000_000, 0], crsName: 'WGS 84 / UTM zone 13N', name: 'new.copc.laz', crs: UTM13 }),
      upAxis: () => 'z',
      layers: { view: { clouds: () => [], getCloud: () => undefined, layerProjectOffset: () => null }, stableIdFor: () => null },
      refuse: (msg) => { refusals.push(msg); }, notify: () => undefined,
      baseName: (n) => n.replace(/\.[^.]+$/, ''),
      downloadText: (filename, text) => { files[filename.split('.').pop()!] = text; },
      loadMeasurementExport: async () => ({ ...measurementExport, resolveExportDigests: async () => ({ sourceSha256: null, sourceSha256Note: 'not supplied', crsOrigin: null } as never) }),
      loadMeasurementReport: async () => ({ ...measurementReport, resolveExportDigests: async () => ({ sourceSha256: null, sourceSha256Note: 'not supplied', crsOrigin: null } as never) }),
      activeClassificationEpoch: () => 0, appVersion: '0.0.0', now: () => '2026-01-01T00:00:00.000Z',
    };
    await exportMeasurementsFile('csv', deps);
    await exportMeasurementsFile('geojson', deps);
    await exportMeasurementIntegrityReport(deps);
    const csvIds = files.csv!.split('\n').slice(1).filter((l) => l.length > 0).map((l) => l.split(',')[0]);
    const geoIds = JSON.parse(files.geojson!).features.map((f: { properties: { id: string } }) => f.properties.id);
    // KML and the PDF report keep what measurementsOwnedByActive keeps.
    const scanSpecific = measurementsOwnedByActive(ms, streamView);

    expect(sessionIds).toEqual(['new']);
    expect(csvIds).toEqual(sessionIds);
    expect(geoIds).toEqual(sessionIds);
    // A signed report must account for every record, so it is refused.
    expect(files.json).toBeUndefined();
    expect(refusals.some((r) => /integrity report must account for every measurement/.test(r))).toBe(true);
    expect(scanSpecific.own.map((m) => m.id)).toEqual(sessionIds);
    expect(scanSpecific.withheld).toContain('no longer open');
  });
});

describe('the session serializer and work from a retired scan', () => {
  const streamingView: OwnershipView = { layers: [], activeViewerId: null };

  it('partitionSessionWork keeps unowned and other-layer work and leaves out work whose scan is gone', () => {
    const view: OwnershipView = { layers: [{ viewerId: 'v1', stableId: 'layer_a', name: 'a' }, { viewerId: 'v2', stableId: 'layer_b', name: 'b' }], activeViewerId: 'v1' };
    const items = [
      { id: 'own', owner: { layerId: 'layer_a', frame: 'project' as const } },
      { id: 'other', owner: { layerId: 'layer_b', frame: 'project' as const } },
      { id: 'gone', owner: { layerId: 'layer_z', frame: 'project' as const } },
    ];
    const out = partitionSessionWork(items, view);
    expect(out.keep.map((i) => i.id)).toEqual(['own', 'other']);
    expect(out.leftOut).toBe(1);
  });

  function snapshotDeps(measurements: unknown[], annotations: unknown[], onWithheld?: (m: string) => void): SessionSnapshotDeps {
    const viewer = {
      clouds: () => [], streamingCloud: { name: 'new.copc.laz', sourcePointCount: 10, dataBounds: () => [0, 0, 0, 1, 1, 1], crs: () => null },
      measure: { unitSystem: 'metric', getMeasurements: () => measurements },
      annotate: { getAnnotations: () => annotations },
    };
    return {
      getViewer: () => viewer as never, activeCloud: () => null, analysedResult: () => null, verticalUnitToMetres: () => null,
      captureViewState: () => ({}) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [],
      appVersion: 'test', ownershipView: () => streamingView, ...(onWithheld ? { onWithheld } : {}),
    };
  }

  it('never writes work retired with the old scan under the new scan, and says why', () => {
    const retired = { layerId: RETIRED_SCAN_OWNER, frame: 'project' as const };
    const m = [{ id: 'old', kind: 'distance', name: 'D', points: [[1, 0, 0], [2, 0, 0]], owner: retired }];
    const a = [{ id: 'olda', owner: retired, localPosition: [0, 0, 0], text: 't', title: 't', createdAt: 0 }];
    const withheld = vi.fn();
    const text = serializeActiveSession(sessionIo, snapshotDeps(m, a, withheld));
    const session = parseSession(text);
    expect(session.measurements).toHaveLength(0);
    expect(session.annotations).toHaveLength(0);
    expect(session.scanSummary?.fileName).toBe('new.copc.laz');
    expect(withheld).toHaveBeenCalledWith(expect.stringContaining('no longer open'));
  });

  it('still writes work taken on the streamed scan itself', () => {
    const m = [{ id: 'mine', kind: 'distance', name: 'D', points: [[1, 0, 0], [2, 0, 0]] }];
    const withheld = vi.fn();
    const session = parseSession(serializeActiveSession(sessionIo, snapshotDeps(m, [], withheld)));
    expect(session.measurements.map((x) => x.id)).toEqual(['mine']);
    expect(withheld).not.toHaveBeenCalled();
  });
});
