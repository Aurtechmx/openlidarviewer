/**
 * annotationMarkerTouch.test.ts
 *
 * A marker is easy to hit with a finger, and double-click or long-press on it
 * opens its card for editing. The finger-sized hit circle is invisible, also
 * in a screenshot.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { FakeEl } from './support/measurePanelDom';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
});

const target = (id: string | null) => ({ closest: () => (id ? { getAttribute: () => id } : null) });

async function overlay() {
  const { AnnotationOverlay } = await import('../src/render/annotate/AnnotationOverlay');
  const o = new AnnotationOverlay();
  const svg = o.element as unknown as FakeEl;
  const onClick = vi.fn();
  const onEdit = vi.fn();
  o.setOnMarkerClick(onClick);
  o.setOnMarkerEdit(onEdit);
  o.sync([{ id: 'a1', title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, createdAt: 0, updatedAt: 0 } as never], null);
  const fire = (type: string, ev: Record<string, unknown> = {}) => {
    const e = { type, target: target('a1'), clientX: 40, clientY: 50, pointerType: 'touch', stopPropagation: vi.fn(), preventDefault: vi.fn(), ...ev };
    svg.dispatchEvent(e as never);
    return e;
  };
  return { svg, onClick, onEdit, fire };
}

describe('a new annotation marker', () => {
  it('is hidden until a frame has placed it, and drawn after that', async () => {
    const { AnnotationOverlay } = await import('../src/render/annotate/AnnotationOverlay');
    const { PerspectiveCamera } = await import('three/webgpu');
    const o = new AnnotationOverlay();
    o.sync([{ id: 'a1', title: 'A', type: 'note', localPosition: { x: 0, y: 0, z: 0 }, createdAt: 0, updatedAt: 0 } as never], null);
    const marker = (o.element as unknown as FakeEl).children[0]!;
    expect(marker.style.display).toBe('none');
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld(true);
    o.render(camera, { clientWidth: 200, clientHeight: 100 } as HTMLCanvasElement);
    expect(marker.style.display).toBe('');
    expect(marker.getAttribute('transform')).toBe('translate(100.0 50.0)');
  });

  it('gets that frame from the shell, which asks for one when annotations change', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const change = main.slice(main.indexOf('viewer.annotate.setOnChange('));
    expect(change.slice(0, change.indexOf('\n  });'))).toContain('viewer.requestFrame()');
  });
});

describe('annotation markers under a finger', () => {
  it('carry an invisible finger-sized hit circle', async () => {
    const { svg } = await overlay();
    const hit = svg.children[0]!.children.find((c) => c.getAttribute('class') === 'olv-anno-hit')!;
    expect(hit.getAttribute('r')).toBe('22');
    expect(hit.getAttribute('fill')).toBe('transparent');
    const css = readFileSync('src/styles/70-measurement-panels.css', 'utf8');
    expect(css).toMatch(/\.olv-anno-hit \{[^}]*pointer-events: none/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.olv-anno-hit \{ pointer-events: auto; \}/);
  });

  it('a double-click opens the card at the marker and goes no further', async () => {
    const { onEdit, fire } = await overlay();
    const e = fire('dblclick');
    expect(onEdit).toHaveBeenCalledWith('a1', 40, 50);
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it('a long press opens the card, and the click that follows does not also select', async () => {
    vi.useFakeTimers();
    try {
      const { onEdit, onClick, fire } = await overlay();
      fire('pointerdown');
      vi.advanceTimersByTime(600);
      expect(onEdit).toHaveBeenCalledWith('a1', 40, 50);
      fire('pointerup');
      fire('click');
      expect(onClick).not.toHaveBeenCalled();
      fire('click');
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a long press the browser sends no click for does not eat the next tap', async () => {
    vi.useFakeTimers();
    try {
      const { onEdit, onClick, fire } = await overlay();
      fire('pointerdown');
      vi.advanceTimersByTime(600);
      expect(onEdit).toHaveBeenCalledTimes(1);
      fire('pointerup');
      // No click arrives for the long press. The next tap is an ordinary one.
      fire('pointerdown');
      fire('pointerup');
      fire('click');
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a press that moves is a drag, not a long press', async () => {
    vi.useFakeTimers();
    try {
      const { onEdit, fire } = await overlay();
      fire('pointerdown');
      fire('pointermove', { clientX: 60, clientY: 50 });
      vi.advanceTimersByTime(600);
      expect(onEdit).not.toHaveBeenCalled();
      fire('pointerdown');
      fire('pointerup');
      vi.advanceTimersByTime(600);
      expect(onEdit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the controller opens the card from a marker', () => {
    const src = readFileSync('src/render/annotate/AnnotationController.ts', 'utf8');
    expect(src).toContain('this._draw.setOnMarkerEdit((id, x, y) => this.beginEdit(id, x, y));');
  });
});
