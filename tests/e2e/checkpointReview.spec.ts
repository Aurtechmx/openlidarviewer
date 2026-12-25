import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel, waitForCameraSettled, type MeasureTestApi } from './helpers';
import { readZipDirectory, readZipEntry } from '../../src/io/zipRead';
import { COPC_FIXTURE } from './streamingFixtures';
import { isBenignPageError } from './pageErrors';

/**
 * Checkpoints beside the scan they were compared on: a row leads to its marker
 * and a marker to its row, by pointer and by keyboard, and the review ends when
 * the terrain or the settings it was made from change.
 *
 * The scan is flat at height 100 around world (500000, 4000000), and its scene
 * origin is (500000, 4000000, 99).
 */
const CSV = [
  'id,x,y,z,usage',
  'low,500020.5,4000020.5,100.4,independent', // line 2: terrain 0.4 below
  'high,500010.5,4000010.5,99.8,independent', // line 3: terrain 0.2 above
  'twin,500030.5,4000020.5,100.1,independent', // lines 4 and 5: one place, one ID
  'twin,500030.5,4000020.5,100.1,independent',
  'away,500400,4000400,100,independent', // line 6: outside
  'edge,500015,4000015,100,control', // line 7: on a cell edge
  'bad,abc,4000015,100,independent', // line 8: not read
].join('\n') + '\n';

const watchErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  return errors;
};

async function openScan(page: Page, bytes: Uint8Array): Promise<void> {
  await page.goto('/?test=1');
  await dropBytes(page, bytes, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
}

/** Compare the terrain on screen with the lines of `csv`. */
async function compareWith(page: Page, csv: string): Promise<Locator> {
  await firePaletteAction(page, 'compare with checkpoints', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog', { name: 'Checkpoints' });
  await dialog.getByLabel('Checkpoint file', { exact: true }).setInputFiles({ name: 'checks.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await dialog.getByLabel(/^Tolerance in m/).fill('0.15');
  await expect(dialog.getByRole('button', { name: 'Review on scan' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  return dialog;
}

async function openAndCompare(page: Page): Promise<Locator> {
  await openScan(page, (await geomFixtures()).geomA);
  const dialog = await compareWith(page, CSV);
  await expect(dialog).toContainText('Checkpoints in the file: 7. Not read: 1. Outside the terrain: 1.');
  return dialog;
}

const review = (page: Page): Locator => page.getByRole('complementary', { name: 'Checkpoints on the scan' });
const rowButton = (page: Page, line: number): Locator => review(page).locator('.olv-checkpoint-row', { hasText: new RegExp(`^${line}$`) });
const tableRow = (page: Page, line: number): Locator => review(page).locator('tr', { has: page.locator('.olv-checkpoint-row', { hasText: new RegExp(`^${line}$`) }) });
const lines = (page: Page): Promise<string[]> => review(page).locator('.olv-checkpoint-row').allTextContents();
const selected = (page: Page): Locator => review(page).locator('.olv-checkpoint-row[aria-pressed="true"]');

interface Pose { readonly position: readonly number[]; readonly target: readonly number[] }
/** The camera to a billionth of a unit: the orbit controls rewrite its position at every frame and move the last digits. */
const pose = (page: Page): Promise<Pose> => page.evaluate(() => {
  const { position, target } = (window as unknown as { __OLV_TEST_API__: { getCameraPose(): Pose } }).__OLV_TEST_API__.getCameraPose();
  const round = (p: readonly number[]): number[] => p.map((v) => Math.round(v * 1e9) / 1e9);
  return { position: round(position), target: round(target) };
});

/** Page position of a world position. */
const onPage = (page: Page, x: number, y: number, z: number): Promise<{ x: number; y: number }> => page.evaluate(
  (p) => (window as unknown as { __OLV_TEST_API__: { projectToClient(q: typeof p): { x: number; y: number } } }).__OLV_TEST_API__.projectToClient(p),
  { x: x - 500_000, y: y - 4_000_000, z: z - 99 },
);

/** Pixels near a page position in the orange of a marker whose terrain is above the survey. Shading keeps green over red: 0.69 for the marker, 0.91 for the scan. */
async function orangeAt(page: Page, at: { x: number; y: number }): Promise<number> {
  const png = await page.screenshot({ clip: { x: Math.round(at.x) - 14, y: Math.round(at.y) - 14, width: 28, height: 28 } });
  return page.evaluate(async (b64) => {
    const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const g = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! > 120 && d[i + 1]! / d[i]! > 0.6 && d[i + 1]! / d[i]! < 0.78 && d[i + 2]! < 70) n++;
    return n;
  }, png.toString('base64'));
}

async function savedCsv(page: Page, dialog: Locator): Promise<string> {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), dialog.getByRole('button', { name: 'Save results CSV' }).click()]);
  return readFileSync((await d.path())!, 'utf8');
}

test('a row leads to its marker and a marker to its row, and neither changes the saved results', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const dialog = await openAndCompare(page);
  const before = await savedCsv(page, dialog);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(review(page)).toBeVisible();
  expect(await lines(page)).toEqual(['2', '3', '4', '5', '7', '6', '8']);
  await expect(review(page).getByRole('status', { name: 'Checkpoints listed' })).toHaveText('7 of 7 checkpoints listed.');
  await expect(rowButton(page, 2)).toBeFocused();

  // Row to marker: the view centres on the checkpoint and a marker is drawn there.
  await waitForCameraSettled(page);
  await rowButton(page, 3).click();
  await expect(selected(page)).toHaveText('3');
  for (const fact of ['Terrain minus survey: +0.200 m. The terrain is above the survey.', 'Past the tolerance of 0.15 m.']) {
    await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText(fact);
  }
  await waitForCameraSettled(page);
  const high = await onPage(page, 500010.5, 4000010.5, 99.8);
  await expect.poll(() => orangeAt(page, high), { timeout: 15_000 }).toBeGreaterThan(15);
  await review(page).getByLabel('Show markers on the scan').uncheck();
  await expect.poll(() => orangeAt(page, high), { timeout: 15_000 }).toBe(0);
  await review(page).getByLabel('Show markers on the scan').check();
  await expect.poll(() => orangeAt(page, high), { timeout: 15_000 }).toBeGreaterThan(15);

  // Marker to row, in another order of the list, without moving the view.
  await review(page).getByLabel('Order').selectOption('file');
  expect(await lines(page)).toEqual(['2', '3', '4', '5', '6', '7', '8']);
  await expect(selected(page)).toHaveText('3');
  const low = await onPage(page, 500020.5, 4000020.5, 100.4);
  await page.mouse.click(low.x, low.y);
  await expect(selected(page)).toHaveText('2');
  const after = await onPage(page, 500020.5, 4000020.5, 100.4);
  expect(Math.hypot(after.x - low.x, after.y - low.y)).toBeLessThan(1);

  // Two checkpoints at one place: a list with their lines.
  await rowButton(page, 2).click();
  await waitForCameraSettled(page);
  const twin = await onPage(page, 500030.5, 4000020.5, 100.1);
  await page.mouse.click(twin.x, twin.y);
  const offered = review(page).getByRole('group', { name: 'Checkpoints at this place' });
  await expect(offered).toContainText('2 checkpoints are at this place. Choose one.');
  // Every choice is in view at once, not cut to a line.
  for (const b of await offered.getByRole('button').all()) await expect(b).toBeInViewport({ ratio: 1 });
  await offered.getByRole('button', { name: /^Line 5, twin/ }).click();
  await expect(selected(page)).toHaveText('5');
  await expect(rowButton(page, 5)).toBeFocused();

  // A checkpoint with no place on the terrain says why.
  for (const [line, why] of [[6, 'It is outside the terrain'], [8, 'The line was not read']] as const) {
    await rowButton(page, line).click();
    await expect(review(page).getByRole('button', { name: 'Centre on the scan' })).toBeDisabled();
    await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText(why);
  }

  // Filters change the list and its count, not the results.
  await review(page).getByLabel('Terrain', { exact: true }).selectOption({ label: 'Outside the terrain' });
  await expect(review(page).getByRole('status', { name: 'Checkpoints listed' })).toHaveText('1 of 7 checkpoints listed.');
  await review(page).getByRole('button', { name: 'Back to the comparison' }).click();
  await expect(dialog).toContainText('Checkpoints in the file: 7. Not read: 1. Outside the terrain: 1.');
  expect(await savedCsv(page, dialog)).toBe(before);
  await page.keyboard.press('Escape');
  await expect(rowButton(page, 6)).toBeFocused();
  await review(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(review(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the keyboard alone goes from the list to a marker and from a marker to the list', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).focus();
  await page.keyboard.press('Enter');
  await expect(rowButton(page, 2)).toBeFocused();
  await waitForCameraSettled(page);
  const still = await pose(page);
  await page.keyboard.press('ArrowDown');
  await expect(rowButton(page, 3)).toBeFocused();
  await expect(selected(page)).toHaveCount(0);
  await waitForCameraSettled(page);
  expect(await pose(page)).toEqual(still);
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveText('3');
  await waitForCameraSettled(page);
  expect(await pose(page)).not.toEqual(still);

  // Clear, then come back from the marker at the centre of the view.
  await review(page).getByRole('button', { name: 'Clear selection' }).focus();
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('End');
  await expect(rowButton(page, 8)).toBeFocused();
  await review(page).getByRole('button', { name: 'Select the marker nearest the view centre' }).focus();
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveText('3');
  await expect(rowButton(page, 3)).toBeFocused();

  // Two checkpoints at the view centre: their lines are offered, and the second is chosen.
  await page.keyboard.press('ArrowDown');
  await expect(rowButton(page, 4)).toBeFocused();
  await page.keyboard.press('Enter');
  await waitForCameraSettled(page);
  await review(page).getByRole('button', { name: 'Clear selection' }).focus();
  await page.keyboard.press('Enter');
  await review(page).getByRole('button', { name: 'Select the marker nearest the view centre' }).focus();
  await page.keyboard.press('Enter');
  const offered = review(page).getByRole('group', { name: 'Checkpoints at this place' });
  await expect(offered.getByRole('button', { name: /^Line 4, twin/ })).toBeFocused();
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(offered.getByRole('button', { name: /^Line 5, twin/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveText('5');
  await expect(rowButton(page, 5)).toBeFocused();

  // To the settings and back to the same row.
  await review(page).getByRole('button', { name: 'Back to the comparison' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rowButton(page, 5)).toBeFocused();
  expect(errors).toEqual([]);
});

test('at phone width the list can be put away and returns at the selected row', async ({ page }) => {
  test.setTimeout(120_000);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await rowButton(page, 3).click();
  for (const b of await review(page).getByRole('button').all()) {
    const box = await b.boundingBox();
    if (!box) continue;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  const tall = (await review(page).boundingBox())!.height;
  const toggle = review(page).getByRole('button', { name: 'Hide the list' });
  await toggle.click();
  await expect(rowButton(page, 3)).toBeHidden();
  await expect(review(page).getByRole('button', { name: 'Show the list' })).toBeInViewport({ ratio: 1 });
  expect((await review(page).boundingBox())!.height).toBeLessThan(tall * 0.8);
  await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText('Line 3, high');
  // The marker is in the part of the scan the panel leaves free.
  await waitForCameraSettled(page);
  const marker = await onPage(page, 500010.5, 4000010.5, 99.8);
  expect(marker.y).toBeLessThan((await review(page).boundingBox())!.y - 20);
  await review(page).getByRole('button', { name: 'Show the list' }).click();
  await expect(rowButton(page, 3)).toBeFocused();
  await expect(rowButton(page, 3)).toBeInViewport();
});

test('a new terrain or new settings remove the review and its markers', async ({ page }) => {
  test.setTimeout(120_000);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await expect(review(page)).toBeVisible();
  await review(page).getByRole('button', { name: 'Back to the comparison' }).click();
  await dialog.getByLabel(/^Tolerance in m/).fill('0.3');
  await expect(review(page)).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Save results CSV' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Review on scan' })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await expect(review(page)).toBeVisible();
  await page.locator('.olv-analyse-run').evaluate((b) => { (b as HTMLButtonElement).click(); });
  await expect(review(page)).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText('The terrain on screen changed, so the checkpoint review was closed.')).toBeVisible();
});

test('with the list put away, a selected marker is uncovered on small screens', async ({ page }) => {
  test.setTimeout(180_000);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  for (const [width, height] of [[390, 844], [375, 667], [360, 640], [320, 640], [320, 568], [844, 390], [800, 600]] as const) {
    await page.setViewportSize({ width, height });
    for (const [line, x, y, z] of [[3, 500010.5, 4000010.5, 99.8], [2, 500020.5, 4000020.5, 100.4]] as const) {
      const at = `line ${line} at ${width} x ${height}`;
      await rowButton(page, line).click();
      await review(page).getByRole('button', { name: 'Hide the list' }).click();
      await waitForCameraSettled(page);
      const marker = await onPage(page, x, y, z);
      const panel = (await review(page).boundingBox())!;
      const clear = Math.max(panel.x - marker.x, marker.x - panel.x - panel.width, panel.y - marker.y, marker.y - panel.y - panel.height);
      expect(clear, at).toBeGreaterThanOrEqual(14);
      await expect(review(page).getByRole('heading', { name: `Line ${line}, ` }), at).toBeInViewport({ ratio: 1 });
      const show = review(page).getByRole('button', { name: 'Show the list' });
      await expect(show, at).toBeInViewport({ ratio: 1 });
      await show.click();
    }
  }
});

test('Next and Previous keep the keyboard focus at the ends of the list', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page, (await geomFixtures()).geomA);
  const dialog = await compareWith(page, 'id,x,y,z,usage\n' + Array.from({ length: 251 }, (_, i) => `r${i},${500001 + (i % 38)},${4000001 + (i % 28)},100.1,independent`).join('\n'));
  const pageThrough = async (list: Locator): Promise<void> => {
    const [next, back] = [list.getByRole('button', { name: 'Next' }), list.getByRole('button', { name: 'Previous' })];
    await next.focus();
    for (const where of ['of 3: rows 101 to 200', 'of 3: rows 201 to 251', 'of 3: rows 201 to 251']) {
      await page.keyboard.press('Enter');
      await expect(list).toContainText(where);
      await expect(next).toBeFocused();
    }
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await back.focus();
    for (const where of ['of 3: rows 101 to 200', 'of 3: rows 1 to 100', 'of 3: rows 1 to 100']) {
      await page.keyboard.press('Enter');
      await expect(list).toContainText(where);
      await expect(back).toBeFocused();
    }
  };
  await pageThrough(dialog);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await pageThrough(review(page));
});

test('in Walk a row turns the view to its marker from the same place', async ({ page }) => {
  test.setTimeout(120_000);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await waitForCameraSettled(page);
  await page.getByText('Walk', { exact: true }).first().click();
  await expect(page.locator('.olv-mode-active')).toHaveText('Walk');
  await waitForCameraSettled(page);
  const from = await pose(page);
  await rowButton(page, 2).click();
  await expect.poll(async () => {
    const at = await onPage(page, 500020.5, 4000020.5, 100.4);
    const box = (await page.locator('.olv-canvas').boundingBox())!;
    return Math.hypot(at.x - box.x - box.width / 2, at.y - box.y - box.height / 2);
  }, { timeout: 15_000 }).toBeLessThan(2);
  const to = await pose(page);
  for (const i of [0, 1, 2]) expect(to.position[i]!).toBeCloseTo(from.position[i]!, 6);
});

/** The picture and the session of a package made with the default choices but the PDF report. */
async function packageParts(page: Page): Promise<{ picture: string; text: string; panel: Locator }> {
  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  await expect(make.getByRole('checkbox', { name: 'Picture of the current view' })).toBeChecked({ timeout: 30_000 });
  await expect(make.getByRole('checkbox', { name: 'Checkpoint summary' })).not.toBeChecked();
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const panel = page.locator('.olv-review-panel:not(.olv-checkpoint-review)');
  await expect(panel).toContainText('Preview of', { timeout: 60_000 });
  const [d] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: /^Download/ }).click()]);
  const blob = new Blob([readFileSync((await d.path())!)]);
  let picture = '';
  let text = '';
  for (const e of await readZipDirectory(blob)) {
    const bytes = Buffer.from(await readZipEntry(blob, e));
    if (e.name === 'views/overview.jpg') picture = bytes.toString('base64');
    else text += bytes.toString('utf8');
  }
  return { picture, text, panel };
}

test('a review package made during a review holds no checkpoint position', async ({ page }) => {
  test.setTimeout(180_000);
  const dialog = await openAndCompare(page);
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await waitForCameraSettled(page);
  const high = await onPage(page, 500010.5, 4000010.5, 99.8);
  await expect.poll(() => orangeAt(page, high), { timeout: 15_000 }).toBeGreaterThan(15);
  const shown = await packageParts(page);
  await expect(shown.panel).toContainText('The checkpoint markers on the scan are left out of the picture.');
  await shown.panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => orangeAt(page, high), { timeout: 15_000 }).toBeGreaterThan(15);
  await review(page).getByLabel('Show markers on the scan').uncheck();
  const hidden = await packageParts(page);
  await expect(hidden.panel).not.toContainText('checkpoint markers');

  // The picture is the one taken with no markers on the scan.
  const differing = await page.evaluate(async (two) => {
    const [a, b] = await Promise.all(two.map(async (b64) => {
      const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
      const g = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height).data;
    }));
    let n = a!.length === b!.length ? 0 : Infinity;
    for (let i = 0; i < a!.length; i++) if (Math.abs(a![i]! - b![i]!) > 24) n++;
    return n;
  }, [shown.picture, hidden.picture]);
  expect(differing).toBe(0);
  expect(shown.text).not.toMatch(/"checkpoints"|twin|500010\.5|4000010\.5|500030\.5/);
});

test('a checkpoint over a gap in the scan has a ring, no difference and no height', async ({ page }) => {
  test.setTimeout(120_000);
  await openScan(page, (await geomFixtures()).geomGap);
  const dialog = await compareWith(page, 'id,x,y,z,usage\ngap,500020.5,4000015.5,99.8,independent\nedge,500005.5,4000015.5,99.8,independent\n');
  await expect(dialog).toContainText('Checkpoints in the file: 2.');
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  expect(await lines(page)).toEqual(['3', '2']);
  await expect(tableRow(page, 2)).toContainText('No height in the cell');
  await waitForCameraSettled(page);
  const gap = await onPage(page, 500020.5, 4000015.5, 99.8);
  await page.mouse.click(gap.x, gap.y);
  await expect(selected(page)).toHaveText('2');
  const detail = review(page).getByRole('status', { name: 'Selected checkpoint' });
  await expect(detail).toContainText('the cell has no height, so there is no difference');
  await expect(detail).not.toContainText('Terrain minus survey');
  await expect(review(page).getByRole('button', { name: 'Centre on the scan' })).toBeEnabled();
});

test('a checkpoint outside the analysed area has no height, though the scan has points there', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?test=1');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 30_000 });
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  // Half of a 16 x 16 m square about (500014.5, 4100014.5), cut from its lower right to its upper left corner, of a 29 x 29 m scan.
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__: MeasureTestApi }).__OLV_TEST_API__;
    api.setMeasureKind('area');
    for (const [x, y] of [[-8, -8], [8, -8], [-8, 8]]) api.placeMeasurementPoint({ x: x!, y: y!, z: -13 });
    api.finishMeasurement?.();
  });
  await page.locator('.olv-mp-analyse-area').click();
  await expect(page.locator('.olv-analyse-status')).toContainText('Read from the source inside Area 1: 153 points, 153 used', { timeout: 60_000 });
  const dialog = await compareWith(page, 'id,x,y,z,usage\nin,500010.5,4100010.5,200,independent\nout,500020.5,4100020.5,200,independent\n');
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await expect(tableRow(page, 2)).toContainText(/Interpolated cell.* m (above|below)/);
  await rowButton(page, 3).click();
  await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText('the cell has no height, so there is no difference');
});

test('markers lie on a second scan that is drawn from the origin of the first', async ({ page }) => {
  test.setTimeout(150_000);
  const f = await geomFixtures();
  await page.goto('/?test=1');
  await dropBytes(page, f.geomAVert, 'a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await dropBytes(page, f.geomBVert, 'b.las');
  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 60_000 });
  await page.locator('.olv-layer').first().locator('input[type=checkbox], button[aria-pressed]').first().click();
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
  const dialog = await compareWith(page, 'id,x,y,z,usage\nb1,500105.5,4000005.5,49.7,independent\na1,500010.5,4000010.5,99.8,independent\n');
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await waitForCameraSettled(page);
  await rowButton(page, 2).click();
  await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText('Terrain minus survey: +0.300 m. The terrain is above the survey.');
  await waitForCameraSettled(page);
  // The scene origin is that of the first scan, (500000, 4000000, 99).
  const { target } = await pose(page);
  for (const [i, v] of [105.5, 5.5, -49.3].entries()) expect(target[i]!).toBeCloseTo(v, 4);
  const b1 = await onPage(page, 500105.5, 4000005.5, 49.7);
  await expect.poll(() => orangeAt(page, b1), { timeout: 15_000 }).toBeGreaterThan(15);
  await rowButton(page, 3).click();
  await expect(review(page).getByRole('status', { name: 'Selected checkpoint' })).toContainText('It is outside the terrain');
});

test('the largest file is listed a page at a time, in the dialog and beside the scan', async ({ page }) => {
  test.setTimeout(180_000);
  await openScan(page, (await geomFixtures()).geomA);
  const csv = 'id,x,y,z,usage\n' + Array.from({ length: 100_000 }, (_, i) => `c${i},${(500001 + (i % 300) / 10).toFixed(1)},${(4000008 + (Math.floor(i / 300) % 200) / 10).toFixed(1)},${(99.5 + (i % 1000) / 1000).toFixed(3)},independent`).join('\n');
  const dialog = await compareWith(page, csv);
  await expect(dialog).toContainText('Checkpoints in the file: 100,000.', { timeout: 60_000 });
  await expect(dialog).toContainText('of 1,000: rows 1 to 100 of 100,000');
  await expect(dialog.locator('.olv-paged-rows tbody tr')).toHaveCount(100);
  await dialog.getByLabel('Page', { exact: true }).fill('1000');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('.olv-paged-rows tbody tr').last()).toContainText('100001');
  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  const count = review(page).getByRole('status', { name: 'Checkpoints listed' });
  await expect(count).toHaveText('100,000 of 100,000 checkpoints listed.');
  await expect(review(page).locator('.olv-checkpoint-row')).toHaveCount(100);
  await review(page).getByLabel('Order').selectOption('file');
  await rowButton(page, 2).focus();
  await page.keyboard.press('End');
  await expect(rowButton(page, 100_001)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(selected(page)).toHaveText('100001');
  // Surveyed heights run from 0.500 below the terrain to 0.499 above it.
  await review(page).getByLabel('Tolerance', { exact: true }).selectOption('past');
  await expect(count).toHaveText('69,900 of 100,000 checkpoints listed.', { timeout: 30_000 });
});
