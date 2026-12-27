import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridPly, dropTinyPly, showWorkspaceMode } from './helpers';

/** A click on a scan's row counts, and keyboard focus stays, when another scan opens meanwhile. */
const rows = (page: Page) => page.locator('.olv-layer');
const shown = (page: Page) => rows(page).first().locator('input[type="checkbox"]');

/** The point count line of the first scan; it changes once the second scan has its row. */
const firstDetail = new WeakMap<Page, string>();

async function oneScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropTinyPly(page);
  await expect(rows(page)).toHaveCount(1, { timeout: 20_000 });
  await showWorkspaceMode(page, 'data');
  firstDetail.set(page, (await page.locator('.olv-detail-text').textContent()) ?? '');
}

async function groupTheScan(page: Page): Promise<void> {
  await page.locator('.olv-group-new:not(.olv-add-dataset-row)').click();
  await page.locator('.olv-group-pick input').first().check();
  await expect(page.locator('.olv-group-members .olv-layer')).toHaveCount(1);
}

/** The list is drawn after a release, so the second scan is read from the app. */
async function secondScanOpen(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: { activeScan: () => { activeName: string | null } } }).__OLV_TEST_API__.activeScan().activeName), { timeout: 20_000 }).not.toContain('tiny');
  // The scan is active before its row exists; the point count line is written after the row.
  await expect(page.locator('.olv-detail-text')).not.toHaveText(firstDetail.get(page) ?? '', { timeout: 20_000 });
}

async function press(page: Page): Promise<void> {
  await shown(page).scrollIntoViewIfNeeded();
  const box = (await shown(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test('Show and Hide work when another scan opens during the click', async ({ page }) => {
  await oneScan(page);
  await expect(shown(page)).toBeChecked();
  await press(page);
  await dropDenseGridPly(page);
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await page.mouse.up();
  await expect(shown(page)).not.toBeChecked();
});

test('focus stays on a scan row when another scan opens', async ({ page }) => {
  await oneScan(page);
  await shown(page).focus();
  await dropDenseGridPly(page);
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(shown(page)).toBeFocused();
});

test('a grouped scan keeps the click and the focus when another scan opens', async ({ page }) => {
  await oneScan(page);
  await groupTheScan(page);
  const inGroup = page.locator('.olv-group-members .olv-layer input[type="checkbox"]').first();
  await inGroup.scrollIntoViewIfNeeded();
  const box = (await inGroup.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await dropDenseGridPly(page);
  await secondScanOpen(page);
  await page.mouse.up();
  await expect(inGroup).not.toBeChecked();
  await expect(rows(page)).toHaveCount(2);
  await expect(inGroup).toBeFocused();
});

test('a group name being typed stays open when another scan opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await oneScan(page);
  await groupTheScan(page);
  await page.locator('.olv-group-rename').click();
  const name = page.locator('.olv-group-rename-input');
  await name.fill('North');
  await dropDenseGridPly(page);
  await secondScanOpen(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.olv-group')).toHaveCount(1);
  await expect(name).toBeFocused();
  await page.keyboard.type(' field');
  await page.keyboard.press('Enter');
  await expect(page.locator('.olv-group-name')).toHaveText('North field');
  await expect(page.locator('.olv-group')).toHaveCount(1);
  await expect(page.locator('.olv-group-members .olv-layer')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('Show only this group hides a scan that opened during the click', async ({ page }) => {
  await oneScan(page);
  await groupTheScan(page);
  const solo = page.locator('.olv-group-solo');
  await solo.scrollIntoViewIfNeeded();
  /** The button's centre and width, and the room the panel's scrollbar takes. */
  const read = () => solo.evaluate((b) => {
    const r = b.getBoundingClientRect();
    const body = b.closest<HTMLElement>('.olv-ws-body');
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, bar: body ? body.offsetWidth - body.clientWidth : -1, scrolls: body ? body.scrollHeight > body.clientHeight : false };
  });
  const under = (at: { x: number; y: number }) => solo.evaluate((b, p) => { const e = document.elementFromPoint(p.x, p.y); return e === b || b.contains(e); }, at);
  const pressed = await read();
  await page.mouse.move(pressed.x, pressed.y);
  expect(await under(pressed), 'the press is on the button').toBe(true);
  await solo.evaluate((b) => b.addEventListener('click', () => b.setAttribute('data-clicked', ''), { once: true }));
  await page.mouse.down();
  await dropDenseGridPly(page);
  await secondScanOpen(page);
  // The button can move sideways while the second scan opens; the release follows it.
  let released = pressed;
  await expect(async () => {
    released = await read();
    if (released.x !== pressed.x || released.y !== pressed.y) await page.mouse.move(released.x, released.y);
    expect(await under(released), 'the release is on the button').toBe(true);
  }).toPass({ timeout: 5_000 });
  console.log(`[show only button] moved ${(released.x - pressed.x).toFixed(1)}, ${(released.y - pressed.y).toFixed(1)} px during the press; width ${pressed.width.toFixed(1)} px; scrollbar room ${pressed.bar} to ${released.bar} px; panel scrolls ${pressed.scrolls} to ${released.scrolls}`);
  // The second scan makes the list overflow. The panel holds its scrollbar's
  // width before that, so the button stays put.
  expect([pressed.scrolls, released.scrolls], 'the list fits, then overflows').toEqual([false, true]);
  expect(pressed.bar, 'the button is inside the scrolling panel').toBeGreaterThanOrEqual(0);
  expect(Math.abs(released.x - pressed.x), 'the button does not move sideways during the press').toBeLessThan(1);
  expect(released.bar, 'the panel holds the same scrollbar room before and after').toBe(pressed.bar);
  await page.mouse.up();
  await expect(solo, 'the release is a click on the button that was pressed').toHaveAttribute('data-clicked', '');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.olv-group-members .olv-layer input[type="checkbox"]')).toBeChecked();
  await expect(page.locator('.olv-layers > .olv-layer input[type="checkbox"]')).not.toBeChecked();
});
