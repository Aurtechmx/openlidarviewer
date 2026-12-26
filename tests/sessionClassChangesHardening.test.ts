/**
 * Session class changes against a crafted file and the edges of a restore:
 * what a session may put into an export, what state a restore leaves the
 * Classes page in, which of two copies of a file takes an entry, and how much
 * a save leaves out when the file would be too large.
 */
import { describe, expect, it } from 'vitest';
import { PointCloud, type ClassState, type DerivedRunMark } from '../src/model/PointCloud';
import { ClassEditHistory, handEditedSinceWholeScan, recordClassAttach, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { canRestoreOriginal, clearClassification, restoreOriginalClassification } from '../src/render/class/classLayer';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import { parseSession, serializeSession } from '../src/io/session';
import {
  encodeClassCodes,
  encodedClassChars,
  hashClassCodes,
  parseSessionClassChanges,
  positionsChecksum,
  type SessionClassChange,
  type SessionClassChanges,
} from '../src/io/sessionClassChanges';
import {
  collectClassChanges,
  fitClassChangesToFile,
  restoreClassChanges,
  restoreClassChangesDetailed,
  type ClassChangeViewer,
} from '../src/app/session/classChanges';
import { CLASSIFIER_METHOD_TAG } from '../src/render/class/deriveClassification';
import { toXyz } from '../src/io/exporters';
import { derivedClassLine } from '../src/export/exportProvenanceLines';

class FakeViewer implements ClassChangeViewer {
  readonly store = new Map<string, PointCloud>();
  readonly history = new Map<string, ClassEditHistory>();
  readonly epochs = new ClassificationEpochs();
  clouds(): string[] { return [...this.store.keys()]; }
  getCloud(id: string): PointCloud | undefined { return this.store.get(id); }
  classificationEpoch(id: string): number { return this.epochs.current(id); }
  classCodeChanges(id: string): number { return this.epochs.codeChanges(id); }
  private h(id: string): ClassEditHistory { let h = this.history.get(id); if (!h) { h = new ClassEditHistory(); this.history.set(id, h); } return h; }
  editClassification(id: string, edit: (buf: Uint8Array) => void, to?: ClassState, method?: string, run?: DerivedRunMark): void {
    const cloud = this.store.get(id);
    if (cloud && recordClassEdit(this.h(id), cloud, edit, to, method, run)) this.epochs.bump(id);
  }
  applyDerivedClassification(id: string, codes: Uint8Array, method?: string, run?: DerivedRunMark): boolean {
    const cloud = this.store.get(id);
    if (!cloud) return false;
    if (cloud.classification) this.editClassification(id, (buf) => buf.set(codes), 'derived', method, run);
    else { recordClassAttach(this.h(id), cloud, codes, method, run); this.epochs.bump(id); }
    return true;
  }
  resetClassHistory(id: string): void { this.history.delete(id); }
  handEditedSinceWholeScan(id: string): boolean { return handEditedSinceWholeScan(this.history.get(id)); }
  canUndo(id: string): boolean { return this.history.get(id)?.canUndo ?? false; }
  undo(id: string): void { const c = this.store.get(id); const h = this.history.get(id); if (c && h) stepClassEdit(h, c, 'undo'); }
}

const SHA_A = 'a1'.repeat(32);

function cloud(name: string, n: number, opts: { classes?: boolean; sha?: string; stride?: number; declared?: number } = {}): PointCloud {
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = Math.sin(i * 0.37) * 50;
  const c = new PointCloud({
    name,
    positions,
    origin: [0, 0, 0],
    ...(opts.classes === false ? {} : { classification: Uint8Array.from({ length: n }, (_, i) => (i < n / 2 ? 2 : 5)) }),
    ...(opts.stride ? { loadStride: opts.stride } : {}),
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

const FILE_CODES = (n: number): number[] => Array.from({ length: n }, (_, i) => (i < n / 2 ? 2 : 5));
const lasso = (v: FakeViewer, id = 'v0'): void => v.editClassification(id, (buf) => buf.fill(6, 10, 40));
const clear = (v: FakeViewer, id = 'v0'): void => { clearClassification(v, id); };
const throughFile = (block: SessionClassChanges | undefined): SessionClassChanges | undefined =>
  parseSession(serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], classChanges: block })).classChanges;
const saved = (edit: (v: FakeViewer) => void, n = 100): SessionClassChanges | undefined => {
  const v = scene(cloud('a.las', n, { sha: SHA_A }));
  edit(v);
  return throughFile(collectClassChanges(v, { frame: null }).block);
};
const restore = (v: FakeViewer, block: SessionClassChanges | undefined, over: Partial<Parameters<typeof restoreClassChanges>[2]> = {}): string =>
  restoreClassChanges(v, block, { activeId: 'v0', confirmed: false, frame: null, ...over });

/** A well-formed entry for `n` points of class 2, to bend into a crafted one. */
function entry(n: number, over: Partial<Record<keyof SessionClassChange, unknown>> = {}): Record<string, unknown> {
  const codes = new Uint8Array(n).fill(2);
  return {
    fileName: 'a.las', sha256: SHA_A, points: n,
    basis: { sampled: false, stride: 1, declared: n, pointsCheck: positionsChecksum(new Float32Array(n * 3)) },
    state: 'source', ...encodeClassCodes(codes), codesHash: hashClassCodes(codes), ...over,
  };
}
const field = (...layers: unknown[]): unknown => ({ version: 1, layers });

/** The start of a method tag the registry does not hold; joined at run time so no unregistered tag is written out. */
const UNKNOWN_TAG_STEM = 'olv';

describe('text a session file may carry into the viewer', () => {
  it('reads the classifier tag the viewer writes', () => {
    const block = parseSessionClassChanges(field(entry(30, { state: 'derived', method: CLASSIFIER_METHOD_TAG })));
    expect(block?.refused).toBeUndefined();
    expect(block?.layers[0]!.method).toBe(CLASSIFIER_METHOD_TAG);
  });

  it.each([
    ['a line break and a point row', `${CLASSIFIER_METHOD_TAG}\n1 2 3`],
    ['a forged columns line', `${UNKNOWN_TAG_STEM}.x@1\n# columns: z y x`],
    ['free text', 'surveyed and certified by ACME'],
    ['no version', 'olv.class.derived-heuristic'],
    ['a version that is not a number', 'olv.class.derived-heuristic@two'],
    ['spaces', 'olv.class derived@1'],
  ])('refuses a method that holds %s', (_name, method) => {
    const block = parseSessionClassChanges(field(entry(30, { state: 'derived', method })));
    expect(block?.layers).toEqual([]);
    expect(block?.refused).toMatch(/method id/);
  });

  it.each([
    ['fileName', 'a.las\n9 9 9'], ['fileName', 'a\u0000.las'], ['fileName', 'a .las'],
    ['layerId', 'L1\r\nx'], ['frame', 'projected|1\n# crs: EPSG:4326'],
  ])('refuses a %s with a line break or control character', (key, value) => {
    const block = parseSessionClassChanges(field(entry(30, { state: 'derived', [key]: value })));
    expect(block?.layers).toEqual([]);
    expect(block?.refused).toBeTruthy();
  });

  it('applies nothing from derived classes whose method this viewer does not know', () => {
    const v = scene(cloud('a.las', 30, { sha: SHA_A }));
    const live = v.getCloud('v0')!;
    const e = entry(30, { state: 'derived', method: `${UNKNOWN_TAG_STEM}.not.registered@1`, basis: { sampled: false, stride: 1, declared: 30, pointsCheck: positionsChecksum(live.positions) } });
    const note = restore(v, parseSessionClassChanges(field(e)));
    expect(live.classificationProvenance).toBe('source');
    expect([...live.classification!]).toEqual(FILE_CODES(30));
    expect(note).toMatch(/were not restored because they were derived by a method this viewer does not know/);
  });
});

describe('text placed in an export comment', () => {
  it('keeps a line break in the derived method out of an XYZ export', () => {
    const c = cloud('a.las', 4);
    c.setClassificationState('derived', 'm@1\n9 9 9 9\n# columns: z y x');
    const out = toXyz(c);
    const lines = out.split('\n').filter((l) => l !== '');
    const rows = lines.filter((l) => !l.startsWith('#'));
    expect(rows).toHaveLength(4);
    expect(lines.filter((l) => l.startsWith('# columns:'))).toHaveLength(1);
  });

  it('keeps a line break out of the derived-classes provenance line', () => {
    expect(derivedClassLine({ provenance: 'derived', method: 'm@1\nSource file: other.las' })).not.toMatch(/[\r\n]/);
  });
});

describe('the Classes page after a restore', () => {
  it('reads cleared, then edited by hand, and can be cleared again', () => {
    const block = saved((v) => { clear(v); lasso(v); });
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    const c = v.getCloud('v0')!;
    expect(c.classificationProvenance).toBe('cleared');
    expect([...c.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect(v.handEditedSinceWholeScan('v0')).toBe(true);
    expect(clearClassification(v, 'v0')).toBe('ok');
    expect(c.classification!.every((x) => x === 1)).toBe(true);
  });

  it('reads cleared with no hand edit when none was made', () => {
    const block = saved(clear);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    expect(v.handEditedSinceWholeScan('v0')).toBe(false);
    expect(clearClassification(v, 'v0')).toBe('already');
  });

  it('keeps one undo step after restored hand edits, which brings back the file\'s classes', () => {
    const block = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    const c = v.getCloud('v0')!;
    expect([...c.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect(v.canUndo('v0')).toBe(true);
    v.undo('v0');
    expect([...c.classification!]).toEqual(FILE_CODES(100));
    expect(v.canUndo('v0')).toBe(false);
  });

  it('returns to the file\'s classes from restored cleared-then-edited classes, by Restore earlier classes or by Undo', () => {
    const block = saved((v) => { clear(v); lasso(v); });
    const a = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(a, block);
    expect(canRestoreOriginal(a.getCloud('v0'))).toBe(true);
    expect(restoreOriginalClassification(a, 'v0')).toBe('ok');
    expect([...a.getCloud('v0')!.classification!]).toEqual(FILE_CODES(100));

    const b = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(b, block);
    b.undo('v0');
    expect(b.getCloud('v0')!.classification!.every((x) => x === 1)).toBe(true);
    b.undo('v0');
    expect([...b.getCloud('v0')!.classification!]).toEqual(FILE_CODES(100));
    expect(b.getCloud('v0')!.classificationProvenance).toBe('source');
  });

  it('returns to the file\'s classes from restored derived classes', () => {
    const block = saved((v) => { v.applyDerivedClassification('v0', new Uint8Array(100).fill(2), CLASSIFIER_METHOD_TAG, { support: 0.5 }); });
    const v = scene(cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block);
    expect(v.getCloud('v0')!.derivedMethod).toBe(CLASSIFIER_METHOD_TAG);
    expect(restoreOriginalClassification(v, 'v0')).toBe('ok');
    expect([...v.getCloud('v0')!.classification!]).toEqual(FILE_CODES(100));
  });
});

describe('one file open twice', () => {
  it('applies to the copy loaded the way the entry was made, not to the first with the digest', () => {
    const block = saved(lasso);
    // v0: the same file as a display sample of another count. v1: the full load.
    const v = scene(cloud('a.las', 50, { sha: SHA_A, stride: 2, declared: 100 }), cloud('a.las', 100, { sha: SHA_A }));
    const note = restore(v, block);
    expect(note).toMatch(/Class changes restored on a\.las/);
    expect(note).not.toMatch(/not restored/);
    expect([...v.getCloud('v1')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect([...v.getCloud('v0')!.classification!]).toEqual(FILE_CODES(50));
  });

  it('prefers the copy with the layer id the entry recorded', () => {
    const src = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('a.las', 100, { sha: SHA_A }));
    lasso(src, 'v1');
    const stable = (id: string): string => `stable-${id}`;
    const block = throughFile(collectClassChanges(src, { frame: null, stableIdFor: stable }).block);
    expect(block!.layers[0]!.layerId).toBe('stable-v1');
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block, { stableIdFor: stable });
    expect([...v.getCloud('v1')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect([...v.getCloud('v0')!.classification!]).toEqual(FILE_CODES(100));
  });

  it('takes the first copy when the recorded layer is not open', () => {
    const block = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('a.las', 100, { sha: SHA_A }));
    restore(v, block, { stableIdFor: (id) => `other-${id}` });
    expect([...v.getCloud('v0')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect([...v.getCloud('v1')!.classification!]).toEqual(FILE_CODES(100));
  });

  it('takes the copy the other work of its layer went on, unless that one has class changes of its own', () => {
    const block = saved(lasso);
    const open = () => scene(cloud('a.las', 100, { sha: SHA_A }), cloud('a.las', 100, { sha: SHA_A }));
    const v = open();
    expect(restore(v, block, { placedOn: () => 'v1' })).toMatch(/Class changes restored on a\.las/);
    expect([...v.getCloud('v1')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    expect([...v.getCloud('v0')!.classification!]).toEqual(FILE_CODES(100));
    const w = open();
    w.editClassification('v1', (buf) => buf.fill(9, 0, 5));
    restore(w, block, { placedOn: () => 'v1' });
    expect([...w.getCloud('v0')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
    // Another file at that id takes nothing.
    const x = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('b.las', 100, { sha: 'b2'.repeat(32) }));
    restore(x, block, { placedOn: () => 'v1' });
    expect([...x.getCloud('v1')!.classification!]).toEqual(FILE_CODES(100));
  });

  it('skips a copy that already has class changes of its own for one that has none', () => {
    const block = saved(lasso);
    const v = scene(cloud('a.las', 100, { sha: SHA_A }), cloud('a.las', 100, { sha: SHA_A }));
    v.editClassification('v0', (buf) => buf.fill(9, 0, 5));
    const note = restore(v, block);
    expect(note).not.toMatch(/not restored/);
    expect([...v.getCloud('v0')!.classification!.slice(0, 5)]).toEqual([9, 9, 9, 9, 9]);
    expect([...v.getCloud('v1')!.classification!.slice(10, 40)].every((x) => x === 6)).toBe(true);
  });
});

describe('the size of what a save writes', () => {
  it('knows the encoded length without encoding', () => {
    const buffers = [
      new Uint8Array(0), new Uint8Array(1).fill(2), new Uint8Array(1000).fill(2),
      Uint8Array.from({ length: 1001 }, (_, i) => (i & 1 ? 2 : 5)), Uint8Array.from({ length: 5000 }, (_, i) => ((i >> 7) % 3) + 1),
      Uint8Array.from({ length: 300 }, (_, i) => (i < 299 ? 2 : 5)),
    ];
    for (const b of buffers) expect(encodedClassChars(b), `${b.length} codes`).toBe(encodeClassCodes(b).data.length);
  });

  it('leaves a scan that cannot fit out before encoding it, and keeps the next one that fits', () => {
    const big = cloud('big.las', 3000, { sha: SHA_A });
    const small = cloud('small.las', 60, { sha: 'c3'.repeat(32) });
    const v = scene(big, small);
    v.editClassification('v0', (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (i * 7) % 11; });
    lasso(v, 'v1');
    const out = collectClassChanges(v, { frame: null, budgetChars: 200 });
    expect(out.tooLarge).toEqual(['big.las']);
    expect(out.stored).toEqual(['small.las']);
    expect(out.block!.layers.map((l) => l.fileName)).toEqual(['small.las']);
  });

  it('drops the fewest scans, largest first, when the whole file would be too large', () => {
    const v = scene(cloud('big.las', 3000, { sha: SHA_A }), cloud('mid.las', 900, { sha: 'c3'.repeat(32) }), cloud('small.las', 60, { sha: 'd4'.repeat(32) }));
    for (const id of ['v0', 'v1']) v.editClassification(id, (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (i * 7) % 11; });
    lasso(v, 'v2');
    const collected = collectClassChanges(v, { frame: null });
    const write = (block: SessionClassChanges | undefined): string => JSON.stringify({ rest: 'x'.repeat(100), ...(block ? { classChanges: block } : {}) });
    const all = write(collected.block).length;
    const bigChars = collected.block!.layers[0]!.data.length;

    const whole = fitClassChangesToFile(collected, write, all);
    expect(whole.outcome.tooLarge).toEqual([]);
    expect(whole.json).toBe(write(collected.block));

    // One byte too small: only the largest goes.
    const one = fitClassChangesToFile(collected, write, all - 1);
    expect(one.outcome.tooLarge).toEqual(['big.las']);
    expect(one.outcome.stored).toEqual(['mid.las', 'small.las']);
    expect((JSON.parse(one.json) as { classChanges: SessionClassChanges }).classChanges.layers.map((l) => l.fileName)).toEqual(['mid.las', 'small.las']);
    expect(one.json.length).toBeLessThanOrEqual(all - 1);

    // Too small for the two largest: both go, the small one stays.
    const two = fitClassChangesToFile(collected, write, all - bigChars - 600);
    expect(two.outcome.tooLarge).toEqual(['big.las', 'mid.las']);
    expect(two.outcome.stored).toEqual(['small.las']);

    // Too small for any class data: the session is still written.
    const none = fitClassChangesToFile(collected, write, 150);
    expect(none.outcome.stored).toEqual([]);
    expect(none.outcome.tooLarge).toEqual(['big.las', 'mid.las', 'small.las']);
    expect(none.json).toBe(write(undefined));
  });

  it('keeps scans already left out for the class budget in the list', () => {
    const v = scene(cloud('big.las', 3000, { sha: SHA_A }), cloud('small.las', 60, { sha: 'd4'.repeat(32) }));
    v.editClassification('v0', (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (i * 7) % 11; });
    lasso(v, 'v1');
    const collected = collectClassChanges(v, { frame: null, budgetChars: 200 });
    const write = (block: SessionClassChanges | undefined): string => JSON.stringify(block ?? null);
    const out = fitClassChangesToFile(collected, write, 1_000_000);
    expect(out.outcome).toEqual({ stored: ['small.las'], tooLarge: ['big.las'] });
  });
});

describe('the restore notice for a crafted file', () => {
  it('lists the first five scans that were not restored, then counts the rest', () => {
    const layers = Array.from({ length: 9 }, (_, i) => entry(30, { fileName: `scan-${i}.las`, sha256: (i + 16).toString(16).padStart(2, '0').repeat(32) }));
    const v = scene(cloud('a.las', 30, { sha: SHA_A }));
    const note = restore(v, parseSessionClassChanges(field(...layers)), { activeId: null });
    expect(note.match(/were not restored because/g)).toHaveLength(5);
    expect(note).toContain('scan-4.las');
    expect(note).not.toContain('scan-5.las');
    expect(note).toContain(' Class changes on 4 more scans were not restored.');
    // Said once for all of them, not once a scan.
    expect(note.match(/are kept: open it beside this scan/g)).toHaveLength(1);
  });

  it('shortens a long file name', () => {
    const v = scene(cloud('a.las', 30, { sha: SHA_A }));
    const note = restore(v, parseSessionClassChanges(field(entry(30, { fileName: `${'n'.repeat(900)}.las`, sha256: 'e5'.repeat(32) }))), { activeId: null });
    expect(note.length).toBeLessThan(400);
    expect(note).not.toContain('n'.repeat(61));
    expect(note).toContain('...');
  });
});

describe('a large scan through save and restore', () => {
  it('stores and restores 20 million points in bounded time', () => {
    const n = 20_000_000;
    const make = (): PointCloud => {
      const c = new PointCloud({ name: 'big.las', positions: new Float32Array(n * 3), origin: [0, 0, 0], classification: new Uint8Array(n).fill(2), declaredPointCount: n } as ConstructorParameters<typeof PointCloud>[0]);
      const file = new File(['x'], 'big.las');
      rememberCloudFile(c, file);
      markSourceDigestSettled(file, SHA_A);
      return c;
    };
    const src = scene(make());
    // A hand edit that leaves no long runs: the worst case, one raw byte a point.
    src.editClassification('v0', (buf) => { for (let i = 0; i < n; i += 2) buf[i] = 6; });
    const t0 = performance.now();
    const collected = collectClassChanges(src, { frame: null });
    const t1 = performance.now();
    expect(collected.block!.layers[0]!.encoding).toBe('raw');
    const dst = scene(make());
    const note = restore(dst, collected.block);
    const t2 = performance.now();
    expect(note).toMatch(/Class changes restored on big\.las/);
    const got = dst.getCloud('v0')!.classification!;
    expect(got[0]).toBe(6);
    expect(got[1]).toBe(2);
    expect(hashClassCodes(got)).toBe(collected.block!.layers[0]!.codesHash);
    expect(t1 - t0, 'save').toBeLessThan(10_000);
    expect(t2 - t1, 'restore').toBeLessThan(10_000);
  }, 120_000);
});

describe('two layers of one file with different class changes', () => {
  const scan = (): PointCloud => cloud('tile.las', 100, { sha: SHA_A });
  const stable = (id: string): string => (id === 'v0' ? 'layer-A' : 'layer-B');
  const save = (order: 'AB' | 'BA'): SessionClassChanges => {
    const src = scene(scan(), scan());
    src.editClassification('v0', (b) => b.fill(2));
    src.editClassification('v1', (b) => b.fill(6));
    const block = collectClassChanges(src, { frame: null, stableIdFor: stable }).block!;
    const layers = order === 'AB' ? block.layers : [...block.layers].reverse();
    return throughFile({ ...block, layers })!;
  };
  const codes = (v: FakeViewer, id: string): number[] => [...new Set(v.getCloud(id)!.classification!)];

  for (const order of ['AB', 'BA'] as const) {
    it(`with both open, each layer takes its own classes (${order})`, () => {
      const v = scene(scan(), scan());
      const r = restoreClassChangesDetailed(v, save(order), { activeId: 'v1', confirmed: true, frame: null, stableIdFor: stable });
      expect(codes(v, 'v0')).toEqual([2]);
      expect(codes(v, 'v1')).toEqual([6]);
      expect(r.unopened).toEqual([]);
    });
    for (const [alone, want, other] of [['layer-A', 2, 'layer-B'], ['layer-B', 6, 'layer-A']] as const) {
      it(`with only ${alone} open, it takes its own classes and the sibling waits (${order})`, () => {
        const v = scene(scan());
        const r = restoreClassChangesDetailed(v, save(order), { activeId: 'v0', confirmed: true, frame: null, stableIdFor: () => alone });
        expect(codes(v, 'v0')).toEqual([want]);
        expect(r.unopened.map((e) => e.layerId)).toEqual([other]);
      });
    }
    it(`a waiting sibling survives a resave and lands when its layer opens (${order})`, () => {
      const v = scene(scan());
      const r = restoreClassChangesDetailed(v, save(order), { activeId: 'v0', confirmed: true, frame: null, stableIdFor: () => 'layer-B' });
      const resaved = throughFile(collectClassChanges(v, { frame: null, stableIdFor: () => 'layer-B', held: r.unopened }).block)!;
      expect(resaved.layers.map((e) => e.layerId).sort()).toEqual(['layer-A', 'layer-B']);
      // Layer A opens later beside B.
      const later = scene(scan(), scan());
      later.editClassification('v1', (b) => b.fill(6));
      const held = resaved.layers.filter((e) => e.layerId === 'layer-A');
      const r2 = restoreClassChangesDetailed(later, { version: resaved.version, layers: held }, { activeId: null, confirmed: false, frame: null, stableIdFor: stable, reoffer: true });
      expect(codes(later, 'v0')).toEqual([2]);
      expect(codes(later, 'v1')).toEqual([6]);
      expect(r2.unopened).toEqual([]);
    });
  }

  it('the single entry with a single copy still lands by digest', () => {
    const src = scene(scan());
    src.editClassification('v0', (b) => b.fill(6));
    const block = throughFile(collectClassChanges(src, { frame: null, stableIdFor: () => 'layer-A' }).block)!;
    const v = scene(scan());
    const r = restoreClassChangesDetailed(v, block, { activeId: 'v0', confirmed: true, frame: null, stableIdFor: () => 'fresh-id' });
    expect(codes(v, 'v0')).toEqual([6]);
    expect(r.unopened).toEqual([]);
  });

  it('acceptance: the open layer never takes its sibling\'s classes', () => {
    const src = scene(scan(), scan());
    src.editClassification('v0', (b) => b.fill(2));
    src.editClassification('v1', (b) => b.fill(6));
    const block = throughFile(collectClassChanges(src, { frame: null, stableIdFor: stable }).block)!;
    for (const both of [true, false]) {
      const v = both ? scene(scan(), scan()) : scene(scan());
      const target = both ? 'v1' : 'v0';
      const r = restoreClassChangesDetailed(v, block, { activeId: target, confirmed: true, frame: null, stableIdFor: both ? stable : () => 'layer-B' });
      expect(codes(v, target)).toEqual([6]);
      expect(r.unopened.length).toBe(both ? 0 : 1);
    }
  });
});
