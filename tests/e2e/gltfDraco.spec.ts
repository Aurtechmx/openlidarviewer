import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { dropBytes } from './geomFixtures';

/**
 * A Draco-compressed GLB opens with the decoder that ships in the app. The
 * page runs under its real Content-Security-Policy here (the production
 * preview), so this also shows the decoder compiles and runs under it, and
 * that loading it asks nothing of any other origin.
 */

const fixture = (): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL('../fixtures/tiny-draco.glb', import.meta.url))));

test('a Draco-compressed GLB opens and requests nothing from another origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const blobWorkers: string[] = [];
  const policy: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (/^(data|blob):/.test(url)) return;
    if (new URL(url).origin !== origin) foreign.push(url);
  });
  page.on('worker', (w) => { if (w.url().startsWith('blob:')) blobWorkers.push(w.url()); });
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) policy.push(m.text()); });
  await page.goto('/?test=1');
  await dropBytes(page, fixture(), 'tiny-draco.glb');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.olv-empty')).toBeHidden();
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);
  expect(foreign).toEqual([]);
  expect(blobWorkers).toEqual([]);
  expect(policy).toEqual([]);
});

test('a GLB whose Draco data cannot be decoded is refused with the reason', async ({ page }) => {
  await page.goto('/?test=1');
  const bytes = fixture();
  // Overwrite the Draco stream, which fills the binary chunk at the end of the file.
  bytes.fill(0xff, bytes.length - 60);
  await dropBytes(page, bytes, 'broken-draco.glb');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  await expect(toast).toContainText('Draco data that cannot be decoded');
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});

test('a Draco-compressed GLB opens offline once the app is available offline', async ({ page, context, browserName }) => {
  // Same harness limit and setup as offlineReady.spec.ts.
  test.skip(browserName === 'webkit', 'Playwright WebKit cannot reload offline behind a service worker');
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false, configurable: true });
  });
  await page.goto('/');
  await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }),
      );
    }
  });
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.locator('.olv-palette')).toBeVisible();
  await page.keyboard.type('Make available offline');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/The app is available offline \([\d.]+ MB\)/)).toBeVisible({ timeout: 60_000 });
  if (browserName === 'chromium') {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.clearBrowserCache');
  }
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 30_000 });
    await dropBytes(page, fixture(), 'tiny-draco.glb');
    await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.olv-toast-error')).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
});
