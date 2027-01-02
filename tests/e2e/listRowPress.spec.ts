import { test, expect, type Locator, type Page } from '@playwright/test';
import { dropDenseGridUtmLas, placeProfile, showWorkspaceMode, type MeasureTestApi } from './helpers';
import { placeNote } from './placeNote';

/**
 * A click on a row counts when the list changes while the button is
 * held down, and the change is on the list after the click.
 */
const addDistance = (page: Page) => page.evaluate(() => {
  const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
  api.setMeasureKind('distance');
  api.placeMeasurementPoint({ x: 1, y: 1, z: 0 });
  api.placeMeasurementPoint({ x: 3, y: 1, z: 0 });
  api.finishMeasurement?.();
});

test.describe.configure({ timeout: 150_000 });

/** Hold the mouse down on a control. With `first`, that button is marked `data-first`, so the selector finds it and not the one that replaces it. */
async function pressOn(page: Page, selector: string, first?: Locator): Promise<void> {
  const target = page.locator(selector).first();
  // The list is redrawn when a profile's figures arrive, which can take the row
  // away, or move it, before the press. A press beside the control is taken back.
  await expect(async () => {
    if (first) await first.evaluate((b) => b.setAttribute('data-first', ''), undefined, { timeout: 5_000 });
    await target.scrollIntoViewIfNeeded({ timeout: 5_000 });
    const box = (await target.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, selector };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    const onIt = await page.evaluate((p) => !!document.elementFromPoint(p.x, p.y)?.closest(p.selector), at);
    if (!onIt) { await page.mouse.move(2, 2); await page.mouse.up(); }
    expect(onIt, `the press is on ${selector}`).toBe(true);
  }).toPass({ timeout: 60_000 });
}

test('a profile opens when the list changes during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await pressOn(page, '.olv-mp-chart-wrap');
  await addDistance(page);
  await page.mouse.up();
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
});

/** Mark the drawing of the chart, so a drawing that replaces it is found without the mark. */
const markDrawing = (page: Page) => page.locator('.olv-mp-chart svg').first().evaluate((svg) => svg.setAttribute('data-marked', ''));

test('a profile opens when its chart is drawn again during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await page.waitForTimeout(500);
  await markDrawing(page);
  await pressOn(page, '.olv-mp-chart-wrap');
  await page.evaluate(async () => {
    const wrap = document.querySelector<HTMLElement>('.olv-mp-chart-wrap')!;
    wrap.style.width = `${wrap.clientWidth - 14}px`;
    await new Promise((r) => setTimeout(r, 300));
  });
  await page.mouse.up();
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 20_000 });
  // The chart is drawn at its new width once the click is over.
  await expect(page.locator('.olv-mp-chart svg[data-marked]')).toHaveCount(0);
});

test('dragging the resize corner of a profile chart redraws it before the release and opens nothing', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const chart = page.locator('.olv-mp-chart').first();
  // The list is redrawn when the profile's figures arrive, and the chart when it has its real width.
  let box = { x: 0, y: 0, width: 0, height: 0 };
  await expect(async () => {
    await chart.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await markDrawing(page);
    const before = await chart.boundingBox();
    await page.waitForTimeout(700);
    await expect(chart.locator('svg[data-marked]')).toHaveCount(1, { timeout: 1 });
    box = (await chart.boundingBox())!;
    expect(box).toEqual(before);
  }).toPass({ timeout: 60_000 });
  const { height } = box;
  // Inside the chart's 4 px side padding: a press on the drawing would hold the redraw back.
  const corner = { x: box.x + box.width - 2, y: box.y + box.height - 4 };
  expect(await chart.evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, corner), 'the press is on the chart box').toBe(true);
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x, corner.y - 40, { steps: 5 });
  // Some test drivers' mouse does not move WebKit's own resize corner, so the size is set while the press holds.
  if ((await chart.boundingBox())!.height > height - 20) await chart.evaluate((el, h) => { el.style.height = `${h}px`; }, height - 40);
  await expect.poll(async () => (await chart.boundingBox())!.height).toBeLessThan(height - 20);
  await expect(chart.locator('svg[data-marked]')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(2_000); // the workbench is loaded when it is first opened
  await expect(page.locator('.olv-workbench')).toHaveCount(0);
  await chart.click();
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 60_000 });
});

test('a change made during a press that ends elsewhere still reaches the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await pressOn(page, '.olv-mp-chart-wrap');
  await addDistance(page);
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
  await expect(page.locator('.olv-workbench')).toHaveCount(0);
});

test('a result opens when the results list changes during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const shelf = page.locator('#olv-left-panels .olv-results-shelf');
  await page.mouse.move(1, 1); // a hover tip would cover the toggle
  await shelf.locator('.olv-results-toggle').click();
  const row = '#olv-left-panels .olv-results-row[data-result-type="measurement"]';
  await pressOn(page, `${row} .olv-results-focus`);
  await addDistance(page);
  await page.mouse.up();
  await expect(shelf.locator('[role="status"], [aria-live]').first()).not.toBeEmpty();
  await expect(page.locator(row)).toHaveCount(2);
});

test('a note opens for editing when the list is redrawn during the click', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await placeNote(page, 'North wall');
  await pressOn(page, '.olv-ap-row .olv-ap-edit');
  await page.keyboard.press('a'); // turning the tool on or off redraws the list
  await page.mouse.up();
  await expect(page.locator('.olv-anno-editor')).toBeVisible();
});

test('an export starts when the Export list is redrawn during the click', async ({ page }) => {
  // The list is redrawn once the measurement export code has loaded, which this test holds back until the button is down.
  let arrive!: () => void;
  const held = new Promise<void>((r) => { arrive = r; });
  await page.route('**/measurementExportActions-*.js', async (route) => { await held; await route.continue(); });
  await placeProfile(page, dropDenseGridUtmLas);
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  const head = panel.locator('.olv-export-products-head');
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  const csv = panel.locator('.olv-export-product-actions button', { hasText: /^CSV$/ });
  await pressOn(page, '.olv-export-product-actions button[data-first]', csv);
  const loaded = page.waitForResponse('**/measurementExportActions-*.js');
  arrive();
  await (await loaded).finished();
  await page.waitForTimeout(500);
  const download = page.waitForEvent('download', { timeout: 15_000 });
  await page.mouse.up();
  await download;
  // The redraw that waited for the click has followed it.
  await expect(csv).toBeVisible();
  await expect(panel.locator('button[data-first]')).toHaveCount(0);
});

test('a format pressed while the LAS 1.4 check of a new scan ends is the one written', async ({ page }) => {
  // The format buttons are redrawn once that check has run, which this test holds back until the button is down.
  let arrive!: () => void;
  const held = new Promise<void>((r) => { arrive = r; });
  await page.route('**/las14Availability-*.js', async (route) => { await held; await route.continue(); });
  const asked = page.waitForRequest('**/las14Availability-*.js');
  // 'domcontentloaded': in WebKit the load event waits on the held file.
  await page.goto('/?test=1', { waitUntil: 'domcontentloaded' });
  await dropDenseGridUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await asked;
  const las12 = panel.locator('.olv-bc-pill', { hasText: 'LAS 1.2' });
  await pressOn(page, '.olv-export-panel .olv-bc-pill[data-first]', las12);
  arrive();
  await page.waitForTimeout(1_000);
  await page.mouse.up();
  await expect(las12).toHaveAttribute('aria-pressed', 'true');
  // The redraw that waited for the click has followed it.
  await expect(panel.locator('.olv-bc-pill[data-first]')).toHaveCount(0);
  await expect(las12).toHaveAttribute('aria-pressed', 'true');
});

test('a measurement button with the keyboard focus keeps it when the list is redrawn', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  const row = page.locator('.olv-mp-row').first();
  for (const button of [row.locator('.olv-mp-copy'), page.locator('.olv-measure-panel button', { hasText: 'Clear profile' }), page.locator('.olv-mp-open-workbench')]) {
    await button.focus();
    await addDistance(page);
    await expect(button).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(page.locator('.olv-workbench')).toBeVisible({ timeout: 15_000 });
});

test('a measurement name being typed is kept when the list is redrawn', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North');
  await addDistance(page);
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('North');
  await page.keyboard.type(' bank');
  await addDistance(page);
  await expect(page.locator('.olv-mp-row')).toHaveCount(3);
  await expect(name).toHaveValue('North bank');
  await page.locator('.olv-mp-name').nth(1).focus();
  await addDistance(page); // the list is drawn again from the saved names
  await expect(page.locator('.olv-mp-row')).toHaveCount(4);
  await expect(name).toHaveValue('North bank');
});

test('a selected measurement name is replaced by typing after the list is redrawn', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  const name = page.locator('.olv-mp-name').first();
  await name.selectText();
  await addDistance(page);
  await expect(page.locator('.olv-mp-row')).toHaveCount(2);
  await expect(name).toBeFocused();
  await page.keyboard.type('North');
  await expect(name).toHaveValue('North');
});

test('Enter saves a measurement name carried over a redraw', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await name.fill('North');
  await addDistance(page);
  await expect(name).toHaveValue('North');
  await name.press('Enter');
  // The row's buttons are named after the saved name.
  await expect(page.locator('.olv-mp-row').first().locator('.olv-mp-copy')).toHaveAttribute('aria-label', 'Copy North');
});

test('a new measurement name stays when a panel button redraws the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await name.fill('North bank');
  await name.press('Enter');
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().click();
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
});

test('a name saved with Enter stays when the list redraws with its field still focused', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  // The chart is the last thing the profile brings; no later update refreshes the list.
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North bank');
  await name.press('Enter');
  // A button that takes no focus when pressed, as in Safari, leaves the field focused.
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().evaluate((b) => (b as HTMLElement).click());
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
});

test('a name saved by leaving its field stays when the same press redraws the list', async ({ page }) => {
  await placeProfile(page, dropDenseGridUtmLas);
  const name = page.locator('.olv-mp-name').first();
  await expect(page.locator('.olv-mp-chart-wrap')).toBeVisible();
  await name.fill('North bank');
  // No Enter: the press on Chain leaves the field, which saves the name, and its click redraws the list.
  await page.locator('.olv-measure-panel, .olv-mp').getByRole('button', { name: /chain/i }).first().click();
  await expect(page.locator('.olv-mp-row input[type="checkbox"]').first()).toBeVisible();
  await expect(name).toHaveValue('North bank');
  await expect(page.locator('.olv-mp-row').first().locator('.olv-mp-copy')).toHaveAttribute('aria-label', 'Copy North bank');
});
