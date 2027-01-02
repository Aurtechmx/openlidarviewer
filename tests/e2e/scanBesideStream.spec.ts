/**
 * A loaded scan with a large LAS streamed from disk beside it.
 *
 * The loaded scan is described and exported in its own coordinate system, with
 * the same bytes as when it is open alone. The streamed scan keeps its own
 * system on the state strip, on the colour bar and in the saved session. The
 * longitudes and latitudes below are those of cs2cs (PROJ 9.8.1).
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { openAnalysePage, openAnalysePanel, openToolPage, showWorkspaceMode, suppressOnboardingTour } from './helpers';
import { hasFileStorage, lasGrid, littleMemory, type StatedSystem } from './largeLas';
import { isBenignPageError } from './pageErrors';

const utm = (zone: 12 | 13 | 14): StatedSystem => ({ epsg: 32600 + zone, unit: 9001 });
const codeOf = (zone: 12 | 13 | 14): string => `EPSG:${32600 + zone}`;
const nameOf = (zone: 12 | 13 | 14): string => `WGS 84 / UTM zone ${zone}N (${codeOf(zone)})`;
const FEET: StatedSystem = { epsg: 2277, unit: 9003 };
const OPEN_ALONE = 'To set its system, open it alone.';

const layerRow = (page: Page, name: string) => page.locator('.olv-layers-section .olv-layer', { hasText: name });
const toast = (page: Page) => page.locator('.olv-lasso-toast-msg');

async function start(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
  await littleMemory(page);
  await suppressOnboardingTour(page);
  await page.goto('/?test=1');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasFileStorage(page)), 'this browser gives the page no private file storage for the stream index');
  return errors;
}

/** Open a scan small enough to be loaded, and wait for its layer row. */
async function openLoaded(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  await dropBytes(page, bytes, name);
  await expect(layerRow(page, name)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.olv-toast-text')).toBeHidden({ timeout: 60_000 });
}

/** Open the large file beside the loaded scans, read what the page says of its place, and wait until it is indexed. */
async function openLarge(page: Page, bytes: Uint8Array, place: string): Promise<void> {
  await dropBytes(page, bytes, 'large.las');
  await expect.soft(toast(page)).toHaveText(place, { timeout: 60_000 });
  await expect(page.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 120_000 });
}

/** What the page downloads when `press` runs. A point file comes with a .prj beside it, and either can be announced first. */
async function download(page: Page, press: () => Promise<void>): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent('download', { predicate: (d) => !d.suggestedFilename().endsWith('.prj'), timeout: 60_000 }), press()]);
  return readFileSync((await file.path())!, 'utf8');
}
/** A file without the lines that hold the time it was written. */
const timeless = (file: string): string => file.split('\n').filter((l) => !/\d{4}-\d\d-\d\dT\d\d:/.test(l)).join('\n');

/** The heading of the Data mode, the code on the Coordinate system card, and the line above that card. */
async function system(page: Page): Promise<{ data: string; card: string; line: string | null }> {
  await showWorkspaceMode(page, 'data');
  const card = page.locator('.olv-crs-wrap'), line = card.locator('.olv-crs-beside');
  await card.evaluate((el) => { el.closest('details')!.open = true; });
  await expect(card.locator('.olv-crs-epsg')).toBeVisible();
  const head = page.locator('.olv-data-head');
  return {
    data: (await head.isVisible()) ? (await head.innerText()).replace(/\s*\n\s*/g, ' / ') : '',
    card: await card.locator('.olv-crs-epsg').innerText(),
    line: (await line.isVisible()) ? await line.innerText() : null,
  };
}
const setSystem = async (page: Page, value: string): Promise<void> => {
  await system(page);
  await page.locator('.olv-crs-select').selectOption(value);
};

/** The active loaded scan as XYZ in longitude and latitude: the first and the last point, and the whole file. Empty where the panel refuses the export. */
async function reprojected(page: Page): Promise<{ first: string; last: string; file: string }> {
  await showWorkspaceMode(page, 'output');
  const panel = page.locator('.olv-export-panel');
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await panel.locator('.olv-bc-pill', { hasText: 'XYZ' }).click();
  await panel.locator('.olv-bc-pill', { hasText: 'Reproject' }).click();
  const target = panel.getByLabel('Target EPSG');
  await target.fill('4326');
  await target.press('Enter');
  const convert = panel.locator('.olv-bc-convert');
  await expect.soft(convert).toBeEnabled();
  const file = (await convert.isEnabled()) ? await download(page, () => convert.click()) : '';
  const points = file.trim().split('\n').filter((l) => !l.startsWith('#'));
  return { first: points[0]!, last: points.at(-1)!, file };
}

/** Run the terrain analysis of the active loaded scan and export its contours. */
async function contours(page: Page): Promise<string> {
  await openAnalysePanel(page);
  const panel = page.locator('.olv-analyse-panel');
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) await panel.locator('.olv-panel-head').click();
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-analyse-run')).toBeEnabled({ timeout: 60_000 });
  return contourFile(page);
}
/** The contours of the terrain result on the page as GeoJSON. Empty where the page offers none. */
async function contourFile(page: Page): Promise<string> {
  await openAnalysePage(page, 'contours');
  const offered = page.locator('.olv-analyse-contour-deliverable');
  await expect.soft(offered).not.toHaveClass(/olv-hidden/, { timeout: 30_000 });
  return (await offered.isVisible()) ? download(page, () => page.locator('.olv-cs-export-btn', { hasText: /^GeoJSON$/ }).click()) : '';
}
/** The vertices of the contour at `level`. */
function verticesAt(geojson: string, level: number): number[][] {
  const { features } = JSON.parse(geojson || '{"features":[]}') as { features: { properties: { elevation: number }; geometry: { type: string; coordinates: never } }[] };
  return features.filter((f) => f.properties.elevation === level).flatMap((f) => (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : (f.geometry.coordinates as number[][][])).flat());
}

interface SavedSession {
  readonly crs?: { readonly epsg?: number; readonly source?: string };
  readonly projectFrame?: { readonly layers: readonly { readonly sourceName: string; readonly sourceOrigin: readonly number[] }[] };
}
async function savedSession(page: Page): Promise<SavedSession> {
  await openToolPage(page, 'Measure');
  return JSON.parse(await download(page, () => page.locator('.olv-mp-action', { hasText: /^Save session$/ }).click())) as SavedSession;
}

test.describe('a loaded scan with a large file streamed beside it', () => {
  const STREAMS = [
    { what: 'in another UTM zone', system: utm(14), at: [600_000, 4_020_000], code: codeOf(14), name: nameOf(14), unit: 'metres', bar: /^\d+(\.\d+)? – \d+(\.\d+)? m$/ },
    { what: 'in US survey feet', system: FEET, at: [3_100_000, 10_000_000], code: 'EPSG:2277', name: 'EPSG:2277', unit: 'US survey ft', bar: /^\d+(\.\d+)? – \d+(\.\d+)? (US survey )?ft$/ },
  ] as const;

  for (const t of STREAMS) {
    test(`is described, exported and saved as when it is open alone: a file ${t.what}`, async ({ page }) => {
      test.setTimeout(400_000);
      const errors = await start(page);
      await openLoaded(page, await lasGrid(60, 500_000, 4_000_000, utm(13)), 'first.las');
      const alone = { system: await system(page), xyz: await reprojected(page), contours: await contours(page) };
      expect(alone.system).toEqual({ data: `first.las / LAS, ${nameOf(13)}`, card: codeOf(13), line: null });

      await openLarge(page, await lasGrid(240, t.at[0], t.at[1], t.system), 'large.las is drawn from its own origin, so it is not lined up with first.las.');
      const strip = page.locator('.olv-state-strip');
      const line = `Coordinate system of first.las. large.las is streamed in ${t.name} and drawn from its own origin, so it is not lined up with first.las. ${OPEN_ALONE}`;
      expect.soft(await system(page)).toEqual({ ...alone.system, line });
      await expect.soft(strip).toContainText(`${t.name} · ${t.unit}`);
      await expect.soft(page.locator('.olv-colorbar-range')).toHaveText(t.bar);
      await expect.soft(page.locator('.olv-data-class-basis')).toHaveText(/^Classes of large\.las\. /);

      const xyz = await reprojected(page);
      expect.soft([xyz.first, xyz.last]).toEqual(['-105.0000000 36.1447181 100.000', '-104.9998360 36.1448511 102.950']);
      expect.soft(timeless(xyz.file)).toBe(timeless(alone.xyz.file));
      // The terrain result of the loaded scan is still current. The contour at 101 m runs north along easting 500,005.
      const held = await contourFile(page), lines = await contours(page), at101 = verticesAt(lines, 101);
      const lon = at101.map((v) => v[0]!), lat = at101.map((v) => v[1]!);
      expect.soft(at101.length).toBeGreaterThan(1);
      expect.soft(Math.max(...lon.map((l) => Math.abs(l - -104.99994442)))).toBeLessThan(0.000005);
      expect.soft(Math.min(...lat)).toBeGreaterThan(36.14471);
      expect.soft(Math.max(...lat)).toBeLessThan(36.14486);
      expect.soft([timeless(held), timeless(lines)]).toEqual([timeless(alone.contours), timeless(alone.contours)]);

      // A session names the streamed scan, so it holds the system of that scan.
      const session = await savedSession(page);
      expect.soft(session.crs?.epsg).toBe(t.system.epsg);
      expect.soft(session.projectFrame?.layers.find((l) => l.sourceName === 'first.las')?.sourceOrigin.slice(0, 2)).toEqual([500_000, 4_000_000]);

      // A system set by hand is that of the loaded scan.
      await setSystem(page, '32612');
      expect.soft(await system(page)).toEqual({ data: 'first.las / LAS, WGS 84 / UTM zone 12N', card: codeOf(12), line });
      await expect.soft(strip).toContainText(`${t.name} · ${t.unit}`);
      expect.soft((await reprojected(page)).first).toBe('-111.0000000 36.1447181 100.000');
      expect.soft((await savedSession(page)).crs?.epsg).toBe(t.system.epsg);
      await expect.soft(toast(page)).toContainText('The coordinate system set for “first.las” left out of the session: a session holds the coordinate system of one scan, “large.las”.');
      await setSystem(page, '__detected__');
      expect.soft(await system(page)).toEqual({ ...alone.system, line });

      // With no loaded scan left the streamed one is described.
      await layerRow(page, 'first.las').getByRole('button', { name: /^Remove/ }).click();
      await expect(layerRow(page, 'first.las')).toHaveCount(0);
      await expect.poll(async () => { const { card, line: left } = await system(page); return { card, left }; }).toEqual({ card: t.code, left: null });
      await expect.soft(strip).toContainText(`${t.name} · ${t.unit}`);
      expect(errors).toEqual([]);
    });
  }

  test('two of them are described and exported each in its own system', async ({ page }) => {
    test.setTimeout(400_000);
    const errors = await start(page);
    await openLoaded(page, await lasGrid(60, 510_000, 4_010_000, utm(12)), 'second.las');
    await openLoaded(page, await lasGrid(60, 500_000, 4_000_000, utm(13)), 'first.las');
    await openLarge(page, await lasGrid(240, 600_000, 4_020_000, utm(14)), 'large.las is drawn from its own origin, so it is not lined up with the loaded scans.');
    const line = (name: string): string =>
      `Coordinate system of ${name}. large.las is streamed in ${nameOf(14)} and drawn from its own origin, so it is not lined up with the loaded scans. ${OPEN_ALONE}`;
    const SCANS = {
      'first.las': { zone: 13, first: '-105.0000000 36.1447181 100.000', last: '-104.9998360 36.1448511 102.950' },
      'second.las': { zone: 12, first: '-110.8887154 36.2348229 100.000', last: '-110.8885511 36.2349558 102.950' },
    } as const;
    const press = async (name: string): Promise<void> => {
      await showWorkspaceMode(page, 'data');
      await layerRow(page, name).locator('button').filter({ hasText: name }).first().click();
    };
    for (const name of ['first.las', 'second.las', 'first.las'] as const) {
      await press(name);
      const { zone, first, last } = SCANS[name];
      await expect.soft.poll(() => system(page)).toEqual({ data: `${name} / LAS, ${nameOf(zone)}`, card: codeOf(zone), line: line(name) });
      await expect.soft(page.locator('.olv-state-strip')).toContainText(`${nameOf(14)} · metres`);
      const xyz = await reprojected(page);
      expect.soft([xyz.first, xyz.last]).toEqual([first, last]);
    }

    await showWorkspaceMode(page, 'data');
    await layerRow(page, 'first.las').getByRole('button', { name: /^Remove/ }).click();
    await expect.soft.poll(async () => (await system(page)).line).toBe(line('second.las').replace('the loaded scans', 'second.las'));

    // A scan that is loaded closes the streamed one, and the line goes with it.
    await openLoaded(page, await lasGrid(60, 520_000, 4_020_000, utm(13)), 'third.las');
    expect.soft(await system(page)).toEqual({ data: `third.las / LAS, ${nameOf(13)}`, card: codeOf(13), line: null });
    await expect.soft(page.locator('.olv-state-strip')).toContainText(`${nameOf(13)} · metres`);
    await press('second.las');
    await expect.soft.poll(() => system(page)).toEqual({ data: `second.las / LAS, ${nameOf(12)}`, card: codeOf(12), line: null });
    expect(errors).toEqual([]);
  });
});
