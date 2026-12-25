import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { geomFixtures, dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel, waitForCameraSettled } from './helpers';
import { readZipDirectory, readZipEntry } from '../../src/io/zipRead';
import { landXml } from '../helpers/landXml';
import { isBenignPageError } from './pageErrors';

/**
 * Survey points from a LandXML file, compared with the terrain: the frame is
 * confirmed by hand, each point gets its role by hand, and the results, the ZIP
 * and the review on the scan follow as they do for a table.
 *
 * The scan is flat at height 100 around world (500000, 4000000), in EPSG:32613.
 * The points are written in international feet, northing first.
 */
const FT = 0.3048;
const point = (name: string, x: number, y: number, z: number, more = ''): string => `<CgPoint name="${name}"${more}>${y / FT} ${x / FT} ${z / FT}</CgPoint>`;
const POINTS = [
  point('low', 500020.5, 4000020.5, 100.4, ' desc="nail in kerb"'),
  point('high', 500010.5, 4000010.5, 99.8),
  point('CTRL1', 500015.5, 4000015.5, 100),
  point('away', 500400, 4000400, 100),
  `<CgPoint name="flat">${4000012.5 / FT} ${500012.5 / FT}</CgPoint>`,
].join('\n  ');
const FEET = '<Units><Imperial linearUnit="foot" elevationUnit="feet"/></Units>';
const FILE = landXml(POINTS, `${FEET}<CoordinateSystem name="UTM zone 13N" epsgCode="32613"/>`, '<Surfaces><Surface name="EG"/></Surfaces>');

const xml = (text: string, name = 'site.xml') => ({ name, mimeType: 'text/xml', buffer: Buffer.from(text) });

/** The checkpoint dialog over the analysed scan. */
async function openCheck(page: Page): Promise<Locator> {
  await page.goto('/?test=1');
  await dropBytes(page, (await geomFixtures()).geomA, 'geom-a.las');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-fit-verdict-text')).toBeVisible({ timeout: 60_000 });
  await firePaletteAction(page, 'landxml', 'Compare with checkpoints');
  const dialog = page.getByRole('dialog', { name: 'Checkpoints' });
  await expect(dialog.getByLabel('Survey points file')).toBeVisible({ timeout: 30_000 });
  return dialog;
}

async function confirmFrame(dialog: Locator): Promise<void> {
  await dialog.getByLabel('Horizontal system of the file').selectOption('scan');
  await dialog.getByLabel('Vertical reference of the file').selectOption('scan');
  await dialog.getByLabel('Order of the values').selectOption('northing-first');
  await dialog.getByLabel('Unit of X and Y in the file').selectOption('ft');
  await dialog.getByLabel('Unit of heights in the file').selectOption('ft');
}

/**
 * The addresses asked for since the call, without the app's own program files:
 * the hash of the scan for the export record loads two of them after an analysis.
 */
function requestsOf(page: Page): string[] {
  const own = new RegExp(`^${new URL(page.url()).origin}/assets/[\\w.-]+\\.js$`);
  const seen: string[] = [];
  page.on('request', (r) => { if (!/^(blob|data):/.test(r.url()) && !own.test(r.url())) seen.push(r.url()); });
  return seen;
}

const status = (dialog: Locator): Locator => dialog.getByRole('status', { name: 'Checkpoint status' });
const roles = (dialog: Locator): Locator => dialog.getByRole('status', { name: 'Roles given' });

test('a LandXML file leads to results, a ZIP and the review on the scan, with no request', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  const dialog = await openCheck(page);
  const compare = dialog.getByRole('button', { name: 'Compare', exact: true });

  const requests = requestsOf(page);
  await dialog.getByLabel('Survey points file').setInputFiles(xml(FILE));
  await expect(status(dialog)).toHaveText('5 survey points read from site.xml. 1 of them cannot be compared; the reason is in the list.');
  await expect(dialog.getByLabel('What the file declares')).toContainText('foot');
  await expect(dialog.getByLabel('What the file declares')).toContainText('Surface');
  await expect(compare).toBeDisabled();
  await confirmFrame(dialog);
  await expect(dialog.getByRole('status', { name: 'Frame check' })).toHaveText('Coordinates are converted to m by unit factors only.');
  await expect(roles(dialog)).toHaveText('5 points. No role: 5. Ticked: 0.');

  // No role: nothing is an independent checkpoint.
  await dialog.getByLabel(/^Tolerance in m/).fill('0.25');
  await compare.click();
  await expect(dialog).toContainText('Independent checkpoints on the terrain: 0.');

  // One point, then a selection.
  await dialog.getByLabel('Role of point 3, CTRL1').selectOption('control');
  for (const p of ['1, low', '2, high', '4, away', '5, flat']) await dialog.getByLabel(`Tick point ${p}`).check();
  await dialog.getByLabel('Role to assign').selectOption('independent');
  await dialog.getByRole('button', { name: 'Assign to the ticked points' }).click();
  await expect(roles(dialog)).toHaveText('5 points. Independent: 4. Control: 1. No role: 0. Ticked: 4.');
  await compare.click();
  await expect(dialog).toContainText('Checkpoints in the file: 5. Not read: 1. Outside the terrain: 1. Not independent: 1.');
  await expect(dialog).toContainText('Within ±0.25 m: 1 of the 2 independent checkpoints on the terrain.');
  await expect(dialog).toContainText('No accuracy figure: 2 independent checkpoints with a height, fewer than 20.');

  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), dialog.getByRole('button', { name: /^Save .*\(ZIP\)$/ }).click()]);
  expect(d.suggestedFilename()).toBe('geom-a-checkpoints-v2.zip');
  const blob = new Blob([new Uint8Array(readFileSync((await d.path())!))]);
  const files = new Map<string, string>();
  for (const e of await readZipDirectory(blob)) files.set(e.name, new TextDecoder().decode(await readZipEntry(blob, e)));
  expect([...files.keys()]).toEqual(['checkpoint-v2.csv', 'summary.json', 'survey-points.json']);
  expect(JSON.parse(files.get('summary.json')!)).toMatchObject({ unit: 'm', tolerance: 0.25, counts: { total: 5, declaredInGrid: 2, returnedDeclared: 2, withinTolerance: 1 } });
  expect(JSON.parse(files.get('survey-points.json')!)).toMatchObject({
    fileName: 'site.xml', declaredByFile: { linearUnit: 'foot', elevationUnit: 'feet', epsgCode: '32613' }, confirmedByOperator: { xyUnit: 'ft', zUnit: 'ft' },
    conversion: { unit: 'm', xyFactor: FT, zFactor: FT }, notRead: [{ name: 'Surfaces', count: 1 }, { name: 'Surface', count: 1 }],
  });

  await dialog.getByRole('button', { name: 'Review on scan' }).click();
  await expect(dialog).toHaveCount(0);
  const review = page.getByRole('complementary', { name: 'Checkpoints on the scan' });
  await expect(review).toBeVisible();
  await expect(review.getByRole('columnheader', { name: 'Point', exact: true })).toBeVisible();
  await waitForCameraSettled(page);
  await review.locator('.olv-checkpoint-row', { hasText: /^2$/ }).click();
  await expect(review.locator('.olv-checkpoint-row[aria-pressed="true"]')).toHaveText('2');
  await expect(review.getByRole('status', { name: 'Selected checkpoint' })).toContainText('Terrain minus survey: +0.200 m. The terrain is above the survey.');
  await review.locator('.olv-checkpoint-row', { hasText: /^5$/ }).click();
  await expect(review.getByRole('status', { name: 'Selected checkpoint' })).toContainText('It has no elevation.');
  await expect(review.getByRole('button', { name: 'Centre on the scan' })).toBeDisabled();
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('a refused file says why, and the controls work by keyboard at phone width', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  const dialog = await openCheck(page);
  const file = dialog.getByLabel('Survey points file');
  const compare = dialog.getByRole('button', { name: 'Compare', exact: true });
  const requests = requestsOf(page);

  await file.setInputFiles(xml(FILE.replace('<LandXML', '<!DOCTYPE LandXML SYSTEM "http://127.0.0.1:9/LandXML.dtd"><LandXML')));
  await expect(status(dialog)).toHaveText('Line 2: the file has a document type or entity declaration. Files with one are not read.');
  await file.setInputFiles(xml(FILE.replace('32613', '32612')));
  await expect(status(dialog)).toContainText('The file declares EPSG:32612 and the scan is in');
  await file.setInputFiles(xml(FILE.replace('</CgPoints>', '')));
  await expect(status(dialog)).toContainText('the XML is not well formed');
  await expect(compare).toBeDisabled();
  expect(requests).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await file.setInputFiles(xml(FILE));
  await expect(status(dialog)).toContainText('5 survey points read');
  await confirmFrame(dialog);
  const tick = dialog.getByLabel('Tick point 1, low');
  await tick.focus();
  await page.keyboard.press('Space');
  await expect(tick).toBeChecked();
  await dialog.getByLabel('Role to assign').selectOption('independent');
  const assign = dialog.getByRole('button', { name: 'Assign to the ticked points' });
  await assign.focus();
  await page.keyboard.press('Enter');
  await expect(roles(dialog)).toHaveText('5 points. Independent: 1. No role: 4. Ticked: 1.');
  await expect(assign).toBeFocused();
  const controls = [file, dialog.getByLabel('Horizontal system of the file'), dialog.getByLabel('Unit of heights in the file'), tick, dialog.getByLabel('Role of point 1, low'), assign, dialog.getByRole('button', { name: 'Assign to all points' }), compare];
  for (const c of controls) {
    await c.scrollIntoViewIfNeeded();
    const box = (await c.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await compare.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toContainText('Independent checkpoints on the terrain: 1. With a height: 1.');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a read is cancelled by keyboard, and no control that goes off takes the focus with it', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  const dialog = await openCheck(page);
  const file = dialog.getByLabel('Survey points file');
  const cancel = dialog.getByRole('button', { name: 'Cancel reading' });
  const large = xml(landXml(Array.from({ length: 60_000 }, (_, i) => `<CgPoint name="p${i}" desc="a point of a long file">${4000020 / FT} ${500020 / FT} ${100 / FT}</CgPoint>`).join('\n'), FEET), 'large.xml');
  // Every pause of the read lasts 150 ms, so the read is still going when the key is pressed.
  await page.evaluate(() => {
    const own = window.setTimeout.bind(window);
    window.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => own(f, ms === 0 ? 150 : ms, ...a)) as typeof window.setTimeout;
  });

  await file.setInputFiles(large);
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await expect(status(dialog)).toHaveText('Reading the survey points…');
  await page.keyboard.press('Enter');
  await expect(status(dialog)).toHaveText('Reading was cancelled. Choose the file again to read it.');
  await expect(cancel).toBeHidden();
  await expect(file).toBeFocused();
  // Nothing of the cancelled read arrives later.
  await page.waitForTimeout(1500);
  await expect(status(dialog)).toHaveText('Reading was cancelled. Choose the file again to read it.');
  await expect(dialog.getByLabel('What the file declares')).toBeHidden();

  // The read ends while its Cancel has the focus.
  await file.setInputFiles(large);
  await cancel.focus();
  await expect(status(dialog)).toContainText('60,000 survey points read from large.xml', { timeout: 60_000 });
  await expect(cancel).toBeHidden();
  await expect(file).toBeFocused();

  await dialog.getByLabel('Tick point 1, p0').check();
  const clear = dialog.getByRole('button', { name: 'Clear ticks' });
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(roles(dialog)).toContainText('Ticked: 0.');
  await expect(clear).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Tick this page' })).toBeFocused();
  expect(errors).toEqual([]);
});

test('a meaning chosen for a table is not used for survey points, and no local path is saved', async ({ page }) => {
  test.setTimeout(240_000);
  const dialog = await openCheck(page);
  const meaning = dialog.getByLabel('Meaning of the reference uncertainty');
  await dialog.getByLabel('Checkpoint file').setInputFiles({ name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('id,x,y,z,usage,sigma\nA,500020.5,4000020.5,100.4,independent,0.05\n') });
  await expect(status(dialog)).toContainText('1 lines read');
  await meaning.selectOption('standard-deviation');

  await dialog.getByLabel('Survey points file').setInputFiles(xml(landXml(point('A', 500020.5, 4000020.5, 100.4, ' elevationStdError="0.05"'), `${FEET}<CoordinateSystem epsgCode="32613" fileLocation="C:\\jobs\\private\\site.csmap"/>`)));
  await expect(status(dialog)).toContainText('1 survey point read');
  await expect(meaning).toBeEnabled();
  await expect(meaning).toHaveValue('unknown');
  await expect(dialog.getByLabel('What the file declares')).toContainText('File location (left out of the ZIP)');
  await confirmFrame(dialog);
  await dialog.getByLabel('Role of point 1, A').selectOption('independent');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), dialog.getByRole('button', { name: /^Save .*\(ZIP\)$/ }).click()]);
  const blob = new Blob([new Uint8Array(readFileSync((await d.path())!))]);
  const entry = (await readZipDirectory(blob)).find((e) => e.name === 'survey-points.json')!;
  const saved = new TextDecoder().decode(await readZipEntry(blob, entry));
  expect(JSON.parse(saved).confirmedByOperator.uncertaintyMeaning).toBeNull();
  expect(JSON.parse(saved).points[0].elevationStdError).toBe('0.05');
  expect(saved).not.toMatch(/jobs|csmap/);
});
