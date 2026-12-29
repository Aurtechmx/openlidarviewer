import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { openToolPage, showWorkspaceMode, waitForLoadIdle } from './helpers';
import { buildSpectralLas, spectralGrid } from '../helpers/spectralLas';

/**
 * A project imported before its scan is open: the credit it records reaches
 * the scan when that scan opens later, matched by content, never by name.
 */

test.setTimeout(120_000);

const NAME = 'tile.las';
// Colours the 8-bit display restores exactly, so a PLY export asks nothing.
const grid = spectralGrid().map((p) => ({ ...p, rgb: [257, 514, 771] as [number, number, number], nir: undefined }));
const SCAN = buildSpectralLas(7, grid);
// Same name and size, other content.
const OTHER = buildSpectralLas(7, grid.map((p) => ({ ...p, z: p.z + 3 })));
const CREDIT = {
  requiredCredit: 'Example survey agency',
  provider: 'Example survey agency',
  survey: 'Example survey 2020',
  tile: null,
  period: '2020',
  source: 'https://data.example.org/tile.laz',
  terms: 'open licence',
  termsUrl: null,
};

type Saved = Record<string, unknown> & { scanSummary?: { contentFingerprint?: string } };

async function savedOn(page: Page): Promise<Saved> {
  await page.goto('/?test=1');
  await dropBytes(page, SCAN, NAME);
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  const saved = JSON.parse(readFileSync((await (await download).path())!, 'utf8')) as Saved;
  expect(saved.scanSummary?.contentFingerprint).toBeTruthy();
  return saved;
}

async function importBeforeScan(page: Page, saved: Saved): Promise<void> {
  await page.goto('/?test=1');
  const session = {
    ...saved,
    sourceCredits: [{ layerName: 'any name', contentFingerprint: saved.scanSummary!.contentFingerprint, credits: [CREDIT] }],
  };
  const dt = await page.evaluateHandle((text) => {
    const d = new DataTransfer();
    d.items.add(new File([text], 'saved.olvsession'));
    return d;
  }, JSON.stringify(session));
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  await expect(page.getByText(/^Session (restored|read)/).first()).toBeVisible({ timeout: 20_000 });
}

async function plyText(page: Page, bytes: Uint8Array, layers = 1): Promise<string> {
  await dropBytes(page, bytes, NAME);
  await expect(page.locator('.olv-layer')).toHaveCount(layers, { timeout: 60_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  const btn = panel.locator('.olv-export-btn', { hasText: /^PLY$/ });
  if (!(await btn.isVisible())) await panel.locator('summary', { hasText: /^Points on screen/ }).click();
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await btn.click();
  // The scan carries GPS time, which PLY cannot hold: allow the reduced copy.
  await page.getByRole('button', { name: 'Export reduced copy' }).click();
  return readFileSync((await (await pending).path())!, 'utf8');
}

test('a credit imported before its scan opens reaches that scan, and no file of the same name', async ({ page }) => {
  const saved = await savedOn(page);
  // Each goto starts a fresh page, so nothing but the session file carries over.
  await importBeforeScan(page, saved);
  expect(await plyText(page, SCAN)).toContain('Example survey agency. Example survey 2020, 2020.');
  // The first scan opened is another file of the same name; the matching one opens second.
  await importBeforeScan(page, saved);
  expect(await plyText(page, OTHER)).not.toContain('Example survey agency');
  expect(await plyText(page, SCAN, 2)).toContain('Example survey agency. Example survey 2020, 2020.');
});
