/**
 * contourLayerCard.test.ts: the Contours in 3D card.
 *
 * Shown, it holds the header with its switch, the drawing of the line styles,
 * the two sliders and the index line choice. Hidden, it is the header alone.
 * Reset is in the layout only while a setting differs from its default. The
 * caveat of a stream that had not all arrived sits under the header in both
 * states.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, vi } from 'vitest';

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { CONTOUR_LAYER_DEFAULTS } from '../src/model/contourLayerStyle';
import { PARTIAL_STREAM_REASON } from '../src/terrain/contour/terrainAssessment';
import type { ContourLayerControls } from '../src/ui/contourLayerCard';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function controlsOf(over: Partial<ContourLayerControls> = {}) {
  const calls = {
    onVisible: vi.fn((next: boolean): boolean | null => next),
    onOpacity: vi.fn((next: number): number | null => next),
    onIndexEmphasis: vi.fn((next: boolean): boolean | null => next),
    onHeightOffset: vi.fn((next: number): number | null => next),
  };
  const controls: ContourLayerControls = {
    visible: true, opacity: 1, indexEmphasis: true, heightOffset: 0, verticalUnitLabel: 'm', ...calls, ...over,
  };
  return { controls, calls };
}

async function mount(over: Partial<ContourLayerControls> = {}) {
  const { mountContourLayerCard } = await import('../src/ui/contourLayerCard');
  const host = new FakeEl('div');
  const { controls, calls } = controlsOf(over);
  const card = mountContourLayerCard(host as unknown as HTMLElement, controls, PARTIAL_STREAM_REASON);
  const one = (cls: string): FakeEl => host.findByClass(cls)[0];
  const hidden = (n: FakeEl): boolean => (n as unknown as { hidden?: boolean }).hidden === true;
  const sliders = () => host.findByClass('olv-analyse-layer-slider').map((row) => ({
    tag: row.findByClass('olv-analyse-layer-tag')[0].textContent,
    value: row.findByClass('olv-analyse-layer-val')[0],
    input: row.children[1] as FakeEl & { value: string },
  }));
  const options = () => host.findByClass('olv-contour3d-option');
  return { host, card, calls, one, hidden, sliders, options };
}

describe('Contours in 3D card, shown', () => {
  it('has the header with a switch named for what it does, reading Shown', async () => {
    const { host, one, hidden } = await mount();
    expect(host.children[0].className).toBe('olv-contour3d-head');
    expect(one('olv-analyse-layer-head').textContent).toBe('Contours in 3D');
    const vis = one('olv-contour3d-switch');
    expect(vis.tagName).toBe('button');
    expect(vis.getAttribute('role')).toBe('switch');
    expect(vis.getAttribute('aria-checked')).toBe('true');
    expect(vis.getAttribute('aria-label')).toBe('Show contours in the 3D scene');
    expect(one('olv-contour3d-switch-word').textContent).toBe('Shown');
    expect(one('olv-contour3d-switch-track').getAttribute('aria-hidden')).toBe('true');
    expect(vis.className.split(' ')).toContain('olv-analyse-layer-toggle');
    expect(hidden(one('olv-contour3d-body'))).toBe(false);
  });

  it('lays the body out in order: drawing, Opacity, Lift, Index lines, Reset', async () => {
    const { one, sliders } = await mount({ opacity: 0.85, heightOffset: 0.15 });
    const body = one('olv-contour3d-body');
    expect(body.children.map((c) => c.className.split(' ').pop())).toEqual([
      'olv-contour-fig', 'olv-contour3d-field', 'olv-contour3d-field', 'olv-contour3d-index', 'olv-contour3d-reset',
    ]);
    const [op, lift] = sliders();
    expect(op.tag).toBe('Opacity');
    expect(op.value.textContent).toBe('85%');
    expect(op.value.className.split(' ')).toContain('olv-lt-fact');
    expect(op.input.getAttribute('aria-label')).toBe('Contour layer opacity');
    expect(op.input.value).toBe('85');
    expect(lift.tag).toBe('Lift');
    expect(lift.value.textContent).toBe('0.15 m');
    expect(lift.input.getAttribute('aria-label')).toBe('Contour layer height offset (display only)');
    expect(body.findByClass('olv-contour3d-hint').map((h) => h.textContent)).toEqual(['on screen only']);
    // Each slider row is the label line first, the slider under it.
    for (const row of body.findByClass('olv-contour3d-field')) {
      expect(row.children[0].className).toBe('olv-contour3d-field-head');
      expect(row.children[1].tagName).toBe('input');
    }
  });

  it('prints a lift with no unit as the bare number', async () => {
    const { sliders } = await mount({ heightOffset: 0.5, verticalUnitLabel: null });
    expect(sliders()[1].value.textContent).toBe('0.5');
  });

  it('offers the index lines as two radios in a labelled, described group', async () => {
    const { host, one, options } = await mount();
    const group = one('olv-contour3d-options');
    expect(group.getAttribute('role')).toBe('radiogroup');
    const label = one('olv-contour3d-index-label');
    expect(label.textContent).toBe('Index lines');
    expect(group.getAttribute('aria-labelledby')).toBe((label as unknown as { id: string }).id);
    const note = one('olv-contour3d-index-note');
    expect(note.textContent).toBe('Emphasise index contours');
    expect(group.getAttribute('aria-describedby')).toBe((note as unknown as { id: string }).id);
    expect(options().map((o) => [o.textContent, o.getAttribute('role'), o.getAttribute('aria-checked')])).toEqual([
      ['Same', 'radio', 'false'],
      ['Bolder', 'radio', 'true'],
    ]);
    // One tab stop: the chosen option.
    expect(options().map((o) => (o as unknown as { tabIndex: number }).tabIndex)).toEqual([-1, 0]);
    expect(host.findByClass('olv-analyse-layer-row')).toHaveLength(1);
  });

  it('choosing an option, by click or by arrow key, sets index emphasis to what the service applied', async () => {
    const { calls, options, host } = await mount();
    options()[0].fire('click');
    expect(calls.onIndexEmphasis).toHaveBeenLastCalledWith(false);
    expect(options().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    const prevent = vi.fn();
    host.findByClass('olv-contour3d-options')[0].fire('keydown', { key: 'ArrowRight', preventDefault: prevent });
    expect(calls.onIndexEmphasis).toHaveBeenLastCalledWith(true);
    expect(prevent).toHaveBeenCalled();
    expect(options().map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    host.findByClass('olv-contour3d-options')[0].fire('keydown', { key: 'ArrowLeft', preventDefault: prevent });
    expect(options().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    // The service decides: a refusal leaves the choice where the service put it.
    calls.onIndexEmphasis.mockReturnValueOnce(false);
    options()[1].fire('click');
    expect(options().map((o) => o.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    // Other keys are left alone.
    const untouched = vi.fn();
    host.findByClass('olv-contour3d-options')[0].fire('keydown', { key: 'Tab', preventDefault: untouched });
    expect(untouched).not.toHaveBeenCalled();
  });

  it('a slider shows the value the service applied, and the drawing follows it', async () => {
    const { calls, sliders, host } = await mount();
    const [op, lift] = sliders();
    op.input.value = '40';
    op.input.fire('input');
    expect(calls.onOpacity).toHaveBeenLastCalledWith(0.4);
    expect(op.value.textContent).toBe('40%');
    expect(host.findByClass('olv-contour-fig-lines')[0].getAttribute('opacity')).toBe('0.4');
    calls.onHeightOffset.mockReturnValueOnce(0.5);
    lift.input.value = '120';
    lift.input.fire('input');
    expect(calls.onHeightOffset).toHaveBeenLastCalledWith(1.2);
    expect(lift.value.textContent).toBe('0.5 m');
    expect(lift.input.value).toBe('50');
    expect(host.findByClass('olv-contour-fig-lines')[0].getAttribute('transform')).toBe('translate(0 -1.5)');
  });
});

describe('Contours in 3D card, hidden', () => {
  it('is the header alone: the body is out of the layout and the switch reads Hidden', async () => {
    const { one, hidden } = await mount({ visible: false });
    expect(one('olv-contour3d-switch').getAttribute('aria-checked')).toBe('false');
    expect(one('olv-contour3d-switch-word').textContent).toBe('Hidden');
    expect(hidden(one('olv-contour3d-body'))).toBe(true);
  });

  it('the switch asks the service and shows what it applied', async () => {
    const { one, hidden, calls } = await mount();
    one('olv-contour3d-switch').fire('click');
    expect(calls.onVisible).toHaveBeenLastCalledWith(false);
    expect(hidden(one('olv-contour3d-body'))).toBe(true);
    // The service refuses to show it again: the card stays hidden.
    calls.onVisible.mockReturnValueOnce(false);
    one('olv-contour3d-switch').fire('click');
    expect(calls.onVisible).toHaveBeenLastCalledWith(true);
    expect(one('olv-contour3d-switch').getAttribute('aria-checked')).toBe('false');
    one('olv-contour3d-switch').fire('click');
    expect(one('olv-contour3d-switch-word').textContent).toBe('Shown');
    expect(hidden(one('olv-contour3d-body'))).toBe(false);
  });

  it('follows a change made from another control, without calling the service', async () => {
    const { card, one, hidden, calls } = await mount();
    card.syncVisible(false);
    expect(one('olv-contour3d-switch').getAttribute('aria-checked')).toBe('false');
    expect(hidden(one('olv-contour3d-body'))).toBe(true);
    card.syncVisible(true);
    expect(hidden(one('olv-contour3d-body'))).toBe(false);
    expect(calls.onVisible).not.toHaveBeenCalled();
  });
});

describe('Contours in 3D card, Reset', () => {
  it('is out of the layout while every setting is at its default', async () => {
    const { one, hidden } = await mount({ ...CONTOUR_LAYER_DEFAULTS });
    expect(hidden(one('olv-contour3d-reset'))).toBe(true);
    expect(CONTOUR_LAYER_DEFAULTS).toEqual({ opacity: 1, indexEmphasis: true, heightOffset: 0 });
  });

  it('appears when any one setting differs', async () => {
    for (const over of [{ opacity: 0.85 }, { heightOffset: 0.15 }, { indexEmphasis: false }]) {
      const { one, hidden } = await mount(over);
      expect(hidden(one('olv-contour3d-reset'))).toBe(false);
    }
    const { one, hidden, sliders } = await mount();
    sliders()[0].input.value = '95';
    sliders()[0].input.fire('input');
    expect(hidden(one('olv-contour3d-reset'))).toBe(false);
    expect(one('olv-contour3d-reset').textContent).toBe('Reset');
    expect(one('olv-contour3d-reset').className.split(' ')).toContain('olv-lt-quiet');
  });

  it('returns opacity, lift and index lines to the defaults through the service, leaves visibility alone, and goes', async () => {
    const { one, hidden, calls, sliders, options } = await mount({ opacity: 0.4, heightOffset: 1.2, indexEmphasis: false });
    one('olv-contour3d-reset').fire('click');
    expect(calls.onOpacity).toHaveBeenLastCalledWith(CONTOUR_LAYER_DEFAULTS.opacity);
    expect(calls.onHeightOffset).toHaveBeenLastCalledWith(CONTOUR_LAYER_DEFAULTS.heightOffset);
    expect(calls.onIndexEmphasis).toHaveBeenLastCalledWith(CONTOUR_LAYER_DEFAULTS.indexEmphasis);
    expect(calls.onVisible).not.toHaveBeenCalled();
    const [op, lift] = sliders();
    expect([op.value.textContent, op.input.value]).toEqual(['100%', '100']);
    expect([lift.value.textContent, lift.input.value]).toEqual(['0 m', '0']);
    expect(options().map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    expect(hidden(one('olv-contour3d-reset'))).toBe(true);
  });

  it('the runner fills the card from the same defaults', () => {
    const runner = read('../src/app/terrainAnalysisRunner.ts');
    expect(runner).toContain('opacity: layer?.opacity ?? CONTOUR_LAYER_DEFAULTS.opacity');
    expect(runner).toContain("styleBool('indexEmphasis', CONTOUR_LAYER_DEFAULTS.indexEmphasis)");
    expect(runner).toContain("styleNum('heightOffset', CONTOUR_LAYER_DEFAULTS.heightOffset)");
  });
});

describe('Contours in 3D card, streamed scan', () => {
  it('has no caveat for a scan that was all there', async () => {
    const { host } = await mount();
    expect(host.findByClass('olv-lt-note')).toHaveLength(0);
  });

  it('puts the caveat, word for word, directly under the header and above the body', async () => {
    const { host } = await mount({ partialStream: true });
    expect(host.children.map((c) => c.className)).toEqual(['olv-contour3d-head', 'olv-lt-note', 'olv-contour3d-body']);
    expect(host.children[1].textContent).toBe(PARTIAL_STREAM_REASON);
  });

  it('keeps the caveat when the layer is hidden', async () => {
    const { host, one, hidden } = await mount({ partialStream: true, visible: false });
    expect(hidden(one('olv-contour3d-body'))).toBe(true);
    expect(host.children[1].textContent).toBe(PARTIAL_STREAM_REASON);
    expect(hidden(host.children[1])).toBe(false);
  });
});

describe('Contours in 3D card, held layer', () => {
  it('says why the switch does not draw the lines while held, and drops the note when current', async () => {
    let note: string | null = 'Hidden in 3D while the terrain result is out of date.';
    const { host, card, one, hidden } = await mount({ heldNote: () => note });
    const held = one('olv-contour3d-held');
    expect(host.children[1]).toBe(held);
    expect(held.textContent).toBe(note);
    expect(hidden(held)).toBe(false);
    expect(one('olv-contour3d-switch').getAttribute('aria-describedby')).toBe((held as unknown as { id: string }).id);
    note = null;
    card.syncVisible(true);
    expect(hidden(held)).toBe(true);
  });
});

describe('Contours in 3D card stylesheet', () => {
  const CSS = read('../src/styles/99y6g-lit-run-card.css');

  it('keeps the body and Reset hidden when they carry the hidden attribute', () => {
    expect(CSS).toMatch(/\.olv-contour3d-body\[hidden\] \{ display: none; \}/);
    expect(CSS).toMatch(/\.olv-contour3d-reset\[hidden\] \{ display: none; \}/);
  });

  it('leaves the native slider alone in forced colours', () => {
    expect(CSS).toMatch(/@media \(forced-colors: none\) \{\s*\.olv-contour3d input\[type='range'\]/);
  });

  it('draws the card edge with a shadow, so it adds no bordered box to the rail', () => {
    expect(CSS).toMatch(/\.olv-contour3d \{[^}]*border: 0;[^}]*box-shadow: inset/);
  });
});
