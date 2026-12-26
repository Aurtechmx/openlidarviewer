import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openClipAdvanced, openToolPage, showWorkspaceMode, waitForCameraSettled, waitForLoadIdle } from './helpers';
import { placeNote } from './placeNote';

/**
 * What a session and a review package bring back in a fresh page: a clip box
 * the user set and turned off, and the chosen one of two saved views with the
 * same name.
 */

type Vec = [number, number, number];
type Session = { camera?: { position: Vec }; clip?: { enabled: boolean }; views: Array<{ name: string; camera: { position: Vec } }> };

async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const { baseURL, storageState } = info.project.use;
  const page = await (await browser.newContext({ baseURL, storageState, viewport: { width: 1280, height: 720 } })).newPage();
  await page.goto('/?test=1');
  return page;
}

async function openScan(page: Page, scan: 'geomA' | 'geomB' = 'geomA'): Promise<void> {
  await dropBytes(page, (await geomFixtures())[scan], scan === 'geomA' ? 'geom-a.las' : 'geom-b.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 90_000 });
  await waitForLoadIdle(page);
}

async function save(page: Page): Promise<string> {
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  return readFileSync((await (await download).path())!, 'utf8');
}

const bounds = async (page: Page): Promise<string[]> => {
  await openToolPage(page, 'Clip box');
  const clip = page.locator('.olv-clip-panel');
  await openClipAdvanced(clip);
  return clip.locator('input.olv-clip-num').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
};

test('a clip box that is set and turned off comes back turned off from a session', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const first = await freshPage(browser, info);
  await openScan(first);
  const fitted = await bounds(first);
  const xMax = first.locator('.olv-clip-panel input.olv-clip-num').nth(1);
  await xMax.fill(String((Number(fitted[0]) + Number(fitted[1])) / 2));
  await xMax.press('Enter');
  const set = await bounds(first);
  expect(set).not.toEqual(fitted);
  const text = await save(first);
  expect((JSON.parse(text) as Session).clip?.enabled).toBe(false);
  await first.context().close();

  for (const scanFirst of [true, false]) {
    const page = await freshPage(browser, info);
    const restore = () => dropBytes(page, new TextEncoder().encode(text), 'box.olvsession');
    if (scanFirst) await openScan(page);
    await restore();
    if (!scanFirst) {
      await page.waitForFunction(() => 'getMeasurementCount' in ((window as unknown as { __OLV_TEST_API__?: object }).__OLV_TEST_API__ ?? {}), undefined, { timeout: 60_000 });
      await openScan(page);
    }
    await expect.poll(() => bounds(page), { timeout: 30_000 }).toEqual(set);
    await expect(page.locator('.olv-clip-panel .olv-clip-enable input')).not.toBeChecked();
    await expect(page.locator('.olv-ss-clip')).toBeHidden();
    await page.context().close();
  }

  // Another scan refuses the waiting session, and its own session has no clip box.
  const other = await freshPage(browser, info);
  await dropBytes(other, new TextEncoder().encode(text), 'box.olvsession');
  await other.waitForFunction(() => 'getMeasurementCount' in ((window as unknown as { __OLV_TEST_API__?: object }).__OLV_TEST_API__ ?? {}), undefined, { timeout: 60_000 });
  await openScan(other, 'geomB');
  await expect(other.locator('.olv-lasso-toast', { hasText: 'captured over a different scan' })).toBeVisible({ timeout: 30_000 });
  expect((JSON.parse(await save(other)) as Session).clip).toBeUndefined();
  await other.context().close();
});

test('a finding opens the chosen one of two saved views with the same name', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const author = await freshPage(browser, info);
  await openScan(author);
  await placeNote(author, 'Pit edge');
  for (const key of ['Top', 'Front']) {
    await firePaletteAction(author, key, key);
    await waitForCameraSettled(author);
    await showWorkspaceMode(author, 'data');
    if (!(await author.locator('.olv-view-save').isVisible())) await author.locator('.olv-inspector summary', { hasText: 'Saved views' }).click();
    await author.locator('.olv-view-save').click();
    const name = author.locator('.olv-view-name').last();
    await name.fill('Detail');
    await name.press('Enter');
  }
  const saved = JSON.parse(await save(author)) as Session;
  expect(saved.views.map((v) => v.name)).toEqual(['Detail', 'Detail']);
  expect(saved.views[0]!.camera.position).not.toEqual(saved.views[1]!.camera.position);

  await firePaletteAction(author, 'create review package', 'Create review package');
  const dialog = author.getByRole('dialog', { name: 'Create review package' });
  await dialog.getByLabel('Saved view for Pit edge').selectOption({ label: 'Saved view: Detail (1 of 2 with this name)' });
  await dialog.getByRole('checkbox', { name: /^Scan files \(1, / }).check();
  await dialog.getByRole('checkbox', { name: 'Include the other saved views (1)' }).check();
  await dialog.getByRole('button', { name: 'Create package' }).click();
  const download = author.waitForEvent('download');
  await author.locator('.olv-review-panel').getByRole('button', { name: /^Download/ }).click({ timeout: 60_000 });
  const bytes = new Uint8Array(readFileSync((await (await download).path())!));
  await author.context().close();

  const page = await freshPage(browser, info);
  await dropBytes(page, bytes, 'pit.olvreview');
  const review = page.locator('.olv-review-panel');
  await review.getByRole('button', { name: 'Open included scan' }).click({ timeout: 60_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  const open = review.getByRole('button', { name: /^Open saved view/ });
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await open.click();
  await waitForCameraSettled(page);
  const at = (JSON.parse(await save(page)) as Session).camera!.position;
  saved.views[0]!.camera.position.forEach((v, i) => expect(at[i]).toBeCloseTo(v, 3));
  await page.context().close();
});
