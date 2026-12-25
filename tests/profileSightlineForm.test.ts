/** The line-of-sight panel: its fields, run, cancel, refusal, stale result and teardown. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSightlineForm, type SightlineFormPorts } from '../src/ui/profileSightlineForm';
import type { Sightline } from '../src/render/measure/profileSightlineDisplay';
import { SUPPORT_MEASURED, traceVisibility } from '../src/terrain/profileVisibility';
import { FakeEl, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';

const trace = traceVisibility({
  surface: { cols: 3, rows: 1, cellSize: 1, originX: 0, originY: 0, horizontalToMetres: 1, verticalToMetres: 1, heights: new Float32Array([100, 103, 100]), support: new Uint8Array(3).fill(SUPPORT_MEASURED) },
  start: { x: 0.5, y: 0.5, baseM: 100, offsetM: 2 }, end: { x: 2.5, y: 0.5, baseM: 100, offsetM: 2 },
});
const RESULT: Sightline = {
  trace, horizontalToMetres: 1, verticalToMetres: 1, datum: 0, onDatum: true, cellM: 1, limit: null, endLimits: [], notes: [], obstruction: 'bare-earth',
  observer: { surface: 'bare-earth', baseM: 100, offsetM: 2 }, target: { surface: 'bare-earth', baseM: 100, offsetM: 2 },
};
type Answer = Awaited<ReturnType<SightlineFormPorts['run']>>;

function mounted(refusal: string | null = null) {
  const slot = new FakeEl('div');
  const answers: ((a: Answer) => void)[] = [];
  let drop: ((why: string) => void) | null = null;
  const stopWatch = vi.fn();
  const ports = {
    refusal: () => refusal,
    run: vi.fn((_c: Parameters<SightlineFormPorts['run']>[0], _s: AbortSignal) => new Promise<Answer>((r) => { answers.push(r); })),
    draw: vi.fn(),
    units: vi.fn(() => ({ system: 'metric' as 'metric' | 'imperial' })),
    watch: vi.fn((_reason: () => string | null, d: (why: string) => void) => { drop = d; return { check: () => false, stop: stopWatch }; }),
  };
  const form = mountSightlineForm(slot as unknown as HTMLElement, ports);
  const inputs = slot.querySelectorAll('input');
  const selects = slot.querySelectorAll('select');
  return {
    slot, ports, form, inputs, selects, stopWatch,
    button: slot.querySelector('button')!,
    status: slot.querySelector('.olv-sightline-status')!,
    result: slot.querySelector('.olv-sightline-result')!,
    answer: async (a: Answer, i = answers.length - 1) => { answers[i]!(a); await new Promise((r) => { setTimeout(r, 0); }); },
    drop: (why: string) => drop!(why),
  };
}
const ok = (): Answer => ({ sightline: RESULT, stale: () => null });

describe('the line-of-sight panel', () => {
  beforeEach(() => installFakeDom());
  afterEach(() => { uninstallFakeDom(); vi.restoreAllMocks(); });

  it('labels every field, starts on bare earth and says what the model leaves out', () => {
    const f = mounted();
    const labels = f.slot.querySelectorAll('label');
    expect(labels.map((l) => l.textContent)).toEqual(['Observer height (m)', 'Observer stands on', 'Target height (m)', 'Target stands on', 'Obstruction surface']);
    const controls = [f.inputs[0]!, f.selects[0]!, f.inputs[1]!, f.selects[1]!, f.selects[2]!] as unknown as { id: string; value: string }[];
    expect(labels.map((l) => l.getAttribute('for'))).toEqual(controls.map((c) => c.id));
    // The tip is the description; the name is the visible label.
    expect((controls as unknown as FakeEl[]).map((c) => c.getAttribute('aria-label'))).toEqual(labels.map((l) => l.textContent));
    expect(controls.map((c) => c.value)).toEqual(['2', 'bare-earth', '2', 'bare-earth', 'bare-earth']);
    expect(f.slot.textContent).toContain('Earth curvature, refraction and detail smaller than a cell are left out.');
    expect(f.slot.textContent).toContain('Experimental.');
    expect(f.status.getAttribute('role')).toBe('status');
  });

  it('puts the button and the status before the note, so a low dock shows both', () => {
    const f = mounted();
    const at = (c: string): number => f.slot.children.findIndex((k) => (k as FakeEl).className.split(' ').includes(c));
    expect(at('olv-lt-chip')).toBeGreaterThan(0);
    expect(at('olv-sightline-status')).toBe(at('olv-lt-chip') + 1);
    expect(at('olv-sightline-note')).toBeGreaterThan(at('olv-sightline-status'));
    expect(at('olv-sightline-result')).toBeGreaterThan(at('olv-sightline-status'));
  });

  it('says on opening why no line can be read', () => {
    const f = mounted('Run terrain analysis first.');
    expect(f.status.textContent).toBe('Run terrain analysis first.');
    expect(f.status.classList.contains('is-note')).toBe(true);
  });

  it('runs with the chosen values, then states and draws the result', async () => {
    const f = mounted();
    f.inputs[0]!.value = '1.5';
    f.selects[2]!.value = 'top';
    f.button.click();
    expect(f.button.textContent).toBe('Cancel');
    expect(f.ports.run.mock.calls[0]![0]).toEqual({ observerOffsetM: 1.5, targetOffsetM: 2, observerSurface: 'bare-earth', targetSurface: 'bare-earth', obstruction: 'top' });
    await f.answer(ok());
    expect(f.button.textContent).toBe('Check line of sight');
    expect(f.status.textContent).toMatch(/^Blocked\./);
    expect(f.ports.draw).toHaveBeenLastCalledWith(RESULT);
    expect(f.result.textContent).toContain('Blocked, lowest clearance −1.0000 m');
  });

  it('an empty height is not read as 0', () => {
    const f = mounted();
    f.inputs[1]!.value = ' ';
    f.button.click();
    expect(f.ports.run.mock.calls[0]![0].targetOffsetM).toBeNaN();
  });

  it('a second press cancels, and the late answer writes nothing', async () => {
    const f = mounted();
    f.button.click();
    const signal = f.ports.run.mock.calls[0]![1];
    f.button.click();
    expect(signal.aborted).toBe(true);
    expect(f.status.textContent).toBe('Cancelled.');
    await f.answer(ok());
    expect(f.status.textContent).toBe('Cancelled.');
    expect(f.ports.draw).not.toHaveBeenCalled();
  });

  it('a refusal and a failure are stated and draw nothing', async () => {
    const f = mounted();
    f.button.click();
    await f.answer({ refusal: 'An end lies outside the grid.' });
    expect(f.status.textContent).toBe('An end lies outside the grid.');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    f.ports.run.mockImplementationOnce(() => Promise.reject(new Error('x')));
    f.button.click();
    await new Promise((r) => { setTimeout(r, 0); });
    expect(f.status.textContent).toBe('The line of sight could not be read.');
    expect(f.button.textContent).toBe('Check line of sight');
    expect(f.ports.draw).not.toHaveBeenCalled();
  });

  it('a changed setting takes the result down and stops a run', async () => {
    const f = mounted();
    f.selects[0]!.dispatchEvent({ type: 'input' });
    expect(f.status.textContent).toBe('');
    f.button.click();
    await f.answer(ok());
    f.selects[2]!.dispatchEvent({ type: 'input' });
    expect(f.ports.draw).toHaveBeenLastCalledWith(null);
    expect(f.result.textContent).toBe('');
    expect(f.stopWatch).toHaveBeenCalled();
    f.button.click();
    f.inputs[0]!.dispatchEvent({ type: 'input' });
    expect(f.ports.run.mock.calls[1]![1].aborted).toBe(true);
    await f.answer(ok());
    expect(f.ports.draw).toHaveBeenLastCalledWith(null);
  });

  it('a changed input takes the result down with its reason', async () => {
    const f = mounted();
    f.button.click();
    await f.answer(ok());
    f.drop('The line changed.');
    expect(f.status.textContent).toBe('The line of sight was taken down. The line changed.');
    expect(f.ports.draw).toHaveBeenLastCalledWith(null);
    expect(f.result.textContent).toBe('');
  });

  it('prints again in the new unit system', async () => {
    const f = mounted();
    f.button.click();
    await f.answer(ok());
    f.ports.units.mockReturnValue({ system: 'imperial' });
    f.form.refreshUnits();
    expect(f.result.textContent).toContain('−3.2808 ft');
    expect(f.status.textContent).toContain('ft');
  });

  it('closing cancels, clears the drawing and empties the panel', async () => {
    const f = mounted();
    f.button.click();
    await f.answer(ok());
    f.button.click();
    f.form.dispose();
    expect(f.ports.run.mock.calls[1]![1].aborted).toBe(true);
    expect(f.ports.draw).toHaveBeenLastCalledWith(null);
    expect(f.slot.children).toHaveLength(0);
    f.ports.draw.mockClear();
    await f.answer(ok());
    expect(f.ports.draw).not.toHaveBeenCalled();
  });
});
