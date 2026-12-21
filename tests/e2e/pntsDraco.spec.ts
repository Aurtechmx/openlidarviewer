import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { dropBytes } from './geomFixtures';

/**
 * A Draco-compressed PNTS tile opens with the decoder that ships in the app.
 * The page runs under its real Content-Security-Policy here (the production
 * preview), so this also shows the PNTS Draco chunk loads and its decoder
 * compiles and runs under it, and that loading it asks nothing of any other
 * origin. The fixture is written by scripts/gen-pnts-draco-fixture.mjs.
 */

const fixture = (): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL('../fixtures/tiny-draco.pnts', import.meta.url))));

test('a Draco-compressed PNTS tile opens, states its position step and requests nothing from another origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const scripts: string[] = [];
  const policy: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (/^(data|blob):/.test(url)) return;
    if (new URL(url).origin !== origin) foreign.push(url);
    if (r.resourceType() === 'script' || url.endsWith('.js')) scripts.push(new URL(url).pathname);
  });
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) policy.push(m.text()); });
  await page.goto('/?test=1');
  const before = scripts.length;
  await dropBytes(page, fixture(), 'tiny-draco.pnts');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.olv-empty')).toBeHidden();
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);

  const card = page.locator('.olv-project-card');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.olv-pc-row', { hasText: 'Points' }).locator('.olv-pc-value')).toHaveText('64');
  const step = card.locator('.olv-pc-row', { hasText: 'Draco position step' }).locator('.olv-pc-value');
  await expect(step).toHaveText(`${(3.5 / 16383).toPrecision(3)} m`);

  // The PNTS Draco decode arrives as its own chunk once the tile is dropped.
  expect(scripts.slice(0, before).some((p) => /pntsDracoDecode/.test(p))).toBe(false);
  expect(scripts.slice(before).some((p) => /pntsDracoDecode/.test(p))).toBe(true);
  expect(foreign).toEqual([]);
  expect(policy).toEqual([]);
});

test('a PNTS tile whose Draco header disagrees with POINTS_LENGTH is refused', async ({ page }) => {
  await page.goto('/?test=1');
  const bytes = fixture();
  // The stream starts after the 28-byte header and the feature-table JSON;
  // its int32 point count sits 11 bytes in.
  const ftJsonLength = new DataView(bytes.buffer).getUint32(12, true);
  new DataView(bytes.buffer).setInt32(28 + ftJsonLength + 11, 0x01000000, true);
  await dropBytes(page, bytes, 'bad-count-draco.pnts');
  const toast = page.locator('.olv-toast');
  await expect(toast).toHaveClass(/olv-toast-error/, { timeout: 20_000 });
  // A malformed file shows the general reason; the unit tests hold the detail.
  await expect(toast).toContainText('could not be read');
  await expect(page.locator('.olv-layer')).toHaveCount(0);
});
