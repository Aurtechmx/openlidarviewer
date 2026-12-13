/**
 * Fill unclassified keeps the producer classes and marks the result derived.
 * Auto-classify after it must still refuse to replace those producer classes,
 * as it does on the source scan, and a second Fill must not send the user to
 * Auto-classify. Undo and redo carry the "filled" mark with the codes.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { ClassEditHistory, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import type { ClassifyActionsDeps } from '../src/app/classifyActions';
import { classificationOriginOfRow, classificationOriginValue, exportCloudBytes } from '../src/io/exporters';
import { loadXyz } from '../src/io/loadXyz';
import { legendProvenance } from '../src/app/classLegendRefresh';

const derive = vi.hoisted(() => vi.fn());
vi.mock('../src/render/class/deriveClassificationAsync', async (importOriginal) => ({ ...(await importOriginal<object>()), deriveClassificationAsync: derive }));
vi.mock('../src/render/class/classifierCues', () => ({ classifierOptions: () => ({}), classifierVerticalRefusal: () => null, classifierHorizontalRefusal: () => null }));

const SOURCE = [2, 2, 6, 6, 1, 1, 0, 2];

function setup(epoch = () => 0) {
  const cloud = new PointCloud({
    positions: new Float32Array(SOURCE.length * 3).map((_, i) => i), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las',
    classification: Uint8Array.from(SOURCE),
  });
  const history = new ClassEditHistory();
  const toasts: string[] = [];
  const d = {
    viewer: {
      getCloud: () => cloud,
      classificationEpoch: epoch,
      applyDerivedClassification: (_id: string, codes: Uint8Array, method?: string, extra?: { filled?: boolean; edited?: boolean }) => {
        recordClassEdit(history, cloud, (buf) => buf.set(codes), 'derived', method, extra);
        return true;
      },
      applyClassVisibility: vi.fn(),
    },
    activeId: () => 'a',
    crsService: { crsRevision: () => 1, context: () => ({}) },
    toast: (m: string) => toasts.push(m),
    legend: { setClasses: vi.fn(), setDerivedProvenance: vi.fn(), setUnavailableNotice: vi.fn(), show: vi.fn(), getVisibility: vi.fn() },
    afterDerive: vi.fn(),
  } as unknown as ClassifyActionsDeps;
  return { cloud, history, toasts, d };
}

describe('Auto-classify after Fill unclassified', () => {
  beforeEach(() => {
    derive.mockReset();
    derive.mockResolvedValue({
      codes: Uint8Array.from([2, 2, 6, 6, 3, 5, 3, 2]), counts: { 2: 3, 3: 2, 5: 1, 6: 2 },
      confidence: 0.5, warnings: [], classifier: { method: 'olv.class.derived-heuristic@3' }, gridWidth: 4,
    });
  });

  it('marks the filled codes and still refuses to replace the producer classes', async () => {
    const { runDeriveClassification, runFillUnclassified } = await import('../src/app/classifyActions');
    const { cloud, toasts, d } = setup();
    await runFillUnclassified(d);
    expect(cloud.classificationProvenance).toBe('derived');
    expect(cloud.classMark.filled).toBe(true);

    derive.mockClear();
    const note = await runDeriveClassification(d);
    expect(derive).not.toHaveBeenCalled();
    expect(note).toMatch(/^Auto-classify · this scan already has classes from the file, so they stay\. Press Clear classes first/);
    expect(Array.from(cloud.classification!)).toEqual([2, 2, 6, 6, 3, 5, 3, 2]);

    await runFillUnclassified(d);
    expect(derive).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toMatch(/^Fill unclassified · /);
    expect(toasts.at(-1)).not.toMatch(/use Auto-classify/);
  });

  it('a whole-scan derive is not marked filled', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const { cloud, d } = setup();
    cloud.setClassificationState('cleared', undefined, cloud.classification!.slice());
    await runDeriveClassification(d);
    expect(cloud.classificationProvenance).toBe('derived');
    expect(cloud.classMark.filled).toBeFalsy();
  });

  it('undo and redo carry the filled mark', () => {
    const { cloud, history } = setup();
    recordClassEdit(history, cloud, (buf) => buf.fill(3), 'derived', 'm@1', { filled: true });
    stepClassEdit(history, cloud, 'undo');
    expect(cloud.classificationProvenance).toBe('source');
    expect(cloud.classMark.filled).toBeFalsy();
    stepClassEdit(history, cloud, 'redo');
    expect(cloud.classMark.filled).toBe(true);
  });
});

describe('Fill unclassified after hand edits in the session', () => {
  const METHOD = 'olv.class.derived-heuristic@3';
  beforeEach(() => {
    derive.mockReset();
    // The hand-set point 6 (class 0 to 6) is kept as it is; points 4 and 5 are filled.
    derive.mockResolvedValue({
      codes: Uint8Array.from([2, 2, 6, 6, 3, 5, 6, 2]), counts: { 3: 1, 5: 1 },
      confidence: 0.5, warnings: [], classifier: { method: METHOD }, gridWidth: 4,
    });
  });

  async function fillAfterHandEdit() {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    let epoch = 0;
    const s = setup(() => epoch);
    // A lasso moves point 6 from class 0 to 6; the edit epoch moves with it.
    recordClassEdit(s.history, s.cloud, (buf) => { buf[6] = 6; });
    epoch = 1;
    await runFillUnclassified(s.d);
    return s;
  }

  it('marks the kept codes as edited, so no row is written as the producer class', async () => {
    const { cloud } = await fillAfterHandEdit();
    expect(cloud.classMark).toMatchObject({ state: 'derived', filled: true, edited: true });
    expect(classificationOriginOfRow(cloud)).toBeNull();
    expect(classificationOriginValue(cloud)).toBe(`derived:${METHOD}+filled+edited`);
    const csv = new TextDecoder().decode(exportCloudBytes(cloud, 'csv', false));
    const origins = csv.trim().split('\n').slice(1).map((l) => l.split(',').pop());
    expect(origins).not.toContain('source');
    expect(new Set(origins)).toEqual(new Set([`derived:${METHOD}+filled+edited`]));
    const xyz = new TextDecoder().decode(exportCloudBytes(cloud, 'xyz', false));
    expect(xyz).toContain('# classification: EDITED');
    // Reopened, the hand edit is still on record.
    const back = await loadXyz(new TextEncoder().encode(csv).buffer as ArrayBuffer, 'filled.csv');
    expect(back.classMark).toMatchObject({ state: 'derived', filled: true, edited: true });
  });

  it('the toast, the Classes caption and the Data tab say the kept classes hold hand edits', async () => {
    const { cloud, toasts, d } = await fillAfterHandEdit();
    expect(toasts.at(-1)).toMatch(/the file's classes kept, with the hand edits made in the viewer\./);
    expect(toasts.at(-1)).not.toMatch(/file's own classes kept/);
    expect(d.legend.setDerivedProvenance).toHaveBeenLastCalledWith(true, expect.objectContaining({ filled: true, edited: true }));
    expect(legendProvenance(cloud)).toBe('filledEdited');
    // Reopened from its CSV, the scan reads the same.
    const csv = new TextDecoder().decode(exportCloudBytes(cloud, 'csv', false));
    expect(legendProvenance(await loadXyz(new TextEncoder().encode(csv).buffer as ArrayBuffer, 'filled.csv'))).toBe('filledEdited');
  });

  it('undo takes the edited mark back with the fill', async () => {
    const { cloud, history } = await fillAfterHandEdit();
    stepClassEdit(history, cloud, 'undo');
    expect(cloud.classificationProvenance).toBe('source');
    expect(cloud.classMark.edited).toBeUndefined();
    stepClassEdit(history, cloud, 'redo');
    expect(cloud.classMark).toMatchObject({ filled: true, edited: true });
  });

  it('a fill with no hand edits before it still writes the kept classes as source', async () => {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    const { cloud, d, toasts } = setup();
    await runFillUnclassified(d);
    expect(cloud.classMark.edited).toBeUndefined();
    expect(toasts.at(-1)).toMatch(/the file's own classes kept\./);
    expect(legendProvenance(cloud)).toBe('filled');
    expect(d.legend.setDerivedProvenance).toHaveBeenLastCalledWith(true, expect.not.objectContaining({ edited: true }));
    const row = classificationOriginOfRow(cloud)!;
    expect(row(0)).toBe('source');
    expect(row(4)).toBe(`derived:${METHOD}+filled`);
  });
});

describe('a scan whose classes are of unknown origin', () => {
  beforeEach(() => {
    derive.mockReset();
    derive.mockResolvedValue({
      codes: Uint8Array.from([2, 2, 6, 6, 3, 5, 3, 2]), counts: { 2: 3, 3: 2, 5: 1, 6: 2 },
      confidence: 0.5, warnings: [], classifier: { method: 'olv.class.derived-heuristic@3' }, gridWidth: 4,
    });
  });

  it('refuses Fill unclassified, which would claim to keep producer classes', async () => {
    const { runFillUnclassified } = await import('../src/app/classifyActions');
    const { cloud, d } = setup();
    cloud.markClassOriginUnknown();
    const note = await runFillUnclassified(d);
    expect(derive).not.toHaveBeenCalled();
    expect(note).toMatch(/origin is unknown/);
    expect(cloud.classificationProvenance).toBe('source');
  });

  it('lets Auto-classify replace them, and Undo brings them back with their unknown origin', async () => {
    const { runDeriveClassification } = await import('../src/app/classifyActions');
    const { cloud, d, history } = setup();
    cloud.markClassOriginUnknown();
    await runDeriveClassification(d);
    expect(derive).toHaveBeenCalled();
    expect(cloud.classMark).toMatchObject({ state: 'derived' });
    expect(cloud.classMark.filled).toBeFalsy();
    stepClassEdit(history, cloud, 'undo');
    expect(cloud.classMark).toMatchObject({ state: 'source', originUnknown: true });
    expect(Array.from(cloud.classification!)).toEqual(SOURCE);
  });
});

