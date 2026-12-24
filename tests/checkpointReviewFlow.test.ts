/**
 * checkpointReviewFlow.test.ts: the checkpoint review as it runs, from the
 * list to the markers and back, and what ends it.
 *
 * The panel, the controller, the marker buffers and the three.js objects are
 * the production code, on the element stand-in of `liveFakeDom.ts`. The view
 * looks straight down at 10 pixels a metre.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { endCheckpointReview, reopenCheckpointSettings, REVIEW_ENDED, showCheckpointReview, type CheckpointReviewInput } from '../src/app/checkpointReview';
import { overlayRegistry } from '../src/app/overlayRegistry';
import { invalidateCheckpointReview } from '../src/lazyChunks';
import { compareCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import { MAX_CHECKPOINT_ROWS, type CheckpointRow } from '../src/validation/checkpointCsv';
import type { Group, LineSegments, Sprite } from 'three/webgpu';

const doc = { body: new FakeEl('body'), active: null as FakeEl | null };

beforeAll(() => {
  installLiveFakeDom();
  const focus = FakeEl.prototype.focus;
  FakeEl.prototype.focus = function (this: FakeEl) { focus.call(this); doc.active = this; };
  Object.defineProperties(document, {
    body: { get: () => doc.body },
    activeElement: { get: () => (doc.active && doc.body.contains(doc.active) ? doc.active : doc.body) },
  });
  Object.assign(document, { contains: (n: FakeEl) => doc.body.contains(n), querySelectorAll: () => [] });
});

/** 10 × 10 cells of 10 m at height 5; the last has no height. */
const GRID: CheckpointGrid = {
  z: Float32Array.from({ length: 100 }, (_, i) => (i === 99 ? NaN : 5)), coverage: Uint8Array.from({ length: 100 }, (_, i) => (i === 99 ? 0 : 2)),
  cols: 10, rows: 10, cellSizeM: 10, originH1: -50, originH2: -50,
};
const O = { x: 500_050, y: 4_000_050, z: 95 };
const row = (line: number, dx: number, dy: number, z = 100, over: Partial<CheckpointRow> = {}): CheckpointRow =>
  ({ line, id: `P${line}`, x: 500_000 + dx, y: 4_000_000 + dy, z, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null, ...over });
const FEW = [
  row(2, 5, 5, 100.1), row(3, 25, 5, 99.5), row(4, 95, 95), row(5, 400, 5),
  row(6, NaN, NaN, NaN, { problem: 'X is not a number' }), row(7, 45, 45, 100.2, { id: 'TWICE' }), row(8, 45, 45, 99.8, { id: 'TWICE' }),
];

function canvasStub() {
  const on = new Map<string, Set<(e: PointerEvent) => void>>();
  return {
    clientWidth: 1000, clientHeight: 1000,
    addEventListener: (t: string, f: (e: PointerEvent) => void) => { (on.get(t) ?? on.set(t, new Set()).get(t)!).add(f); },
    removeEventListener: (t: string, f: (e: PointerEvent) => void) => { on.get(t)?.delete(f); },
    count: () => [...on.values()].reduce((n, s) => n + s.size, 0),
    press(x: number, y: number, to: [number, number] = [x, y], pointerType = 'mouse') {
      for (const f of on.get('pointerdown') ?? []) f({ button: 0, offsetX: x, offsetY: y, pointerType } as PointerEvent);
      for (const f of on.get('pointerup') ?? []) f({ button: 0, offsetX: to[0], offsetY: to[1], pointerType } as PointerEvent);
    },
  };
}

function start(rows: readonly CheckpointRow[] = FEW, over: Partial<CheckpointReviewInput> = {}) {
  doc.body.replaceChildren();
  const opener = new FakeEl('button');
  doc.body.append(opener);
  opener.focus();
  const scene: Group[] = [];
  const state = { stale: false, tool: false, poses: [] as Array<{ position: number[]; target: number[] }>, mode: 'orbit', toasts: [] as string[], reopened: [] as Array<FakeEl | null>, changes: new Set<() => void>(), frames: new Set<() => void>() };
  const canvas = canvasStub();
  const sub = (set: Set<() => void>) => (f: () => void) => { set.add(f); return () => { set.delete(f); }; };
  const input: CheckpointReviewInput = {
    comparison: compareCheckpoints(GRID, O, rows, 0.15, 'unknown'),
    frame: { worldOrigin: O, originH1: -50, originH2: -50, cellSizeM: 10 },
    unit: 'm', about: 'ridge.laz', unplaced: null,
    host: { add: (g) => scene.push(g as unknown as Group), remove: (g) => { scene.splice(scene.indexOf(g as unknown as Group), 1); }, requestFrame: () => {} },
    scan: {
      viewer: {
        get toolActive() { return state.tool; },
        get navMode() { return state.mode; },
        applyCameraPose: (p: { position: number[]; target: number[] }) => { state.poses.push(p); },
        activeCamera: { projectionMatrix: { elements: [0.02, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, -0.001, 0, 0, 0, 0, 1] }, matrixWorldInverse: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } },
        cameraGoal: () => ({ position: [0, 0, 100], target: [0, 0, 0] }),
        onDrawnFrame: sub(state.frames),
      } as unknown as NonNullable<CheckpointReviewInput['scan']>['viewer'],
      canvas: canvas as unknown as NonNullable<CheckpointReviewInput['scan']>['canvas'],
    },
    isStale: () => state.stale,
    onResultChange: sub(state.changes),
    toast: (m) => state.toasts.push(m),
    reopen: (from) => { state.reopened.push(from as unknown as FakeEl | null); },
    ...over,
  };
  const focus = showCheckpointReview(input);
  const panel = (): FakeEl => doc.body.find((e) => e.hasClass('olv-checkpoint-review'))!;
  const byText = (t: string): FakeEl => panel().find((e) => e.tagName === 'button' && e.ownText === t)!;
  const byLabel = (t: string): FakeEl => panel().find((e) => e.attrs['aria-label'] === t)!;
  const markers = (): Sprite[] => scene.flatMap((g) => g.children.filter((c) => (c as Sprite).isSprite)) as Sprite[];
  return {
    input, state, scene, canvas, opener, focus, panel, byText, byLabel, markers,
    lines: () => panel().findAll((e) => e.hasClass('olv-checkpoint-row')).map((e) => Number(e.ownText)),
    rowOf: (line: number) => panel().find((e) => e.hasClass('olv-checkpoint-row') && e.ownText === String(line))!,
    pressed: () => panel().findAll((e) => e.attrs['aria-pressed'] === 'true').map((e) => Number(e.ownText)),
    detail: () => byLabel('Selected checkpoint').textContent,
    count: () => byLabel('Checkpoints listed').textContent,
    pickList: (label: string, value: string) => {
      const s = byLabel(label) as FakeEl & { value: string };
      s.value = value;
      s.fire('change');
    },
    key: (key: string) => {
      let stopped = false;
      const sheet = panel().find((e) => e.hasClass('olv-paged-rows'))!;
      sheet.fire('keydown', { key, target: doc.active, preventDefault: () => {}, stopPropagation: () => { stopped = true; } });
      return stopped;
    },
  };
}

beforeEach(() => { doc.active = null; });
afterEach(() => { endCheckpointReview(); });

describe('from the list to the scan', () => {
  it('lists the largest difference first and selects by row, not by ID', () => {
    const r = start();
    expect(r.lines()).toEqual([3, 7, 8, 2, 4, 5, 6]);
    r.rowOf(8).fire('click');
    expect(r.pressed()).toEqual([8]);
    expect(r.detail()).toContain('Line 8, TWICE');
    // The target is the marker, and the camera keeps its distance and direction from it.
    const { position, target } = r.state.poses.at(-1)!;
    expect(target.map((v) => Number(v.toFixed(3)))).toEqual([-5, -5, 4.8]);
    expect(position.map((v) => Number(v.toFixed(3)))).toEqual([-5, -5, 104.8]);
    r.rowOf(7).fire('click');
    expect(r.detail()).toContain('Line 7, TWICE');
    expect(r.pressed()).toEqual([7]);
  });

  it('keeps an outside or unread row selectable, with the reason it has no place, and moves nothing', () => {
    const r = start();
    for (const [line, why] of [[5, 'outside the terrain'], [6, 'X is not a number']] as const) {
      r.rowOf(line).fire('click');
      expect(r.pressed()).toEqual([line]);
      expect(r.byText('Centre on the scan').disabled).toBe(true);
      expect(r.byText('Centre on the scan').title).toContain(why);
      expect(r.detail()).toContain(why);
    }
    expect(r.state.poses).toEqual([]);
    r.rowOf(4).fire('click');
    expect(r.byText('Centre on the scan').disabled).toBe(false);
    expect(r.detail()).not.toMatch(/Terrain minus survey|0\.000/);
  });

  it('shows how many of all are listed, filters the markers with the list, and leaves the comparison as it was', () => {
    const r = start();
    const before = JSON.stringify(r.input.comparison);
    expect(r.count()).toBe('7 of 7 checkpoints listed.');
    expect(r.markers().map((m) => m.count)).toEqual([4 * 2 + 1, 0]);
    r.pickList('Terrain', 'outside');
    expect([r.count(), r.lines(), r.markers()[0]!.count]).toEqual(['1 of 7 checkpoints listed.', [5], 0]);
    r.pickList('Terrain', '');
    r.pickList('Order', 'file');
    expect(r.lines()).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(JSON.stringify(r.input.comparison)).toBe(before);
  });

  it('keeps the selection through a new order and clears it when a filter hides it', () => {
    const r = start();
    r.rowOf(2).fire('click');
    r.pickList('Order', 'file');
    expect(r.pressed()).toEqual([2]);
    r.pickList('Terrain', 'missing');
    expect(r.detail()).toContain('No checkpoint selected');
    expect(r.markers()[1]!.count).toBe(0);
  });

  it('moves between rows and pages with the keyboard, on 501 rows', () => {
    const r = start(Array.from({ length: 501 }, (_, i) => row(i + 2, (i % 90) + 0.5, 5, 100 + i / 1000)));
    expect(r.panel().findAll((e) => e.hasClass('olv-checkpoint-row'))).toHaveLength(100);
    expect(r.panel().textContent).toContain('of 6: rows 1 to 100 of 501');
    r.focus();
    expect(doc.active!.ownText).toBe('502');
    expect(r.key('ArrowDown')).toBe(true);
    expect(doc.active!.ownText).toBe('501');
    r.key('PageDown');
    expect(doc.active!.ownText).toBe('401');
    r.key('End');
    expect(doc.active!.ownText).toBe('2');
    expect(r.lines()).toEqual([2]);
    r.key('Home');
    expect(doc.active!.ownText).toBe('502');
    expect(r.panel().findAll((e) => e.hasClass('olv-checkpoint-row') && e.tabIndex === 0)).toHaveLength(1);
    expect(r.key('w')).toBe(false);
  });
});

describe('the pages of the list', () => {
  const PAGES = Array.from({ length: 250 }, (_, i) => row(i + 2, 5, 5, 100));

  it('keeps Next and Previous focusable at the ends, where they do nothing and say why', () => {
    const r = start(PAGES);
    r.pickList('Order', 'file');
    const [next, back] = [r.byText('Next'), r.byText('Previous')];
    const state = () => [back, next].map((b) => [b.disabled, b.attrs['aria-disabled']]);
    expect(state()).toEqual([[false, 'true'], [false, 'false']]);
    expect(back.title).toBe('This is the first page');
    next.fire('click');
    next.fire('click');
    expect(state()).toEqual([[false, 'false'], [false, 'true']]);
    expect(next.title).toBe('This is the last page');
    expect(r.lines()).toHaveLength(50);
    next.fire('click');
    expect(r.lines()[0]).toBe(202);
    back.fire('click');
    back.fire('click');
    back.fire('click');
    expect(r.lines()[0]).toBe(2);
    expect(state()).toEqual([[false, 'true'], [false, 'false']]);
  });

  it('holds one page of the largest file a comparison accepts, and reaches its last row', () => {
    const r = start(Array.from({ length: MAX_CHECKPOINT_ROWS }, (_, i) => row(i + 2, (i % 90) + 0.5, 5, 100 + (i % 1000) / 1000)));
    expect(r.count()).toBe('100,000 of 100,000 checkpoints listed.');
    expect(r.panel().findAll((e) => e.tagName === 'tr')).toHaveLength(101);
    expect(r.markers()[0]!.count).toBe(2 * MAX_CHECKPOINT_ROWS);
    r.pickList('Order', 'file');
    r.focus();
    r.key('End');
    expect(doc.active!.ownText).toBe('100001');
    expect(r.panel().textContent).toContain('of 1,000: rows 99,901 to 100,000 of 100,000');
    r.pickList('Tolerance', 'past');
    // Rows 151 to 999 of each thousand are more than 0.15 below the survey.
    expect(r.count()).toBe('84,900 of 100,000 checkpoints listed.');
  });
});

describe('in Walk and Fly', () => {
  it.each(['walk', 'fly'])('turns the view to the marker from where the camera stands in %s', (mode) => {
    const r = start();
    r.state.mode = mode;
    r.rowOf(8).fire('click');
    const [pose] = r.state.poses;
    expect(pose!.position).toEqual([0, 0, 100]);
    expect(pose!.target.map((v) => Number(v.toFixed(3)))).toEqual([-5, -5, 4.8]);
  });
});

describe('from the scan to the list', () => {
  it('selects the row of a marker, on its page, without moving the view', () => {
    const r = start([...Array.from({ length: 300 }, (_, i) => row(i + 2, 5, 5, 101)), row(900, 65, 25, 100)]);
    expect(r.lines()).not.toContain(900);
    r.canvas.press(650, 750);
    expect(r.pressed()).toEqual([900]);
    expect(r.state.poses).toEqual([]);
    expect(r.markers()[1]!.count).toBe(2);
  });

  it('offers the checkpoints at one place with their lines, and selects the one chosen', () => {
    const r = start();
    r.canvas.press(450, 550);
    const offered = r.byLabel('Checkpoints at this place');
    expect(offered.hidden).toBe(false);
    expect(offered.children.map((c) => c.ownText)).toEqual(['2 checkpoints are at this place. Choose one.', expect.stringMatching(/^Line 7, TWICE, -0\.2/), expect.stringMatching(/^Line 8, TWICE, \+0\.2/), 'Cancel']);
    expect(r.pressed()).toEqual([]);
    offered.children[2]!.fire('click');
    expect(r.pressed()).toEqual([8]);
    expect(offered.hidden).toBe(true);
    expect(doc.active!.ownText).toBe('8');
  });

  it('Escape puts away what is offered, then closes the review and goes no further', () => {
    const r = start();
    let passed = 0;
    const escape = (): void => { r.panel().fire('keydown', { key: 'Escape', target: doc.active, stopPropagation: () => { passed--; } }); passed++; };
    r.canvas.press(450, 550);
    escape();
    expect(r.byLabel('Checkpoints at this place').hidden).toBe(true);
    expect(doc.active!.hasClass('olv-checkpoint-row')).toBe(true);
    escape();
    expect(r.panel()).toBeFalsy();
    expect(doc.active).toBe(r.opener);
    expect(r.scene).toHaveLength(0);
    expect(passed).toBe(0);
  });

  it('leaves a drag, a press for a tool, and a press on no marker alone', () => {
    const r = start();
    r.canvas.press(250, 950, [262, 950]);
    r.canvas.press(600, 600);
    r.state.tool = true;
    r.canvas.press(250, 950);
    expect(r.pressed()).toEqual([]);
    r.state.tool = false;
    r.canvas.press(250, 950);
    expect(r.pressed()).toEqual([3]);
  });

  it('takes a touch from twice as far as a mouse click', () => {
    const r = start();
    // The marker of line 3 is at (250, 950).
    r.canvas.press(270, 950);
    expect(r.pressed()).toEqual([]);
    r.canvas.press(270, 950, [270, 950], 'touch');
    expect(r.pressed()).toEqual([3]);
    r.byText('Clear selection').fire('click');
    r.canvas.press(276, 950, [276, 950], 'touch');
    expect(r.pressed()).toEqual([]);
  });

  it('gives a checkpoint on a cell outside the selected area a ring and no difference', () => {
    const selection = new Uint8Array(100).fill(1);
    selection[2] = 0;
    const r = start(FEW, { comparison: compareCheckpoints({ ...GRID, selection }, O, FEW, 0.15, 'unknown') });
    r.canvas.press(250, 950);
    expect(r.pressed()).toEqual([3]);
    expect(r.markers()[1]!.count).toBe(1);
    expect(r.detail()).toContain('the cell has no height, so there is no difference');
    expect(r.detail()).not.toMatch(/Terrain minus survey|0\.500/);
    expect(r.rowOf(3).parent!.parent!.textContent).toBe('3 P3 No height in the cell');
  });

  it('reaches a marker from the keyboard: the one nearest the centre of the view', () => {
    const r = start([row(2, 5, 5), row(3, 65, 45), row(4, 95, 95)]);
    r.byText('Select the marker nearest the view centre').fire('click');
    expect(r.pressed()).toEqual([3]);
    expect(doc.active!.ownText).toBe('3');
    r.pickList('Terrain', 'outside');
    r.byText('Select the marker nearest the view centre').fire('click');
    expect(r.byLabel('Marker pick').textContent).toBe('No marker is in view.');
  });

  it('hides and shows the markers from the panel and from Created layers, and picks none while hidden', () => {
    const r = start();
    const entry = overlayRegistry.available().find((e) => e.id === 'checkpoints')!;
    expect(entry.get()).toBe(true);
    entry.set(false);
    expect(r.scene).toHaveLength(0);
    expect((r.byLabel('Show markers on the scan') as unknown as { checked: boolean }).checked).toBe(false);
    expect(r.byText('Select the marker nearest the view centre').disabled).toBe(true);
    r.canvas.press(250, 950);
    expect(r.pressed()).toEqual([]);
    entry.set(true);
    expect(r.scene).toHaveLength(1);
  });
});

describe('what ends a review', () => {
  const gone = (r: ReturnType<typeof start>): void => {
    expect(r.panel()).toBeUndefined();
    expect(r.scene).toHaveLength(0);
    expect(r.canvas.count()).toBe(0);
    expect([r.state.changes.size, r.state.frames.size]).toEqual([0, 0]);
    expect(overlayRegistry.available().some((e) => e.id === 'checkpoints')).toBe(false);
  };

  it.each([
    ['the result changed', (r: ReturnType<typeof start>) => { r.state.stale = true; for (const f of [...r.state.changes]) f(); }],
    ['a frame is drawn over another terrain', (r: ReturnType<typeof start>) => { r.state.stale = true; for (const f of [...r.state.frames]) f(); }],
    ['a marker is pressed over another terrain', (r: ReturnType<typeof start>) => { r.state.stale = true; r.canvas.press(250, 950); }],
    ['a row is selected over another terrain', (r: ReturnType<typeof start>) => { r.state.stale = true; r.rowOf(2).fire('click'); }],
    ['the scan, its classes or its coordinate system changed', () => { invalidateCheckpointReview(); }],
  ])('removes the panel and the markers and says why when %s', (_, change) => {
    const r = start();
    change(r);
    gone(r);
    expect(r.state.toasts).toEqual([REVIEW_ENDED]);
  });

  it('keeps the review while the terrain stays', () => {
    const r = start();
    for (const f of [...r.state.changes, ...r.state.frames]) f();
    expect(r.scene).toHaveLength(1);
  });

  it('frees its geometry and gives the focus back when closed', () => {
    const r = start();
    let freed = 0;
    for (const o of r.scene[0]!.children as Array<Sprite | LineSegments>) o.geometry.addEventListener('dispose', () => { freed++; });
    r.focus();
    r.byText('Close').fire('click');
    gone(r);
    expect(freed).toBe(4);
    expect(doc.active).toBe(r.opener);
    expect(r.state.toasts).toEqual([]);
  });

  it('keeps the filters and the selection of the comparison it shows, and replaces the review of another', () => {
    const r = start();
    r.pickList('Terrain', 'measured');
    r.rowOf(2).fire('click');
    showCheckpointReview(r.input);
    expect([r.pressed(), r.count()]).toEqual([[2], '4 of 7 checkpoints listed.']);
    const other = { ...r.input, comparison: compareCheckpoints(GRID, O, [row(40, 5, 5)], null, 'unknown') };
    showCheckpointReview(other);
    expect(r.lines()).toEqual([40]);
    expect(r.scene).toHaveLength(1);
  });

  it('returns to the settings from the selected row, and only while the terrain stays', () => {
    const r = start();
    r.rowOf(8).fire('click');
    r.byText('Back to the comparison').fire('click');
    expect(r.state.reopened[0]!.ownText).toBe('8');
    expect(reopenCheckpointSettings()).toBe(true);
    r.state.stale = true;
    expect(reopenCheckpointSettings()).toBe(false);
    gone(r);
  });
});

describe('without a verified position or a view', () => {
  it('lists every checkpoint, draws nothing, and gives the reason on each control that needs the scan', () => {
    for (const over of [{ unplaced: 'Markers are not drawn: no coordinate system.' }, { host: null }] as Array<Partial<CheckpointReviewInput>>) {
      const r = start(FEW, over);
      r.rowOf(2).fire('click');
      expect(r.scene).toHaveLength(0);
      expect(r.pressed()).toEqual([2]);
      for (const b of [r.byText('Centre on the scan'), r.byText('Select the marker nearest the view centre')]) {
        expect(b.disabled).toBe(true);
        expect(b.title).toMatch(/^Markers are not drawn: /);
      }
      endCheckpointReview();
    }
  });
});
