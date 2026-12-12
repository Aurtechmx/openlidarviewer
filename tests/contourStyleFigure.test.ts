/**
 * contourStyleFigure.test.ts: the drawing of the two contour line styles on
 * the Contours in 3D card. It follows three settings: index emphasis (the
 * index line takes the scene's brighter index colour and is slightly heavier),
 * opacity (never under a readable floor) and lift (the lines move up a few
 * pixels). It is a drawing of the styles: no numbers, nothing that moves.
 */

import { describe, it, expect, beforeAll } from 'vitest';

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { CONTOUR_INDEX_GAIN, CONTOUR_SOLID_RGB, contourLineCssColour } from '../src/model/contourLayerStyle';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

async function figure() {
  const m = await import('../src/ui/contourStyleFigure');
  const fig = m.createContourStyleFigure();
  const root = fig.element as unknown as FakeEl;
  const lines = root.findByClass('olv-contour-fig-lines')[0];
  const index = () => lines.findByClass('is-index');
  const plain = () => lines.children.filter((c) => !c.className.split(' ').includes('is-index'));
  return { m, fig, root, lines, index, plain };
}

describe('contour style figure', () => {
  it('is a named image whose lines are hidden from assistive technology, with the two words as text', async () => {
    const { root, lines } = await figure();
    expect(root.tagName).toBe('svg');
    expect(root.getAttribute('role')).toBe('img');
    expect(root.getAttribute('aria-label')).toBe('Index and intermediate contour lines');
    expect(root.getAttribute('viewBox')).toBe('0 0 227 72');
    expect(lines.getAttribute('aria-hidden')).toBe('true');
    expect(root.findByClass('olv-contour-fig-label').map((t) => t.textContent)).toEqual(['Index', 'Intermediate']);
    // No numbers in the text, no leaders, and no fill on any line.
    expect(root.textContent).not.toMatch(/\d/);
    expect(root.findByClass('olv-contour-fig-leader')).toHaveLength(0);
    for (const p of lines.children) expect(p.getAttribute('fill')).toBe('none');
  });

  it('draws four rings of one hill; the second from the outside is the one index line', async () => {
    const { m, lines, index } = await figure();
    expect(lines.children).toHaveLength(4);
    expect(lines.children.map((c) => c.className.split(' ').includes('is-index'))).toEqual([false, true, false, false]);
    expect(m.INDEX_RING).toBe(1);
    expect(index()).toHaveLength(1);
    // Rings 0 and 3 are closed (two arcs); the two that carry a word are open (one arc).
    const arcs = lines.children.map((p) => (p.getAttribute('d') ?? '').split('A').length - 1);
    expect(arcs).toEqual([2, 1, 1, 2]);
  });

  it('takes its colour from the scene: the contour line colour, and the index gain when emphasised', async () => {
    const { fig, index, plain } = await figure();
    fig.update({ indexEmphasis: true, opacity: 1, heightOffset: 0 });
    for (const p of plain()) expect(p.getAttribute('stroke')).toBe(contourLineCssColour(false));
    for (const p of index()) expect(p.getAttribute('stroke')).toBe(contourLineCssColour(true));
    expect(contourLineCssColour(false)).toBe('rgb(162, 237, 255)');
    expect(CONTOUR_SOLID_RGB).toEqual([0.36, 0.85, 1.0]);
    expect(CONTOUR_INDEX_GAIN).toBe(1.25);
  });

  it('index emphasis: the index line is brighter and only slightly heavier when on, and like the others when off', async () => {
    const { m, fig, index, plain } = await figure();
    fig.update({ indexEmphasis: true, opacity: 1, heightOffset: 0 });
    expect(index().map((p) => p.getAttribute('stroke-width'))).toEqual([String(m.INDEX_BOLD_WIDTH)]);
    expect(new Set(plain().map((p) => p.getAttribute('stroke-width')))).toEqual(new Set([String(m.LINE_WIDTH)]));
    expect(m.INDEX_BOLD_WIDTH).toBeGreaterThan(m.LINE_WIDTH);
    // The scene shows emphasis as brightness, so the weight is a hint and no more.
    expect(m.INDEX_BOLD_WIDTH).toBeLessThanOrEqual(m.LINE_WIDTH * 1.5);
    expect([m.LINE_WIDTH, m.INDEX_BOLD_WIDTH]).toEqual([0.8, 1.2]);
    fig.update({ indexEmphasis: false, opacity: 1, heightOffset: 0 });
    expect(index().map((p) => p.getAttribute('stroke-width'))).toEqual([String(m.LINE_WIDTH)]);
    for (const p of index()) expect(p.getAttribute('stroke')).toBe(contourLineCssColour(false));
  });

  it('opacity: the line group follows it, and stops at the readable floor', async () => {
    const { m, fig, lines } = await figure();
    fig.update({ indexEmphasis: true, opacity: 0.85, heightOffset: 0 });
    expect(lines.getAttribute('opacity')).toBe('0.85');
    fig.update({ indexEmphasis: true, opacity: 0, heightOffset: 0 });
    expect(lines.getAttribute('opacity')).toBe(String(m.MIN_FIGURE_OPACITY));
    expect(m.MIN_FIGURE_OPACITY).toBeGreaterThanOrEqual(0.2);
  });

  it('lift: the lines and the words on them move up a few pixels, never more than the cap', async () => {
    const { m, fig, lines, root } = await figure();
    fig.update({ indexEmphasis: true, opacity: 1, heightOffset: 0 });
    expect(lines.getAttribute('transform')).toBe('translate(0 0)');
    fig.update({ indexEmphasis: true, opacity: 1, heightOffset: 1 });
    expect(lines.getAttribute('transform')).toBe('translate(0 -3)');
    fig.update({ indexEmphasis: true, opacity: 1, heightOffset: 50 });
    expect(lines.getAttribute('transform')).toBe(`translate(0 -${m.MAX_LIFT_PX})`);
    expect(root.findByClass('olv-contour-fig-words')[0].getAttribute('transform')).toBe(`translate(0 -${m.MAX_LIFT_PX})`);
    // The words keep full strength: opacity is on the lines alone.
    expect(root.findByClass('olv-contour-fig-words')[0].getAttribute('opacity')).toBeNull();
  });
});
