/**
 * activeToolIndicator.test.ts
 *
 * The active-tool pill and the read that feeds it. The pill must mirror the
 * controllers' own state, change at once when the tool or kind changes, show
 * Finish only where the controller can finish, cancel through the same exit Esc
 * uses, show nothing while idle, stay a single instance, keep clipping as a
 * secondary chip rather than an operation, and clear when the scan closes.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { readActiveTool, wireActiveToolIndicator, type ActiveToolViewer } from '../src/app/activeToolStatus';

beforeAll(installLiveFakeDom);

/** A viewer whose modes are exclusive, as `_setToolMode` makes them. */
function fakeViewer(): ActiveToolViewer & { mode: string; kind: string; drafting: boolean; points: number; finished: number; dropped: number; paused: boolean } {
  const v = {
    mode: 'none', kind: 'distance', drafting: false, points: 0, finished: 0, dropped: 0, paused: false,
    get measureMode() { return v.mode === 'measure'; },
    get inspectMode() { return v.mode === 'inspect'; },
    get annotateMode() { return v.mode === 'annotate'; },
    get probeMode() { return v.mode === 'probe'; },
    get toolPaused() { return v.paused; },
    measure: {
      get kind() { return v.kind; },
      get drafting() { return v.drafting; },
      get draftPointCount() { return v.drafting ? v.points : 0; },
      firstVertexForClose: () => (v.drafting && ['polyline', 'area', 'volume', 'profile'].includes(v.kind) ? [0, 0, 0] : null),
      finishCurrent: () => { v.finished++; v.drafting = false; },
      dropDraft: () => { if (!v.drafting) return false; v.drafting = false; v.dropped++; return true; },
    },
    setMeasureMode: (on: boolean) => { v.mode = on ? 'measure' : 'none'; v.drafting = false; v.paused = false; },
    setInspectMode: (on: boolean) => { v.mode = on ? 'inspect' : 'none'; v.paused = false; },
    setAnnotateMode: (on: boolean) => { v.mode = on ? 'annotate' : 'none'; v.paused = false; },
    setProbeMode: (on: boolean) => { v.mode = on ? 'probe' : 'none'; v.paused = false; },
    setToolPaused: (on: boolean) => { if (['measure', 'inspect', 'annotate', 'lasso'].includes(v.mode)) v.paused = on; },
  };
  return v;
}

function harness() {
  const v = fakeViewer();
  let clip = false;
  const mount = new FakeEl('div');
  const hint = new FakeEl('div');
  let observerCb: () => void = () => {};
  const docListeners = new Map<string, () => void>();
  const moveView: boolean[] = [];
  const w = wireActiveToolIndicator({
    onMoveView: (on) => moveView.push(on),
    viewer: () => v,
    clipEnabled: () => clip,
    mount: mount as unknown as HTMLElement,
    watch: [hint as unknown as HTMLElement],
    doc: {
      addEventListener: (t: string, fn: () => void) => docListeners.set(t, fn),
      removeEventListener: (t: string) => docListeners.delete(t),
    } as unknown as Document,
    observe: (cb) => { observerCb = cb; return { observe: () => {}, disconnect: () => { observerCb = () => {}; } }; },
  });
  const pill = (): FakeEl => mount.findAll((e) => e.hasClass('olv-ati'))[0];
  return {
    v, w, mount, pill, docListeners, moveView,
    setClip: (on: boolean) => { clip = on; },
    /** A hint bar mutation: what the controllers do on every state change. */
    mutate: () => observerCb(),
    label: () => pill().findAll((e) => e.hasClass('olv-ati-label'))[0].ownText,
    visible: () => !pill().hasClass('olv-hidden') && !pill().hidden,
    finish: () => pill().findAll((e) => e.hasClass('olv-ati-finish'))[0],
    cancel: () => pill().findAll((e) => e.hasClass('olv-ati-cancel'))[0],
    move: () => pill().findAll((e) => e.hasClass('olv-ati-move'))[0],
    detail: () => pill().findAll((e) => e.hasClass('olv-ati-detail'))[0],
    chips: () => pill().findAll((e) => e.hasClass('olv-ati-chip')).map((c) => c.ownText),
  };
}

describe('telling the hold-Space prompt about Move view', () => {
  it('reports once when the pill starts offering Move view and once when it stops', () => {
    const h = harness();
    expect(h.moveView).toEqual([]);
    h.v.setMeasureMode(true); h.mutate();
    h.mutate();
    expect(h.moveView).toEqual([true]);
    h.v.setMeasureMode(false); h.mutate();
    expect(h.moveView).toEqual([true, false]);
  });

  it('a tool with no pause offers no Move view, so nothing is reported', () => {
    const h = harness();
    h.v.setProbeMode?.(true); h.mutate();
    expect(h.visible()).toBe(true);
    expect(h.moveView).toEqual([]);
  });

  it('disposing a pill that offered Move view reports that it no longer does', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.mutate();
    h.w.dispose();
    expect(h.moveView).toEqual([true, false]);
  });
});

describe('the pill controls', () => {
  it('makes Finish the one go pill and leaves Move view and Cancel quiet, with shared key caps', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.v.drafting = true; h.v.points = 3;
    h.mutate();
    const finish = h.finish();
    expect(finish.hasClass('olv-lt-go')).toBe(true);
    const mark = finish.find((e) => e.hasClass('olv-lt-go-mark'))!;
    expect(mark.attrs['aria-hidden']).toBe('true');
    expect(h.pill().findAll((e) => e.hasClass('olv-lt-go'))).toHaveLength(1);
    expect(h.cancel().hasClass('olv-lt-quiet')).toBe(true);
    expect(h.move().hasClass('olv-lt-quiet')).toBe(true);
    const caps = h.pill().findAll((e) => e.hasClass('olv-ati-key'));
    expect(caps.length).toBe(3);
    expect(caps.every((c) => c.hasClass('olv-key') && c.attrs['aria-hidden'] === 'true')).toBe(true);
  });
});

describe('readActiveTool', () => {
  it('is idle (no mode) while only orbiting', () => {
    expect(readActiveTool({ viewer: fakeViewer(), clipEnabled: false }).mode).toBeNull();
    expect(readActiveTool({ viewer: null, clipEnabled: false }).mode).toBeNull();
  });

  it('names each tool from the controller state', () => {
    const v = fakeViewer();
    v.mode = 'measure';
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.label).toBe('Measuring distance');
    v.kind = 'box';
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.label).toBe('Drawing box');
    v.mode = 'annotate';
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.label).toBe('Adding annotation');
    v.mode = 'inspect';
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.label).toBe('Inspecting points');
  });

  it('offers Finish only for an open polyline or area draft', () => {
    const v = fakeViewer();
    v.mode = 'measure';
    v.kind = 'distance'; v.drafting = true;
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.finish).toBeFalsy();
    v.kind = 'area'; v.drafting = false;
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.finish).toBeFalsy();
    v.drafting = true;
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.finish).toBeTypeOf('function');
    v.kind = 'polyline';
    expect(readActiveTool({ viewer: v, clipEnabled: false }).mode?.finish).toBeTypeOf('function');
  });

  it('does not repeat the clip state, which the state strip carries, and never makes it the active operation', () => {
    const s = readActiveTool({ viewer: fakeViewer(), clipEnabled: true });
    expect(s.mode).toBeNull();
    expect(s.chips).toEqual([]);
  });
});

describe('active-tool pill', () => {
  it('is absent while idle and mirrors the controller once a tool is on', () => {
    const h = harness();
    expect(h.visible()).toBe(false);
    h.v.setMeasureMode(true);
    h.mutate();
    expect(h.visible()).toBe(true);
    expect(h.label()).toBe('Measuring distance');
  });

  it('updates immediately when switching kind or tool', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.mutate();
    h.v.kind = 'box'; h.mutate();
    expect(h.label()).toBe('Drawing box');
    h.v.setAnnotateMode(true); h.mutate();
    expect(h.label()).toBe('Adding annotation');
    expect(h.pill().dataset.tool).toBe('annotate');
    h.v.setInspectMode(true); h.mutate();
    expect(h.label()).toBe('Inspecting points');
  });

  it('Cancel runs the controller exit Esc runs and the pill goes away', () => {
    const h = harness();
    h.v.setAnnotateMode(true); h.mutate();
    h.cancel().fire('click');
    expect(h.v.mode).toBe('none');
    h.mutate();
    expect(h.visible()).toBe(false);
  });

  it('mid-draft, Cancel reads Clear draft and clears it first, then a second press exits, committing nothing', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.v.drafting = true; h.mutate();
    expect(h.cancel().textContent).toContain('Clear draft');
    expect(h.cancel().getAttribute('aria-label')).toBe('Clear draft (Esc)');
    h.cancel().fire('click');
    expect(h.v.dropped).toBe(1);
    expect(h.v.measureMode).toBe(true);
    h.mutate();
    expect(h.cancel().getAttribute('aria-label')).toBe('Cancel measuring area (Esc)');
    h.cancel().fire('click');
    expect(h.v.finished).toBe(0);
    expect(h.v.measureMode).toBe(false);
  });

  it('counts the draft points beside the label, outside the announced status', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.mutate();
    expect(h.detail().hidden).toBe(true);
    h.v.drafting = true; h.v.points = 1; h.mutate();
    expect(h.detail().ownText).toBe('1 point');
    h.v.points = 4; h.mutate();
    expect(h.detail().ownText).toBe('4 points');
    expect(h.label()).toBe('Measuring area');
    const status = h.pill().findAll((e) => e.getAttribute('role') === 'status')[0];
    expect(status.findAll((e) => e.hasClass('olv-ati-detail'))).toHaveLength(0);
  });

  it('Finish shows its Enter key cap and names the key', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.v.drafting = true; h.mutate();
    expect(h.finish().getAttribute('aria-keyshortcuts')).toBe('Enter');
    expect(h.finish().getAttribute('aria-label')).toBe('Finish measuring area (Enter)');
    expect(h.finish().findAll((e) => e.hasClass('olv-ati-key'))[0].dataset.key).toBe('Enter');
  });

  it('Finish is shown only when the controller can finish, and calls it', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.mutate();
    expect(h.finish().hidden).toBe(true);
    h.v.kind = 'polyline'; h.v.drafting = true; h.mutate();
    expect(h.finish().hidden).toBe(false);
    h.finish().fire('click');
    expect(h.v.finished).toBe(1);
    h.mutate();
    expect(h.finish().hidden).toBe(true);
    expect(h.v.measureMode).toBe(true);
  });

  it('labels its buttons and announces through a polite status region', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.mutate();
    const status = h.pill().findAll((e) => e.getAttribute('role') === 'status')[0];
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(h.cancel().getAttribute('aria-label')).toBe('Cancel measuring distance (Esc)');
  });

  it('shows no clip chip beside an active tool: the state strip carries the clip state', () => {
    const h = harness();
    h.setClip(true); h.w.refresh();
    expect(h.visible()).toBe(false);
    h.v.setMeasureMode(true); h.mutate();
    expect(h.chips()).toEqual([]);
    expect(h.label()).toBe('Measuring distance');
  });

  it('stays a single instance across refreshes and re-wiring', () => {
    const h = harness();
    for (let i = 0; i < 4; i++) { h.v.setMeasureMode(i % 2 === 0); h.mutate(); }
    expect(h.mount.findAll((e) => e.hasClass('olv-ati'))).toHaveLength(1);
    wireActiveToolIndicator({
      viewer: () => h.v, clipEnabled: () => false, mount: h.mount as unknown as HTMLElement, watch: [],
      doc: { addEventListener: () => {}, removeEventListener: () => {} } as unknown as Document,
      observe: () => ({ observe: () => {}, disconnect: () => {} }),
    });
    expect(h.mount.findAll((e) => e.hasClass('olv-ati'))).toHaveLength(1);
  });

  it('clears when the scan closes and the tools are reset', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.v.drafting = true; h.setClip(true); h.mutate();
    expect(h.visible()).toBe(true);
    // resetToEmptyState: every tool off, clip cleared.
    h.v.setMeasureMode(false); h.v.setAnnotateMode(false); h.v.setInspectMode(false); h.setClip(false);
    h.mutate();
    expect(h.visible()).toBe(false);
    expect(h.chips()).toEqual([]);
  });

  it('dispose detaches the pill and its document listeners', () => {
    const h = harness();
    expect(h.docListeners.size).toBe(4);
    const cancel = h.cancel();
    h.w.dispose();
    expect(h.docListeners.size).toBe(0);
    expect(cancel.listenerCount('click')).toBe(0);
    expect(h.mount.findAll((e) => e.hasClass('olv-ati'))).toHaveLength(0);
  });

  it('seats the pill invisibly, then reveals it settled on the next frame', () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0; });
    try {
      const h = harness();
      expect(h.pill().hasClass('olv-ati-placing')).toBe(false);
      h.v.setMeasureMode(true); h.mutate();
      // Shown but still being placed: invisible, no glide, no animation yet.
      expect(h.visible()).toBe(true);
      expect(h.pill().hasClass('olv-ati-placing')).toBe(true);
      expect(h.pill().hasClass('olv-ati-settled')).toBe(false);
      expect(frames).toHaveLength(1);
      // A refresh in the same frame does not queue a second reveal.
      h.mutate();
      expect(frames).toHaveLength(1);
      frames.shift()!();
      expect(h.pill().hasClass('olv-ati-placing')).toBe(false);
      expect(h.pill().hasClass('olv-ati-settled')).toBe(true);
      // A kind change while shown is not a new entrance.
      h.v.kind = 'area'; h.mutate();
      expect(frames).toHaveLength(0);
      expect(h.pill().hasClass('olv-ati-settled')).toBe(true);
      // Leaving resets, so the next entrance is placed again before it shows.
      h.v.setMeasureMode(false); h.mutate();
      expect(h.pill().hasClass('olv-ati-settled')).toBe(false);
      h.v.setAnnotateMode(true); h.mutate();
      expect(h.pill().hasClass('olv-ati-placing')).toBe(true);
      // Hiding before the frame cancels the reveal.
      h.v.setAnnotateMode(false); h.mutate();
      expect(frames).toHaveLength(0);
      expect(h.pill().hasClass('olv-ati-placing')).toBe(false);
      h.w.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Move view', () => {
  it.each(['measure', 'inspect', 'annotate'])('pauses %s so the view can move, and resumes it, with a pressed state', (mode) => {
    const h = harness();
    h.v.mode = mode; h.mutate();
    const move = h.move();
    expect(move.hidden).toBe(false);
    expect(move.getAttribute('aria-pressed')).toBe('false');
    move.fire('click');
    expect(h.v.paused).toBe(true);
    h.mutate();
    expect(move.getAttribute('aria-pressed')).toBe('true');
    expect(move.hasClass('is-active')).toBe(true);
    expect(h.label()).toBe('Moving view');
    move.fire('click');
    expect(h.v.paused).toBe(false);
    h.mutate();
    expect(move.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the draft while paused, and leaving the tool turns it off', () => {
    const h = harness();
    h.v.setMeasureMode(true); h.v.kind = 'area'; h.v.drafting = true; h.v.points = 3; h.mutate();
    h.move().fire('click'); h.mutate();
    expect(h.v.drafting).toBe(true);
    expect(h.detail().ownText).toBe('3 points');
    h.v.setMeasureMode(false); h.mutate();
    h.v.setMeasureMode(true); h.mutate();
    expect(h.v.paused).toBe(false);
    expect(h.move().getAttribute('aria-pressed')).toBe('false');
  });

  it('pauses the volume lasso, and not the reclassify lasso the viewer does not own', () => {
    const v = fakeViewer();
    v.mode = 'lasso';
    const lasso = readActiveTool({ viewer: v, lasso: { key: 'lasso', label: 'Lasso volume: draw a shape', cancel: () => {}, pausable: true } }).mode!;
    lasso.setPaused?.(true);
    expect(v.paused).toBe(true);
    expect(readActiveTool({ viewer: v, lasso: { key: 'lasso', label: 'L', cancel: () => {}, pausable: true } }).mode?.paused).toBe(true);
    expect(readActiveTool({ viewer: v, lasso: { key: 'reclassify', label: 'R', cancel: () => {} } }).mode?.setPaused).toBeFalsy();
  });

  it('is not offered for the probe, which leaves navigation live', () => {
    const v = fakeViewer();
    v.mode = 'probe';
    const mode = readActiveTool({ viewer: v }).mode!;
    expect(mode.label).toBe('Reading points on hover');
    expect(mode.setPaused).toBeFalsy();
    mode.cancel();
    expect(v.probeMode).toBe(false);
  });
});

describe('Move view, for annotation on a touch screen', () => {
  it('is offered while annotating, as a toggle that pauses the tool', () => {
    const h = harness();
    h.v.setAnnotateMode(true); h.mutate();
    const btn = h.move();
    expect(btn.hidden).toBe(false);
    expect(btn.textContent).toContain('Move view');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.fire('click');
    expect(h.v.paused).toBe(true);
    // The pressed state shows at once, before the next read confirms it.
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    h.mutate();
    expect(h.move().getAttribute('aria-pressed')).toBe('true');
    h.move().fire('click');
    expect(h.v.paused).toBe(false);
  });

  it('follows a pause that Space set or a tool change cleared', () => {
    const h = harness();
    h.v.setAnnotateMode(true); h.v.paused = true; h.mutate();
    expect(h.move().getAttribute('aria-pressed')).toBe('true');
    h.v.paused = false; h.mutate();
    expect(h.move().getAttribute('aria-pressed')).toBe('false');
  });

  it('is not offered by a viewer that cannot pause', () => {
    const h = harness();
    const v = h.v as { setToolPaused?: unknown };
    delete v.setToolPaused;
    h.v.setAnnotateMode(true); h.mutate();
    expect(h.move().hidden).toBe(true);
  });
});
