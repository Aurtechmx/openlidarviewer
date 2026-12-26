/**
 * Show flight path: a CSV is read, drawn over the scan in file order and
 * reported in the dialog; a path off the scan is flagged; a file without
 * X, Y and Z is refused; closing the scan removes the path.
 */
import { test, expect, type Page } from '@playwright/test';
import { dropFixtureFile, closeScanFromDock } from './helpers';

async function openFlightPathDialog(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.locator('.olv-palette')).toBeVisible();
  await page.locator('.olv-palette-input').fill('flight path');
  await page.locator('.olv-palette-row', { hasText: 'Show flight path' }).first().click();
  await expect(page.locator('.olv-modal-title', { hasText: 'Flight path' })).toBeVisible();
}

const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });

test.describe('Flight path', () => {
  test.slow();

  test('draws a path over the scan, flags one off it, refuses a file without coordinates', async ({ page }) => {
    await page.goto('/?test=1');
    await dropFixtureFile(page, 'ground-points/survey.las');
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

    await openFlightPathDialog(page);
    const status = page.locator('.olv-flight-path-dialog [role="status"]');
    await expect(status).toHaveText('No flight path shown.');
    const input = page.locator('.olv-flight-path-dialog input[type="file"]');

    await input.setInputFiles(csv('path.csv', 'easting,northing,altitude,line\n500001,4100001,140,1\n500003,4100003,141,1\nnan,0,0,1\n500004,4100004,142,2\n500006,4100006,143,2\n'));
    await expect(status).toContainText('path.csv: 4 positions in 2 parts, drawn in file order.');
    await expect(status).toContainText('1 row was skipped (line 4), with an X, Y or Z that cannot be read or more fields than the header names. The path breaks there.');
    await expect(status).not.toContainText('outside the scan');
    await expect(page.locator('.olv-modal-actions button', { hasText: 'Remove path' })).toBeEnabled();

    await input.setInputFiles(csv('far.csv', 'x,y,z\n0,0,0\n1,1,1\n'));
    await expect(status).toContainText('The path lies outside the scan’s extent');

    await input.setInputFiles(csv('nocoords.csv', 'a,b,c\n1,2,3\n4,5,6\n'));
    await expect(status).toContainText('nocoords.csv: The header must name X, Y and Z columns');

    await page.locator('.olv-modal-actions button', { hasText: 'Close' }).click();
    await closeScanFromDock(page);
    await dropFixtureFile(page, 'ground-points/survey.las');
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await openFlightPathDialog(page);
    // The path went with the scan that was closed.
    await expect(status).toHaveText('No flight path shown.');
  });
});
