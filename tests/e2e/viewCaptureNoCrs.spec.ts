import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { showWorkspaceMode } from './helpers';

/**
 * The image export of a scan with no CRS cannot be placed on a map. It
 * downloads the view as a PNG named for what it is, and a message says why.
 */
test('the image export of a scan with no CRS is named a view capture and says why', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomNoCrs, 'no-crs.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await showWorkspaceMode(page, 'output');
  const section = page.locator('details.olv-section-collapsible', { has: page.locator('summary', { hasText: 'Image export' }) });
  await section.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  const button = section.getByRole('button', { name: 'View capture' });
  await expect(button).toBeEnabled({ timeout: 20_000 });
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('no-crs-view-capture.png');
  expect([...readFileSync((await file.path())!).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const message = page.locator('.olv-lasso-toast.olv-visible');
  await expect(message).toContainText('Saved the view on screen, not a placed map image: the scan has no projected or geographic coordinate system');
  await expect(message).toBeVisible();
});

/** An ascii PLY of a small slope, with or without colour. */
function slopePly(colour: boolean): Uint8Array {
  const rows: string[] = [];
  for (let x = 0; x < 30; x++) for (let y = 0; y < 30; y++) rows.push(`${x} ${y} ${x * 0.1}${colour ? ` ${x * 8} ${y * 8} 90` : ''}`);
  const head = ['ply', 'format ascii 1.0', `element vertex ${rows.length}`, 'property float x', 'property float y', 'property float z'];
  if (colour) head.push('property uchar red', 'property uchar green', 'property uchar blue');
  return new TextEncoder().encode([...head, 'end_header', ...rows, ''].join('\n'));
}

test('a view capture of two scans is saved when only the first one has colour', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/?test=1');
  await dropBytes(page, slopePly(true), 'with-colour.ply');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await dropBytes(page, slopePly(false), 'without-colour.ply');
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 60_000 });
  await showWorkspaceMode(page, 'output');
  const section = page.locator('details.olv-section-collapsible', { has: page.locator('summary', { hasText: 'Image export' }) });
  await section.evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  // The picture leaves out the active scan, which has no colour, so the file is named after the other one.
  for (const [name, file] of [['View capture', 'with-colour-view-capture.png'], ['Height map', 'without-colour-height-map.png'], ['View capture', 'with-colour-view-capture.png']] as const) {
    const button = section.getByRole('button', { name });
    await expect(button).toBeEnabled({ timeout: 20_000 });
    const download = page.waitForEvent('download');
    await button.click();
    expect((await download).suggestedFilename()).toBe(file);
  }
});
