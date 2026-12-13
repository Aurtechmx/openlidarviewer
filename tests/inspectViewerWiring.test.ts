/**
 * inspectViewerWiring.test.ts: how the viewer routes Inspect and Probe.
 *
 *   - Releasing Space (or Move view) gives Inspect its crosshair back.
 *   - The pause is reported to the Inspect card, so Move view shows pressed.
 *   - A click that misses the cloud keeps the pick in the linked views too,
 *     and over a drawn, locked layer says the scan is locked.
 *   - A click while probing switches to Inspect and picks that point.
 *   - A touch on the canvas reaches the camera while a tool is paused.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Viewer } from '../src/render/Viewer';
import { MeasureController } from '../src/render/measure/MeasureController';

type Fake = Record<string, unknown>;

type V = Pick<Viewer, 'setToolPaused'> & { _canvas: { style: { cursor: string } }; _inspect: { setMoveView: ReturnType<typeof vi.fn>; showPoint: ReturnType<typeof vi.fn> }; _organized: { publishPick: ReturnType<typeof vi.fn> } };

function viewer(over: Fake = {}): V {
  return Object.assign(Object.create(Viewer.prototype) as object, {
    _toolMode: 'inspect',
    _toolPaused: false,
    _nav: { setInputEnabled: vi.fn() },
    _measure: { setNavigationPaused: vi.fn() },
    _canvas: { style: { cursor: '' } },
    _inspect: { setMoveView: vi.fn(), showPoint: vi.fn() },
    _organized: { publishPick: vi.fn() },
    _pickDetailed: () => null,
    _pickStreamingDetailed: () => null,
    ...over,
  }) as unknown as V;
}

const canvas = { clientWidth: 100, clientHeight: 100 } as unknown as HTMLCanvasElement;
const click = { offsetX: 50, offsetY: 50 } as MouseEvent;

describe('Inspect while paused', () => {
  it('puts the crosshair back when Space is released', () => {
    const v = viewer();
    v.setToolPaused(true);
    expect(v._canvas.style.cursor).toBe('grab');
    v.setToolPaused(false);
    expect(v._canvas.style.cursor).toBe('crosshair');
  });

  it('tells the Inspect card the camera has the pointer', () => {
    const v = viewer();
    v.setToolPaused(true);
    expect(v._inspect.setMoveView).toHaveBeenLastCalledWith(true);
    v.setToolPaused(false);
    expect(v._inspect.setMoveView).toHaveBeenLastCalledWith(false);
  });

  it('lets a touch reach the camera while a tool is paused', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'render', 'Viewer.ts'), 'utf8');
    expect(src).toMatch(/if \(this\._toolMode !== 'none' && !this\._toolPaused\) return;/);
  });
});

describe('a missed Inspect click', () => {
  it('keeps the pick in the linked views', () => {
    const v = viewer();
    (v as unknown as { _handleInspectClick(e: MouseEvent, c: HTMLCanvasElement): void })._handleInspectClick(click, canvas);
    expect(v._inspect.showPoint).toHaveBeenCalledWith(null, null, false);
    expect(v._organized.publishPick).not.toHaveBeenCalled();
  });

  it('over a drawn, locked layer tells the card the scan is locked', () => {
    const hit = { point: { x: 0, y: 0, z: 0 } };
    const v = viewer({ _pickDetailed: (_x: number, _y: number, withLocked = false) => (withLocked ? hit : null) });
    (v as unknown as { _handleInspectClick(e: MouseEvent, c: HTMLCanvasElement): void })._handleInspectClick(click, canvas);
    expect(v._inspect.showPoint).toHaveBeenCalledWith(null, null, true);
    expect(v._organized.publishPick).not.toHaveBeenCalled();
  });
});

describe('a click while probing', () => {
  it('switches to Inspect before picking the point', () => {
    const order: string[] = [];
    const v = viewer({
      _toolMode: 'probe',
      setInspectMode: (on: boolean) => { order.push(`inspect:${on}`); },
      _inspect: { showPoint: () => order.push('show') },
    });
    (v as unknown as { _handleInspectClick(e: MouseEvent, c: HTMLCanvasElement): void })._handleInspectClick(click, canvas);
    expect(order).toEqual(['inspect:true', 'show']);
  });

  it('ignores the click that ends an orbit drag', () => {
    const m = Object.create(MeasureController.prototype) as MeasureController;
    m.notePress(10, 10, false);
    expect(m.pressIsTap(11, 10)).toBe(true);
    expect(m.pressIsTap(80, 10)).toBe(false);
  });
});
