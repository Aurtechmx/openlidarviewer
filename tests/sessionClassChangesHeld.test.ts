/**
 * Class changes of a session whose scan is not open when it is imported.
 *
 * With no scan open the whole session waits for its scan and is applied again
 * when one opens, class changes included. With another scan open, the class
 * changes are held with the rest of the held work: nothing is applied, the
 * next save writes them back, and when their scan opens they are applied
 * through the same match a session import makes. They stay with the
 * held work when the scene is closed, and are not in the recovery journal's
 * snapshot.
 *
 * Runs through the real session import, the real Save session writer and the
 * real held-work restore.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { importSession, restoreHeldSessionWork, type SessionIoDeps } from '../src/app/sessionIo';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import {
  clearPendingSessionRestore,
  heldSessionClassChanges,
  sessionRestoreSince,
  sessionWorkWaits,
  takePendingSessionRestore,
} from '../src/app/pendingSessionRestore';
import { CLASS_CHANGES_WAIT, collectClassChanges, restoreClassChangesDetailed, type ClassChangeViewer } from '../src/app/session/classChanges';
import * as sessionModule from '../src/io/session';
import { parseSession } from '../src/io/session';
import { PointCloud, type ClassState, type DerivedRunMark } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassAttach, recordClassEdit } from '../src/render/measure/classEditHistory';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import type { Viewer } from '../src/render/Viewer';
import type { Measurement } from '../src/render/measure/types';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CLASSIFIER_METHOD_TAG as TAG } from '../src/render/class/deriveClassification';

const SHA_A = 'a1'.repeat(32);
const SHA_B = 'b2'.repeat(32);
const N = 600;
const FILE_CODES = Array.from({ length: N }, (_, i) => (i % 30 < 15 ? 2 : 5));

function makeCloud(name: string, sha: string, opts: { n?: number; stride?: number; declared?: number } = {}): PointCloud {
  const n = opts.n ?? N;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { positions[i * 3] = i % 30; positions[i * 3 + 1] = Math.floor(i / 30); positions[i * 3 + 2] = Math.sin(i) * 2; }
  const c = new PointCloud({
    name, positions, origin: [0, 0, 0], sourceFormat: 'las', declaredPointCount: opts.declared ?? n,
    classification: Uint8Array.from({ length: n }, (_, i) => (i % 30 < 15 ? 2 : 5)),
    ...(opts.stride ? { loadStride: opts.stride } : {}),
  } as ConstructorParameters<typeof PointCloud>[0]);
  const f = new File(['x'], name);
  rememberCloudFile(c, f);
  markSourceDigestSettled(f, sha);
  return c;
}

/** A scene whose loaded scans can open and close, over the Viewer's class-edit surface and the real undo history. */
function app(initial: Array<[string, PointCloud]> = []) {
  const clouds = new Map<string, PointCloud>(initial);
  let active: string | null = initial[0]?.[0] ?? null;
  const history = new Map<string, ClassEditHistory>();
  const epochs = new ClassificationEpochs();
  const h = (id: string): ClassEditHistory => { let x = history.get(id); if (!x) { x = new ClassEditHistory(); history.set(id, x); } return x; };
  let measurements: Measurement[] = [];
  const viewer = {
    streamingCloud: null,
    hasStreamingCloud: false,
    clouds: () => [...clouds.keys()],
    getCloud: (id: string) => clouds.get(id),
    classificationEpoch: (id: string) => epochs.current(id),
    classCodeChanges: (id: string) => epochs.codeChanges(id),
    editClassification: (id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark) => {
      const cloud = clouds.get(id);
      if (cloud && recordClassEdit(h(id), cloud, edit, to, method, run)) epochs.bump(id);
    },
    applyDerivedClassification: (id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark) => {
      const cloud = clouds.get(id);
      if (!cloud) return false;
      if (cloud.classification) viewer.editClassification(id, (buf) => buf.set(codes), 'derived', method, run);
      else { recordClassAttach(h(id), cloud, codes, method, run); epochs.bump(id); }
      return true;
    },
    resetClassHistory: (id: string) => { history.delete(id); },
    measure: { unitSystem: 'metric', getMeasurements: () => measurements, loadMeasurements: (m: Measurement[]) => { measurements = m; }, loadKeepingDraft: (m: Measurement[]) => { measurements = m; }, clear: () => { measurements = []; } },
    annotate: { getAnnotations: () => [], loadAnnotations: () => {}, loadKeepingCard: () => {}, reset: () => {} },
  };
  const showToast = vi.fn();
  const setDropError = vi.fn();
  const written = vi.fn();
  const saveDeps = (classChanges?: SessionSnapshotDeps['classChanges']): SessionSnapshotDeps => ({
    getViewer: () => viewer as unknown as Viewer, activeCloud: () => (active ? clouds.get(active) ?? null : null), analysedResult: () => null, verticalUnitToMetres: () => null,
    captureViewState: () => ({}) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [],
    appVersion: 'test', onWritten: written, heldClassChanges: heldSessionClassChanges, ...(classChanges !== undefined ? { classChanges } : {}),
  });
  const ioDeps: SessionIoDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer as unknown as Viewer, loadSession: async () => sessionModule, appVersion: 'test',
    getActiveScanId: () => active, getActiveLayerId: () => null, getActiveCloud: () => (active ? clouds.get(active) ?? null : null), exportOrigin: () => [0, 0, 0],
    bookmarks: { restore: () => {}, names: () => [] }, setInspectorViews: () => {}, restoreLayerGroups: () => {},
    refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => {},
    setCrsOverride: () => null, showToast, setDropError,
  };
  const file = (json: string): File => ({ text: async () => json, size: json.length, name: 'a.olvsession' } as unknown as File);
  return {
    viewer, ioDeps, showToast, written,
    cloud: (id: string) => clouds.get(id)!,
    openScan: (id: string, cloud: PointCloud) => { clouds.set(id, cloud); active ??= id; },
    save: () => serializeActiveSession(sessionModule, saveDeps(true)),
    saveForJournal: () => serializeActiveSession(sessionModule, saveDeps()),
    // The user's own import; `apply` is their word to apply a session saved over another scan.
    importFile: (json: string, apply = false) => importSession(file(json), apply ? { skipScanConfirm: true } : {}, ioDeps),
    lasso: (id: string) => viewer.editClassification(id, (buf) => buf.fill(6, 100, 250)),
    measure: (m: Measurement[]) => { measurements = m; },
    toasts: () => showToast.mock.calls.map((c) => String(c[0])),
    lastToast: () => String(showToast.mock.calls.at(-1)?.[0] ?? ''),
  };
}

const distance = { id: 'm1', kind: 'distance', name: 'D', points: [[1, 0, 0], [2, 0, 0]] } as unknown as Measurement;

/** A session saved over a.las with a hand edit, and the codes it holds. */
function sessionOfA(): { json: string; codes: number[] } {
  const a = app([['v0', makeCloud('a.las', SHA_A)]]);
  a.lasso('v0');
  a.measure([distance]);
  return { json: a.save(), codes: [...a.cloud('v0').classification!] };
}

beforeEach(() => {
  clearPendingSessionRestore();
  takePendingSessionRestore();
});

describe('a session imported with no scan open', () => {
  it('waits whole for its scan, and its class changes are applied when that scan opens', async () => {
    const { json, codes } = sessionOfA();
    const b = app();
    expect(await b.importFile(json)).toBe(true);
    // Nothing is held apart: the whole session waits and is applied again.
    expect(heldSessionClassChanges()).toEqual([]);
    const waiting = takePendingSessionRestore();
    expect(waiting).not.toBeNull();

    b.openScan('v0', makeCloud('a.las', SHA_A));
    expect(await importSession(waiting!, { reapply: true, since: sessionRestoreSince() }, b.ioDeps)).toBe(true);
    expect([...b.cloud('v0').classification!]).toEqual(codes);
    expect(b.lastToast()).toMatch(/Class changes restored on a\.las\./);
    expect(heldSessionClassChanges()).toEqual([]);
  });
});

describe('class changes for a scan that is not open', () => {
  it('are held, with the reason and what happens next, and nothing is applied to the open scan', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    expect(await b.importFile(json, true)).toBe(true);
    expect([...b.cloud('v0').classification!]).toEqual(FILE_CODES);
    expect(b.lastToast()).toContain(`Class changes on a.las were not restored because the open file is not the file they were made on (its SHA-256 differs).${CLASS_CHANGES_WAIT}`);
    expect(heldSessionClassChanges().map((e) => [e.fileName, e.sha256])).toEqual([['a.las', SHA_A]]);
    expect(sessionWorkWaits()).toBe(true);
  });

  it('are written back by the next save while they wait, as they were read', async () => {
    const { json } = sessionOfA();
    const original = parseSession(json).classChanges!.layers[0]!;
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    const saved = parseSession(b.save());
    expect(saved.classChanges!.layers).toEqual([original]);
    expect(String(b.written.mock.calls.at(-1)![0].classNote)).toMatch(/Class changes on a\.las are stored in it/);
    // With the open scan's own edits, both are written: the open scan's first.
    b.lasso('v0');
    const both = parseSession(b.save()).classChanges!.layers;
    expect(both.map((l) => l.sha256)).toEqual([SHA_B, SHA_A]);
    expect(both[1]).toEqual(original);
  });

  it('are applied when their scan opens beside the first, and leave the held store', async () => {
    const { json, codes } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    b.openScan('v1', makeCloud('a.las', SHA_A));
    await restoreHeldSessionWork(b.ioDeps, 'L-v1');
    expect([...b.cloud('v1').classification!]).toEqual(codes);
    expect([...b.cloud('v0').classification!]).toEqual(FILE_CODES);
    expect(b.lastToast()).toBe('Class changes restored on a.las.');
    expect(heldSessionClassChanges()).toEqual([]);
    expect(sessionWorkWaits()).toBe(false);
    // The next save writes them once, from the scan that now carries them.
    const layers = parseSession(b.save()).classChanges!.layers;
    expect(layers.map((l) => l.sha256)).toEqual([SHA_A]);
  });

  it('stay held, without a word, when the scan that opens is yet another file', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    const toasts = b.toasts().length;
    b.openScan('v1', makeCloud('c.las', 'c3'.repeat(32)));
    await restoreHeldSessionWork(b.ioDeps, 'L-v1');
    expect(heldSessionClassChanges()).toHaveLength(1);
    expect(b.toasts()).toHaveLength(toasts);
    expect([...b.cloud('v1').classification!]).toEqual(FILE_CODES);
  });

  it('are refused with the reason, and no longer held, when their file opens loaded another way', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    // The same file as a display sample: every other record.
    b.openScan('v1', makeCloud('a.las', SHA_A, { n: N / 2, stride: 2, declared: N }));
    await restoreHeldSessionWork(b.ioDeps, 'L-v1');
    expect(b.lastToast()).toMatch(/Class changes on a\.las were not restored because they were made on the scan loaded in full and it is now a display sample\./);
    expect(b.lastToast()).not.toContain(CLASS_CHANGES_WAIT.trim());
    expect(heldSessionClassChanges()).toEqual([]);
    expect(b.cloud('v1').classification!.every((c) => c === 2 || c === 5)).toBe(true);
  });

  it('stay held when the scene is closed', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    expect(heldSessionClassChanges()).toHaveLength(1);
    clearPendingSessionRestore(true);
    expect(heldSessionClassChanges()).toHaveLength(1);
  });

  it('go on the active copy with the other work when their file is open twice', async () => {
    const { json, codes } = sessionOfA();
    for (const id of ['v0', 'v1']) {
      const b = app([['v0', makeCloud('a.las', SHA_A)], ['v1', makeCloud('a.las', SHA_A)]]);
      Object.assign(b.ioDeps, { getActiveScanId: () => id, getActiveCloud: () => b.cloud(id) });
      expect(await b.importFile(json)).toBe(true);
      expect([...b.cloud(id).classification!]).toEqual(codes);
      expect([...b.cloud(id === 'v0' ? 'v1' : 'v0').classification!]).toEqual(FILE_CODES);
    }
  });

  it('are replaced by the next import\'s own', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    expect(heldSessionClassChanges()).toHaveLength(1);
    // A session of the open scan itself holds nothing.
    const own = app([['v0', makeCloud('b.las', SHA_B)]]);
    own.lasso('v0');
    own.measure([distance]);
    await b.importFile(own.save());
    expect(heldSessionClassChanges()).toEqual([]);
  });

  it('are not in the recovery journal\'s snapshot', async () => {
    const { json } = sessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    await b.importFile(json, true);
    expect('classChanges' in (JSON.parse(b.saveForJournal()) as Record<string, unknown>)).toBe(false);
  });
});

describe('filled classes from another coordinate system, in a frame where Fill refuses', () => {
  // The session was saved with no coordinate system; the scan now has one in degrees.
  const geographic: ResolvedCrs = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false };
  const degrees = { isGeographic: true, verticalScaleState: 'valid' as const };
  function filledSessionOfA(): string {
    const a = app([['v0', makeCloud('a.las', SHA_A)]]);
    a.viewer.applyDerivedClassification('v0', Uint8Array.from(FILE_CODES), TAG, { filled: true });
    a.measure([distance]);
    return a.save();
  }
  /** The frame the shell hands the import: the CRS in force and what the classifier reads from it. */
  function inDegrees(b: ReturnType<typeof app>, classifier: boolean): void {
    b.ioDeps.currentCrs = () => geographic;
    if (classifier) b.ioDeps.classifierFrame = () => degrees;
  }
  const REFUSED = /Fill unclassified points cannot run here: this scan\u2019s coordinates are in degrees/;

  it('opening the session gives the frame fix, not Restore then Fill', async () => {
    const json = filledSessionOfA();
    const b = app([['v0', makeCloud('a.las', SHA_A)]]);
    inDegrees(b, true);
    expect(await b.importFile(json)).toBe(true);
    expect(b.cloud('v0').derivedClassificationFrameInvalid).toBe(true);
    expect(b.lastToast()).toMatch(REFUSED);
    expect(b.lastToast()).not.toMatch(/Restore earlier classes/);
    // Without the classifier frame the import would send the user to Restore, then Fill.
    const c = app([['v0', makeCloud('a.las', SHA_A)]]);
    inDegrees(c, false);
    await c.importFile(json);
    expect(c.lastToast()).toMatch(/Restore earlier classes/);
  });

  it('held changes offered to their scan when it opens give the same frame fix', async () => {
    const json = filledSessionOfA();
    const b = app([['v0', makeCloud('b.las', SHA_B)]]);
    inDegrees(b, true);
    await b.importFile(json, true);
    expect(heldSessionClassChanges()).toHaveLength(1);
    b.openScan('v1', makeCloud('a.las', SHA_A));
    await restoreHeldSessionWork(b.ioDeps, 'L-v1');
    expect(b.cloud('v1').derivedClassificationFrameInvalid).toBe(true);
    expect(b.lastToast()).toMatch(REFUSED);
    expect(b.lastToast()).not.toMatch(/Restore earlier classes/);
  });

  it('the shell hands the session import the classifier frame', async () => {
    const fs = await import('node:fs');
    const main = fs.readFileSync('src/main.ts', 'utf8');
    const i = main.indexOf('const sessionIoDeps: SessionIoDeps = {');
    expect(i).toBeGreaterThan(0);
    const block = main.slice(i, main.indexOf('\n};', i));
    expect(block).toMatch(/classifierFrame: \(\) => crsService\.context\(\)/);
  });
});

describe('what a restore hands back to be held', () => {
  class Scene implements ClassChangeViewer {
    readonly store = new Map<string, PointCloud>();
    readonly epochs = new ClassificationEpochs();
    readonly history = new Map<string, ClassEditHistory>();
    clouds(): string[] { return [...this.store.keys()]; }
    getCloud(id: string): PointCloud | undefined { return this.store.get(id); }
    classificationEpoch(id: string): number { return this.epochs.current(id); }
    classCodeChanges(id: string): number { return this.epochs.codeChanges(id); }
    editClassification(id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark): void {
      let h = this.history.get(id);
      if (!h) { h = new ClassEditHistory(); this.history.set(id, h); }
      const cloud = this.store.get(id);
      if (cloud && recordClassEdit(h, cloud, edit, to, method, run)) this.epochs.bump(id);
    }
    applyDerivedClassification(): boolean { return false; }
    resetClassHistory(id: string): void { this.history.delete(id); }
  }
  const blockOfA = () => {
    const s = new Scene();
    s.store.set('v0', makeCloud('a.las', SHA_A));
    s.editClassification('v0', (buf) => buf.fill(6, 100, 250));
    return collectClassChanges(s, { frame: null }).block!;
  };
  const ctx = { activeId: 'v0', confirmed: false, frame: null };

  it('hands back an entry whose file no open scan has, and none it applied or refused on its own file', () => {
    const s = new Scene();
    s.store.set('v0', makeCloud('b.las', SHA_B));
    expect(restoreClassChangesDetailed(s, blockOfA(), ctx).unopened).toHaveLength(1);
    s.store.set('v1', makeCloud('a.las', SHA_A));
    const applied = restoreClassChangesDetailed(s, blockOfA(), ctx);
    expect(applied.unopened).toEqual([]);
    expect(applied.note).toBe(' Class changes restored on a.las.');
  });

  it('hands nothing back for an entry with no SHA-256: it cannot be matched to a file later', () => {
    const block = blockOfA();
    const { sha256: _sha, ...noDigest } = block.layers[0]!;
    const s = new Scene();
    s.store.set('v0', makeCloud('b.las', SHA_B));
    const out = restoreClassChangesDetailed(s, { version: 1, layers: [noDigest] }, ctx);
    expect(out.unopened).toEqual([]);
    expect(out.note).toMatch(/were not restored because/);
    expect(out.note).not.toContain(CLASS_CHANGES_WAIT.trim());
  });

  it('hands back an entry while only a streamed or no loaded scan is active', () => {
    const s = new Scene();
    s.store.set('v0', makeCloud('b.las', SHA_B));
    const out = restoreClassChangesDetailed(s, blockOfA(), { ...ctx, activeId: null });
    expect(out.unopened).toHaveLength(1);
    expect(out.note).toContain('their scan is not open as a loaded scan');
  });

  it('writes held entries after the open scans\' own, within the same budget, and skips one whose file is open', () => {
    const held = blockOfA().layers;
    const s = new Scene();
    s.store.set('v0', makeCloud('b.las', SHA_B));
    s.editClassification('v0', (buf) => buf.fill(6, 0, 50));
    const all = collectClassChanges(s, { frame: null, held });
    expect(all.stored).toEqual(['b.las', 'a.las']);
    expect(all.block!.layers[1]).toEqual(held[0]);
    const tight = collectClassChanges(s, { frame: null, held, budgetChars: all.block!.layers[0]!.data.length });
    expect(tight.stored).toEqual(['b.las']);
    expect(tight.tooLarge).toEqual(['a.las']);
    // The held file is open after all, with its own changes: those are the ones written.
    const open = new Scene();
    open.store.set('v0', makeCloud('a.las', SHA_A));
    open.editClassification('v0', (buf) => buf.fill(9, 0, 5));
    const one = collectClassChanges(open, { frame: null, held });
    expect(one.block!.layers).toHaveLength(1);
    expect(one.block!.layers[0]).not.toEqual(held[0]);
  });
});
