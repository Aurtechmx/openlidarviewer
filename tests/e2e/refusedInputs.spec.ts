import { test, expect } from '@playwright/test';
import { dropBytes } from './geomFixtures';

/**
 * A file the viewer refuses is refused with the reason on screen, not with a
 * generic failure. These cases drop a file and read the toast.
 */

/** A GLB whose JSON chunk is `doc` and whose binary chunk is empty. */
function glb(doc: object): Uint8Array {
  const pad = (n: number): number => (4 - (n % 4)) % 4;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const jsonBytes = new Uint8Array(json.length + pad(json.length)).fill(0x20);
  jsonBytes.set(json);
  const total = 12 + 8 + jsonBytes.length;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); // 'glTF'
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonBytes.length, true);
  v.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  return out;
}

// Draco-compressed files open: see gltfDraco.spec.ts.
test('a GLB that requires meshopt compression is refused with the reason', async ({ page }) => {
  await page.goto('/?test=1');
  await dropBytes(page, glb({ asset: { version: '2.0' }, extensionsRequired: ['EXT_meshopt_compression'] }), 'meshopt.glb');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  await expect(toast).toContainText('requires meshopt compression, which this viewer does not decode');
  // Nothing opened: the empty state stays.
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});
