/**
 * imageLayerStack.test.ts: several image layers draw in a fixed order under
 * the scan, and each Layers row says where its image sits in that order.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Mesh } from 'three/webgpu';
import { FakeEl, findContaining } from './support/measurePanelDom';
import { ImageLayerOverlay } from '../src/render/ImageLayerOverlay';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
  g.HTMLInputElement = class HTMLInputElement {};
});

function host() {
  const objects: Mesh[] = [];
  return { add: (o: Mesh) => objects.push(o), remove: (o: Mesh) => objects.splice(objects.indexOf(o), 1), requestFrame: () => undefined, objects };
}

const content = {
  width: 1,
  height: 1,
  rgba: new Uint8ClampedArray([1, 2, 3, 255]),
  corners: [[0, 1], [1, 1], [1, 0], [0, 0]] as const,
  z: 0,
};

describe('image layer draw order', () => {
  it('draws a later layer over an earlier one, every layer under the scan, kept across a new upload', () => {
    const h = host();
    const lower = new ImageLayerOverlay(h as never);
    const upper = new ImageLayerOverlay(h as never);
    lower.setDrawOrder(0);
    upper.show(content);
    upper.setDrawOrder(3);
    lower.show(content);
    const [u, l] = h.objects;
    expect(l!.renderOrder).toBeLessThan(u!.renderOrder);
    expect(u!.renderOrder).toBeLessThan(0);
    upper.setDrawOrder(1);
    upper.show(content);
    expect(h.objects[1]!.renderOrder).toBeGreaterThan(l!.renderOrder);
    expect(h.objects[1]!.renderOrder).toBeLessThan(0);
  });
});

describe('image layer row position', () => {
  it('says which image is on top when there are several, and nothing extra for one', async () => {
    const { buildImageLayerRow } = await import('../src/ui/imageLayerRow');
    const noop = () => undefined;
    const row = buildImageLayerRow({ name: 'a.tif', detail: '2 × 2 px', onVisible: noop, onOpacity: noop, onFit: noop, onRemove: noop });
    const root = row.element as unknown as FakeEl;
    row.setPosition(1, 1);
    expect(findContaining(root, 'Image layer · 2 × 2 px')).toBeTruthy();
    row.setPosition(1, 3);
    expect(findContaining(root, 'Image layer 1 of 3, drawn on top · 2 × 2 px')).toBeTruthy();
    row.setState({ placed: true, reason: null, visible: true, opacity: 1, detail: '2 × 2 px, reprojected' });
    expect(findContaining(root, 'Image layer 1 of 3, drawn on top · 2 × 2 px, reprojected')).toBeTruthy();
    row.setPosition(3, 3);
    expect(findContaining(root, 'Image layer 3 of 3 · 2 × 2 px, reprojected')).toBeTruthy();
  });

  it('has a status line and Retry for an image drawn in windows, and says why Restretch is off', async () => {
    const { buildImageLayerRow } = await import('../src/ui/imageLayerRow');
    const noop = () => undefined;
    const asked: string[] = [];
    const row = buildImageLayerRow({
      name: 'big.tif', detail: '9,000 × 9,000 px', onVisible: noop, onOpacity: noop, onFit: noop, onRemove: noop,
      windows: { onRetry: () => asked.push('retry'), onRestretch: () => asked.push('restretch') },
    });
    const root = row.element as unknown as FakeEl;
    const byText = (text: string): FakeEl => root.querySelectorAll('button').find((b) => b.textContent === text)!;
    const [retry, restretch] = [byText('Retry') as FakeEl & { hidden?: boolean }, byText('Restretch')];
    expect(retry.hidden).toBe(true);
    row.setWindows({ text: 'Loading the image for this view.', failed: false });
    const status = root.querySelector('.olv-image-layer-status')!;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('Loading the image for this view.');
    row.setWindows({ text: '1 of 4 windows in view could not be read and are hatched.', failed: true });
    expect(retry.hidden).toBe(false);
    retry.click();
    expect(restretch.disabled).toBe(false);
    restretch.click();
    expect(asked).toEqual(['retry', 'restretch']);
    row.setState({ placed: false, reason: 'No scan is open.', visible: true, opacity: 1 });
    expect(restretch.disabled).toBe(true);
    expect(restretch.title).toBe('The image is not shown over the scan');
    row.setState({ placed: true, reason: null, visible: false, opacity: 1 });
    expect(restretch.title).toBe('Show the image to stretch it');
  });
});
