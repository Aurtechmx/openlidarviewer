/**
 * The class banner of an image export, and the check that places the image on
 * a map, use the class filter as it was when the export began. The pixels are
 * drawn later. When the filter changes in between, no file is saved.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const downloads = vi.hoisted((): string[] => []);
vi.mock('../src/io/download', () => ({ triggerDownload: (_blob: Blob, name: string) => { downloads.push(name); } }));

import { exportImageAction, type ExportImageActionDeps } from '../src/app/exportImageAction';

/** Press View capture; `meanwhile` is the class filter once the image part has loaded. */
async function capture(before: string, meanwhile: string) {
  let filter = before;
  const errors: string[] = [];
  const stamps: string[] = [];
  const deps = {
    getViewer: () => ({
      streamingCloud: null, getCloud: () => ({ name: 'site.laz' }), isCloudVisible: () => true,
      exportImage: async (_mode: string, _options: object, stamp: string) => {
        stamps.push(stamp);
        await Promise.resolve();
        filter = meanwhile;
        return { blob: new Blob(['png']), worldFile: null };
      },
    }),
    getProgress: () => ({ setProgress: () => {}, setError: (t: string) => { errors.push(t); } }),
    scans: { activeId: 'a', activeExportTargetId: () => 'a' },
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    currentClassScopeStamp: () => filter,
  } as unknown as ExportImageActionDeps;
  await exportImageAction('orthographic-rgb', deps);
  return { errors, stamps, files: [...downloads] };
}

describe('an image export and the class filter', () => {
  beforeEach(() => { downloads.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['', 'Building · 1 of 2 classes'])('saves the image under the filter %j that stays as it is', async (stamp) => {
    expect(await capture(stamp, stamp)).toEqual({ errors: [], stamps: [stamp], files: ['site-orthographic-rgb.png'] });
  });

  it.each([['', 'Building · 1 of 2 classes'], ['Building · 1 of 2 classes', '']])('saves nothing and says so when the filter goes from %j to %j', async (before, after) => {
    const r = await capture(before, after);
    expect(r.files).toEqual([]);
    expect(r.errors).toEqual(['Image export failed: The class filter changed while the image was being made, so nothing was saved. Export it again.']);
  });
});
