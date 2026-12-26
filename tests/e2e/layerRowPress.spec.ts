import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridPly, dropTinyPly, showWorkspaceMode } from './helpers';

/** A click on a scan's row counts, and keyboard focus stays, when another scan opens meanwhile. */
const rows = (page: Page) => page.locator('.olv-layer');
const shown = (page: Page) => rows(page).first().locator('input[type="checkbox"]');

async function oneScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropTinyPly(page);
  await expect(rows(page)).toHaveCount(1, { timeout: 20_000 });
  await showWorkspaceMode(page, 'data');
}

async function press(page: Page): Promise<void> {
  await shown(page).scrollIntoViewIfNeeded();
  const box = (await shown(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test('Show and Hide work when another scan opens during the click', async ({ page }) => {
  await oneScan(page);
  await expect(shown(page)).toBeChecked();
  await press(page);
  await dropDenseGridPly(page);
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await page.mouse.up();
  await expect(shown(page)).not.toBeChecked();
});

test('focus stays on a scan row when another scan opens', async ({ page }) => {
  await oneScan(page);
  await shown(page).focus();
  await dropDenseGridPly(page);
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(shown(page)).toBeFocused();
});

test('a grouped scan keeps the click and the focus when another scan opens', async ({ page }) => {
  await oneScan(page);
  await page.locator('.olv-group-new:not(.olv-add-dataset-row)').click();
  await page.locator('.olv-group-pick input').first().check();
  await expect(page.locator('.olv-group-members .olv-layer')).toHaveCount(1);
  const inGroup = page.locator('.olv-group-members .olv-layer input[type="checkbox"]').first();
  await inGroup.scrollIntoViewIfNeeded();
  const box = (await inGroup.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await dropDenseGridPly(page);
  // The list is drawn after the release, so the second scan is read from the app.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: { activeScan: () => { activeName: string | null } } }).__OLV_TEST_API__.activeScan().activeName)).not.toContain('tiny');
  await page.mouse.up();
  await expect(inGroup).not.toBeChecked();
  await expect(rows(page)).toHaveCount(2);
  await expect(inGroup).toBeFocused();
});
