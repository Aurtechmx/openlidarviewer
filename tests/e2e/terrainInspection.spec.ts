import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel } from './helpers';
import { analyse, openAndAnalyse, openScanWithGap, panelOf, watch } from './terrainInspectionScan';

/**
 * Inspect terrain on a scan with a gap in its ground: a group of cells is
 * selected and drawn, a profile across it is added, the group is saved as a
 * finding, and a review package shows its record on a fresh page. A second
 * terrain run takes the cells out of the scene, and the panel works on a phone.
 */

test('a group is inspected, saved as a finding, and shown by a review package', async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  watch(page, errors);
  await openScanWithGap(page);
  await openAnalysePanel(page);
  const launch = page.locator('.olv-inspection-launch');
  await analyse(page);
  await expect(launch).toBeEnabled();

  // From the keyboard, and back to the button on Escape.
  const panel = panelOf(page);
  await launch.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toContainText(/groups? needs? a check\./, { timeout: 60_000 });
  await expect(panel).toContainText('Sensitivity is not included, so no cell is flagged for it.');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(launch).toBeFocused();
  await page.keyboard.press('Enter');

  const row = panel.locator('.olv-inspection-row', { hasText: 'Long interpolation' }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('checkbox', { name: 'Show in the scene' })).toBeChecked();
  await panel.getByRole('button', { name: 'Focus' }).click();
  await info.attach('selected group', { body: await page.screenshot(), contentType: 'image/png' });
  await page.screenshot({ path: info.outputPath('selected-group.png') });

  await panel.getByRole('button', { name: 'Draw profile' }).click();
  await expect(panel).toContainText(/was added to the measurements\. \d+ of \d+ stations have points/);
  await panel.getByRole('textbox', { name: 'Note' }).fill('Return to survey the gap.');
  await panel.getByRole('button', { name: 'Save as finding' }).click();
  await expect(panel.getByRole('button', { name: 'Show cells' })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('saved-finding.png') });
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);

  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  const record = make.getByRole('checkbox', { name: /^Include the terrain record of Long interpolation/ });
  await expect(record).not.toBeChecked({ timeout: 30_000 });
  await record.check();
  await expect(make.getByRole('region', { name: /^What the terrain record of Long interpolation/ })).toContainText('long interpolation');
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const preview = page.locator('.olv-review-panel');
  await expect(preview).toContainText('Analysis records (archived)', { timeout: 60_000 });
  await expect(preview).toContainText('The format 1 copy leaves out: Terrain record (gap.las).');
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), preview.getByRole('button', { name: 'Download package' }).click()]);
  const bytes = readFileSync((await d.path())!);

  const { readZipDirectory, readZipEntry } = await import('../../src/io/zipRead');
  const blob = new Blob([new Uint8Array(bytes)]);
  const files = new Map<string, string>();
  for (const e of await readZipDirectory(blob)) files.set(e.name, new TextDecoder().decode(await readZipEntry(blob, e)));
  expect(JSON.parse(files.get('review.json')!)).toMatchObject({ version: 2, analysisRecords: [{ id: 'terrain-finding-1', kind: 'terrain-finding' }] });
  const { payload } = JSON.parse(files.get('analysis/terrain-finding-1.json')!) as { payload: { reasonCode: number; interpolated: number; levelCounts: number[]; measured: number } };
  expect(payload).toMatchObject({ reasonCode: 1, measured: 0, sensitivityIncluded: false });
  expect(payload.levelCounts.reduce((a, b) => a + b)).toBe(payload.interpolated);

  const context = await browser.newContext({ baseURL: info.project.use.baseURL, storageState: info.project.use.storageState, viewport: info.project.use.viewport });
  const fresh = await context.newPage();
  watch(fresh, errors);
  await fresh.goto('/?test=1');
  await expect(fresh.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(fresh, new Uint8Array(bytes), d.suggestedFilename());
  const review = fresh.locator('.olv-review-panel');
  await expect(review).toContainText('Analysis records (archived)', { timeout: 60_000 });
  await expect(review).toContainText('long interpolation');
  await expect(review).toContainText('Return to survey the gap.');
  await expect(fresh.locator('.olv-layer')).toHaveCount(0);
  await context.close();
  expect(errors).toEqual([]);
});

test('a second terrain run ends the inspection, and the step search states its thresholds', async ({ page }) => {
  test.setTimeout(180_000);
  await openAndAnalyse(page);
  await firePaletteAction(page, 'inspect terrain', 'Inspect terrain');
  const panel = panelOf(page);
  await panel.locator('.olv-inspection-row').first().click({ timeout: 60_000 });

  await panel.locator('.olv-inspection-steps > summary').click();
  const search = panel.getByRole('button', { name: 'Search', exact: true });
  await expect(search).toBeDisabled();
  await panel.getByLabel('Height floor (m)').fill('0.5');
  await panel.getByLabel('Ratio to the change beside it').fill('3');
  await search.click();
  await expect(panel).toContainText('With a floor of 0.5 m and a ratio of 3: 0 cell edges in 0 steps, and 0 cells standing alone.', { timeout: 30_000 });

  await page.locator('.olv-analyse-run').evaluate((b) => { (b as HTMLButtonElement).click(); });
  await expect(panel).toContainText('The terrain result changed', { timeout: 60_000 });
  await expect(panel.locator('.olv-inspection-row').first()).toBeHidden();
  await expect(page.locator('.olv-analyse-run')).toBeEnabled({ timeout: 60_000 });
  const again = panel.getByRole('button', { name: 'Inspect again' });
  await again.click();
  await expect(panel.locator('.olv-inspection-row').first()).toBeVisible({ timeout: 60_000 });
});

for (const [where, size] of [['a desktop', { width: 1200, height: 850 }], ['a phone', { width: 390, height: 844 }]] as const) {
  test(`on ${where} the command palette and the shortcut list open over the panel`, async ({ page }) => {
    test.setTimeout(180_000);
    await openAndAnalyse(page);
    await page.setViewportSize(size);
    await firePaletteAction(page, 'inspect terrain', 'Inspect terrain');
    await expect(panelOf(page).locator('.olv-inspection-row').first()).toBeVisible({ timeout: 60_000 });
    // Clicked with the pointer, so a panel over the row fails here.
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.locator('.olv-palette-input').fill('keyboard shortcuts');
    const row = page.locator('.olv-palette-row').first();
    const box = (await row.boundingBox())!;
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.olv-palette'), [box.x + box.width - 8, box.y + 8])).toBe(true);
    await row.click();
    const sheet = page.locator('.olv-shortcuts');
    await expect(sheet).toBeVisible();
    const over = (await panelOf(page).boundingBox())!;
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.olv-shortcuts'), [over.x + over.width / 2, over.y + over.height / 2])).toBe(true);
  });
}

test('on a phone the panel fills the width, folds to show the scene, and scrolls to its last control', async ({ page }, info) => {
  test.setTimeout(180_000);
  await openAndAnalyse(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await firePaletteAction(page, 'inspect terrain', 'Inspect terrain');
  const panel = panelOf(page);
  await panel.locator('.olv-inspection-row').first().click({ timeout: 60_000 });
  for (const name of ['Focus', 'Draw profile', 'Save as finding']) {
    const b = panel.getByRole('button', { name });
    await b.scrollIntoViewIfNeeded();
    await expect(b).toBeInViewport();
    const box = (await b.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await page.screenshot({ path: info.outputPath('phone.png') });
  await panel.getByRole('button', { name: 'Focus' }).click();
  const fold = panel.locator('.olv-inspection-fold');
  await expect(fold).toHaveText('Show panel');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  expect((await panel.boundingBox())!.height).toBeLessThan(200);
  await page.screenshot({ path: info.outputPath('phone-folded.png') });
  await fold.click();
  await expect(panel.getByRole('button', { name: 'Save as finding' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
