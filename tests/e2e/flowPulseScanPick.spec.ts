import { test, expect } from '@playwright/test';
import { dropDenseGridPly, firePaletteAction, openAnalysePanel as openAnalyse } from './helpers';

/**
 * Flow Pulse: picking a cell by clicking the live scan. The inverse mapping
 * and the guard routing are unit-tested (tests/flowScanPick.test.ts,
 * tests/flowPulseLabScanPick.test.ts); this spec pins that a real click on
 * the scan reaches the Lab and traces a path.
 */

test('Pick on the scan traces a path from a clicked scan point', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ })).toBeEnabled({ timeout: 20_000 });
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, { timeout: 20_000 });

  await firePaletteAction(page, 'Flow Pulse', 'Flow Pulse: drainage paths and catchments');
  const labPage = page.locator('.olv-analyse-page[data-page="flow-pulse"]');
  await expect(labPage.locator('.olv-flow-grid-canvas')).toBeVisible({ timeout: 30_000 });

  const toggle = labPage.getByRole('button', { name: 'Pick on the scan' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  const box = (await page.locator('.olv-canvas').boundingBox())!;
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // Spots where the scan canvas itself is under the pointer, not a panel.
  const onCanvas = await page.evaluate(({ x, y }) => {
    const out: Array<[number, number]> = [];
    for (let dy = -240; dy <= 240; dy += 20) for (let dx = -320; dx <= 320; dx += 20) {
      if (document.elementFromPoint(x + dx, y + dy)?.tagName === 'CANVAS') out.push([dx, dy]);
    }
    return out.sort((p, q) => Math.hypot(p[0], p[1]) - Math.hypot(q[0], q[1]));
  }, c);
  expect(onCanvas.length, 'some of the scan canvas is in view beside the lab').toBeGreaterThan(0);

  // A miss reports "No scan point" and keeps picking, so try the nearest spots.
  const selection = labPage.locator('.olv-flow-selection');
  let traced = false;
  for (const [dx, dy] of onCanvas.slice(0, 40)) {
    await page.mouse.click(c.x + dx, c.y + dy);
    if (((await selection.textContent()) ?? '').includes('Path cells')) { traced = true; break; }
  }
  expect(traced, 'a click on the scan traced a path').toBe(true);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});
