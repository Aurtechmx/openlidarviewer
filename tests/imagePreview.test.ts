/**
 * imagePreview.test.ts: the standalone preview of an image names the reason it
 * is not placed, and how it is drawn when that has to be said.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';

let body: FakeEl;
vi.mock('../src/ui/Modal', () => ({ openModal: (o: { body: unknown }) => { body = o.body as FakeEl; return { close: () => undefined }; } }));
import { openImagePreview } from '../src/ui/imageLayerRow';

const image = { width: 1, height: 1, rgba: new Uint8ClampedArray(4) };
const paragraphs = (): string[] => body.children.filter((e) => (e as FakeEl).tagName === 'p').map((e) => (e as FakeEl).textContent);

beforeEach(() => {
  vi.stubGlobal('document', { createElement: (tag: string) => Object.assign(new FakeEl(tag), { getContext: () => null }), activeElement: null, body: new FakeEl('body') });
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLButtonElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
  vi.stubGlobal('ImageData', class {});
});

describe('the standalone preview', () => {
  it('says how the image is drawn, after the reason', () => {
    openImagePreview('a.tif', image, 'No CRS.', ['internal mask not applied (It is not a 1-bit mask)', 'every alpha value read is 0, so those pixels are transparent']);
    expect(paragraphs()).toEqual([
      'No CRS. The image is shown on its own and is not placed over the scan.',
      'Internal mask not applied (It is not a 1-bit mask).',
      'Every alpha value read is 0, so those pixels are transparent.',
    ]);
  });
  it('adds nothing for an image drawn as stored', () => {
    openImagePreview('a.tif', image, 'No CRS.');
    expect(paragraphs()).toHaveLength(1);
  });
});
