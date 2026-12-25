import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { geomFixtures, dropBytes } from './geomFixtures';
import { openToolPage, showWorkspaceMode, waitForLoadIdle } from './helpers';

/**
 * A saved view of two scans, one coloured by density and one by elevation, in
 * the page that saved it and in a fresh page that opens the scans in the other
 * order. The colours, the filter window and the clip are read from the session
 * the page saves next. A scan opened after the import takes the colour mode the
 * session gave it.
 */

type Session = {
  display?: { cleared: string[]; layers?: Array<{ source: { sourceName: string }; colorMode: string }> };
  views: Array<{ display?: Session['display'] }>;
  pointFilters?: { elevation?: number[] };
};
type Scan = { bytes: Uint8Array; name: string };

async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const use = info.project.use;
  const ctx = await browser.newContext({ baseURL: use.baseURL, storageState: use.storageState, viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.goto('/?test=1');
  return page;
}

async function open(page: Page, scans: readonly Scan[]): Promise<void> {
  for (let i = 0; i < scans.length; i++) {
    await dropBytes(page, scans[i]!.bytes, scans[i]!.name);
    await expect(page.locator('.olv-layer')).toHaveCount(i + 1, { timeout: 90_000 });
  }
  await waitForLoadIdle(page);
  await page.locator('.olv-inspector .olv-detail-mode').getByRole('button', { name: 'Advanced' }).click();
}

/** Make a layer the active one and colour it. */
async function colour(page: Page, layer: string, mode: 'Density' | 'Height'): Promise<void> {
  await showWorkspaceMode(page, 'data');
  const pick = page.locator('.olv-layer-name', { hasText: layer });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.olv-inspector .olv-chip', { hasText: new RegExp(`^${mode}$`) }).first().click();
}

async function save(page: Page): Promise<Session> {
  await openToolPage(page, 'Measure');
  const download = page.waitForEvent('download');
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click();
  return JSON.parse(readFileSync((await (await download).path())!, 'utf8')) as Session;
}

async function importSession(page: Page, session: Session): Promise<void> {
  const dt = await page.evaluateHandle((text) => {
    const d = new DataTransfer();
    d.items.add(new File([text], 'saved.olvsession'));
    return d;
  }, JSON.stringify(session));
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

const colours = (s: Session): Record<string, string> => Object.fromEntries((s.display?.layers ?? []).map((l) => [l.source.sourceName, l.colorMode]));

async function savedViews(page: Page): Promise<void> {
  await showWorkspaceMode(page, 'data');
  const summary = page.locator('.olv-inspector summary', { hasText: 'Saved views' });
  if (!(await page.locator('.olv-view-save').isVisible())) await summary.click();
}

test('a saved view brings back the colour mode of each scan and clears a later filter', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const f = await geomFixtures();
  const a = { bytes: f.geomA, name: 'geom-a.las' };
  const b = { bytes: f.geomB, name: 'geom-b.las' };
  const wanted = { 'geom-a.las': 'density', 'geom-b.las': 'elevation' };

  const first = await freshPage(browser, info);
  await open(first, [a, b]);
  await colour(first, 'geom-a.las', 'Density');
  await colour(first, 'geom-b.las', 'Height');
  await savedViews(first);
  await first.locator('.olv-view-save').click();
  const saved = await save(first);
  expect(colours(saved)).toEqual(wanted);
  expect(saved.views[0]!.display!.cleared).toEqual(['classes', 'elevation', 'intensity', 'clip']);
  await first.context().close();

  const page = await freshPage(browser, info);
  await open(page, [b, a]);
  await importSession(page, saved);
  await savedViews(page);
  await expect(page.locator('.olv-view-name')).toHaveCount(1, { timeout: 60_000 });
  expect(colours(await save(page))).toEqual(wanted);

  // Swap the colours and set a height window, then go back to the view.
  await colour(page, 'geom-a.las', 'Height');
  await colour(page, 'geom-b.las', 'Density');
  const min = page.getByLabel('Minimum elevation');
  await min.fill(String(Number(await min.inputValue()) + 1));
  await expect(page.locator('.olv-filter-active')).toHaveCount(1);
  const changed = await save(page);
  expect(colours(changed)).toEqual({ 'geom-a.las': 'elevation', 'geom-b.las': 'density' });
  expect(changed.pointFilters?.elevation).toBeDefined();
  await savedViews(page);
  await page.locator('.olv-view-go').click();
  await expect(page.locator('.olv-filter-active')).toHaveCount(0);
  const back = await save(page);
  expect(colours(back)).toEqual(wanted);
  expect(back.pointFilters).toBeUndefined();
  await page.context().close();
});

test('a scan opened after the session takes the colour mode the session gave it', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const f = await geomFixtures();
  const a = { bytes: f.geomA, name: 'geom-a.las' };
  const b = { bytes: f.geomB, name: 'geom-b.las' };
  const first = await freshPage(browser, info);
  await open(first, [a, b]);
  await colour(first, 'geom-a.las', 'Density');
  await colour(first, 'geom-b.las', 'Height');
  await savedViews(first);
  await first.locator('.olv-view-save').click();
  const saved = await save(first);
  await first.context().close();

  const page = await freshPage(browser, info);
  await open(page, [b]);
  await importSession(page, saved);
  await savedViews(page);
  await expect(page.locator('.olv-view-name')).toHaveCount(1, { timeout: 60_000 });
  await dropBytes(page, a.bytes, a.name);
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 90_000 });
  await expect(page.locator('.olv-inspector .olv-chip-active', { hasText: /^Density$/ })).toHaveCount(1, { timeout: 60_000 });
  await waitForLoadIdle(page);
  expect(colours(await save(page))).toEqual({ 'geom-a.las': 'density', 'geom-b.las': 'elevation' });
  await page.context().close();
});
