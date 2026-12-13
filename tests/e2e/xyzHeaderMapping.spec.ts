import { readFileSync } from 'node:fs';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { showWorkspaceMode, suppressOnboardingTour, useAdvancedInspector } from './helpers';
import { dropBytes } from './geomFixtures';

/**
 * tests/e2e/xyzHeaderMapping.spec.ts
 *
 * A point list that declares its columns, in a header row or a `# columns:`
 * comment, is read by that declaration or refused. It is never read by
 * position, which would put an id column into x:
 *
 * - each accepted file opens, and the XYZ export writes back the source x, y
 *   and height;
 * - each refused file shows its message and nothing opens;
 * - a header of names the reader does not know opens by position, and the
 *   scan report says so in a load warning.
 *
 * The reader's rules are pinned in tests/loadXyzHeaderMapping.test.ts.
 */

const CSV_ROWS = '1,500000,3200000,410\n2,500004,3200003,430\n';
const WS_ROWS = '1 500000 3200000 410\n2 500004 3200003 430\n';
const SOURCE = [[500000, 3200000, 410], [500004, 3200003, 430]];

const NAME_AXES = 'name the columns x, y and z (or easting, northing, elevation)';
const NAME_FIX = `N${NAME_AXES.slice(1)}, or put x, y and z first with no column before them.`;
const NOT_READ = 'A unit in a column name is not read and no value is converted.';
const SAME_UNIT = `${NOT_READ} Convert the values first if you need another unit, then ${NAME_AXES}.`;
const ALTITUDE_FT = `altitude_ft has a unit, which is not read. Convert the values to one unit, then ${NAME_AXES}.`;

/** Files that open: label, text, and the first two points the export must write. */
const ACCEPTED: ReadonlyArray<[string, string, number[][]]> = [
  ['point_id,x,y,z', `point_id,x,y,z\n${CSV_ROWS}`, SOURCE],
  ['point_id,x,y,elevation', `point_id,x,y,elevation\n${CSV_ROWS}`, SOURCE],
  ['point_id,easting,northing,elevation', `point_id,easting,northing,elevation\n${CSV_ROWS}`, SOURCE],
  ['a columns comment over whitespace rows', `# columns: point_id x y elevation\n${WS_ROWS}`, SOURCE],
  ['a columns comment over comma rows', `# columns: point_id x y elevation\n${CSV_ROWS}`, SOURCE],
  ['a title line then a header', `Site Alpha\npoint_id,x,y,elevation\n${CSV_ROWS}`, SOURCE],
  ['a header with a trailing comma', 'point_id,x,y,elevation,\n1,500000,3200000,410,\n2,500004,3200003,430,\n', SOURCE],
  ['a headerless three-column file', '500000 3200000 410\n500004 3200003 430\n', SOURCE],
  ['the //X Y Z R G B header CloudCompare writes', '//X Y Z R G B\n500000 3200000 410 10 20 30\n500004 3200003 430 40 50 60\n', SOURCE],
  ['a // X Y Z comment header', '// X Y Z\n500000 3200000 410\n500004 3200003 430\n', SOURCE],
  ['a # id x y z comment header', `# id x y z\n${WS_ROWS}`, SOURCE],
  ['tab-separated names with a space in one', `Point ID\tX\tY\tZ\n${WS_ROWS.replace(/ /g, '\t')}`, SOURCE],
  ['quoted names over whitespace rows', `"id" "x" "y" "z"\n${WS_ROWS}`, SOURCE],
  ['semicolon-separated id;x;y;z', `id;x;y;z\n${WS_ROWS.replace(/ /g, ';')}`, SOURCE],
  ['E N H', 'E N H\n500000 3200000 410\n500004 3200003 430\n', SOURCE],
  ['a three-word title over three columns', 'Red Rock Canyon\n500000 3200000 410\n500004 3200003 430\n', SOURCE],
];

/** Files that are refused: label, text, and the message shown. */
const REFUSED: ReadonlyArray<[string, string, string]> = [
  [
    'point_id,x,y,altitude_ft',
    `point_id,x,y,altitude_ft\n${CSV_ROWS}`,
    `The header names x and y but no height column (found: point_id, x, y, altitude_ft). ${ALTITUDE_FT}`,
  ],
  [
    'a columns comment with altitude_ft over whitespace rows',
    `# columns: point_id x y altitude_ft\n${WS_ROWS}`,
    `The header names x and y but no height column (found: point_id, x, y, altitude_ft). ${ALTITUDE_FT}`,
  ],
  [
    'a columns comment with altitude_ft over comma rows',
    `# columns: point_id x y altitude_ft\n${CSV_ROWS}`,
    `The header names x and y but no height column (found: point_id, x, y, altitude_ft). ${ALTITUDE_FT}`,
  ],
  [
    'point_id,easting_m,northing_m,elevation_m',
    `point_id,easting_m,northing_m,elevation_m\n${CSV_ROWS}`,
    `The header names easting_m, northing_m and elevation_m with a unit (m) (found: point_id, easting_m, northing_m, elevation_m). ${SAME_UNIT}`,
  ],
  [
    'point_id,x_ft,y_ft,z_ft',
    `point_id,x_ft,y_ft,z_ft\n${CSV_ROWS}`,
    `The header names x_ft, y_ft and z_ft with a unit (ft) (found: point_id, x_ft, y_ft, z_ft). ${SAME_UNIT}`,
  ],
  [
    'metres across and feet up',
    `point_id,easting_m,northing_m,elevation_ft\n${CSV_ROWS}`,
    `The header names easting_m, northing_m and elevation_ft with different units (m, ft) (found: point_id, easting_m, northing_m, elevation_ft). ${NOT_READ} Convert the values to one unit, then ${NAME_AXES}.`,
  ],
  [
    'a header of an id and unknown names',
    `point_id,east,north,up\n${CSV_ROWS}`,
    `The header names no x, y or z column, and point_id is not a coordinate (found: point_id, east, north, up). ${NAME_FIX}`,
  ],
  [
    'tab-separated Point ID, East, North, Elev',
    `Point ID\tEast\tNorth\tElev\n${WS_ROWS.replace(/ /g, '\t')}`,
    `The header names Elev but no x or y column (found: Point ID, East, North, Elev). N${NAME_AXES.slice(1)}.`,
  ],
  [
    'a title line, then a header with units',
    `Red Rock Canyon\nid x_ft y_ft z_ft\n${WS_ROWS}`,
    `The header names x_ft, y_ft and z_ft with a unit (ft) (found: id, x_ft, y_ft, z_ft). ${SAME_UNIT}`,
  ],
  [
    'a header with more names than the rows have fields',
    'id x y z\n500000 3200000 410\n500004 3200003 430\n',
    'The header has 4 names (id, x, y, z) but the first record (line 2) has 3 fields.',
  ],
  [
    'a columns comment of unknown names',
    `# columns: p q s t\n${WS_ROWS}`,
    'The "# columns:" line does not name x, y and z (found: p, q, s, t). Name the columns x, y and z (or easting, northing, elevation) in that line.',
  ],
];

/** Drop the text as survey.xyz. */
function dropXyz(page: Page, text: string): Promise<void> {
  return dropBytes(page, new TextEncoder().encode(text), 'survey.xyz');
}

/** The Export panel in the Output workspace mode, expanded. */
async function exportPanel(page: Page): Promise<Locator> {
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) {
    await panel.locator('.olv-panel-head').click();
  }
  return panel;
}

for (const [label, text, expected] of ACCEPTED) {
  test(`${label}: the XYZ export writes the source coordinates`, async ({ page }) => {
    // The export can take most of a minute on a slow WebKit runner.
    test.slow();
    await page.goto('/');
    await dropXyz(page, text);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    const panel = await exportPanel(page);
    await panel.locator('.olv-bc-pill', { hasText: /^XYZ$/ }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { predicate: (d) => /\.xyz$/i.test(d.suggestedFilename()), timeout: 60_000 }),
      panel.locator('.olv-bc-convert').click(),
    ]);
    const out = readFileSync((await download.path())!, 'utf8');
    const points = out.split(/\r?\n/)
      .filter((line) => /^\s*[+-]?\d/.test(line))
      .map((line) => line.trim().split(/[,\s]+/).slice(0, 3).map(Number));
    expect(points).toEqual(expected);
  });
}

for (const [label, text, message] of REFUSED) {
  test(`${label}: refused with its message`, async ({ page }) => {
    await page.goto('/');
    await dropXyz(page, text);
    const toast = page.locator('.olv-toast.olv-toast-error');
    await expect(toast).toBeVisible({ timeout: 20_000 });
    await expect(toast.locator('.olv-toast-text')).toContainText(message);
    // Nothing opened: the start screen is still there.
    await expect(page.locator('.olv-empty-title')).toBeVisible();
  });
}

test('a header of unknown names opens by position and the scan report says so', async ({ page }) => {
  await suppressOnboardingTour(page);
  await useAdvancedInspector(page);
  await page.goto('/');
  await dropXyz(page, '_e _n _h\n500000 3200000 410\n500004 3200003 430\n');
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.locator('summary', { hasText: 'Scan report' }).click();
  const warning = page.locator('.olv-report-row', { has: page.locator('.olv-report-label', { hasText: /^Load Warning$/ }) });
  await expect(warning).toHaveCount(1, { timeout: 20_000 });
  const value = warning.locator('.olv-report-value');
  const text = `${await value.textContent()} ${(await value.getAttribute('title')) ?? ''}`;
  expect(text).toContain('The header (_e, _n, _h) names no x, y or z column.');
});
