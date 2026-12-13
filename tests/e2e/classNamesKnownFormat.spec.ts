import { test, expect, type Page } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { buildLas, type RawPoint } from '../helpers/rawLas';

/**
 * tests/e2e/classNamesKnownFormat.spec.ts
 *
 * A LAS file declares its point data record format, so the Classes legend
 * names an ambiguous class code exactly from the moment the scan opens: 12 is
 * Overlap Points under format 3 and reserved under format 6, where 19 is
 * Overhead Structure. No row carries both readings ("... or reserved").
 */

const N = 600;
const points = (codes: readonly number[]): RawPoint[] =>
  Array.from({ length: N }, (_, i) => ({ cls: codes[i % codes.length]! }));

async function legendNames(page: Page): Promise<string[]> {
  const names = page.locator('.olv-class-panel .olv-cl-name');
  await expect(names.first()).toBeAttached({ timeout: 20_000 });
  return names.allTextContents();
}

test('a LAS 1.2 file names class 12 as Overlap Points in the legend', async ({ page }) => {
  await page.goto('/');
  await dropBytes(page, buildLas({ version: '1.2', pdrf: 3, points: points([2, 12, 5]) }), 'legacy.las');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  const names = await legendNames(page);
  expect(names).toContain('Overlap Points');
  expect(names.some((n) => /or reserved/i.test(n))).toBe(false);
});

test('a LAS 1.4 file names class 19 as Overhead Structure in the legend', async ({ page }) => {
  await page.goto('/');
  await dropBytes(page, buildLas({ version: '1.4', pdrf: 6, points: points([2, 19, 5]) }), 'extended.las');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  const names = await legendNames(page);
  expect(names).toContain('Overhead Structure');
  expect(names.some((n) => / or /i.test(n))).toBe(false);
});
