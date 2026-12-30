import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { showWorkspaceMode } from './helpers';
import { dropBytes } from './geomFixtures';

/**
 * A PTX that ends inside its second block, or whose first block holds fewer
 * records than its grid before the second block starts, opens as truncated, and the Export
 * panel and the XYZ it writes say so. A PTX whose blocks differ in colour
 * writes the uncoloured points as missing colour, not black.
 */

const HEAD = ['0 0 0', '1 0 0', '0 1 0', '0 0 1', '1 0 0 0', '0 1 0 0', '0 0 1 0', '0 0 0 1'];

/** A block of `records.length` columns by one row. */
function block(records: string[]): string {
  return [String(records.length), '1', ...HEAD, ...records].join('\n') + '\n';
}

const FIRST = block(['10 2 3 0.5', '11 2 3 0.5', '12 4 5 0.5']);

async function openExport(page: Page, text: string): Promise<Locator> {
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await dropBytes(page, new TextEncoder().encode(text), 'scan.ptx');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 20_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  return panel;
}

async function exportXyz(page: Page, panel: Locator): Promise<string> {
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  const wait = page.waitForEvent('download', (d) => /\.xyz$/i.test(d.suggestedFilename()));
  await panel.locator('.olv-bc-convert').click();
  return readFileSync((await (await wait).path())!, 'utf8');
}

test('a PTX cut short in its second block exports as a truncated file', async ({ page }) => {
  // The second block declares a 1x1 grid and the file ends before its record.
  const text = FIRST + ['1', '1', ...HEAD].join('\n') + '\n';
  const panel = await openExport(page, text);
  await expect(page.locator('.olv-project-card')).toContainText('Truncated: 3 of 4 points read');
  const basis = 'Point basis: truncated file (3 of 4 declared points read)';
  await expect(panel.locator('.olv-export-summary')).toContainText(basis);
  const xyz = await exportXyz(page, panel);
  expect(xyz).toContain(`# ${basis}\n`);
  expect(xyz).not.toContain('full file');
});

test('a PTX block with records missing before the next block exports only its points, as truncated', async ({ page }) => {
  // A 12x1 first block holding one record, then a second block translated
  // 1000 along x: its header lines must not be read as points.
  const second = ['1', '1', '1000 0 0', '1 0 0', '0 1 0', '0 0 1', '1 0 0 0', '0 1 0 0', '0 0 1 0', '1000 0 0 1', '20 2 3 0.5'];
  const text = ['12', '1', ...HEAD, '10 2 3 0.5', ...second].join('\n') + '\n';
  const panel = await openExport(page, text);
  await expect(page.locator('.olv-project-card')).toContainText('Truncated: 2 of 13 points read');
  const basis = 'Point basis: truncated file (2 of 13 declared points read)';
  await expect(panel.locator('.olv-export-summary')).toContainText(basis);
  const xyz = await exportXyz(page, panel);
  expect(xyz).toContain(`# ${basis}\n`);
  expect(xyz).not.toContain('full file');
  const rows = xyz.split('\n').filter((l) => l && !l.startsWith('#')).map((r) => r.split(' ').slice(0, 3).join(' '));
  expect(rows).toEqual(['10.000 2.000 3.000', '1020.000 2.000 3.000']);
});

test('a PTX with an uncoloured block writes its colour as missing, not black', async ({ page }) => {
  const text = FIRST + block(['20 2 3 0.5 17 83 201']);
  const panel = await openExport(page, text);
  const rows = (await exportXyz(page, panel)).split('\n').filter((l) => l && !l.startsWith('#'));
  expect(rows).toContain('20.000 2.000 3.000 17 83 201');
  expect(rows).toContain('10.000 2.000 3.000 nan nan nan');
  expect(rows.some((r) => r.endsWith(' 0 0 0'))).toBe(false);
});
