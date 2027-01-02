/**
 * A TIFF is known by its first bytes, which are read before the open itself
 * begins. When they cannot be read (the file was moved or its disk unplugged
 * after it was chosen) the user is told, and the next file opens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Node0, useBusyScanDomWithFakeTimers } from './helpers/busyScanDom';
import { openScan, type OpenScanDeps } from '../src/app/openScan';
import { DropZone } from '../src/ui/DropZone';

const SAID = 'ortho.tif could not be read. It may have been moved, changed or disconnected since it was chosen. Choose it again.';

/** A file whose first bytes are `head`, or whose bytes cannot be read. */
function file(name: string, head: number[] | null): File {
  return {
    name, size: 100, lastModified: 1,
    slice: () => ({ arrayBuffer: () => (head ? Promise.resolve(Uint8Array.from(head).buffer) : Promise.reject(new DOMException('The requested file could not be read.', 'NotReadableError'))) }),
  } as unknown as File;
}
const TIFF = [0x49, 0x49, 0x2a, 0];

/** The page: a real toast, the loading flag main.ts keeps, and the image layers opened. */
function page() {
  const body = new Node0('body');
  let loading = false;
  const images: string[] = [];
  const toasts: string[] = [];
  const zone: DropZone = new DropZone(body as unknown as HTMLElement, (f) => openScan(f, deps));
  const deps = {
    isLoading: () => loading, setLoading: (on: boolean) => { loading = on; }, showToast: (t: string) => { toasts.push(t); },
    dropZone: zone, viewerReady: Promise.resolve({}), getViewer: () => ({ clouds: () => [], hasStreamingCloud: false }),
    openImageLayer: async (f: File) => { images.push(f.name); },
  } as unknown as OpenScanDeps;
  const toast = zone.toast as unknown as Node0;
  return {
    deps, images, toasts, loading: () => loading,
    seen: () => (toast.cls.has('olv-hidden') ? null : toast.find('olv-toast-text')[0]!.textContent),
    drop: async (files: File[]) => {
      for (const fn of body.listeners.drop ?? []) (fn as unknown as (e: unknown) => void)({ preventDefault() {}, dataTransfer: { files } });
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe('a TIFF that cannot be read', () => {
  useBusyScanDomWithFakeTimers();
  afterEach(() => { vi.restoreAllMocks(); });

  it('says so and lets the next file open', async () => {
    const p = page();
    await openScan(file('ortho.tif', null), p.deps);
    expect(p.seen()).toBe(SAID);
    expect(p.loading()).toBe(false);
    await openScan(file('next.tif', TIFF), p.deps);
    expect(p.images).toEqual(['next.tif']);
    expect(p.toasts).toEqual([]);
    expect(p.loading()).toBe(false);
  });

  it('does not stop the other files of one drop', async () => {
    const p = page();
    await p.drop([file('ortho.tif', null), file('next.tif', TIFF)]);
    expect(p.images).toEqual(['next.tif']);
    expect(p.toasts).toEqual([]);
    expect(p.loading()).toBe(false);
  });

  it('as the last file of a drop is named in the toast', async () => {
    const p = page();
    await p.drop([file('first.tif', TIFF), file('ortho.tif', null)]);
    expect(p.images).toEqual(['first.tif']);
    expect(p.seen()).toBe(SAID);
  });
});
