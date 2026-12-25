import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { floatPoints } from '../helpers/meshoptGlb';
import { buildSyntheticCopc } from '../fixtures/copc/synthCopc';
import { dropTinyLas, waitForLoadIdle } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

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

const damagedCopc = (): Uint8Array => new Uint8Array(buildSyntheticCopc({ corrupt: 'bad-hierarchy-entry' }).buffer);
const DAMAGED = 'declares 100 points, but its index leads to no point data that can be read';

async function expectRefusal(page: Page, reason: string): Promise<void> {
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  await expect(toast).toContainText(reason);
}

test('a COPC with no readable data is refused and the loaded scan stays', async ({ page }) => {
  await page.goto('/?test=1');
  await dropBytes(page, damagedCopc(), 'damaged.copc.laz');
  await expectRefusal(page, DAMAGED);
  await expect(page.locator('.olv-empty')).toBeVisible();
  await expect(page.locator('.olv-streaming-panel')).toBeHidden();

  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await waitForLoadIdle(page);
  await expect(page.locator('.olv-layer')).toHaveCount(1);
  await dropBytes(page, new Uint8Array(buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 0 }] }).buffer), 'empty.copc.laz');
  await expectRefusal(page, 'empty.copc.laz holds 0 points');
  await expect(page.locator('.olv-layer')).toHaveCount(1);
  await expect(page.locator('.olv-streaming-panel')).toBeHidden();
});

test('a COPC with no readable data, from a file or a URL, leaves the open stream and its panel', async ({ page }) => {
  const url = 'https://streams.olv.example/damaged.copc.laz';
  const bytes = Buffer.from(damagedCopc());
  await page.route(url, async (route) => {
    const headers = {
      'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range, content-length, accept-ranges',
      'accept-ranges': 'bytes', 'content-type': 'application/octet-stream',
    };
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
    if (route.request().method() === 'HEAD' || !m) {
      await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(bytes.length) }, body: m ? bytes : '' });
      return;
    }
    const from = Number(m[1]);
    const to = m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
    await route.fulfill({ status: 206, body: bytes.subarray(from, to + 1), headers: { ...headers, 'content-range': `bytes ${from}-${to}/${bytes.length}` } });
  });
  await page.goto('/?test=1');
  await page.locator('.olv-url-input').fill(url);
  await page.locator('.olv-url-btn').click();
  await expectRefusal(page, DAMAGED);

  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  const panel = page.locator('.olv-streaming-panel');
  await expect(panel).toContainText('Current view ready', { timeout: 30_000 });
  await waitForLoadIdle(page);
  await dropBytes(page, damagedCopc(), 'damaged.copc.laz');
  await expectRefusal(page, DAMAGED);
  await expect(panel).toContainText('Current view ready');
  await expect(panel).toContainText('terrain-access-utm');
  await expect(page.locator('.olv-empty')).toBeHidden();
});
