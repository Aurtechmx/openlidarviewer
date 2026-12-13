import { test, expect, type Page, type BrowserContext } from '@playwright/test';

/**
 * tests/e2e/catalogResultOpen.spec.ts
 *
 * A Planetary Computer search result's "Opening…" mark belongs to that
 * result's own open.
 *
 * - With two results opening and both signing replies held, the first
 *   result's signing failure neither frees the second row nor shows in the
 *   search status while the second is still pending.
 *
 * A result refused because another scan is loading is pinned in
 * tests/catalogPanelOpenOwnership.test.ts: from the start screen the loading
 * view covers the results, so it cannot be tapped there.
 *
 * The catalogue and the signing endpoint are routed locally; no request
 * reaches Planetary Computer or the blob host.
 */

const features = ['Denver A', 'Boulder B'].map((title, i) => ({
  type: 'Feature',
  id: `sample-${i}`,
  bbox: [-106, 39, -104, 41],
  properties: { title, datetime: '2019-08-15T00:00:00Z', 'proj:epsg': 26913 },
  geometry: { type: 'Polygon', coordinates: [[[-106, 39], [-104, 39], [-104, 41], [-106, 41], [-106, 39]]] },
  assets: { data: { href: `https://example.blob.core.windows.net/tiles/${i}.copc.laz`, type: 'application/vnd.laszip' } },
}));
const hrefOf = (i: number): string => features[i]!.assets.data.href;

async function routeSearch(context: BrowserContext): Promise<void> {
  await context.route('**/api/stac/v1/search**', (r) => r.fulfill({ json: { type: 'FeatureCollection', features, links: [] } }));
}

/** Search near Denver and return the two result rows. */
async function searchDenver(page: Page) {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.locator('.olv-empty-formats-summary', { hasText: 'Search by location' }).click();
  const lat = page.locator('.olv-catalog-input').first();
  await lat.fill('39.74');
  await page.locator('.olv-catalog-input').nth(1).fill('-104.99');
  await page.locator('form').filter({ has: lat }).getByRole('button', { name: 'Search', exact: true }).click();
  const a = page.locator('.olv-catalog-result', { hasText: 'Denver A' });
  const b = page.locator('.olv-catalog-result', { hasText: 'Boulder B' });
  await expect(a).toBeVisible({ timeout: 12_000 });
  const status = page.locator('.olv-catalog-status').last();
  return { a, b, status };
}

test('a late signing failure of the first result leaves the second row opening', async ({ page, context }) => {
  test.setTimeout(80_000);
  await routeSearch(context);
  const held = new Map<string, () => void>();
  await context.route('**/api/sas/v1/sign**', async (r) => {
    const href = new URL(r.request().url()).searchParams.get('href')!;
    await new Promise<void>((resolve) => held.set(href, resolve));
    await r.fulfill({ status: 503, body: 'Temporary local test failure' }).catch(() => {});
  });
  const { a, b, status } = await searchDenver(page);
  await a.click();
  await expect.poll(() => held.size).toBe(1);
  await b.click();
  await expect.poll(() => held.size).toBe(2);
  await expect(b).toContainText('Opening');

  held.get(hrefOf(0))!();
  // Give the first failure time to reach the page.
  await page.waitForTimeout(900);
  await expect(b).toHaveAttribute('aria-disabled', 'true');
  await expect(b).toContainText('Opening');
  await expect(status).not.toContainText('503');

  // The second result's own failure settles its row.
  held.get(hrefOf(1))!();
  await expect(b).toHaveAttribute('aria-disabled', 'false');
  await expect(status).toContainText('503');
});
