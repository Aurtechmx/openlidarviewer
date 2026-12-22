/**
 * lassoVolumeEase.test.ts
 *
 * The lasso volume, made quicker to read and to retry:
 *   - the result toast leads with one short line, and Details shows the full
 *     breakdown; Measure again (or Top view, after an oblique draw) re-arms;
 *   - the arm hint says how to finish and stop on desktop and on touch, and
 *     names the selection basis, as the pill does;
 *   - a tap or a tiny scribble says the shape is too small and stays armed;
 *   - a stroke that crosses itself is flagged while drawing;
 *   - the drawn ring is thinned in screen space before it is measured.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import {
  LassoVolumeTool,
  lassoArmText,
  lassoPillLabel,
  lassoShapeProblemText,
  lassoVolumeBriefText,
  showLassoResult,
  simplifyLasso,
  type LassoPoint,
} from '../src/ui/LassoVolumeTool';

const parts = {
  headline: 'Volume · fill 1,200 m³ · cut 15 m³ · net 1,185 m³ (area-weighted grid) · cut-fill cross-check fill 1,190 m³ · cut 14 m³ · net 1,176 m³',
  brief: 'Lasso volume: fill 1,200 m³ · cut 15 m³ · net 1,185 m³ · area-weighted grid, exploratory volume preview',
  footprintAreaM2: 1234.5,
  selectedCount: 48210,
  budgetCaption: ' · sampled 40%',
  crsCaveat: ' · heights assumed in the horizontal unit (vertical unit not declared)',
  clause: 'all depths along the ray',
  suffix: ' · Stockpile: 1,200 m³ · exploratory volume preview · 98% footprint support',
};

describe('the short result line', () => {
  it('keeps the figures, the caveats and the not-survey-grade line, and drops the breakdown', () => {
    const t = lassoVolumeBriefText(parts);
    expect(t).toBe(
      'Lasso volume: fill 1,200 m³ · cut 15 m³ · net 1,185 m³ · area-weighted grid, exploratory volume preview. ' +
      'Footprint 1,234.5 m² · 48,210 points · sampled 40% · heights assumed in the horizontal unit (vertical unit not declared) · all depths along the ray. ' +
      'Estimate from the point cloud, not survey-grade.',
    );
    expect(t).not.toContain('cross-check');
    expect(t).not.toContain('Stockpile:');
  });

  it('falls back to the headline without the stockpile chunk', () => {
    expect(lassoVolumeBriefText({ ...parts, brief: undefined, headline: 'Volume · net 10 m³' })).toMatch(/^Volume · net 10 m³\. Footprint/);
  });

  it('keeps the selection-outline note', () => {
    expect(lassoVolumeBriefText({ ...parts, hullFootprint: true })).toContain('Footprint 1,234.5 m² from the selection outline');
  });
});

describe('the result toast', () => {
  it('offers Save, Details and Measure again; Details shows the full breakdown with Save', () => {
    const show = vi.fn();
    const save = vi.fn();
    const again = vi.fn();
    showLassoResult(show, parts, { save, again });
    const [text, actions] = show.mock.calls[0];
    expect(text).toBe(lassoVolumeBriefText(parts));
    expect(actions.map((a: { label: string }) => a.label)).toEqual(['Save to session', 'Details', 'Measure again']);
    actions[1].onClick();
    const [full, fullActions] = show.mock.calls[1];
    expect(full).toContain('cut-fill cross-check');
    expect(full).toContain('Stockpile:');
    expect(fullActions.map((a: { label: string }) => a.label)).toEqual(['Save to session']);
    actions[2].onClick();
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('offers Top view after an oblique draw, and no Save when saving is refused', () => {
    const show = vi.fn();
    const topView = vi.fn();
    showLassoResult(show, parts, { again: vi.fn(), topView });
    const actions = show.mock.calls[0][1];
    expect(actions.map((a: { label: string }) => a.label)).toEqual(['Details', 'Top view']);
    actions[1].onClick();
    expect(topView).toHaveBeenCalledTimes(1);
  });
});

describe('coordinates too coarse for the volume', () => {
  const unresolved = 'not resolved: this file stores 32-bit coordinates about 0.5 m apart, too coarse for this figure; open a version with 64-bit or scaled integer coordinates to measure it';

  it('gives the reason and no figure, and offers no Details', () => {
    const show = vi.fn();
    showLassoResult(show, { ...parts, unresolved }, { save: vi.fn(), again: vi.fn() });
    const [text, actions] = show.mock.calls[0];
    expect(text).toBe(`Lasso volume ${unresolved}. 48,210 points · sampled 40% · all depths along the ray.`);
    expect(text).not.toMatch(/m³|m²/);
    expect(actions.map((a: { label: string }) => a.label)).toEqual(['Save to session', 'Measure again']);
  });

  it('states the oblique view that the Top view button is for', () => {
    const show = vi.fn();
    const obliqueClause = ' · drawn in an oblique view (45° from straight down): raised points can fall outside the footprint, so draw in plan view for this volume';
    showLassoResult(show, { ...parts, unresolved, obliqueClause }, { again: vi.fn(), topView: vi.fn() });
    const [text, actions] = show.mock.calls[0];
    expect(text).toBe(`Lasso volume ${unresolved}. 48,210 points · sampled 40% · all depths along the ray${obliqueClause}.`);
    expect(actions.map((a: { label: string }) => a.label)).toEqual(['Top view']);
  });

  it('keeps the figures when the coordinates are fine enough', () => {
    expect(lassoVolumeBriefText({ ...parts, unresolved: null })).toBe(lassoVolumeBriefText(parts));
  });
});

describe('arm hint and pill', () => {
  it('desktop: how to finish and cancel, and the basis', () => {
    expect(lassoArmText('through-surfaces', false)).toBe('Lasso volume: drag around the area, release to measure. Esc cancels. Measures all depths along the ray.');
    expect(lassoArmText('occluded-excluded', false)).toContain('Measures visible surfaces, where they can be told apart.');
  });
  it('touch: one finger, lift, Cancel', () => {
    expect(lassoArmText('through-surfaces', true)).toBe('Lasso volume: drag one finger around the area, lift to measure. Tap Cancel to stop. Measures all depths along the ray.');
  });
  it('the pill names the basis', () => {
    expect(lassoPillLabel('through-surfaces')).toBe('Lasso volume, all depths: drag around the area');
    expect(lassoPillLabel('occluded-excluded')).toBe('Lasso volume, visible surfaces: drag around the area');
  });
  it('shape problems read plainly', () => {
    expect(lassoShapeProblemText('too-small')).toBe('Shape too small: drag around the area you want to measure.');
    expect(lassoShapeProblemText('crosses')).toBe('Line crosses itself, so the volume will use the selection outline.');
  });
});

describe('simplifyLasso', () => {
  const circle = (n: number, r = 100): LassoPoint[] =>
    Array.from({ length: n }, (_, i) => ({ x: 200 + r * Math.cos((2 * Math.PI * i) / n), y: 200 + r * Math.sin((2 * Math.PI * i) / n) }));
  const area = (p: readonly LassoPoint[]): number => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;

  it('thins a 300-sample freehand ring to tens of vertices, area within 1%', () => {
    const ring = circle(300);
    const out = simplifyLasso(ring);
    expect(out.length).toBeLessThan(60);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(Math.abs(area(out) - area(ring)) / area(ring)).toBeLessThan(0.01);
  });

  it('keeps a ring it cannot thin, and never returns fewer than 3 points', () => {
    const tri = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }];
    expect(simplifyLasso(tri)).toEqual(tri);
    const sliver = [{ x: 0, y: 0 }, { x: 50, y: 0.5 }, { x: 100, y: 0 }, { x: 50, y: 0.4 }];
    expect(simplifyLasso(sliver).length).toBeGreaterThanOrEqual(3);
  });
});

// ── The tool itself, on a small recording DOM ────────────────────────────────

type Handler = (e?: unknown) => void;
class FakeEl {
  readonly children: FakeEl[] = [];
  readonly attrs: Record<string, string> = {};
  parentElement: FakeEl | null = null;
  private readonly _l: Record<string, Handler[]> = {};
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  append(...kids: FakeEl[]): void { for (const k of kids) { this.children.push(k); k.parentElement = this; } }
  remove(): void { const p = this.parentElement; if (p) p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; }
  addEventListener(t: string, h: Handler): void { (this._l[t] ??= []).push(h); }
  removeEventListener(t: string, h: Handler): void { const l = this._l[t]; if (l) l.splice(l.indexOf(h), 1); }
  fire(t: string, e?: unknown): void { for (const h of [...(this._l[t] ?? [])]) h(e); }
  setPointerCapture(): void {}
  hasPointerCapture(): boolean { return false; }
  releasePointerCapture(): void {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    documentElement: new FakeEl('html'),
  };
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = () => ({ getPropertyValue: () => '' });
  (globalThis as unknown as { window: unknown }).window = { addEventListener() {}, removeEventListener() {} };
});

afterEach(() => { vi.restoreAllMocks(); });

function armed(opts: { checkCrossing?: boolean } = {}) {
  const canvas = new FakeEl('canvas');
  new FakeEl('div').append(canvas);
  const onCommit = vi.fn();
  const onShapeProblem = vi.fn();
  const tool = new LassoVolumeTool(canvas as unknown as HTMLCanvasElement, { onCommit, onShapeProblem, ...opts });
  tool.enable();
  const svg = canvas.parentElement!.children.find((c) => c.tagName === 'svg')!;
  const ev = (x: number, y: number) => ({ pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, preventDefault() {} });
  const stroke = (pts: ReadonlyArray<readonly [number, number]>): void => {
    svg.fire('pointerdown', ev(...pts[0]));
    for (const p of pts.slice(1)) svg.fire('pointermove', ev(...p));
    svg.fire('pointerup', ev(...pts[pts.length - 1]));
  };
  return { tool, svg, onCommit, onShapeProblem, stroke, ev };
}

describe('LassoVolumeTool feedback', () => {
  it('a tap says the shape is too small and stays armed', () => {
    const t = armed();
    t.stroke([[100, 100]]);
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.onShapeProblem).toHaveBeenCalledWith('too-small');
    expect(t.tool.enabled).toBe(true);
  });

  it('a tiny scribble is too small too', () => {
    const t = armed();
    t.stroke([[100, 100], [104, 100], [104, 104], [100, 104], [101, 101]]);
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.onShapeProblem).toHaveBeenCalledWith('too-small');
  });

  it('a real shape still commits', () => {
    const t = armed();
    t.stroke([[100, 100], [200, 100], [200, 200], [100, 200]]);
    expect(t.onCommit).toHaveBeenCalledTimes(1);
    expect(t.onShapeProblem).not.toHaveBeenCalled();
  });

  it('draws a start marker big enough to see under a finger', () => {
    const t = armed();
    t.svg.fire('pointerdown', t.ev(100, 100));
    const marker = t.svg.children.find((c) => c.tagName === 'circle')!;
    expect(Number(marker.attrs.r)).toBeGreaterThanOrEqual(12);
    expect(marker.attrs.cx).toBe('100');
  });

  it('fills the start marker when the pointer comes back near the start', () => {
    const t = armed();
    t.svg.fire('pointerdown', t.ev(100, 100));
    for (const [x, y] of [[200, 100], [200, 200], [110, 108]] as const) t.svg.fire('pointermove', t.ev(x, y));
    const marker = t.svg.children.find((c) => c.tagName === 'circle')!;
    expect(marker.attrs.class).toContain('olv-lasso-start-closing');
  });

  it('flags a stroke that crosses itself once, while drawing, when asked to', () => {
    const t = armed({ checkCrossing: true });
    t.svg.fire('pointerdown', t.ev(100, 100));
    for (const [x, y] of [[200, 200], [200, 100], [100, 200], [90, 210]] as const) t.svg.fire('pointermove', t.ev(x, y));
    expect(t.onShapeProblem).toHaveBeenCalledTimes(1);
    expect(t.onShapeProblem).toHaveBeenCalledWith('crosses');
    expect(t.svg.attrs.class).toContain('olv-lasso-crossing');
    t.svg.fire('pointerup', t.ev(90, 210));
    // Still measured: a crossed ring falls back to the selection outline.
    expect(t.onCommit).toHaveBeenCalledTimes(1);
    expect(t.svg.attrs.class).not.toContain('olv-lasso-crossing');
  });

  it('does not check crossings unless asked (the reclassify lasso)', () => {
    const t = armed();
    t.svg.fire('pointerdown', t.ev(100, 100));
    for (const [x, y] of [[200, 200], [200, 100], [100, 200]] as const) t.svg.fire('pointermove', t.ev(x, y));
    expect(t.onShapeProblem).not.toHaveBeenCalled();
  });
});
