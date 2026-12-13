/** rasterPngExport.test.ts: what the PNG export says while it works, when it fails and how it is retried. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeEl } from './helpers/canvasKeyboardDomFake';
import { pngExportControl, PngEncodeError, saveCanvasPng } from '../src/ui/rasterPngExport';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new FakeEl(tag) };
});

const canvas = (blob: Blob | null) => ({ width: 2048, height: 2040, toBlob: (cb: BlobCallback) => cb(blob) });

describe('saveCanvasPng', () => {
  it('hands the encoded image over, and reports an empty encode', async () => {
    const saved: string[] = [];
    const ports = { download: (_: Blob, name: string) => { saved.push(name); } };
    await expect(saveCanvasPng(canvas(new Blob(['x'])), 'a.png', undefined, ports)).resolves.toBe(true);
    expect(saved).toEqual(['a.png']);
    await expect(saveCanvasPng(canvas(null), 'b.png', undefined, ports)).rejects.toThrow('could not encode a 2048 × 2040 image');
    await expect(saveCanvasPng(canvas(new Blob(['x'])), 'c.png', () => true, ports)).resolves.toBe(false);
    const tainted = { ...canvas(null), toBlob: () => { throw new Error('tainted'); } };
    await expect(saveCanvasPng(tainted, 'd.png', undefined, ports)).rejects.toBeInstanceOf(PngEncodeError);
    expect(saved).toEqual(['a.png']);
  });

  it('times each stage apart', async () => {
    performance.clearMeasures();
    let t = performance.now();
    await saveCanvasPng(canvas(new Blob(['x'])), 'a.png', undefined, { download: () => {}, now: () => (t += 5) });
    const names = performance.getEntriesByType('measure').map((m) => [m.name, Math.round(m.duration)]);
    expect(names).toEqual([['olv-png-encode', 5], ['olv-png-handoff', 5]]);
  });
});

describe('the export control', () => {
  const make = (save: Parameters<typeof pngExportControl>[1], slowMs?: number) => {
    const button = new FakeEl('button') as FakeEl & { disabled?: boolean; hidden?: boolean };
    button.textContent = 'Export PNG';
    const control = pngExportControl(button as unknown as HTMLButtonElement, save, slowMs);
    const [line, retry] = (control.element as unknown as FakeEl).children as (FakeEl & { hidden?: boolean })[];
    return { button, control, line: line!, retry: retry! };
  };

  it('is busy while it works and says when it is done', async () => {
    let finish = (): void => {};
    const c = make(() => new Promise((r) => { finish = () => r(true); }));
    const run = c.control.run();
    expect(c.button.disabled).toBe(true);
    expect(c.button.getAttribute('aria-busy')).toBe('true');
    await new Promise((r) => setTimeout(r, 5));
    finish();
    await run;
    expect([c.button.disabled, c.button.textContent, c.retry.hidden]).toEqual([false, 'Export PNG', true]);
    expect(c.line.textContent).toContain('handed to the browser');
  });

  it('states a failure and retries at native size', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const asked: boolean[] = [];
    const c = make(async (native) => {
      asked.push(native);
      if (!native) throw new PngEncodeError('The browser could not encode a 2048 × 2040 image.');
      return true;
    });
    await c.control.run();
    expect(c.line.textContent).toContain('could not encode');
    expect([c.button.disabled, c.retry.hidden]).toEqual([false, false]);
    c.retry.dispatchEvent({ type: 'click' });
    await vi.waitFor(() => expect(c.line.textContent).toContain('handed to the browser'));
    expect(asked).toEqual([false, true]);
    log.mockRestore();
  });

  it('a slow encode offers the smaller image, which replaces it', async () => {
    const cancelled: Array<() => boolean> = [];
    let first = (_: boolean): void => {};
    const c = make((native, isCancelled) => {
      cancelled.push(isCancelled);
      return native ? Promise.resolve(true) : new Promise<boolean>((r) => { first = r; });
    }, 10);
    const run = c.control.run();
    await vi.waitFor(() => expect(c.retry.hidden).toBe(false));
    c.retry.dispatchEvent({ type: 'click' });
    await vi.waitFor(() => expect(c.line.textContent).toContain('handed to the browser'));
    expect(cancelled.map((f) => f())).toEqual([true, false]);
    first(false);
    await run;
    expect(c.line.textContent).toContain('handed to the browser');
  });
});
