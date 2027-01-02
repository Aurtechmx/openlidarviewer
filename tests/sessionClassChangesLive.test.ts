/**
 * Saving a loaded scan's working classes into a session and putting them back:
 * what is collected, what is refused, and what a restore leaves on the scan.
 */
import { CLASSIFIER_METHOD_TAG as TAG } from '../src/render/class/deriveClassification';
import { afterEach, describe, expect, it } from 'vitest';
import { PointCloud, type ClassMark, type ClassState, type DerivedRunMark } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassAttach, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { classificationDiffersFromSource } from '../src/export/fullResClassGuard';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { parseSession, serializeSession } from '../src/io/session';
import { setCloudUpResolver } from '../src/render/layerUpRegistry';
import { classificationOriginValue } from '../src/io/exporters';
import { encodeClassCodes, hashClassCodes, type SessionClassChanges } from '../src/io/sessionClassChanges';
import {
  classChangesSavedSentence,
  classFrameKey,
  collectClassChanges,
  restoreClassChanges,
  type ClassChangeViewer,
} from '../src/app/session/classChanges';

/** The Viewer's class-edit surface over real clouds and the real undo history. */
class FakeViewer implements ClassChangeViewer {
  readonly store = new Map<string, PointCloud>();
  readonly history = new Map<string, ClassEditHistory>();
  readonly epochs = new ClassificationEpochs();
  edited: string[] = [];
  clouds(): string[] { return [...this.store.keys()]; }
  getCloud(id: string): PointCloud | undefined { return this.store.get(id); }
  classificationEpoch(id: string): number { return this.epochs.current(id); }
  classCodeChanges(id: string): number { return this.epochs.codeChanges(id); }
  private h(id: string): ClassEditHistory { let h = this.history.get(id); if (!h) { h = new ClassEditHistory(); this.history.set(id, h); } return h; }
  editClassification(id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark): void {
    const cloud = this.store.get(id);
    if (cloud && recordClassEdit(this.h(id), cloud, edit, to, method, run)) { this.epochs.bump(id); this.edited.push(id); }
  }
  applyDerivedClassification(id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark): boolean {
    const cloud = this.store.get(id);
    if (!cloud) return false;
    if (cloud.classification) this.editClassification(id, (buf) => buf.set(codes), 'derived', method, run);
    else { recordClassAttach(this.h(id), cloud, codes, method, run); this.epochs.bump(id); this.edited.push(id); }
    return true;
  }
  resetClassHistory(id: string): void { this.history.delete(id); }
  canUndo(id: string): boolean { return this.history.get(id)?.canUndo ?? false; }
  undo(id: string): void { const c = this.store.get(id); const h = this.history.get(id); if (c && h) stepClassEdit(h, c, 'undo'); }
}

const SHA_A = 'a1'.repeat(32);
const SHA_B = 'b2'.repeat(32);

function cloud(name: string, n: number, opts: { classes?: boolean; sha?: string; stride?: number; declared?: number; seed?: number; mark?: ClassMark } = {}): PointCloud {
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = Math.sin(i * 0.37 + (opts.seed ?? 0)) * 50;
  const c = new PointCloud({
    name,
    positions,
    origin: [0, 0, 0],
    ...(opts.classes === false ? {} : { classification: Uint8Array.from({ length: n }, (_, i) => (i < n / 2 ? 2 : 5)) }),
    ...(opts.stride ? { loadStride: opts.stride } : {}),
    ...(opts.mark ? { classMark: opts.mark } : {}),
    declaredPointCount: opts.declared ?? n,
  } as ConstructorParameters<typeof PointCloud>[0]);
  if (opts.sha) {
    const file = new File(['x'], name);
    rememberCloudFile(c, file);
    markSourceDigestSettled(file, opts.sha);
  }
  return c;
}

function scene(...clouds: PointCloud[]): FakeViewer {
  const v = new FakeViewer();
  clouds.forEach((c, i) => v.store.set(`v${i}`, c));
  return v;
}

const lasso = (v: FakeViewer, id = 'v0'): void => v.editClassification(id, (buf) => buf.fill(6, 10, 40));
const save = (v: FakeViewer, frame: string | null = null) => collectClassChanges(v, { frame });
const restore = (v: FakeViewer, block: SessionClassChanges | undefined, over: Partial<Parameters<typeof restoreClassChanges>[2]> = {}) =>
  restoreClassChanges(v, block, { activeId: 'v0', confirmed: false, frame: null, ...over });

/** Through the real session writer and reader, as a file would go. */
const throughFile = (block: SessionClassChanges | undefined): SessionClassChanges | undefined =>
  parseSession(serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], classChanges: block })).classChanges;

describe('collecting class changes for a save', () => {
  it('stores nothing for a scan whose classes are its file\'s', () => {
    const out = save(scene(cloud('a.las', 100, { sha: SHA_A })));
    expect(out.block).toBeUndefined();
    expect(out.stored).toEqual([]);
    expect(out.tooLarge).toEqual([]);
  });

  it('stores a hand-edited scan with its identity and load basis', () => {
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    lasso(v);
    const out = collectClassChanges(v, { frame: null, stableIdFor: () => 'layer-1' });
    expect(out.stored).toEqual(['a.las']);
    const e = out.block!.layers[0]!;
    expect(e).toMatchObject({ fileName: 'a.las', sha256: SHA_A, points: 100, state: 'source', layerId: 'layer-1' });
    expect(e.basis).toMatchObject({ sampled: false, stride: 1, declared: 100 });
    expect(e.codesHash).toBe(hashClassCodes(v.getCloud('v0')!.classification!));
    expect(e.method).toBeUndefined();
  });

  it('marks a display sample and keeps its sampling step', () => {
    const v = scene(cloud('big.las', 100, { sha: SHA_A, stride: 4, declared: 400 }));
    lasso(v);
    expect(save(v).block!.layers[0]!.basis).toMatchObject({ sampled: true, stride: 4, declared: 400 });
  });

  it('records the method, fill mark and support of derived classes, and the frame they were made under', () => {
    const v = scene(cloud('a.ply', 100, { classes: false, sha: SHA_A }));
    v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG, { filled: true, support: 0.61 });
    setCloudUpResolver(() => [0, 0, 1]); // a projected coordinate system has Z up
    const e = save(v, 'projected|32615|1').block!.layers[0]!;
    setCloudUpResolver(null);
    expect(e).toMatchObject({ state: 'derived', method: TAG, filled: true, support: 0.61, frame: 'projected|32615|1' });
    expect(e.frameStale).toBeUndefined();
  });

  it('records derived classes that a frame change already made stale', () => {
    const v = scene(cloud('a.ply', 100, { classes: false }));
    v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG);
    v.getCloud('v0')!.markDerivedClassificationFrameInvalid();
    expect(save(v).block!.layers[0]!.frameStale).toBe(true);
  });

  it('stores every edited loaded scan, not only the active one', () => {
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('b.las', 80, { sha: SHA_B, seed: 3 }), cloud('c.las', 50));
    lasso(v, 'v0');
    v.editClassification('v1', (buf) => buf.fill(1), 'cleared');
    const out = save(v);
    expect(out.stored).toEqual(['a.las', 'b.las']);
    expect(out.block!.layers.map((l) => l.state)).toEqual(['source', 'cleared']);
  });

  it('leaves out a scan whose class data would pass the budget, and names it', () => {
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('noisy.las', 3000, { sha: SHA_B, seed: 2 }));
    lasso(v, 'v0');
    v.editClassification('v1', (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = i & 1 ? 2 : 5; });
    const out = collectClassChanges(v, { frame: null, budgetChars: 1000 });
    expect(out.stored).toEqual(['a.las']);
    expect(out.tooLarge).toEqual(['noisy.las']);
    expect(out.block!.layers).toHaveLength(1);
  });

  it('keys the frame from the coordinate system facts that move thresholds', () => {
    const crs = { kind: 'projected', epsg: 32615, linearUnitToMetres: 1, verticalUnitToMetres: 1 };
    expect(classFrameKey(crs)).toBe(classFrameKey({ ...crs }));
    expect(classFrameKey({ ...crs, linearUnitToMetres: 0.3048 })).not.toBe(classFrameKey(crs));
    expect(classFrameKey({ ...crs, verticalUnitToMetres: 0.3048 })).not.toBe(classFrameKey(crs));
    expect(classFrameKey(null)).toBeNull();
  });
});

describe('the sentence on the saved notice', () => {
  it('says the changes are stored and how they come back', () => {
    const s = classChangesSavedSentence({ stored: ['a.las'], tooLarge: [] }, false);
    expect(s).toMatch(/Class changes on a\.las are stored/);
    expect(s).toMatch(/same file/);
  });
  it('says plainly when they were too large, and how to keep them', () => {
    const s = classChangesSavedSentence({ stored: [], tooLarge: ['noisy.las'] }, false)!;
    expect(s).toMatch(/too large to store/);
    expect(s).toMatch(/export noisy\.las as LAS at display resolution/);
    expect(s).not.toMatch(/are stored/);
  });
  it('says both when one scan fits and another does not', () => {
    const s = classChangesSavedSentence({ stored: ['a.las'], tooLarge: ['noisy.las'] }, false)!;
    expect(s).toMatch(/Class changes on a\.las are stored/);
    expect(s).toMatch(/noisy\.las were too large/);
  });
  it('keeps saying they are not stored when the save did not collect them', () => {
    expect(classChangesSavedSentence(null, true)).toMatch(/not stored in the session file/);
  });
  it('says nothing when there are none', () => {
    expect(classChangesSavedSentence({ stored: [], tooLarge: [] }, false)).toBeNull();
    expect(classChangesSavedSentence(null, false)).toBeNull();
  });
});

describe('restoring class changes', () => {
  function saved(edit: (v: FakeViewer) => void, make = () => cloud('a.las', 100, { sha: SHA_A }), frame: string | null = null): { block: SessionClassChanges | undefined; codes: Uint8Array } {
    const v = scene(make());
    edit(v);
    return { block: throughFile(save(v, frame).block), codes: v.getCloud('v0')!.classification!.slice() };
  }

  it('says nothing for a session with no class data', () => {
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    expect(restore(v, undefined)).toBe('');
    expect(v.edited).toEqual([]);
  });

  it('puts hand edits back on the same file, as an edit the export guard still sees', () => {
    const { block, codes } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, block);
    const c = v.getCloud('v0')!;
    expect([...c.classification!]).toEqual([...codes]);
    expect(note).toMatch(/Class changes restored on a\.las/);
    expect(c.classificationProvenance).toBe('source');
    expect(classificationDiffersFromSource(c.classificationProvenance, v.classificationEpoch('v0'))).toBe(true);
    expect(v.edited).toEqual(['v0']);
  });

  it('keeps the restore as the one undo step, which returns the file\'s classes', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const file = v.getCloud('v0')!.classification!.slice();
    restore(v, block);
    expect(v.edited).toEqual(['v0']);
    expect(v.canUndo('v0')).toBe(true);
    v.undo('v0');
    expect([...v.getCloud('v0')!.classification!]).toEqual([...file]);
    expect(v.canUndo('v0')).toBe(false);
  });

  it('restores cleared classes as cleared and keeps the file\'s codes for Restore earlier classes', () => {
    const { block } = saved((v) => v.editClassification('v0', (buf) => buf.fill(1), 'cleared'));
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const before = v.getCloud('v0')!.classification!.slice();
    restore(v, block);
    const c = v.getCloud('v0')!;
    expect(c.classificationProvenance).toBe('cleared');
    expect(c.classification!.every((x) => x === 1)).toBe(true);
    expect([...c.originalClassification!]).toEqual([...before]);
  });

  it('restores derived classes on a scan with no classes, with the method and marks an export reads', () => {
    const derive = (v: FakeViewer): void => { v.applyDerivedClassification('v0', Uint8Array.from({ length: 100 }, (_, i) => (i % 3 ? 2 : 5)), TAG, { filled: true, support: 0.5 }); };
    const { block, codes } = saved(derive, () => cloud('a.ply', 100, { classes: false, sha: SHA_A }), 'k');
    const v = scene(cloud('a.ply', 100, { classes: false, sha: SHA_A }));
    restore(v, block, { frame: 'k' });
    const c = v.getCloud('v0')!;
    expect([...c.classification!]).toEqual([...codes]);
    expect(c.classificationIsDerived).toBe(true);
    expect(c.derivedMethod).toBe(TAG);
    expect(c.classMark).toMatchObject({ filled: true, support: 0.5 });
    expect(c.derivedClassificationFrameInvalid).toBe(false);
    // The one undo step takes the derived codes off again: the file had none.
    expect(v.canUndo('v0')).toBe(true);
    v.undo('v0');
    expect(c.classification).toBeUndefined();
  });

  it('keeps the edited mark of a fill whose kept codes held hand edits', () => {
    // Hand edits, then Fill unclassified: the kept codes are marked edited.
    const fill = (v: FakeViewer): void => {
      lasso(v);
      v.applyDerivedClassification('v0', v.getCloud('v0')!.classification!.map((x) => (x === 1 ? 2 : x)), TAG, { filled: true, edited: true });
    };
    const { block } = saved(fill);
    expect(block!.layers[0]).toMatchObject({ state: 'derived', filled: true, edited: true });
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    const c = v.getCloud('v0')!;
    expect(c.classMark).toMatchObject({ state: 'derived', filled: true, edited: true });
    expect(classificationOriginValue(c)).toBe(`derived:${TAG}+filled+edited`);
  });

  it('reads a session saved before the edited mark was stored as it was, and the mark on derived codes, not on source codes', () => {
    const { block } = saved((v) => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG, { filled: true }); });
    expect(block!.layers[0]!.edited).toBeUndefined();
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    expect(classificationOriginValue(v.getCloud('v0')!)).toBe(`derived:${TAG}+filled`);
    // `edited` on a whole-scan derive is read: hand edits made after it.
    const whole = saved((w) => { w.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG); }).block!;
    expect(throughFile({ ...whole, layers: [{ ...whole.layers[0]!, edited: true }] })!.layers[0]!.edited).toBe(true);
    // On source codes it is not: their hand edits are in the codes themselves.
    const source = saved((w) => { w.editClassification('v0', (buf) => { buf[0] = 6; }); }).block!;
    expect(source.layers[0]!.state).toBe('source');
    expect(throughFile({ ...source, layers: [{ ...source.layers[0]!, edited: true }] })!.layers[0]!.edited).toBeUndefined();
  });

  it('restores derived classes over a file\'s own classes', () => {
    const derive = (v: FakeViewer): void => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG); };
    const { block } = saved(derive);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    expect(v.getCloud('v0')!.classificationProvenance).toBe('derived');
    expect(v.getCloud('v0')!.derivedMethod).toBe(TAG);
  });

  it('brings derived classes back as out of date when the frame is not the one they were made under', () => {
    const derive = (v: FakeViewer): void => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG); };
    const { block } = saved(derive, undefined, 'metres');
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, block, { frame: 'feet' });
    expect(v.getCloud('v0')!.derivedClassificationFrameInvalid).toBe(true);
    expect(note).toMatch(/Auto-classify again/);
  });

  it('does not point filled classes brought back under another frame to Auto-classify, which refuses a filled scan', () => {
    const fill = (v: FakeViewer): void => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG, { filled: true }); };
    const { block } = saved(fill, undefined, 'metres');
    expect(block!.layers[0]!.filled).toBe(true);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, block, { frame: 'feet' });
    expect(v.getCloud('v0')!.derivedClassificationFrameInvalid).toBe(true);
    expect(note).toMatch(/The filled classes on a\.las were made under another coordinate system or up axis, so Analyse leaves out every class on that scan, the file's own included\. Where the Classes page offers Restore earlier classes, press it, then Fill unclassified points\./);
    expect(note).not.toMatch(/check them before analysing/);
    expect(note).not.toMatch(/run Auto-classify/);
  });

  it('gives the frame fix, not Restore then Fill, when the frame in force makes the runs refuse', () => {
    const fill = (v: FakeViewer): void => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG, { filled: true }); };
    const { block } = saved(fill, undefined, 'metres');
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, block, { frame: 'degrees', classifierFrame: { isGeographic: true, verticalScaleState: 'valid' } });
    expect(v.getCloud('v0')!.derivedClassificationFrameInvalid).toBe(true);
    expect(note).toMatch(/so Analyse leaves out every class on that scan, the file's own included\. Fill unclassified points cannot run here: this scan\u2019s coordinates are in degrees/);
    expect(note).not.toMatch(/Restore earlier classes|check them before analysing/);
    // Derived classes in a frame with an unreadable height unit: no advice to run Auto-classify again.
    const derive = (w: FakeViewer): void => { w.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG); };
    const d = saved(derive, undefined, 'metres');
    const w = scene(cloud('a.las', 100, { sha: SHA_A }));
    const dNote = restore(w, d.block, { frame: 'feet', classifierFrame: { isGeographic: false, verticalScaleState: 'invalid' } });
    expect(dNote).toMatch(/The derived classes on a\.las were made under another coordinate system or up axis, so Analyse leaves them out\. Auto-classify scan cannot run here: the height unit/);
    expect(dNote).not.toMatch(/run Auto-classify again/);
  });

  it('keeps derived classes that were saved out of date out of date', () => {
    const { block } = saved((v) => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG); v.getCloud('v0')!.markDerivedClassificationFrameInvalid(); });
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    expect(v.getCloud('v0')!.derivedClassificationFrameInvalid).toBe(true);
  });

  const untouched = (v: FakeViewer, note: string, why: RegExp): void => {
    expect(v.edited).toEqual([]);
    expect(note).toMatch(/were not restored/);
    expect(note).toMatch(why);
  };

  it('refuses a different file, and says why', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_B }));
    untouched(v, restore(v, block, { confirmed: true }), /not the file they were made on/);
  });

  it('refuses a different point count', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 90, { sha: SHA_A }));
    untouched(v, restore(v, block), /100 points.*90/);
  });

  it('refuses a display sample for classes made on the full load', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A, stride: 4, declared: 400 }));
    untouched(v, restore(v, block), /display sample/);
  });

  it('refuses the same count over different loaded points', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A, seed: 9 }));
    untouched(v, restore(v, block), /loaded points differ/);
  });

  it('without a digest, applies to the active scan only on a confirmed match', () => {
    const { block } = saved(lasso, () => cloud('a.las', 100));
    const v = scene(cloud('a.las', 100));
    untouched(v, restore(v, block), /could not be confirmed/);
    expect(restore(v, block, { confirmed: true })).toMatch(/restored on a\.las/);
    expect(v.edited).toEqual(['v0']);
  });

  it('never uses the confirmed match for a scan that is not the active one', () => {
    const { block } = saved(lasso, () => cloud('a.las', 100));
    const v = scene(cloud('other.las', 50, { seed: 5 }), cloud('a.las', 100));
    untouched(v, restore(v, block, { confirmed: true }), /a\.las/);
  });

  it('finds its scan by digest among several open scans', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('other.las', 50, { sha: SHA_B, seed: 5 }), cloud('renamed.las', 100, { sha: SHA_A }));
    expect(restore(v, block)).toMatch(/restored on renamed\.las/);
    expect(v.edited).toEqual(['v1']);
  });

  it('refuses when only another file is open', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('other.las', 50, { sha: SHA_B, seed: 5 }));
    untouched(v, restore(v, block), /a\.las were not restored because the open file is not the file they were made on/);
  });

  it('keeps class changes the open scan already has, and says so', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    v.editClassification('v0', (buf) => buf.fill(9, 0, 5));
    const mine = v.getCloud('v0')!.classification!.slice();
    v.edited = [];
    untouched(v, restore(v, block), /already has class changes of its own/);
    expect([...v.getCloud('v0')!.classification!]).toEqual([...mine]);
    expect(v.canUndo('v0')).toBe(true);
  });

  it('restores onto derived classes read from the file, which are not the open scan\'s own changes', () => {
    // A LAS written by this viewer records derived classes: reopened, they are derived at epoch 0.
    const fromFile = () => cloud('a.las', 100, { sha: SHA_A, mark: { state: 'derived', frame: 0, method: TAG } });
    const { block, codes } = saved(lasso, fromFile);
    const v = scene(fromFile());
    const file = v.getCloud('v0')!.classification!.slice();
    const note = restore(v, block);
    expect(note).toMatch(/restored on a\.las/);
    expect(note).not.toMatch(/close and reopen/);
    expect([...v.getCloud('v0')!.classification!]).toEqual([...codes]);
    // Undo returns the file's own derived codes.
    v.undo('v0');
    expect([...v.getCloud('v0')!.classification!]).toEqual([...file]);
  });

  it('restores onto file-recorded derived classes after a coordinate system change alone', () => {
    const fromFile = () => cloud('a.las', 100, { sha: SHA_A, mark: { state: 'derived', frame: 0, method: TAG } });
    const { block, codes } = saved(lasso, fromFile);
    const v = scene(fromFile());
    v.epochs.bumpForFrame('v0');
    expect(restore(v, block)).toMatch(/restored on a\.las/);
    expect([...v.getCloud('v0')!.classification!]).toEqual([...codes]);
  });

  it('leaves file-recorded derived classes alone when the session holds the same ones', () => {
    const fromFile = () => cloud('a.las', 100, { sha: SHA_A, mark: { state: 'derived', frame: 0, method: TAG } });
    const { block } = saved(() => {}, fromFile);
    const v = scene(fromFile());
    expect(restore(v, block)).toMatch(/restored on a\.las/);
    expect(v.edited).toEqual([]);
    expect(v.canUndo('v0')).toBe(false);
  });

  it('reads the same session a second time as already restored', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    v.edited = [];
    expect(restore(v, block)).toMatch(/restored on a\.las/);
    expect(v.edited).toEqual([]);
  });

  it('refuses a malformed field whole and says so', () => {
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, parseSession(JSON.stringify({ app: 'OpenLiDARViewer', kind: 'measurement-session', version: 8, upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], classChanges: { version: 1, layers: [{ points: 'many' }] } })).classChanges);
    untouched(v, note, /point count/);
  });

  const tamper = (block: SessionClassChanges, over: Record<string, unknown>): SessionClassChanges =>
    throughFile({ version: 1, layers: [{ ...block.layers[0]!, ...over } as SessionClassChanges['layers'][number]] })!;

  it('refuses truncated class data without changing a point', () => {
    const { block } = saved(lasso);
    const short = encodeClassCodes(new Uint8Array(99).fill(2));
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const before = v.getCloud('v0')!.classification!.slice();
    untouched(v, restore(v, tamper(block!, short)), /99 points, not the 100/);
    expect([...v.getCloud('v0')!.classification!]).toEqual([...before]);
  });

  it('refuses class data that does not match its own hash', () => {
    const { block } = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    untouched(v, restore(v, tamper(block!, encodeClassCodes(new Uint8Array(100).fill(9)))), /damaged/);
  });

  it('applies the scans that match and reports the one that does not', () => {
    const a = cloud('a.las', 100, { sha: SHA_A });
    const b = cloud('b.las', 80, { sha: SHA_B, seed: 3 });
    const src = scene(a, b);
    lasso(src, 'v0');
    lasso(src, 'v1');
    const block = throughFile(save(src).block);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('b.las', 70, { sha: SHA_B, seed: 3 }));
    const note = restore(v, block);
    expect(v.edited).toEqual(['v0']);
    expect(note).toMatch(/restored on a\.las/);
    expect(note).toMatch(/b\.las were not restored/);
  });

  it('does not apply one entry twice or two entries to one scan', () => {
    const { block } = saved(lasso);
    const twice: SessionClassChanges = { version: 1, layers: [block!.layers[0]!, block!.layers[0]!] };
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, twice);
    expect(v.edited).toEqual(['v0']);
    expect(note).toMatch(/were not restored/);
  });

  it('leaves a streamed or empty scene alone', () => {
    const { block } = saved(lasso);
    const v = scene();
    expect(restore(v, block, { activeId: null })).toMatch(/not open/);
  });
});

describe('derived classes and the up axis they were made along', () => {
  afterEach(() => setCloudUpResolver(null));
  const derived = (): FakeViewer => {
    const v = scene(cloud('room.ply', 100, { classes: false, sha: SHA_A }));
    v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), TAG);
    return v;
  };
  const reopened = (): FakeViewer => scene(cloud('room.ply', 100, { classes: false, sha: SHA_A }));
  const axis = (up: 'y' | 'z'): void => setCloudUpResolver(() => (up === 'z' ? [0, 0, 1] : [0, 1, 0]));
  const staleAfter = (v: FakeViewer): boolean => v.getCloud('v0')!.derivedClassificationFrameInvalid;

  for (const up of ['y', 'z'] as const) {
    it(`stay current when the scan opens with the same axis, ${up.toUpperCase()}`, () => {
      axis(up);
      const v = reopened();
      restore(v, throughFile(save(derived(), 'local||1').block), { frame: 'local||1' });
      expect(v.getCloud('v0')!.classificationProvenance).toBe('derived');
      expect(staleAfter(v)).toBe(false);
    });
  }

  it('are out of date when the scan opens with the other axis', () => {
    for (const [then, now] of [['y', 'z'], ['z', 'y']] as const) {
      axis(then);
      const block = throughFile(save(derived()).block);
      axis(now);
      const v = reopened();
      expect(restore(v, block)).toContain('made under another coordinate system or up axis');
      expect(staleAfter(v)).toBe(true);
    }
  });

  it('of a session whose key has no axis were made along Z', () => {
    axis('z');
    const block = throughFile(save(derived(), 'local||1').block)!;
    expect(block.layers[0]!.frame).toBe('local||1');
    axis('y');
    const v = reopened();
    restore(v, block, { frame: 'local||1' });
    expect(staleAfter(v)).toBe(true);
  });
});
