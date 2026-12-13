/**
 * annotateHint.test.ts
 *
 * The Annotate hint says how to move the view and how to leave, fits a touch
 * screen, names the number a saved note got, and gives a plain reason for a
 * miss. The Measure miss text matches it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    querySelector: () => null,
    contains: () => true,
    activeElement: null,
  };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.HTMLTextAreaElement = class HTMLTextAreaElement {};
  g.window = { innerWidth: 1280, innerHeight: 800 };
  g.ResizeObserver = class { observe(): void {} disconnect(): void {} };
});

async function controller(coarse = false) {
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const c = new AnnotationController();
  (c as unknown as { _coarse: boolean })._coarse = coarse;
  const text = (): string => (c.hint as unknown as FakeEl).textContent ?? '';
  return { c, text };
}

describe('the Annotate hint', () => {
  it('says how to move the view and how to leave, with a mouse', async () => {
    const { c, text } = await controller();
    c.setActive(true);
    expect(text()).toContain('Click a point on the scan to pin a note. Hold Space to move the view. Esc to leave.');
  });

  it('points a touch screen at Move view', async () => {
    const { c, text } = await controller(true);
    c.setActive(true);
    expect(text()).toContain('Tap a point on the scan to pin a note. Use Move view to move the view.');
  });

  it('gives a plain reason for a miss', async () => {
    const { c, text } = await controller();
    c.pickMissed();
    expect(text()).toContain('No scan point there. Click on the points themselves.');
    const touch = await controller(true);
    touch.c.pickMissed();
    expect(touch.text()).toContain('No scan point there. Tap on the points themselves.');
  });

  it('names the number a saved note got', async () => {
    const { c, text } = await controller();
    c.setActive(true);
    const inner = c as unknown as { _savedHint(n: number): string };
    expect(inner._savedHint(5)).toBe('#5 saved. Click another point, or Esc to leave.');
    const touch = await controller(true);
    expect((touch.c as unknown as { _savedHint(n: number): string })._savedHint(2)).toBe('#2 saved. Tap another point for another note.');
    void text;
  });

  it('Measure gives the same miss text', () => {
    const src = readFileSync('src/render/measure/MeasureController.ts', 'utf8');
    expect(src).toContain('`No scan point there. ${VERB} on the points themselves.`');
    expect(src).not.toContain('No point there —');
  });
});
