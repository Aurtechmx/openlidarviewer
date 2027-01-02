import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { dropBytes } from './geomFixtures';

/** A room shell sampled every 10 cm. Sizes are in decimetres, the base in metres. */
function room(w: number, d: number, h: number, base: number): string[] {
  const out: string[] = [];
  const add = (x: number, y: number, z: number): void => { out.push(`${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`); };
  for (let i = 0; i <= w; i++) for (let j = 0; j <= d; j++) { add(i / 10, j / 10, base); add(i / 10, j / 10, base + h / 10); }
  for (let k = 1; k < h; k++) {
    const z = base + k / 10;
    for (let i = 0; i <= w; i++) { add(i / 10, 0, z); add(i / 10, d / 10, z); }
    for (let j = 1; j < d; j++) { add(0, j / 10, z); add(w / 10, j / 10, z); }
  }
  return out;
}

test('a level is picked, measured on its own, and the whole interior comes back', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const points = [...room(140, 80, 30, 0), ...room(80, 50, 25, 3.3)];
  const ply = `ply\nformat ascii 1.0\nelement vertex ${points.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${points.join('\n')}\n`;
  await page.goto('/');
  await dropBytes(page, new TextEncoder().encode(ply), 'two-levels.ply');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });

  await page.getByRole('tab', { name: 'Analyse' }).click();
  await page.getByRole('button', { name: /^Objects & Space/ }).click();
  const panel = page.locator('.olv-object-panel');
  const value = (label: string) => panel.locator('.olv-object-row', { hasText: label }).locator('.olv-object-value');
  const level = (name: string) => panel.locator('.olv-object-levels').getByRole('button', { name, exact: true });
  await expect(level('All levels')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await expect(value('Ceiling height')).toHaveText('—');
  // A plan shows one level, so it waits for a choice.
  const plan = panel.getByRole('button', { name: 'Floor plan preview' });
  await expect(plan).toBeDisabled();
  await expect(panel).toContainText('A floor plan shows one level. Choose a level above');

  await level('Level 1').click();
  await expect(level('Level 1')).toHaveAttribute('aria-pressed', 'true');
  await expect(value('Ceiling height')).toContainText(/^(2\.9|3\.0)/);
  const sheet = page.waitForEvent('download');
  await plan.click();
  const file = await sheet;
  expect(file.suggestedFilename()).toMatch(/level-1.*floorplan\.svg$/i);
  expect(readFileSync((await file.path())!, 'utf8')).toContain('<svg');
  await level('Level 2').click();
  await expect(level('Level 2')).toHaveAttribute('aria-pressed', 'true');
  await expect(value('Ceiling height')).toContainText(/^2\.[45]/);
  await level('All levels').click();
  await expect(level('All levels')).toHaveAttribute('aria-pressed', 'true');
  await expect(value('Ceiling height')).toHaveText('—');
  await expect(plan).toBeDisabled();
});
