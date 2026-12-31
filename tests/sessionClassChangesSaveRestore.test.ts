/**
 * Class changes through the real Save session writer and the real session
 * import: stored, left out past a cap, restored, and refused on a mismatch
 * without failing the rest of the restore.
 */
import { analysisClassification } from '../src/render/integrableClouds';
import { fingerprintKey } from '../src/model/layerIdentity';
import { CLASSIFIER_METHOD_TAG as TAG } from '../src/render/class/deriveClassification';
import { describe, expect, it, vi } from 'vitest';
import { importSession, type SessionIoDeps } from '../src/app/sessionIo';
import { serializeActiveSession, serializePackagedSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import * as sessionModule from '../src/io/session';
import { SESSION_VERSION, parseSession } from '../src/io/session';
import { PointCloud, type ClassState, type DerivedRunMark } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassAttach, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { classificationDiffersFromSource, evaluateFullResClassExport } from '../src/export/fullResClassGuard';
import { activeScanHasClassEdits, legendProvenance } from '../src/app/classLegendRefresh';
import { classesHandEdited } from '../src/export/fullResClassGuard';
import { classificationOriginOfRow, classificationOriginValue, toXyzBytes } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { classChangesLeftOutOfLastSave, noteClassChangeSave } from '../src/app/session/classChanges';
import type { Viewer } from '../src/render/Viewer';
import type { Measurement } from '../src/render/measure/types';
import { createCloseScanGuard } from '../src/app/closeScanGuard';
import { writeScanScopedExport } from '../src/export/exportScanIdentity';

const SHA_A = 'a1'.repeat(32);
const SHA_B = 'b2'.repeat(32);
const N = 600;

function makeCloud(sha: string | null, opts: { classes?: boolean; n?: number } = {}): PointCloud {
  const n = opts.n ?? N;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { positions[i * 3] = i % 30; positions[i * 3 + 1] = Math.floor(i / 30); positions[i * 3 + 2] = Math.sin(i) * 2; }
  const c = new PointCloud({
    name: 'a.las', positions, origin: [0, 0, 0], sourceFormat: 'las', declaredPointCount: n,
    ...(opts.classes === false ? {} : { classification: Uint8Array.from({ length: n }, (_, i) => (i % 30 < 15 ? 2 : 5)) }),
  } as ConstructorParameters<typeof PointCloud>[0]);
  if (sha) { const f = new File(['x'], 'a.las'); rememberCloudFile(c, f); markSourceDigestSettled(f, sha); }
  return c;
}

/** One open loaded scan, with the Viewer's class-edit surface over the real undo history. */
function app(cloud: PointCloud) {
  const history = new Map<string, ClassEditHistory>();
  const epochs = new ClassificationEpochs();
  const h = (): ClassEditHistory => { let x = history.get('v0'); if (!x) { x = new ClassEditHistory(); history.set('v0', x); } return x; };
  let measurements: Measurement[] = [];
  const events: string[] = [];
  const viewer = {
    streamingCloud: null,
    hasStreamingCloud: false,
    clouds: () => ['v0'],
    getCloud: (id: string) => (id === 'v0' ? cloud : undefined),
    classificationEpoch: (id: string) => epochs.current(id),
    classCodeChanges: (id: string) => epochs.codeChanges(id),
    editClassification: (id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark) => {
      if (recordClassEdit(h(), cloud, edit, to, method, run)) { epochs.bump(id); events.push('classes'); }
    },
    applyDerivedClassification: (id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark) => {
      if (cloud.classification) viewer.editClassification(id, (buf) => buf.set(codes), 'derived', method, run);
      else { recordClassAttach(h(), cloud, codes, method, run); epochs.bump(id); events.push('classes'); }
      return true;
    },
    resetClassHistory: (id: string) => { history.delete(id); },
    measure: { unitSystem: 'metric', getMeasurements: () => measurements, loadMeasurements: (m: Measurement[]) => { measurements = m; }, clear: () => { measurements = []; } },
    annotate: { getAnnotations: () => [], loadAnnotations: () => {}, reset: () => {} },
  };
  const showToast = vi.fn();
  const setDropError = vi.fn();
  const written = vi.fn();
  const saveDeps = (classChanges?: SessionSnapshotDeps['classChanges']): SessionSnapshotDeps => ({
    getViewer: () => viewer as unknown as Viewer, activeCloud: () => cloud, analysedResult: () => null, verticalUnitToMetres: () => null,
    captureViewState: () => ({ classFilter: [5] }) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [],
    appVersion: 'test', onWritten: written, ...(classChanges !== undefined ? { classChanges } : {}),
  });
  const ioDeps: SessionIoDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer as unknown as Viewer, loadSession: async () => sessionModule, appVersion: 'test',
    getActiveScanId: () => 'v0', getActiveLayerId: () => null, getActiveCloud: () => cloud, exportOrigin: () => [0, 0, 0],
    bookmarks: { restore: () => {}, names: () => [] }, setInspectorViews: () => {}, restoreLayerGroups: () => {},
    refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => { events.push('view'); },
    setCrsOverride: () => null, showToast, setDropError,
  };
  return {
    cloud, viewer, events, showToast, setDropError, written,
    save: (classChanges: SessionSnapshotDeps['classChanges'] = true) => serializeActiveSession(sessionModule, saveDeps(classChanges)),
    savePackaged: (leftOut: string[], classChanges?: SessionSnapshotDeps['classChanges']) => serializePackagedSession(sessionModule, saveDeps(classChanges), (s) => { leftOut.push(s); }),
    saveForJournal: () => serializeActiveSession(sessionModule, saveDeps()),
    open: (json: string) => importSession({ text: async () => json, size: json.length, name: 'a.olvsession' } as unknown as File, {}, ioDeps),
    lasso: () => viewer.editClassification('v0', (buf) => buf.fill(6, 100, 250)),
    canUndo: () => history.get('v0')?.canUndo ?? false,
    undo: () => { const x = history.get('v0'); if (x && stepClassEdit(x, cloud, 'undo')) epochs.bump('v0'); },
    measure: (m: Measurement[]) => { measurements = m; },
    measurements: () => measurements,
    lastToast: () => String(showToast.mock.calls.at(-1)?.[0] ?? ''),
  };
}

const distance = { id: 'm1', kind: 'distance', name: 'D', points: [[1, 0, 0], [2, 0, 0]] } as unknown as Measurement;

describe('Save session with class changes', () => {
  it('writes them as one optional field and keeps the session version', () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    const doc = JSON.parse(a.save()) as Record<string, unknown>;
    expect(doc.version).toBe(SESSION_VERSION);
    expect(SESSION_VERSION).toBe(8);
    const block = doc.classChanges as { version: number; layers: Array<Record<string, unknown>> };
    expect(block.version).toBe(1);
    expect(block.layers).toHaveLength(1);
    expect(block.layers[0]).toMatchObject({ fileName: 'a.las', sha256: SHA_A, points: N, state: 'source', encoding: 'rle' });
    expect(a.written.mock.calls[0]![0].classNote).toMatch(/Class changes on a\.las are stored/);
    expect(classChangesLeftOutOfLastSave()).toEqual([]);
  });

  it('writes no field for a scan whose classes are its file\'s, so such a session keeps its shape', () => {
    const a = app(makeCloud(SHA_A));
    const doc = JSON.parse(a.save()) as Record<string, unknown>;
    expect('classChanges' in doc).toBe(false);
    expect(a.written.mock.calls[0]![0].classNote).toBeNull();
  });

  it('is deterministic for the same scan state', () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    expect(a.save()).toBe(a.save());
  });

  it('still saves when the class data passes the class budget, and says they were too large', () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    a.measure([distance]);
    const session = parseSession(a.save({ budgetChars: 4 }));
    expect(session.classChanges).toBeUndefined();
    expect(session.measurements.map((m) => m.id)).toEqual(['m1']);
    const note = a.written.mock.calls[0]![0].classNote as string;
    expect(note).toMatch(/too large to store in the session file/);
    expect(note).toMatch(/export a\.las as LAS at display resolution/);
    expect(classChangesLeftOutOfLastSave()).toEqual(['a.las']);
    noteClassChangeSave(null);
  });

  it('a review package names the scan whose class changes are too large, and says nothing when they fit', () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    const fits: string[] = [];
    expect(parseSession(a.savePackaged(fits)).classChanges?.layers).toHaveLength(1);
    expect(fits).toEqual([]);
    const out: string[] = [];
    expect(parseSession(a.savePackaged(out, { budgetChars: 4 })).classChanges).toBeUndefined();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^Class changes on a\.las were too large to store/);
    noteClassChangeSave(null);
  });

  it('still saves when the class data would take the whole file past the size the reader opens', () => {
    const a = app(makeCloud(SHA_A));
    a.viewer.editClassification('v0', (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (i * 7) % 11; });
    a.measure([distance]);
    const withClasses = a.save();
    const without = a.saveForJournal();
    expect(withClasses.length).toBeGreaterThan(without.length + 500);
    const json = a.save({ maxFileBytes: without.length + 400 });
    const session = parseSession(json);
    expect(session.classChanges).toBeUndefined();
    expect(session.measurements).toHaveLength(1);
    expect(a.written.mock.calls.at(-1)![0].classNote).toMatch(/too large to store/);
    expect(classChangesLeftOutOfLastSave()).toEqual(['a.las']);
    noteClassChangeSave(null);
  });

  it('is left out of the recovery journal\'s snapshot, which says nothing about classes', () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    const doc = JSON.parse(a.saveForJournal()) as Record<string, unknown>;
    expect('classChanges' in doc).toBe(false);
    expect('classNote' in a.written.mock.calls[0]![0]).toBe(false);
  });
});

describe('opening a session with class changes', () => {
  function savedSession(edit: (a: ReturnType<typeof app>) => void, cloud = makeCloud(SHA_A)): { json: string; codes: Uint8Array } {
    const a = app(cloud);
    edit(a);
    a.measure([distance]);
    return { json: a.save(), codes: a.cloud.classification!.slice() };
  }

  it('puts hand edits back before the view state, reports it, and leaves the export guard refusing', async () => {
    const { json, codes } = savedSession((a) => a.lasso());
    const b = app(makeCloud(SHA_A));
    expect(await b.open(json)).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...codes]);
    expect(b.events).toEqual(['classes', 'view']);
    expect(b.lastToast()).toMatch(/Session restored: 1 item/);
    expect(b.lastToast()).toMatch(/Class changes restored on a\.las\./);
    // The restore is the one undo step: the way back to the file's classes.
    expect(b.canUndo()).toBe(true);
    const hasClassEdits = activeScanHasClassEdits('v0', b.viewer);
    expect(hasClassEdits).toBe(true);
    expect(evaluateFullResClassExport({ fullRes: true, includeClassification: true, hasClassEdits }).allowed).toBe(false);
    expect(b.setDropError).not.toHaveBeenCalled();
  });

  it('restores derived classes with the method an export names', async () => {
    const derive = (a: ReturnType<typeof app>): void => { a.viewer.applyDerivedClassification('v0', Uint8Array.from({ length: N }, (_, i) => (i % 4 ? 2 : 5)), TAG, { support: 0.4 }); };
    const { json, codes } = savedSession(derive, makeCloud(SHA_A, { classes: false }));
    const b = app(makeCloud(SHA_A, { classes: false }));
    await b.open(json);
    expect([...b.cloud.classification!]).toEqual([...codes]);
    expect(b.cloud.classificationIsDerived).toBe(true);
    expect(b.cloud.derivedMethod).toBe(TAG);
    expect(b.cloud.derivedClassificationFrameInvalid).toBe(false);
    expect(classificationDiffersFromSource(b.cloud.classificationProvenance, b.viewer.classificationEpoch('v0'))).toBe(true);
  });

  it('opens a session with no class data exactly as before', async () => {
    const { json } = savedSession(() => {});
    expect(json).not.toContain('classChanges');
    const b = app(makeCloud(SHA_A));
    const before = b.cloud.classification!.slice();
    expect(await b.open(json)).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...before]);
    expect(b.lastToast()).not.toMatch(/[Cc]lass/);
    expect(b.events).toEqual(['view']);
  });

  it('applies nothing to a file with another digest, says why, and still restores the rest', async () => {
    const { json } = savedSession((a) => a.lasso());
    const b = app(makeCloud(SHA_B));
    const before = b.cloud.classification!.slice();
    expect(await b.open(json)).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...before]);
    expect(b.lastToast()).toMatch(/Class changes on a\.las were not restored because the open file is not the file they were made on/);
    expect(b.measurements().map((m) => m.id)).toEqual(['m1']);
    expect(activeScanHasClassEdits('v0', b.viewer)).toBe(false);
  });

  it('applies nothing to a scan with another point count', async () => {
    const big = makeCloud(SHA_A, { n: N });
    const { json } = savedSession((a) => a.lasso(), big);
    const doc = JSON.parse(json) as { classChanges: { layers: Array<{ points: number; data: string; encoding: string }> } };
    // The same file, declared over more points than the open scan holds.
    doc.classChanges.layers[0]!.points = N + 30;
    const b = app(makeCloud(SHA_A));
    await b.open(JSON.stringify(doc));
    expect(b.lastToast()).toMatch(/were not restored because they cover 630 points and the open scan holds 600/);
    expect(b.events).toEqual(['view']);
  });

  it('puts them back on a point list with a row 0 0 0 that was drawn from 0 0 0 when they were saved', async () => {
    const rows = [[0, 0, 0], ...Array.from({ length: N - 1 }, (_, i) => [457632.987 + (i % 30), 4483374.791 + Math.floor(i / 30), 1500.25])];
    const text = new TextEncoder().encode(rows.map((r) => r.join(' ')).join('\n'));
    const read = async (origin?: [number, number, number]): Promise<PointCloud> => {
      const c = await decodeFull(text.slice().buffer, 'a.xyz');
      const { name, sourceFormat, decodedPointCount } = c;
      const at = origin ? new PointCloud({ name, sourceFormat, decodedPointCount, positions: Float32Array.from(rows.flat()), origin }) : c;
      const f = new File(['x'], 'a.xyz');
      rememberCloudFile(at, f);
      markSourceDigestSettled(f, SHA_A);
      return at;
    };
    const derive = (a: ReturnType<typeof app>): void => { a.viewer.applyDerivedClassification('v0', Uint8Array.from({ length: N }, (_, i) => (i % 4 ? 2 : 5)), TAG); a.lasso(); };
    const { json, codes } = savedSession(derive, await read([0, 0, 0]));
    const b = app(await read());
    expect(b.cloud.sourceOrigin).toEqual([457632, 4483374, 0]);
    await b.open(json);
    expect(b.lastToast()).toMatch(/Class changes restored on a\.xyz\./);
    expect([...b.cloud.classification!]).toEqual([...codes]);
  });

  const broken: Array<[string, (layer: Record<string, unknown>) => void, RegExp]> = [
    ['truncated class data', (l) => { l.data = String(l.data).slice(0, 4); }, /were not restored because/],
    ['oversized class data', (l) => { l.data = 'A'.repeat(4000); }, /length its point count does not allow/],
    ['a wrong point count', (l) => { l.points = -3; }, /point count/],
    ['a class state it does not know', (l) => { l.state = 'painted'; }, /class state/],
    ['data that is not base64', (l) => { l.data = '!!!!'; }, /base64/],
  ];
  for (const [name, damage, why] of broken) {
    it(`refuses ${name} without failing the rest of the restore`, async () => {
      const { json } = savedSession((a) => a.lasso());
      const doc = JSON.parse(json) as { classChanges: { layers: Array<Record<string, unknown>> } };
      damage(doc.classChanges.layers[0]!);
      const b = app(makeCloud(SHA_A));
      const before = b.cloud.classification!.slice();
      expect(await b.open(JSON.stringify(doc))).toBe(true);
      expect([...b.cloud.classification!]).toEqual([...before]);
      expect(b.lastToast()).toMatch(/Session restored: 1 item/);
      expect(b.lastToast()).toMatch(/not restored/);
      expect(b.lastToast()).toMatch(why);
      expect(b.measurements()).toHaveLength(1);
      expect(b.setDropError).not.toHaveBeenCalled();
      expect(b.events).toEqual(['view']);
    });
  }
});

const EDITED_NOTE = '# classification: EDITED (points reclassified by hand in the viewer)';
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

/** What the CSV, XYZ and LAS exports and the legend say about the scan's classes, read as the app reads them. */
function stated(c: PointCloud) {
  const edited = classesHandEdited(c);
  return {
    csv: classificationOriginValue(c, edited),
    // Null: one origin for every row, so no hand-set row is labelled as kept or derived.
    perRow: classificationOriginOfRow(c, edited) !== null,
    xyzEdited: latin1(toXyzBytes(c, ' ', undefined, undefined, undefined, undefined, undefined, edited)).split('\n').includes(EDITED_NOTE),
    lasEdited: latin1(convertCloud(c, { format: 'las', classesHandEdited: edited }).file!.bytes).includes('class-edited=yes'),
    legend: legendProvenance(c),
  };
}

/** The scan's codes with every seventh point derived as class 3, as Auto-classify or a fill might leave them. */
const derivedCodes = (c: PointCloud): Uint8Array => c.classification!.map((x, i) => (i % 7 === 0 ? 3 : x));

describe('hand edits on derived or cleared classes through Save session and reopen', () => {
  const cases: Array<[string, (a: ReturnType<typeof app>) => void, Record<string, unknown>, ReturnType<typeof stated>]> = [
    ['Fill unclassified, then a lasso', (a) => a.viewer.applyDerivedClassification('v0', derivedCodes(a.cloud), TAG, { filled: true }),
      { state: 'derived', method: TAG, filled: true, edited: true },
      { csv: `derived:${TAG}+filled+edited`, perRow: false, xyzEdited: true, lasEdited: true, legend: 'filledEdited' }],
    ['Auto-classify, then a lasso', (a) => a.viewer.applyDerivedClassification('v0', derivedCodes(a.cloud), TAG),
      { state: 'derived', method: TAG, edited: true },
      { csv: `derived:${TAG}+edited`, perRow: false, xyzEdited: true, lasEdited: true, legend: 'derived' }],
    ['Clear, then a lasso', (a) => a.viewer.editClassification('v0', (buf) => buf.fill(1), 'cleared'),
      { state: 'cleared', edited: true },
      { csv: 'cleared+edited', perRow: false, xyzEdited: true, lasEdited: true, legend: 'cleared' }],
  ];
  for (const [name, wholeScan, entry, says] of cases) {
    it(`${name}: every export says edited before the save and after the reopen`, async () => {
      const a = app(makeCloud(SHA_A));
      wholeScan(a);
      a.lasso();
      expect(stated(a.cloud)).toEqual(says);
      const json = a.save();
      const layer = (JSON.parse(json) as { classChanges: { layers: Array<Record<string, unknown>> } }).classChanges.layers[0]!;
      expect(layer).toMatchObject(entry);
      if (!('filled' in entry)) expect(layer.filled).toBeUndefined();

      const b = app(makeCloud(SHA_A));
      expect(await b.open(json)).toBe(true);
      expect(b.lastToast()).toMatch(/Class changes restored on a\.las/);
      expect([...b.cloud.classification!]).toEqual([...a.cloud.classification!]);
      expect(b.cloud.classificationProvenance).toBe(entry.state);
      expect(stated(b.cloud)).toEqual(says);
      // Saved again, the reopened scan stores the same entry.
      const again = (JSON.parse(b.save()) as { classChanges: { layers: Array<Record<string, unknown>> } }).classChanges.layers[0]!;
      expect(again).toEqual(layer);
    });
  }

  it('Undo after the restore returns the file\'s own codes, unedited', async () => {
    for (const [, wholeScan] of cases) {
      const a = app(makeCloud(SHA_A));
      const file = a.cloud.classification!.slice();
      wholeScan(a);
      a.lasso();
      const b = app(makeCloud(SHA_A));
      await b.open(a.save());
      while (b.canUndo()) b.undo();
      expect([...b.cloud.classification!]).toEqual([...file]);
      expect(b.cloud.classificationProvenance).toBe('source');
      expect(stated(b.cloud)).toEqual({ csv: 'source', perRow: false, xyzEdited: false, lasEdited: false, legend: 'source' });
    }
  });

  it('a scan with no classes, derived, cleared and then edited by hand, comes back edited', async () => {
    const a = app(makeCloud(SHA_A, { classes: false }));
    a.viewer.applyDerivedClassification('v0', new Uint8Array(N).fill(2), TAG);
    a.viewer.editClassification('v0', (buf) => buf.fill(1), 'cleared');
    a.lasso();
    expect(stated(a.cloud).csv).toBe('cleared+edited');
    const b = app(makeCloud(SHA_A, { classes: false }));
    expect(await b.open(a.save())).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...a.cloud.classification!]);
    expect(stated(b.cloud)).toMatchObject({ csv: 'cleared+edited', xyzEdited: true, lasEdited: true, legend: 'cleared' });
    while (b.canUndo()) b.undo();
    expect(b.cloud.classification).toBeUndefined();
  });

  it('hand edits on the file\'s own codes come back edited, with no mark in the entry', async () => {
    const a = app(makeCloud(SHA_A));
    a.lasso();
    const json = a.save();
    expect((JSON.parse(json) as { classChanges: { layers: Array<Record<string, unknown>> } }).classChanges.layers[0]!.edited).toBeUndefined();
    const b = app(makeCloud(SHA_A));
    await b.open(json);
    expect(b.cloud.classHandEdits).toBe(true);
    expect(stated(b.cloud)).toEqual({ csv: 'edited', perRow: false, xyzEdited: true, lasEdited: true, legend: 'source' });
  });

  it('derived classes with no hand edits store no mark and come back unedited', async () => {
    for (const filled of [true, false]) {
      const a = app(makeCloud(SHA_A));
      a.viewer.applyDerivedClassification('v0', derivedCodes(a.cloud), TAG, filled ? { filled: true } : {});
      const json = a.save();
      expect((JSON.parse(json) as { classChanges: { layers: Array<Record<string, unknown>> } }).classChanges.layers[0]!.edited).toBeUndefined();
      const b = app(makeCloud(SHA_A));
      await b.open(json);
      expect(stated(b.cloud)).toMatchObject({ csv: filled ? `derived:${TAG}+filled` : `derived:${TAG}`, xyzEdited: false, lasEdited: false, legend: filled ? 'filled' : 'derived' });
    }
  });

  it('an older session, saved before the mark was stored, opens as before', async () => {
    const a = app(makeCloud(SHA_A));
    a.viewer.applyDerivedClassification('v0', derivedCodes(a.cloud), TAG, { filled: true });
    a.lasso();
    const doc = JSON.parse(a.save()) as { classChanges: { layers: Array<Record<string, unknown>> } };
    delete doc.classChanges.layers[0]!.edited;
    const b = app(makeCloud(SHA_A));
    expect(await b.open(JSON.stringify(doc))).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...a.cloud.classification!]);
    expect(b.cloud.classMark).toMatchObject({ state: 'derived', filled: true, restored: true });
    expect(b.cloud.classMark.edited).toBeUndefined();
    expect(stated(b.cloud)).toMatchObject({ csv: `derived:${TAG}+filled`, xyzEdited: false, lasEdited: false, legend: 'filled' });
  });
});

describe('Save session first with more measurements than the reader opens', () => {
  const many = (n: number): Measurement[] =>
    Array.from({ length: n }, (_, i) => ({ id: `m${i}`, kind: 'distance', name: `D${i}`, points: [[1, 0, 0], [2, 0, 0]] }) as unknown as Measurement);

  for (const n of [20_000, 20_001]) {
    it(`${n.toLocaleString('en-US')} measurements: the file reopens, or the save fails and the scan stays open`, async () => {
      const a = app(makeCloud(SHA_A));
      a.measure(many(n));
      let json: string | null = null;
      try { json = a.save(); } catch (err) {
        expect(n).toBe(20_001);
        expect((err as Error).message).toMatch(/would not open again.*20,000/);
      }
      if (json) expect(parseSession(json).measurements).toHaveLength(n);
      if (n === 20_001) expect(json).toBeNull();
      expect(a.written).toHaveBeenCalledTimes(json ? 1 : 0);

      const closed = vi.fn();
      const notify = vi.fn();
      const written: string[] = [];
      const guard = createCloseScanGuard({
        work: () => ({ measurements: n, annotations: 0, views: 0, classEdits: false, results: 0 }),
        close: closed,
        notify,
        confirm: async (o) => (o.alternateLabel ? 'alternate' : 'confirm'),
        saveSession: () => writeScanScopedExport({
          requestedScanId: 'v0', activeScanId: () => 'v0', refuse: () => {},
          load: async () => ({}), serialize: () => a.save(), write: (text) => { written.push(text); },
        }),
      });
      const result = await guard();
      // Never closed together with a payload that would not reopen.
      expect(result).toBe(closed.mock.calls.length === 1);
      if (result) expect(parseSession(written[0]!).measurements).toHaveLength(n);
      else {
        expect(written).toEqual([]);
        expect(String(notify.mock.calls.at(-1)?.[0])).toMatch(/Session not saved\. The scan is still open\..*20,000/);
      }
      expect(result).toBe(n === 20_000);
    });
  }
});

describe('Multi-scan class provenance',()=>{
 for(const invalid of [false,true]) it('identical derived bytes honor the saved frame state, stale='+invalid,async()=>{
  const make=()=>{const c=makeCloud(SHA_A);c.classMark={state:'derived',frame:0,method:TAG};return c;};
  const a=app(make());
  if(invalid)a.cloud.markDerivedClassificationFrameInvalid();
  expect(!!analysisClassification(a.cloud,N*3)).toBe(!invalid);
  const json=a.save();
  expect(!!parseSession(json).classChanges!.layers[0]!.frameStale).toBe(invalid);
  const b=app(make());
  expect(await b.open(json)).toBe(true);
  const eligible=analysisClassification(b.cloud,N*3)?.length??0;
  expect(eligible).toBe(invalid?0:N);
 });
 for (const haveBHash of [true,false])it('class edits on inactive B must never land on A, with B hash='+haveBHash,async()=>{
  const a=app(makeCloud(SHA_A));
  const bCloud=new PointCloud({name:'b.las',positions:a.cloud.positions.slice(),origin:[2000,0,0],sourceFormat:'las',declaredPointCount:N,classification:new Uint8Array(N).fill(1)});
  if(haveBHash){const f=new File(['b'], 'b.las');rememberCloudFile(bCloud,f);markSourceDigestSettled(f,SHA_B);}
  const b=app(bCloud);
  b.lasso();
  const viewer={...a.viewer,clouds:()=>['v0','v1'],getCloud:(id:string)=>id==='v0'?a.cloud:b.cloud,
   classificationEpoch:(id:string)=>(id==='v0'?a:b).viewer.classificationEpoch('v0')};
  const json=serializeActiveSession(sessionModule,{
    getViewer:()=>viewer as unknown as Viewer,activeCloud:()=>a.cloud,analysedResult:()=>null,verticalUnitToMetres:()=>null,
    captureViewState:()=>({classFilter:[5]}) as never,savedViews:()=>[],origin:()=>[0,0,0],crs:()=>null,layerGroups:()=>[],
    ownershipView:()=>({activeViewerId:'v0',layers:[{viewerId:'v0',stableId:'layer-1',name:'a.las'},{viewerId:'v1',stableId:'layer-2',name:'b.las'}]}),
    appVersion:'test',classChanges:true
  });
  const entry=parseSession(json).classChanges!.layers[0]!;
  expect(entry.fileName).toBe('b.las');
  expect(entry.layerId).toBe('layer-2');
  expect(!!entry.sha256).toBe(haveBHash);
  const onlyA=app(makeCloud(SHA_A));
  const before=onlyA.cloud.classification!.slice();
  expect(await onlyA.open(json)).toBe(true);
  const changed=before.filter((x,i)=>x!==onlyA.cloud.classification![i]).length;
  expect(changed).toBe(0);
 });
});
describe('A scan saved alone with no file hash', () => {
  it('takes its own class edits back when it has a layer id and the file has no frame', async () => {
    const a = app(makeCloud(null));
    a.lasso();
    const json = serializeActiveSession(sessionModule, {
      getViewer: () => a.viewer as unknown as Viewer, activeCloud: () => a.cloud, analysedResult: () => null, verticalUnitToMetres: () => null,
      captureViewState: () => ({ classFilter: [5] }) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [],
      ownershipView: () => ({ activeViewerId: 'v0', layers: [{ viewerId: 'v0', stableId: 'layer-1', name: 'a.las' }] }),
      appVersion: 'test', classChanges: true,
    });
    const saved = parseSession(json);
    expect(saved.projectFrame).toBeUndefined();
    expect(saved.classChanges!.layers[0]).toMatchObject({ layerId: 'layer-1', fileName: 'a.las' });
    expect(saved.classChanges!.layers[0]!.sha256).toBeUndefined();
    const b = app(makeCloud(null));
    expect(await b.open(json)).toBe(true);
    expect([...b.cloud.classification!]).toEqual([...a.cloud.classification!]);
  });
});

describe('Multi-scan class provenance with a saved project frame',()=>{
 for(const haveBHash of [true,false])it('project fully identifies A and B, only A reopened, B digest='+haveBHash,async()=>{
  const a=app(makeCloud(SHA_A));
  const b=app(new PointCloud({name:'b.las',positions:a.cloud.positions.slice(),origin:[2000,0,0],sourceFormat:'las',declaredPointCount:N,classification:a.cloud.classification!.slice()}));
  const f=new File(['b'], 'b.las');rememberCloudFile(b.cloud,f);if(haveBHash)markSourceDigestSettled(f,SHA_B);
  b.lasso();
  const viewer={...a.viewer,clouds:()=>['v0','v1'],getCloud:(id:string)=>id==='v0'?a.cloud:b.cloud,
   classificationEpoch:(id:string)=>(id==='v0'?a:b).viewer.classificationEpoch('v0')};
  const layers=[a,b].map(({cloud},idx)=>({
     layerId:'layer-'+(idx+1),sourceFingerprint:fingerprintKey({fileName:cloud.name,sourcePoints:N,width:29,depth:19,height:4}),
     sourceName:cloud.name,sourceOrigin:cloud.sourceOrigin,upAxis:'z' as const,placed:false,...(idx===0?{sha256:SHA_A}:haveBHash?{sha256:SHA_B}:{})
  }));
  const json=serializeActiveSession(sessionModule,{
    getViewer:()=>viewer as unknown as Viewer,activeCloud:()=>a.cloud,analysedResult:()=>null,verticalUnitToMetres:()=>null,
    captureViewState:()=>({classFilter:[5]}) as never,savedViews:()=>[],origin:()=>[0,0,0],crs:()=>null,layerGroups:()=>[],
    ownershipView:()=>({activeViewerId:'v0',layers:[{viewerId:'v0',stableId:'layer-1',name:'a.las'},{viewerId:'v1',stableId:'layer-2',name:'b.las'}]}),
    projectFrame:()=>({projectOrigin:[0,0,0],layers}),appVersion:'test',classChanges:true
  });
  const parsed=parseSession(json);
  expect(parsed.projectFrame?.layers.length).toBe(2);
  expect(parsed.classChanges?.layers[0]!.layerId).toBe('layer-2');
  const onlyA=app(makeCloud(SHA_A));
  const before=onlyA.cloud.classification!.slice();
  const showToast=vi.fn(),setDropError=vi.fn();
  const deps:SessionIoDeps = {
    viewerReady: Promise.resolve(), getViewer: () => onlyA.viewer as unknown as Viewer, loadSession: async () => sessionModule, appVersion: 'test',
    getActiveScanId: () => 'v0', getActiveLayerId: () => 'layer-1', getActiveCloud: () => onlyA.cloud, exportOrigin: () => [0, 0, 0],
    layerStableId:()=> 'layer-1',liveLayers:()=>[{...layers[0]!,fingerprint:layers[0]!.sourceFingerprint}],
    bookmarks: { restore: () => {}, names: () => [] }, setInspectorViews: () => {}, restoreLayerGroups: () => {},
    refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => {},
    setCrsOverride: () => null, showToast, setDropError,
  };
  const success=await importSession({ text: async () => json, size: json.length, name: 'a.olvsession' } as unknown as File, {}, deps);
  const changed=before.filter((x,i)=>x!==onlyA.cloud.classification![i]).length;
  expect(success).toBe(true);
  expect(changed).toBe(0);
 });
});
