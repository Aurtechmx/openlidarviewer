import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { denseGridPlyBytes, dropDenseGridPly, openToolPage, placeTestDistance, waitForLoadIdle } from './helpers';

/**
 * A session opened with no scan says which scan it needs and offers "Open
 * scan". The button opens the file picker, so a phone user, who cannot drop a
 * file, can still bring in the scan. The chosen file takes the normal open
 * path and the held restore applies to it.
 *
 * The session is saved in one browser context and opened in a new one, so
 * nothing but the file carries over. The restore runs on a desktop viewport
 * and on a phone viewport with touch.
 */

type Api = { getMeasurementCount: () => number };

const measurementCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.getMeasurementCount());

async function freshPage(browser: Browser, info: TestInfo, phone = false): Promise<Page> {
  const use = info.project.use;
  const ctx = await browser.newContext({
    baseURL: use.baseURL,
    storageState: use.storageState,
    ...(phone
      ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
      : { viewport: use.viewport ?? { width: 1280, height: 720 } }),
  });
  const page = await ctx.newPage();
  await page.goto('/?test=1');
  return page;
}

/** Open the dense grid, measure one distance and save the session. */
async function savedSession(browser: Browser, info: TestInfo): Promise<string> {
  const page = await freshPage(browser, info);
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await openToolPage(page, 'Measure');
  await placeTestDistance(page);
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  const text = readFileSync((await (await download).path())!, 'utf8');
  await page.context().close();
  return text;
}

for (const phone of [false, true]) {
  test(`the waiting-session notice opens the scan picker (${phone ? 'phone' : 'desktop'})`, async ({ browser, browserName }, info) => {
    test.skip(phone && browserName === 'firefox', 'Firefox has no mobile emulation');
    test.setTimeout(180_000);
    const saved = await savedSession(browser, info);

    const page = await freshPage(browser, info, phone);
    await expect(page.locator('.olv-empty')).toBeVisible();
    await waitForLoadIdle(page);
    await page.evaluate((text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'saved.olvsession'));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, saved);

    const toast = page.locator('.olv-lasso-toast.olv-visible:not(.olv-lane-wait)');
    await expect(toast).toContainText('Open or drop “dense-grid.ply”', { timeout: 60_000 });
    const open = toast.getByRole('button', { name: 'Open scan' });
    await expect(open).toBeVisible();

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.click()]);
    await chooser.setFiles({ name: 'dense-grid.ply', mimeType: 'application/octet-stream', buffer: Buffer.from(denseGridPlyBytes()) });

    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
    await expect.poll(() => measurementCount(page), { timeout: 20_000 }).toBe(1);
    await page.context().close();
  });
}
