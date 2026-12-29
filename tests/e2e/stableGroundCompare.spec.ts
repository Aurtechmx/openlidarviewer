import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { activate, openClipAdvanced, openToolPage, railChromeSettled, showWorkspaceMode } from './helpers';
import { dropBytes, geomFixtures } from './geomFixtures';

/**
 * Compare elevation with a Keep inside box over ground that did not change.
 *
 * The After scan is the Before scan 0.12 m higher everywhere, with the floor
 * of its pit 0.30 m lower still. The box lies away from the pit, so the check
 * finds the 0.12 m, and removing it leaves only the change in the pit.
 */

const RAISE = 0.12;
const DIG = 0.3;
/** The pit of the scan, in metres from its corner. */
const inPit = (x: number, y: number): boolean => x >= 32 && x <= 35 && y >= 4 && y <= 7;

/** The LAS with every height raised, and the pit floor lowered. */
function secondEpoch(las: Uint8Array): Uint8Array {
  const out = Buffer.from(las);
  const first = out.readUInt32LE(96);
  const size = out.readUInt16LE(105);
  const [sx, sy, sz] = [131, 139, 147].map((at) => out.readDoubleLE(at));
  const [ox, oy] = [155, 163].map((at) => out.readDoubleLE(at));
  for (let at = first; at + size <= out.length; at += size) {
    const x = out.readInt32LE(at) * sx! + ox! - 500_000;
    const y = out.readInt32LE(at + 4) * sy! + oy! - 4_000_000;
    const dz = RAISE - (inPit(x, y) ? DIG : 0);
    out.writeInt32LE(out.readInt32LE(at + 8) + Math.round(dz / sz!), at + 8);
  }
  out.writeDoubleLE(out.readDoubleLE(211) + RAISE, 211); // max z
  out.writeDoubleLE(out.readDoubleLE(219) + RAISE - DIG, 219); // min z
  return new Uint8Array(out);
}

async function keepInside(page: Page, bounds: ReadonlyArray<readonly [string, number]>): Promise<void> {
  await openToolPage(page, 'Clip box');
  const panel = page.locator('.olv-clip-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await panel.locator('label', { hasText: 'Clip the scan to this box' }).click();
  await panel.getByRole('button', { name: 'Fit to scan' }).click();
  await openClipAdvanced(panel);
  for (const [label, v] of bounds) {
    const input = panel.getByLabel(label, { exact: true });
    await input.fill(String(v));
    await input.press('Enter');
  }
}

/** The values of the difference file, as [x, y, metres] at each cell centre from the scan's corner. */
async function difference(page: Page): Promise<Array<[number, number, number]>> {
  const [download] = await Promise.all([
    page.waitForEvent('download', (d) => d.suggestedFilename().endsWith('.asc')),
    page.locator('.olv-layer-compare', { hasText: 'Download difference' }).click(),
  ]);
  const lines = readFileSync((await download.path())!, 'utf8').trimEnd().split('\n');
  const head = new Map<string, number>();
  while (/^[a-z]/i.test(lines[0]!)) { const [k, v] = lines.shift()!.trim().split(/\s+/); head.set(k!.toLowerCase(), Number(v)); }
  const step = head.get('cellsize')!;
  const rows = head.get('nrows')!;
  return lines.flatMap((line, r) => line.trim().split(/\s+/).map(Number).flatMap((v, c) => (v === head.get('nodata_value') ? [] : [[
    head.get('xllcorner')! + (c + 0.5) * step - 500_000, head.get('yllcorner')! + (rows - r - 0.5) * step - 4_000_000, v,
  ] as [number, number, number]])));
}

const middle = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;

test('the offset over stable ground is measured, and removing it on request leaves the change in the pit', async ({ page }) => {
  test.setTimeout(180_000);
  const { geomAVert } = await geomFixtures();
  await page.goto('/?test=1');
  await dropBytes(page, geomAVert, 'before.las');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 40_000 });
  await dropBytes(page, secondEpoch(geomAVert), 'after.las');
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 40_000 });
  await railChromeSettled(page);
  // The west half of the scan: the pit is east of it.
  await keepInside(page, [['X max', 20]]);
  await showWorkspaceMode(page, 'data');

  const compare = page.locator('.olv-layer-compare', { hasText: 'Compare elevation' });
  await compare.scrollIntoViewIfNeeded();
  await activate(compare);
  const result = page.locator('.olv-layer-compare-result');
  await expect(result).toContainText('Stable ground check', { timeout: 60_000 });
  await expect(result).toContainText('Median difference +0.120 m');
  await expect(result).toContainText('no offset is subtracted');

  const floor = (cells: Array<[number, number, number]>): number => middle(cells.filter(([x, y]) => x > 33 && x < 34 && y > 5 && y < 6).map((c) => c[2]));
  const west = (cells: Array<[number, number, number]>): number => middle(cells.filter(([x]) => x < 20).map((c) => c[2]));
  const asMeasured = await difference(page);
  expect(west(asMeasured)).toBeCloseTo(RAISE, 2);
  expect(floor(asMeasured)).toBeCloseTo(RAISE - DIG, 2);

  const remove = page.getByRole('checkbox', { name: 'Remove the stable-ground offset' });
  await expect(page.locator('.olv-project-scale-row', { has: remove })).toContainText('(+0.120 m, ');
  await expect(remove).not.toBeChecked();
  await remove.check();
  await expect(result).toContainText('The median above was removed from the comparison');
  const corrected = await difference(page);
  expect(west(corrected)).toBeCloseTo(0, 2);
  expect(floor(corrected)).toBeCloseTo(-DIG, 2);

  await page.getByRole('checkbox', { name: 'Remove the stable-ground offset' }).uncheck();
  await expect(result).toContainText('no offset is subtracted');
  expect(await difference(page)).toEqual(asMeasured);
});
