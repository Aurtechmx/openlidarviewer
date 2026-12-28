/**
 * navBarWiringStandardView.test.ts — the compass and the NavBar view buttons
 * share ONE standard-view path (spec 1.4), so Plan View reacts the same to a
 * compass face click as to a NavBar view button: a non-top view leaves plan
 * mode, a top view keeps it, with exactly one viewer call and no recursion.
 */

import { describe, it, expect } from 'vitest';
import { createNavBarWiring } from '../src/ui/navBarWiring';
import type { NavBar } from '../src/ui/NavBar';
import type { Viewer } from '../src/render/Viewer';

function setup() {
  const calls: string[] = [];
  const viewer = {
    navMode: 'orbit', orthographic: false, handPanEnabled: true,
    setStandardView(view: string) { calls.push(`view:${view}`); this.navMode = 'orbit'; return true; },
    setOrthographic(on: boolean) { calls.push(`ortho:${on}`); this.orthographic = on; },
    setMode(mode: string) { calls.push(`mode:${mode}`); this.navMode = mode; },
    // The ViewCube's turn-in-place: keeps pivot and distance, so it never refits.
    orientView(dir: readonly number[]) { calls.push(`orient:${dir.map((d) => Math.round(d * 100) / 100).join(',')}`); this.navMode = 'orbit'; return true; },
    frameAll() { calls.push('frameAll'); },
    frameExtent(min: readonly number[], max: readonly number[]) { calls.push(`extent:${min.join(',')}:${max.join(',')}`); },
    setCameraPreset(name: string, extent?: { min: readonly number[]; max: readonly number[] }) { calls.push(extent ? `preset:${name}:${extent.min.join(',')}:${extent.max.join(',')}` : `preset:${name}`); return true; },
  };
  const planStates: boolean[] = [];
  const orthoChip: boolean[] = [];
  const bar = { setPlanActive: (on: boolean) => planStates.push(on), setOrthographicActive: (on: boolean) => orthoChip.push(on) };
  const pending: (() => void)[] = [];
  const captured: unknown[] = [];
  const wiring = createNavBarWiring({
    getViewer: () => viewer as unknown as Viewer,
    getNavBar: () => bar as unknown as NavBar,
    toast: () => {},
    defer: (fn) => { pending.push(fn); },
    capture: (event) => { captured.push(event); },
  });
  const settle = (): void => { for (const fn of pending.splice(0)) fn(); };
  return { wiring, viewer, captured, calls, planStates, orthoChip, settle };
}

describe('standard view while Plan View is on', () => {
  it('a non-top view (compass face or NavBar button) exits plan mode once', async () => {
    const { wiring, calls, planStates, settle } = setup();
    await wiring.togglePlanView();
    settle();
    expect(planStates.at(-1)).toBe(true);
    calls.length = 0;
    wiring.callbacks.onStandardView('back');
    settle();
    expect(calls.filter((c) => c.startsWith('view:'))).toEqual(['view:back']);
    expect(planStates.at(-1)).toBe(false);
    expect(planStates.filter((s) => !s)).toHaveLength(1);
  });

  it('the top view keeps plan mode', async () => {
    const { wiring, planStates, settle } = setup();
    await wiring.togglePlanView();
    settle();
    wiring.callbacks.onStandardView('top');
    settle();
    expect(planStates.at(-1)).toBe(true);
  });
});

describe('ViewCube clicks', () => {
  it('a cube face turns in place (orientView) instead of refitting (setStandardView): no zoom reset', () => {
    const { wiring, calls } = setup();
    wiring.callbacks.onStandardView('front', { dir: [0, 1, 0] });
    expect(calls).toEqual(['orient:0,1,0']);
    // A NavBar / palette view button still refits.
    wiring.callbacks.onStandardView('front');
    expect(calls.at(-1)).toBe('view:front');
  });

  it('a cube face keeps Plan View in sync: Top keeps it, another face leaves it', async () => {
    const { wiring, planStates, settle } = setup();
    await wiring.togglePlanView();
    settle();
    wiring.callbacks.onStandardView('top', { dir: [0, 0.02, 1] });
    settle();
    expect(planStates.at(-1)).toBe(true);
    wiring.callbacks.onStandardView('left', { dir: [1, 0, 0] });
    settle();
    expect(planStates.at(-1)).toBe(false);
  });

  it('an edge or corner turns in place and drops Plan View, so its chip cannot stay on', async () => {
    const { wiring, calls, planStates, settle } = setup();
    await wiring.togglePlanView();
    settle();
    expect(planStates.at(-1)).toBe(true);
    calls.length = 0;
    wiring.onOrientView([0.58, 0.58, 0.58]);
    settle();
    expect(calls.filter((c) => c.startsWith('orient:'))).toEqual(['orient:0.58,0.58,0.58']);
    expect(calls.some((c) => c.startsWith('view:'))).toBe(false);
    expect(planStates.at(-1)).toBe(false);
  });

  it('an edge or corner before Plan View was ever used loads nothing and still turns', () => {
    const { wiring, calls, planStates } = setup();
    wiring.onOrientView([0, 0.7, 0.7]);
    expect(calls).toEqual(['orient:0,0.7,0.7']);
    expect(planStates).toEqual([]);
  });
});

describe('palette and shortcut routes while Plan View is on', () => {
  async function inPlan() {
    const t = setup();
    await t.wiring.togglePlanView();
    t.settle();
    expect(t.planStates.at(-1)).toBe(true);
    t.calls.length = 0;
    return t;
  }

  it('showStandardView leaves plan mode with one camera call', async () => {
    const { wiring, calls, planStates, settle } = await inPlan();
    expect(wiring.showStandardView('front')).toBe(true);
    settle();
    expect(calls.filter((c) => c.startsWith('view:'))).toEqual(['view:front']);
    expect(planStates.at(-1)).toBe(false);
    // The camera call is all: no restore of the pre-plan view follows.
    expect(calls).toEqual(['view:front']);
  });

  it('showStandardView to top keeps plan mode', async () => {
    const { wiring, planStates, settle } = await inPlan();
    wiring.showStandardView('top');
    settle();
    expect(planStates.at(-1)).toBe(true);
  });

  it('setOrthographic(false) leaves plan mode and the Ortho chip follows the viewer', async () => {
    const { wiring, viewer, planStates, orthoChip, settle } = await inPlan();
    expect(wiring.setOrthographic(false)).toBe(true);
    settle();
    expect(viewer.orthographic).toBe(false);
    expect(planStates.at(-1)).toBe(false);
    expect(orthoChip.at(-1)).toBe(false);
  });

  it('a rapid repeat leaves plan mode once and ends on the last projection', async () => {
    const { wiring, viewer, planStates, orthoChip, settle } = await inPlan();
    wiring.setOrthographic(false);
    wiring.setOrthographic(true);
    settle();
    expect(planStates.filter((s) => !s)).toHaveLength(1);
    expect(planStates.at(-1)).toBe(false);
    expect(viewer.orthographic).toBe(true);
    expect(orthoChip.at(-1)).toBe(true);
  });

  it('a standard view before the entry lands cancels it and nothing lights late', async () => {
    const { wiring, calls, planStates, orthoChip, viewer, settle } = setup();
    await wiring.togglePlanView();
    wiring.showStandardView('front');
    settle();
    expect(planStates.includes(true)).toBe(false);
    // The entry's projection is put back, and the chip says so.
    expect(viewer.orthographic).toBe(false);
    expect(orthoChip.at(-1)).toBe(false);
    expect(calls.filter((c) => c.startsWith('mode:'))).toEqual([]);
  });

  it('framing a box keeps plan mode looking straight down at that box', async () => {
    const a = await inPlan();
    a.wiring.frameBox([0, 0, 5], [10, 20, 5]);
    a.settle();
    expect(a.calls).toEqual(['preset:top:0,0,5:10,20,5']);
    expect(a.planStates.at(-1)).toBe(true);
  });

  it('framing a box outside plan mode takes the oblique fit', () => {
    const t = setup();
    t.wiring.frameBox([0, 0, 5], [10, 20, 5]);
    expect(t.calls).toEqual(['extent:0,0,5:10,20,5']);
    expect(t.planStates.includes(true)).toBe(false);
  });

  it('frame all, from the bar, the palette or the R key, leaves plan mode', async () => {
    const a = await inPlan();
    a.wiring.frameAll();
    // Plan mode hands the drag back to the mode before it (orbit here).
    expect(a.calls).toEqual(['frameAll', 'mode:orbit']);
    expect(a.planStates.at(-1)).toBe(false);

    const b = await inPlan();
    b.wiring.callbacks.onReset();
    expect(b.planStates.at(-1)).toBe(false);

    const c = await inPlan();
    // The viewer already framed on R; the note moves no camera, it only ends
    // plan mode and puts back the mode before it.
    c.wiring.noteFrameAll();
    expect(c.calls).toEqual(['mode:orbit']);
    expect(c.planStates.at(-1)).toBe(false);
  });

  it('a camera preset shortcut tells plan mode', async () => {
    const { wiring, calls, planStates } = await inPlan();
    expect(wiring.applyCameraPreset('oblique')).toBe(true);
    expect(calls).toEqual(['preset:oblique', 'mode:orbit']);
    expect(planStates.at(-1)).toBe(false);
  });

  it('a saved-view restore drops plan mode without moving the camera again', async () => {
    const { wiring, viewer, calls, planStates, orthoChip } = await inPlan();
    wiring.restoreCamera(() => { calls.push('restore'); viewer.orthographic = false; });
    expect(calls).toEqual(['restore']);
    expect(planStates.at(-1)).toBe(false);
    expect(orthoChip.at(-1)).toBe(false);
  });

  it('a saved view that was not used leaves plan mode as it is', async () => {
    const { wiring, planStates, orthoChip } = await inPlan();
    const before = [planStates.length, orthoChip.length];
    wiring.restoreCamera(() => false);
    expect([planStates.length, orthoChip.length]).toEqual(before);
  });

  it('routes before Plan View was ever used load nothing and still move the camera', () => {
    const { wiring, calls, planStates } = setup();
    wiring.showStandardView('front');
    wiring.setOrthographic(true);
    wiring.frameAll();
    expect(calls).toEqual(['view:front', 'ortho:true', 'frameAll']);
    expect(planStates).toEqual([]);
  });
});

describe('the workflow recording hears camera presses', () => {
  it('records Frame all from the bar and from the R key', () => {
    const { wiring, captured } = setup();
    wiring.callbacks.onReset();
    wiring.noteFrameAll();
    expect(captured).toEqual([{ type: 'frame-all' }, { type: 'frame-all' }]);
  });

  it('records a preset from the bar', () => {
    const { wiring, captured } = setup();
    wiring.callbacks.onCameraPreset('top');
    expect(captured).toEqual([{ type: 'camera-preset', name: 'top' }]);
  });

  it('records nothing when replay calls the shared route', () => {
    const { wiring, captured } = setup();
    wiring.frameAll();
    wiring.applyCameraPreset('top');
    expect(captured).toEqual([]);
  });
});

describe('the canvas menu', () => {
  it('records Frame all and the preset through the bar route', () => {
    const { wiring, viewer, captured } = setup();
    const menu = wiring.sceneMenuView(viewer as unknown as Viewer);
    menu.frameAll();
    menu.setCameraPreset('oblique');
    expect(captured).toEqual([{ type: 'frame-all' }, { type: 'camera-preset', name: 'oblique' }]);
  });
});
