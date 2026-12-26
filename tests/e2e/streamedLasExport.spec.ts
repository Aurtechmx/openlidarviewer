import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { isBenignPageError } from './pageErrors';
import { showWorkspaceMode } from './helpers';

/**
 * A LAS streamed from disk exports every point: the export reads the file
 * again in parts. The page is told it has almost no device memory, so the
 * plan streams the file from an index instead of loading it.
 */

const N = 120_000;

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

test('a LAS streamed from disk exports every point with its attributes', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'deviceMemory', { value: 0.001, configurable: true });
  });
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  // The stream index needs the origin's private file storage. Without it the
  // file opens without the index, so there is no streamed export to check.
  const hasOpfs = await page.evaluate(() => navigator.storage?.getDirectory?.().then(() => true, () => false) ?? false);
  test.skip(!hasOpfs, 'this browser gives the page no private file storage for the stream index');
  await dropBase64(page, await lasBase64(N), 'streamed.las');
  await expect(page.locator('.olv-empty-title')).toBeHidden({ timeout: 90_000 });

  // The file is indexed before its panels open, which takes most of a minute on a slow machine.
  await expect(page.locator('.olv-ws-tab[data-mode="output"], .olv-msheet-tab[data-tab="output"]').filter({ visible: true }).first()).toBeVisible({ timeout: 90_000 });
  await showWorkspaceMode(page, 'output');
  const exp = page.locator('.olv-export-panel');
  await expect(exp).toBeVisible({ timeout: 30_000 });
  if (await exp.evaluate((el) => el.classList.contains('olv-collapsed'))) await exp.locator('.olv-panel-head').click();
  await expect(exp).not.toContainText('cannot be read again for export');
  await exp.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await expect(exp).toContainText('Every point of the file, read again from the file in parts', { timeout: 30_000 });
  // The export also writes a .prj sidecar, so wait for the point file itself.
  const downloadPromise = page.waitForEvent('download', { predicate: (d) => /\.xyz$/i.test(d.suggestedFilename()), timeout: 120_000 });
  await exp.locator('.olv-bc-convert').click();
  const path = await (await downloadPromise).path();
  const rows = readFileSync(path!, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#') && /^\s*[\d.-]/.test(l));
  expect(rows).toHaveLength(N);
  const first = rows.map((l) => l.trim().split(/[\s,]+/).map(Number)).find((r) => r[0] === 400000 && r[1] === 5200000);
  expect(first).toBeDefined();
  expect(errors).toEqual([]);
});
