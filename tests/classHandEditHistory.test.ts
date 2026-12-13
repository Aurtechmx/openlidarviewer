/**
 * Whether the classes hold hand edits is read from the class edit history,
 * not from the edit counter. Auto-classify, Clear, Restore, Undo and Redo all
 * move the counter; only a hand edit still applied (or a file or session that
 * records one) makes the codes edited, in every export, panel and session.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';
import { restoreOriginalClassification } from '../src/render/class/classLayer';
import type { ClassifyActionsDeps, ClassifyStatus } from '../src/app/classifyActions';
import { classificationOriginValue, toXyzBytes } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { legendProvenance } from '../src/app/classLegendRefresh';
import { activeScanBasisOf } from '../src/app/measurementScanHooks';
import { collectClassChanges, type ClassChangeViewer } from '../src/app/session/classChanges';
import {
  classesHandEdited,
  classesHandEditedInSession,
  producerClassesEditedInViewer,
  producerClassesIntact,
} from '../src/export/fullResClassGuard';

const derive = vi.hoisted(() => vi.fn());
vi.mock('../src/render/class/deriveClassificationAsync', async (importOriginal) => ({ ...(await importOriginal<object>()), deriveClassificationAsync: derive }));
vi.mock('../src/render/class/classifierCues', () => ({ classifierOptions: () => ({}), classifierVerticalRefusal: () => null, classifierHorizontalRefusal: () => null }));

const METHOD = 'olv.class.derived-heuristic@3';
const SOURCE = [2, 2, 6, 6, 1, 1, 0, 2];
const EDITED_NOTE = '# classification: EDITED (points reclassified by hand in the viewer)';
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

/** A loaded scan and the viewer surface the class actions, session and exports read. */
function setup(limit?: number) {
  const cloud = new PointCloud({
    positions: new Float32Array(SOURCE.length * 3).map((_, i) => i * 0.7), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las',
    classification: Uint8Array.from(SOURCE),
  });
  const history = new ClassEditHistory(limit);
  const epochs = new ClassificationEpochs();
  const edit = (fn: (buf: Uint8Array) => void, to?: 'source' | 'cleared' | 'derived', method?: string, run?: object): void => {
    if (recordClassEdit(history, cloud, fn, to, method, run)) epochs.bump('a');
  };
  const step = (dir: 'undo' | 'redo'): void => { if (stepClassEdit(history, cloud, dir)) epochs.bump('a'); };
  const legend = { setClasses: vi.fn(), setDerivedProvenance: vi.fn(), setUnavailableNotice: vi.fn(), show: vi.fn(), getVisibility: vi.fn() };
  const viewer = {
    clouds: () => ['a'],
    getCloud: () => cloud,
    classificationEpoch: () => epochs.current('a'),
    classCodeChanges: () => epochs.codeChanges('a'),
    editClassification: (_id: string, fn: (buf: Uint8Array) => void, to?: 'source' | 'cleared' | 'derived', method?: string, run?: object) => edit(fn, to, method, run),
    applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string, run?: object) => { edit((buf) => buf.set(codes), 'derived', method, run); return true; },
    applyClassVisibility: vi.fn(),
    resetClassHistory: () => history.clear(),
  };
  const d = {
    viewer, activeId: () => 'a', crsService: { crsRevision: () => 1, context: () => ({}) },
    toast: vi.fn(), legend, afterDerive: vi.fn(),
  } as unknown as ClassifyActionsDeps;
  const lasso = (): void => edit((buf) => { buf[0] = 6; });
  const autoClassify = (): void => edit((buf) => buf.set([2, 2, 5, 5, 3, 3, 3, 2]), 'derived', METHOD);
  const clear = (): void => edit((buf) => buf.fill(1), 'cleared');
  const restore = (): void => { expect(restoreOriginalClassification({ getCloud: () => cloud, editClassification: (_id, fn, to) => edit(fn, to) }, 'a')).toBe('ok'); };
  const fill = async (): Promise<void> => { const { runFillUnclassified } = await import('../src/app/classifyActions'); await runFillUnclassified(d); };
  return { cloud, epochs, legend, viewer, lasso, autoClassify, clear, restore, fill, undo: () => step('undo'), redo: () => step('redo') };
}

type Scan = ReturnType<typeof setup>;

/** Every surface that states hand edits, read as the app reads them. */
function surfaces(s: Scan) {
  const { cloud } = s;
  const edited = classesHandEdited(cloud);
  const xyz = latin1(toXyzBytes(cloud, ' ', undefined, undefined, undefined, undefined, undefined, edited));
  const las = latin1(convertCloud(cloud, { format: 'las', classesHandEdited: edited }).file!.bytes);
  const session = collectClassChanges(s.viewer as unknown as ClassChangeViewer, { frame: null }).block?.layers[0];
  return {
    edited,
    csv: classificationOriginValue(cloud, edited),
    xyzEdited: xyz.split('\n').includes(EDITED_NOTE),
    lasEdited: las.includes('class-edited=yes'),
    legend: legendProvenance(cloud),
    sessionEdited: session?.edited === true,
    producerEdited: producerClassesEditedInViewer(cloud),
  };
}

describe('hand edits are read from the class edit history', () => {
  beforeEach(() => {
    derive.mockReset();
    // A gap fill keeps every code above 1 and fills the rest with class 3.
    derive.mockImplementation(async (_pos: Float32Array, n: number, opts: { existingClassification?: Uint8Array }) => {
      const codes = opts.existingClassification ? opts.existingClassification.map((c) => (c <= 1 ? 3 : c)) : new Uint8Array(n).fill(2);
      return { codes, counts: { 2: 3, 3: 3, 6: 2 }, confidence: 0.5, warnings: [], classifier: { method: METHOD }, gridWidth: 4 };
    });
  });

  it('Auto-classify, Restore, then Fill unclassified: not edited', async () => {
    const s = setup();
    s.autoClassify();
    s.restore();
    expect(s.cloud.classificationProvenance).toBe('source');
    expect(classesHandEdited(s.cloud)).toBe(false);
    const { onClassifyStatus } = await import('../src/app/classifyActions');
    const ended: ClassifyStatus[] = [];
    const off = onClassifyStatus((st) => { if (!st.running) ended.push(st); });
    await s.fill();
    off();
    expect(ended.at(-1)?.result?.filled).toBe(true);
    expect(ended.at(-1)?.result).not.toHaveProperty('edited');
    expect(s.cloud.classMark.filled).toBe(true);
    expect(s.epochs.current('a')).toBeGreaterThan(0);
    expect(surfaces(s)).toEqual({ edited: false, csv: `derived:${METHOD}+filled`, xyzEdited: false, lasEdited: false, legend: 'filled', sessionEdited: false, producerEdited: false });
    expect(s.legend.setDerivedProvenance).toHaveBeenLastCalledWith(true, expect.not.objectContaining({ edited: true }));
  });

  it('a lasso edit, Undo, then Fill unclassified: not edited', async () => {
    const s = setup();
    s.lasso();
    s.undo();
    expect(Array.from(s.cloud.classification!)).toEqual(SOURCE);
    await s.fill();
    expect(surfaces(s)).toEqual({ edited: false, csv: `derived:${METHOD}+filled`, xyzEdited: false, lasEdited: false, legend: 'filled', sessionEdited: false, producerEdited: false });
  });

  it('Clear, Undo, then export: not edited', () => {
    const s = setup();
    s.clear();
    s.undo();
    expect(s.epochs.current('a')).toBe(2);
    const out = surfaces(s);
    expect(out).toMatchObject({ edited: false, csv: 'source', xyzEdited: false, lasEdited: false, legend: 'source', producerEdited: false });
    expect(producerClassesIntact(s.cloud)).toBe(true);
    // The measurement CSV sidecar says the classes were not edited.
    expect(activeScanBasisOf({ key: s.cloud, streamed: false }, s.epochs.current('a'))?.classesEdited).toBe(false);
  });

  it('a lasso edit still applied: edited', () => {
    const s = setup();
    s.lasso();
    expect(surfaces(s)).toMatchObject({ edited: true, csv: 'edited', xyzEdited: true, lasEdited: true, producerEdited: true });
    expect(activeScanBasisOf({ key: s.cloud, streamed: false }, s.epochs.current('a'))?.classesEdited).toBe(true);
    expect(producerClassesIntact(s.cloud)).toBe(false);
  });

  it('a lasso edit, Undo, then Redo: edited', () => {
    const s = setup();
    s.lasso();
    s.undo();
    expect(classesHandEdited(s.cloud)).toBe(false);
    s.redo();
    expect(surfaces(s)).toMatchObject({ edited: true, csv: 'edited', xyzEdited: true, lasEdited: true, producerEdited: true });
  });

  it('a lasso edit, then Fill unclassified: edited, through Undo and Redo of the fill', async () => {
    const s = setup();
    s.lasso();
    const { onClassifyStatus } = await import('../src/app/classifyActions');
    const ended: ClassifyStatus[] = [];
    const off = onClassifyStatus((st) => { if (!st.running) ended.push(st); });
    await s.fill();
    off();
    // The result card reads the same edited mark the legend caption does.
    expect(ended.at(-1)?.result).toMatchObject({ filled: true, edited: true });
    expect(surfaces(s)).toEqual({ edited: true, csv: `derived:${METHOD}+filled+edited`, xyzEdited: true, lasEdited: true, legend: 'filledEdited', sessionEdited: true, producerEdited: false });
    s.undo();
    expect(s.cloud.classificationProvenance).toBe('source');
    expect(classesHandEditedInSession(s.cloud)).toBe(true);
    s.redo();
    expect(classesHandEdited(s.cloud)).toBe(true);
    expect(legendProvenance(s.cloud)).toBe('filledEdited');
  });

  it('Fill unclassified, then a lasso: edited on every surface, the legend included, through Undo and Redo of the lasso', async () => {
    const s = setup();
    await s.fill();
    expect(legendProvenance(s.cloud)).toBe('filled');
    s.lasso();
    expect(s.cloud.classMark.edited).toBeUndefined();
    expect(surfaces(s)).toEqual({ edited: true, csv: `derived:${METHOD}+filled+edited`, xyzEdited: true, lasEdited: true, legend: 'filledEdited', sessionEdited: true, producerEdited: false });
    s.undo();
    expect(surfaces(s)).toEqual({ edited: false, csv: `derived:${METHOD}+filled`, xyzEdited: false, lasEdited: false, legend: 'filled', sessionEdited: false, producerEdited: false });
    s.redo();
    expect(legendProvenance(s.cloud)).toBe('filledEdited');
  });

  it('a lasso on derived, cleared or source codes: the session stores the edit, and the legend never reads as the file\'s own', () => {
    const cases: Array<[(s: Scan) => void, string, string, boolean]> = [
      [(s) => s.autoClassify(), `derived:${METHOD}+edited`, 'derived', true],
      [(s) => s.clear(), 'cleared+edited', 'cleared', true],
      [() => {}, 'edited', 'source', false],
    ];
    for (const [wholeScan, csv, legend, sessionEdited] of cases) {
      const s = setup();
      wholeScan(s);
      s.lasso();
      expect(surfaces(s)).toMatchObject({ edited: true, csv, xyzEdited: true, lasEdited: true, legend, sessionEdited });
      expect(['filled', 'unknown']).not.toContain(legendProvenance(s.cloud));
    }
  });

  it('a lasso edit, Auto-classify, then Restore: the restored codes hold the edit', () => {
    const s = setup();
    s.lasso();
    s.autoClassify();
    expect(classesHandEdited(s.cloud)).toBe(false);
    s.restore();
    expect(s.cloud.classification![0]).toBe(6);
    expect(classesHandEdited(s.cloud)).toBe(true);
  });

  it('a hand edit after a clear is edited, and the clear alone is not', () => {
    const s = setup();
    s.clear();
    expect(classesHandEdited(s.cloud)).toBe(false);
    s.lasso();
    expect(classificationOriginValue(s.cloud, classesHandEdited(s.cloud))).toBe('cleared+edited');
  });

  it('a trimmed history keeps the state: the step left out does not lose the edit', () => {
    const s = setup(1);
    s.lasso();
    s.clear();
    s.undo();
    expect(s.cloud.classification![0]).toBe(6);
    expect(classesHandEdited(s.cloud)).toBe(true);
  });

  it('a file that records earlier hand edits still says so after Clear and Undo', () => {
    const s = setup();
    s.cloud.markClassesEdited();
    s.clear();
    s.undo();
    expect(s.cloud.classMark.edited).toBe(true);
    expect(classesHandEditedInSession(s.cloud)).toBe(false);
    expect(classesHandEdited(s.cloud)).toBe(true);
    expect(classificationOriginValue(s.cloud, classesHandEdited(s.cloud))).toBe('edited');
  });

  it('a session restore of a fill whose kept codes were edited stays edited', () => {
    const s = setup();
    s.viewer.applyDerivedClassification('a', Uint8Array.from([6, 2, 6, 6, 3, 3, 3, 2]), METHOD, { filled: true, edited: true, restored: true });
    expect(classesHandEditedInSession(s.cloud)).toBe(false);
    expect(classesHandEdited(s.cloud)).toBe(true);
    expect(legendProvenance(s.cloud)).toBe('filledEdited');
  });

  it('codes of unknown origin are not read as earlier hand edits, but a hand edit now is', () => {
    const s = setup();
    s.cloud.markClassOriginUnknown();
    s.cloud.markClassesEdited();
    expect(classesHandEdited(s.cloud)).toBe(false);
    s.lasso();
    expect(classesHandEdited(s.cloud)).toBe(true);
    expect(producerClassesEditedInViewer(s.cloud)).toBe(false);
  });
});
