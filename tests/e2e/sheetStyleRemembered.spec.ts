import { test, expect, type Page } from '@playwright/test';
import { isBenignPageError } from './pageErrors';
import { showWorkspaceMode } from './helpers';

/**
 * The sheet style chosen on the Export tab is still chosen after a reload:
 * it is remembered on this device.
 */

const N = 2_000;

async function lasBase64(n: number): Promise<string> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const intensity = new Uint16Array(n);
  const classification = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = 400000 + (i % 1000) * 1.5;
    y[i] = 5200000 + Math.floor(i / 1000) * 1.5;
    z[i] = 55 + (i % 13) * 0.4;
    intensity[i] = i & 0xffff;
    classification[i] = 2 + (i % 2) * 4;
  }
  return Buffer.from(writeLas14({ count: n, x, y, z, intensity, classification }, { epsg: 32610 })).toString('base64');
}

async function dropBase64(page: Page, base64: string, name: string): Promise<void> {
  const dt = await page.evaluateHandle(({ b, n }) => {
    const bin = atob(b);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const d = new DataTransfer();
    d.items.add(new File([bytes], n));
    return d;
  }, { b: base64, n: name });
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

async function openScan(page: Page, base64: string): Promise<ReturnType<Page['locator']>> {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await dropBase64(page, base64, 'site.las');
  await expect(page.locator('.olv-empty-title')).toBeHidden({ timeout: 60_000 });
  await showWorkspaceMode(page, 'output');
  const style = page.locator('.olv-export-panel .olv-sheet-style').first();
  await expect(style).toBeAttached({ timeout: 30_000 });
  await style.scrollIntoViewIfNeeded();
  return style;
}

test('the sheet style is remembered across a reload', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  const base64 = await lasBase64(N);

  let style = await openScan(page, base64);
  await expect(style.locator('input[value="light"]')).toBeChecked();
  await style.locator('label', { hasText: 'Dark' }).click();
  await expect(style.locator('input[value="dark"]')).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('olv.deliverable.sheetStyle:v1'))).toBe('dark');

  style = await openScan(page, base64);
  await expect(style.locator('input[value="dark"]')).toBeChecked();
  expect(errors).toEqual([]);
});
