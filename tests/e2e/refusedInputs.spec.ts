import { test, expect } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { floatPoints } from '../helpers/meshoptGlb';

/**
 * A file the viewer refuses is refused with the reason on screen, not with a
 * generic failure. These cases drop a file and read the toast.
 */

// Draco and meshopt files open: see gltfDraco.spec.ts and gltfMeshopt.spec.ts.
test('a GLB whose meshopt data is damaged is refused with the reason', async ({ page }) => {
  const { file, view, rest } = await floatPoints(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  file.stream(view).fill(0xff);
  await page.goto('/?test=1');
  await dropBytes(page, new Uint8Array(file.build(rest)), 'damaged-meshopt.glb');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  await expect(toast).toContainText('meshopt data that cannot be decoded');
  // Nothing opened: the empty state stays.
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});

test('a small GLB that declares 300 million meshopt vertices is refused as too large', async ({ page }) => {
  const { file, view, rest } = await floatPoints(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const count = 300_000_000;
  file.settings(view).count = count;
  file.views[view].byteLength = count * 12;
  file.extra.buffers = [{ byteLength: file.stream(view).length }, { byteLength: count * 12, extensions: { [file.name]: { fallback: true } } }];
  await page.goto('/?test=1');
  await dropBytes(page, new Uint8Array(file.build(rest)), 'huge-meshopt.glb');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  await expect(toast).toContainText('too large');
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});
