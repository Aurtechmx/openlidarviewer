/**
 * The Data home: the layer list plus a `Classes` list (open when the scan is classified) and a `Source and
 * metadata` row. The class legend is a page under Data; Layer Health lives in
 * the right rail (View). Running a Field Simulation Lab from the palette
 * opens its Analyse page.
 * Deterministic project, committed classified `tiny.las` and the dense grid.
 */
import { test, expect } from '@playwright/test';
import { dropDenseGridPly, dropTinyLas, dropTinyPly, firePaletteAction, showWorkspaceMode, clickTaskBack } from './helpers';

test.describe('Data home', () => {
  test.slow();

  for (const change of ['the rows refresh', 'the count changes'] as const) {
    test(`a press on Classes opens the page when ${change} before the release`, async ({ page }) => {
      await page.goto('/');
      await dropTinyPly(page);
      await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
      await showWorkspaceMode(page, 'data');
      const value = page.locator('.olv-data-row:visible', { hasText: 'Classes' }).locator('.olv-data-row-value');
      await expect(value).toHaveText('None · can be derived', { timeout: 20_000 });
      const box = (await value.boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      if (change === 'the count changes') await value.evaluate((v) => { v.textContent = 'None detected'; });
      else {
        // The rows refresh one frame after the class legend changes.
        await page.evaluate(async () => {
          const mark = document.createElement('span');
          document.querySelector('.olv-class-panel')!.append(mark);
          mark.remove();
          for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        });
      }
      await page.mouse.up();
      await expect(page.locator('#olv-ws-mode-data .olv-ws-task-title')).toHaveText('Classes');
    });
  }

  test('open LAS -> Data -> Layer Health in the Inspector -> Classes page -> toggle a class -> Back', async ({ page }) => {
    await page.goto('/');
    await dropTinyLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await showWorkspaceMode(page, 'data');

    const home = page.locator('#olv-ws-mode-data');
    const classesRow = home.locator('.olv-data-class-open');
    const classesToggle = home.locator('.olv-data-class-toggle');
    await expect(home.locator('.olv-layers-section')).toBeVisible();
    await expect(classesToggle).toContainText(/\d+ detected/, { timeout: 20_000 });
    // A classified scan opens with its class list shown on the home.
    await expect(classesToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(home.locator('.olv-data-class-item').first()).toBeVisible();
    await expect(home.locator('.olv-data-row', { hasText: 'Source and metadata' })).toBeVisible();
    await expect(home.locator('.olv-class-panel')).toBeHidden();
    await expect(home.locator('.olv-reclass-panel')).toBeHidden();

    // Layer Health is per-scan: it sits in the Inspector, never in the left rail.
    await expect(page.locator('#olv-left-panels .olv-layerhealth-card')).toHaveCount(0);
    await expect(page.locator('.olv-inspector .olv-layerhealth-card')).toHaveCount(1, { timeout: 20_000 });

    await classesRow.click();
    const title = home.locator('.olv-ws-task-title');
    await expect(title).toHaveText('Classes');
    await expect(title).toBeFocused();
    const legend = home.locator('.olv-class-panel');
    await expect(legend).toBeVisible();
    // Edit classes rides with the legend onto the page.
    await expect(legend.locator('.olv-reclass-panel')).toBeVisible({ timeout: 20_000 });
    await expect(home.locator('.olv-layers-section')).toBeHidden();

    const check = legend.locator('.olv-cl-row .olv-cl-check').first();
    await check.uncheck();
    await expect(legend.locator('.olv-cl-banner')).toBeVisible();

    await clickTaskBack(page, 'data');
    await expect(legend).toBeHidden();
    await expect(classesRow).toBeVisible();
    // Navigation is presentation only: the hidden class stays hidden.
    await classesRow.click();
    await expect(check).not.toBeChecked();
  });

  test('Flow Pulse from the palette while in Tools opens its Analyse page', async ({ page }) => {
    await page.goto('/?test=1');
    await dropDenseGridPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await showWorkspaceMode(page, 'work');
    await firePaletteAction(page, 'Flow Pulse', 'Flow Pulse: drainage paths and catchments');
    await expect(page.locator('.olv-analyse-page[data-page="flow-pulse"]')).toBeVisible();
    await expect(page.locator('.olv-ws-tab[data-mode="analyse"]')).toHaveAttribute('aria-selected', 'true');
  });
});
