import { test, expect } from '@playwright/test';
import { dropDenseGridPly, showWorkspaceMode } from './helpers';

/**
 * The Export panel's Session row: Save session runs the palette's own action
 * and downloads an .olvsession, for a scan with nothing measured (the case
 * the Measurements panel, which shows only once there is a measurement,
 * never reaches).
 */

test('Export panel: Save session in the Session row downloads an .olvsession', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) {
    await panel.locator('.olv-panel-head').click();
  }
  const session = panel.locator('.olv-export-product-group', {
    has: page.locator('.olv-bc-section-label', { hasText: /^Session$/ }),
  });
  await expect(session).toBeVisible();
  const save = session.locator('button[data-action="session.export"]');
  await expect(save).toBeEnabled();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    save.click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.olvsession$/);
  // The run reached the action: no reason is left under the row.
  await expect(session.locator('.olv-export-fullres-hint[role="status"]')).toHaveText('');
});
