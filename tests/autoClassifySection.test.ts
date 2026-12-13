/**
 * The Classes panel's two sections. Auto-classify holds the run: a button
 * chosen from what the scan holds (Auto-classify scan, or Fill unclassified
 * points on a scan with its own classes and gaps), a step line with Cancel
 * while it runs, and the result card it leaves. Fix by hand holds the class
 * pickers, the lasso, Undo and Redo, then Clear classes.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';
import { DERIVED_CLASSES_LINE, FILLED_CLASSES_LINE, FILLED_EDITED_CLASSES_LINE } from '../src/render/class/classifyCopy';
import type { ClassifyStatus, ClassifyResultSummary } from '../src/app/classifyActions';

beforeAll(() => {
  installFakeDom({ fragment: true, ns: true });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window ??= { addEventListener() { /* */ }, removeEventListener() { /* */ } };
});

function byTestId(root: FakeEl, id: string): FakeEl | undefined {
  if (root.getAttribute('data-testid') === id) return root;
  for (const c of root.children) { const hit = byTestId(c, id); if (hit) return hit; }
  return undefined;
}
const hidden = (n: FakeEl | undefined): boolean => !n || n.classList.contains('olv-hidden');

interface Scan { classification?: Uint8Array; classificationProvenance: string; pointCount: number; classMark: { filled?: boolean }; originalClassification?: Uint8Array }

async function makeUi(scan: Scan, extra: Record<string, unknown> = {}) {
  const { createReclassifyUi } = await import('../src/ui/reclassifyUi');
  let active = 'a';
  let epoch = 3;
  let listener: (s: ClassifyStatus) => void = () => {};
  const scans: Record<string, Scan> = { a: scan, b: { classificationProvenance: 'none', pointCount: 4, classMark: {} } };
  const viewer = {
    getCloud: (id: string) => scans[id],
    classificationEpoch: () => epoch,
    canUndoClassification: () => false,
    canRedoClassification: () => false,
    handEditedSinceWholeScan: () => false,
    colorModeOf: () => 'rgb',
  };
  const onAutoClassify = vi.fn(async () => undefined);
  const onFillUnclassified = vi.fn(async () => undefined);
  const onCancelClassify = vi.fn();
  const onShowClassColours = vi.fn();
  const canvas = document.createElement('canvas');
  document.createElement('div').append(canvas);
  const ui = createReclassifyUi({
    canvas: canvas as unknown as HTMLCanvasElement,
    getViewer: () => viewer as never,
    getActiveId: () => active,
    onAutoClassify, onFillUnclassified, onCancelClassify, onShowClassColours,
    classColoursShown: () => false,
    subscribeRunStatus: (fn) => { listener = fn; },
    ...extra,
  });
  const root = ui.element as unknown as FakeEl;
  return {
    ui, root, onAutoClassify, onFillUnclassified, onCancelClassify, onShowClassColours,
    status: (s: ClassifyStatus) => listener(s),
    setActive: (id: string) => { active = id; },
    setEpoch: (e: number) => { epoch = e; },
    id: (t: string) => byTestId(root, t),
  };
}

const classless = (): Scan => ({ classificationProvenance: 'none', pointCount: 6, classMark: {} });
const producer = (codes: number[]): Scan => ({ classification: Uint8Array.from(codes), classificationProvenance: 'source', pointCount: codes.length, classMark: {} });

const RESULT: ClassifyResultSummary = {
  label: 'Auto-classify', scanId: 'a', epoch: 3, filled: false,
  counts: [{ code: 2, count: 600 }, { code: 5, count: 300 }, { code: 6, count: 100 }], total: 1000,
  support: 0.62, warnings: ['Sparse ground support.', 'Coarse classification grid (2 m).'], notes: ['RGB vegetation index'],
};

describe('two sections', () => {
  it('heads the run Auto-classify and the hand edits Fix by hand, with Clear classes last', async () => {
    const { root } = await makeUi(producer([2, 2, 6, 1]));
    const sections = root.querySelectorAll('.olv-reclass-section');
    expect(sections.map((s) => s.querySelector('.olv-reclass-head')!.textContent)).toEqual(['Auto-classify', 'Fix by hand']);
    const hand = sections[1]!;
    expect(byTestId(hand, 'reclass-clear')).toBeTruthy();
    expect(byTestId(sections[0]!, 'reclass-clear')).toBeUndefined();
    // The armed hint sits under the lasso row, not inside it.
    const rows = hand.querySelectorAll('.olv-reclass-actions');
    for (const r of rows) expect(byTestId(r, 'reclass-armed-hint')).toBeUndefined();
    expect(byTestId(hand, 'reclass-armed-hint')).toBeTruthy();
  });

  it('labels the hand-edit controls in plain words', async () => {
    const { root, id } = await makeUi(producer([2, 2, 6, 1]));
    expect(id('reclass-arm')!.textContent).toBe('Draw to reclassify');
    const labels = root.querySelectorAll('label').map((l) => l.children[0]?.textContent);
    expect(labels).toContain('Change to');
    expect(labels).toContain('Only change points that are');
    // The visible label names the target picker; no second, hidden name.
    expect(id('reclass-class')!.getAttribute('aria-label')).toBeNull();
  });
});

describe('the button follows what the scan holds', () => {
  it('offers Auto-classify scan on a scan with no classes', async () => {
    const { id } = await makeUi(classless());
    expect(hidden(id('reclass-auto'))).toBe(false);
    expect(hidden(id('reclass-fill'))).toBe(true);
    expect(hidden(id('reclass-offer-note'))).toBe(true);
  });

  it('offers Fill unclassified points on a scan with its own classes and gaps', async () => {
    const { id, onFillUnclassified, onAutoClassify } = await makeUi(producer([2, 2, 6, 1, 0]));
    expect(hidden(id('reclass-auto'))).toBe(true);
    expect(id('reclass-fill')!.textContent).toBe('Fill unclassified points');
    expect(id('reclass-offer-note')!.textContent).toBe('This file has its own classes, so they stay. Fill unclassified points classifies only its 2 unclassified points. To replace every class, press Clear classes first.');
    id('reclass-fill')!.click();
    expect(onFillUnclassified).toHaveBeenCalledTimes(1);
    expect(onAutoClassify).not.toHaveBeenCalled();
  });

  it('says why before any click when every point already has a class from the file', async () => {
    const { id, onAutoClassify } = await makeUi(producer([2, 2, 6, 5]));
    const auto = id('reclass-auto')!;
    expect(auto.getAttribute('aria-disabled')).toBe('true');
    expect(auto.getAttribute('aria-describedby')).toBe('olv-reclass-offer-note');
    expect(id('reclass-offer-note')!.textContent).toBe('Every point already has a class from the file. To replace them, press Clear classes first.');
    auto.click();
    expect(onAutoClassify).not.toHaveBeenCalled();
  });
});

describe('a run in flight', () => {
  it('names the step in a status line, keeps the button focusable and offers Cancel', async () => {
    const { root, id, status, onCancelClassify } = await makeUi(classless());
    status({ running: true, label: 'Auto-classify', scanId: 'a', phase: 'Filtering ground', fraction: 0.35 });
    const line = id('reclass-status')!;
    expect(line.getAttribute('role')).toBe('status');
    expect(line.textContent).toBe('Step 2 of 4: filtering ground');
    const auto = id('reclass-auto')!;
    expect(auto.getAttribute('aria-disabled')).toBe('true');
    expect(auto.disabled).toBe(false);
    expect(auto.textContent).toBe('Classifying… 35%');
    const section = root.querySelector('.olv-reclass-auto-section')!;
    expect(section.getAttribute('aria-busy')).toBe('true');
    const cancel = id('reclass-cancel')!;
    expect(hidden(cancel)).toBe(false);
    cancel.click();
    expect(onCancelClassify).toHaveBeenCalledTimes(1);
    status({ running: false, note: 'Auto-classify · stopped. Nothing was changed.' });
    expect(line.textContent).toBe('');
    expect(hidden(cancel)).toBe(true);
    expect(section.getAttribute('aria-busy')).toBe('false');
    expect(auto.getAttribute('aria-disabled')).toBe('false');
    expect(id('reclass-auto-note')!.textContent).toBe('Auto-classify · stopped. Nothing was changed.');
  });
});

describe('the run track', () => {
  const all = (n: FakeEl, cls: string, out: FakeEl[] = []): FakeEl[] => {
    if (n.classList.contains(cls)) out.push(n);
    for (const c of n.children) all(c, cls, out);
    return out;
  };
  const states = (root: FakeEl): string[] => all(root, 'olv-lt-step').map((s) => s.dataset.state ?? '');

  it('draws the four steps the run names and moves with the step line', async () => {
    const { CLASSIFY_PHASES } = await import('../src/render/class/classifyCopy');
    const { root, status } = await makeUi(classless());
    const track = all(root, 'olv-reclass-track')[0];
    // Decoration: the step line beside it is what assistive tech hears.
    expect(track.getAttribute('aria-hidden')).toBe('true');
    status({ running: true, label: 'Auto-classify', scanId: 'a' });
    expect(all(track, 'olv-lt-label').map((l) => l.textContent)).toEqual([...CLASSIFY_PHASES]);
    expect(states(track)).toEqual(['later', 'later', 'later', 'later']);
    status({ running: true, label: 'Auto-classify', scanId: 'a', phase: 'Filtering ground', fraction: 0.35 });
    expect(states(track)).toEqual(['done', 'next', 'later', 'later']);
    expect(all(track, 'olv-lt-line').map((l) => l.classList.contains('is-running'))).toEqual([true, false, false]);
    status({ running: true, label: 'Auto-classify', scanId: 'a', phase: 'Classifying' });
    expect(states(track)).toEqual(['done', 'done', 'done', 'next']);
    status({ running: false, note: 'Auto-classify · stopped. Nothing was changed.' });
    expect(all(track, 'olv-lt-step')).toHaveLength(0);
  });

  it('keeps the same track while only the percentage moves, so the pulse and the dashes do not restart', async () => {
    const { root, status } = await makeUi(classless());
    const track = all(root, 'olv-reclass-track')[0];
    const run = (fraction: number, phase?: string): void => status({ running: true, label: 'Auto-classify', scanId: 'a', fraction, ...(phase ? { phase } : {}) });
    run(0);
    const first = all(track, 'olv-lt-track')[0];
    run(0.1);
    expect(all(track, 'olv-lt-track')[0]).toBe(first);
    run(0.3, 'Filtering ground');
    const second = all(track, 'olv-lt-track')[0];
    expect(second).not.toBe(first);
    const dot = all(second, 'olv-lt-dot')[1];
    for (const f of [0.35, 0.4, 0.45]) run(f, 'Filtering ground');
    expect(all(track, 'olv-lt-track')[0]).toBe(second);
    expect(all(track, 'olv-lt-dot')[1]).toBe(dot);
    // A run that ends and starts again draws the track afresh.
    status({ running: false });
    run(0);
    expect(all(track, 'olv-lt-track')).toHaveLength(1);
    expect(states(track)).toEqual(['later', 'later', 'later', 'later']);
  });
});

describe('the result card', () => {
  it('shows the counts, the derived line, the support figure, every caveat and the next steps', async () => {
    const { id, status, onShowClassColours } = await makeUi(classless());
    status({ running: false, result: RESULT });
    const card = id('reclass-result')!;
    expect(hidden(card)).toBe(false);
    expect(card.querySelector('.olv-reclass-result-title')!.textContent).toBe('Derived classes');
    expect(card.querySelector('.olv-reclass-result-line')!.textContent).toBe(DERIVED_CLASSES_LINE);
    const rows = card.querySelectorAll('.olv-reclass-result-row').map((r) => r.textContent);
    expect(rows).toEqual(['Ground 600 60%', 'High Vegetation 300 30%', 'Building 100 10%']);
    expect(card.querySelector('.olv-reclass-result-support')!.textContent).toBe('Ground support 0.62 (heuristic, not accuracy).');
    expect(card.querySelector('.olv-reclass-result-summary')!.textContent).toBe('Details (2 caveats)');
    expect(card.querySelectorAll('li').map((l) => l.textContent)).toEqual(expect.arrayContaining(['Sparse ground support.', 'Coarse classification grid (2 m).']));
    expect(id('reclass-result-details')!.textContent).toContain('Cues used: RGB vegetation index.');
    expect(hidden(id('reclass-result-restore'))).toBe(true);
    id('reclass-result-colours')!.click();
    expect(onShowClassColours).toHaveBeenCalledTimes(1);
  });

  it('answers at once: a done dot, the title and a derived marker over the shares, the caveat as a notice', async () => {
    const { id, status } = await makeUi(classless());
    status({ running: false, result: RESULT });
    const card = id('reclass-result')!;
    const head = card.querySelector('.olv-reclass-result-head')!;
    const dot = head.querySelector('.olv-lt-dot')!;
    expect(dot.classList.contains('is-done')).toBe(true);
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(head.querySelector('.olv-reclass-result-title')!.textContent).toBe('Derived classes');
    const marker = head.querySelector('.olv-reclass-result-marker')!;
    expect(marker.textContent).toBe('derived');
    expect(marker.classList.contains('olv-lt-fact')).toBe(true);
    // The shares, the support figure and the honest line sit together in the well.
    const well = card.querySelector('.olv-lt-well')!;
    expect(well.querySelectorAll('.olv-reclass-result-row')).toHaveLength(3);
    expect(well.querySelector('.olv-reclass-result-support')!.classList.contains('olv-lt-fact')).toBe(true);
    const line = well.querySelector('.olv-reclass-result-line')!;
    expect(line.textContent).toBe(DERIVED_CLASSES_LINE);
    expect(line.classList.contains('olv-lt-note')).toBe(true);
    expect(well.querySelector('.olv-lt-notice')!.querySelector('.olv-lt-dot')!.classList.contains('is-note')).toBe(true);
  });

  it('offers one next step as the go pill and keeps the rest quiet', async () => {
    const { id, status } = await makeUi(classless());
    status({ running: false, result: RESULT });
    const card = id('reclass-result')!;
    expect(card.querySelectorAll('.olv-lt-go')).toHaveLength(1);
    const colours = id('reclass-result-colours')!;
    expect(colours.classList.contains('olv-lt-go')).toBe(true);
    expect(colours.querySelector('.olv-lt-go-mark')!.getAttribute('aria-hidden')).toBe('true');
    expect(colours.textContent).toBe('Show class colours');
    for (const t of ['reclass-result-fix', 'reclass-result-restore']) expect(id(t)!.classList.contains('olv-lt-quiet')).toBe(true);
  });

  it('makes the run button quiet while the result card shows, so the card holds the one bright button', async () => {
    const { id, status } = await makeUi(classless());
    const auto = id('reclass-auto')!;
    expect(auto.classList.contains('is-quiet')).toBe(false);
    status({ running: true, label: 'Auto-classify', scanId: 'a' });
    expect(auto.classList.contains('is-quiet')).toBe(false);
    status({ running: false, result: RESULT });
    expect(id('reclass-result')!.classList.contains('olv-hidden')).toBe(false);
    expect(auto.classList.contains('is-quiet')).toBe(true);
    // A run that ends with no result leaves no card, so the run is the next step again.
    status({ running: true, label: 'Auto-classify', scanId: 'a' });
    status({ running: false, note: 'Auto-classify · stopped. Nothing was changed.' });
    expect(auto.classList.contains('is-quiet')).toBe(id('reclass-result')!.classList.contains('olv-hidden') === false);
  });

  it('marks a fill as gaps derived', async () => {
    const { id, status } = await makeUi(producer([2, 2, 6, 1, 0]));
    status({ running: false, result: { ...RESULT, label: 'Fill unclassified', filled: true } });
    expect(id('reclass-result')!.querySelector('.olv-reclass-result-marker')!.textContent).toBe('gaps derived');
  });

  it('sets Fix by hand apart as its own calm section', async () => {
    const { root } = await makeUi(classless());
    const hand = root.querySelector('.olv-reclass-hand-section')!;
    expect(hand.classList.contains('olv-lt-well')).toBe(true);
    expect(hand.querySelector('.olv-lt-go')).toBeFalsy();
  });

  it('Fix by hand moves focus to the class picker', async () => {
    const { id, status } = await makeUi(classless());
    status({ running: false, result: RESULT });
    const pick = id('reclass-class')!;
    const focus = vi.spyOn(pick, 'focus');
    id('reclass-result-fix')!.click();
    expect(focus).toHaveBeenCalled();
  });

  it('labels a fill as filled and the file\'s own classes as kept', async () => {
    const { id, status } = await makeUi(producer([2, 2, 6, 1, 0]));
    status({ running: false, result: { ...RESULT, label: 'Fill unclassified', filled: true } });
    expect(id('reclass-result')!.querySelector('.olv-reclass-result-title')!.textContent).toBe('Filled classes');
    expect(id('reclass-result')!.querySelector('.olv-reclass-result-line')!.textContent).toBe(FILLED_CLASSES_LINE);
  });

  it('says the kept classes hold hand edits when the fill kept them, as the legend caption does', async () => {
    const { id, status } = await makeUi(producer([2, 2, 6, 1, 0]));
    const line = () => id('reclass-result')!.querySelector('.olv-reclass-result-line')!.textContent;
    status({ running: false, result: { ...RESULT, label: 'Fill unclassified', filled: true, edited: true } });
    expect(line()).toBe(FILLED_EDITED_CLASSES_LINE);
    status({ running: false, result: { ...RESULT, label: 'Fill unclassified', filled: true } });
    expect(line()).toBe(FILLED_CLASSES_LINE);
  });

  it('names the list for one point in the singular', async () => {
    const { id, status } = await makeUi(producer([2, 2, 6, 1, 0]));
    const list = () => id('reclass-result')!.querySelector('.olv-reclass-result-list')!;
    status({ running: false, result: { ...RESULT, label: 'Fill unclassified', filled: true, counts: [{ code: 2, count: 1 }], total: 1 } });
    expect(list().getAttribute('aria-label')).toBe('1 unclassified point filled');
    status({ running: false, result: { ...RESULT, counts: [{ code: 2, count: 1 }], total: 1 } });
    expect(list().getAttribute('aria-label')).toBe('1 point classified');
    status({ running: false, result: RESULT });
    expect(list().getAttribute('aria-label')).toBe('1,000 points classified');
  });

  it('clears once the classes change (undo, clear, a hand edit) or another scan is shown', async () => {
    const a = await makeUi(classless());
    a.status({ running: false, result: RESULT });
    a.setEpoch(4);
    a.ui.refresh();
    expect(hidden(a.id('reclass-result'))).toBe(true);
    a.setEpoch(3);
    a.ui.refresh();
    expect(hidden(a.id('reclass-result'))).toBe(true);

    const b = await makeUi(classless());
    b.status({ running: false, result: RESULT });
    b.setActive('b');
    b.ui.refresh();
    expect(hidden(b.id('reclass-result'))).toBe(true);
  });
});
