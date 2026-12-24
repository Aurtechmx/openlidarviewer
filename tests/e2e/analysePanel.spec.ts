import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropDenseGridPly, dropDenseGridUtmLas, openAnalysePage, openAnalysePanel, showWorkspaceMode } from './helpers';
import { extractEntry } from '../helpers/zipReader';

/**
 * Analyse panel (v0.4.0) — the conservative surface for terrain readiness
 * and contour export. It is a post-scan tool: hidden until a scan loads,
 * revealed (collapsed) on load, and re-hidden when the scan is closed.
 * These specs guard the honesty contract from the hardening spec:
 *   - it stays hidden in the empty state (no clutter before a scan);
 *   - after a scan + run it surfaces readiness, recommended grid/interval,
 *     coverage, and status chips;
 *   - a minimal "Planned" tag row sets expectations (quiet tags, no dead
 *     buttons);
 *   - export is disabled when the DTM quality gate blocks it.
 *
 * Runs against the dev server (see playwright.config.ts); the scan-loading
 * specs need a real WebGL/WebGPU context and won't run in a GPU-less sandbox.
 */

async function openAnalyse(page: Page): Promise<void> {
  await openAnalysePanel(page);
}

test('stays hidden in the empty state before any scan is loaded', async ({ page }) => {
  await page.goto('/');
  // The empty state is shown…
  await expect(page.locator('.olv-empty')).toBeVisible({ timeout: 20_000 });
  // …and the Analyse panel is a post-scan tool, so it is not shown yet.
  await expect(page.locator('.olv-analyse-panel')).toBeHidden();
});

test('shows a minimal "Planned" tag row, with no dead buttons', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openAnalyse(page);
  // The planned tags sit in the Method disclosure: how the analysis works.
  await page.locator('.olv-analyse-method-summary').click();
  // Quiet planned-capability tags; no verbose itemised cards.
  await expect(page.locator('.olv-analyse-plan-tag').first()).toBeVisible();
  expect(await page.locator('.olv-analyse-plan-tag').count()).toBeGreaterThan(0);
  expect(await page.locator('.olv-analyse-road-card').count()).toBe(0);
  // The planned area has no buttons or links — no clickable dead ends.
  expect(await page.locator('.olv-analyse-roadmap button, .olv-analyse-roadmap a').count()).toBe(0);
});

test('the Analyse dock button re-opens the panel after it is closed', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openAnalyse(page);

  const panel = page.locator('.olv-analyse-panel');
  const analyseBtn = page.locator('.olv-dock .olv-tool', { hasText: /^Analyse$/ });
  await expect(analyseBtn).toBeEnabled();

  // Leave Analyse for another workspace tab, which hides the panel, then
  // re-open it with the dock button — the recovery path. The dock button only
  // opens; it is not a toggle.
  await showWorkspaceMode(page, 'data');
  await expect(panel).toBeHidden();
  await analyseBtn.click();
  await expect(panel).toBeVisible();
});

test('after running on a scan: readiness, chips, recommendations, and gated export appear', async ({ page }) => {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await openAnalyse(page);

  await page.locator('.olv-analyse-run').click();
  // Readiness cards render (3 of them) — they live in the collapsed Details
  // expander, so assert on count (DOM presence), not visibility.
  await expect(page.locator('.olv-analyse-readiness .olv-analyse-ready:not(.is-skeleton)')).toHaveCount(3, {
    timeout: 20_000,
  });

  // The Data Fitness scorecard leads: one plain-language verdict + the six
  // traffic-light dimension rows (each a metaphor icon + label + tone glyph).
  const verdict = page.locator('.olv-fit-verdict-text');
  await expect(verdict).toBeVisible();
  await expect(verdict).toContainText(/Ready|Usable|Limited|Preview|Not usable|streaming/i);
  expect(await page.locator('.olv-fit-row').count()).toBe(6);
  // Georeferencing is the scorecard's "Location & height" row (it replaced the
  // old jargon CRS/Datum chips). The dimension rows sit in the "Validation
  // detail" disclosure, which opens on demand.
  await page.locator('details.olv-fit-checks > summary').click();
  await expect(page.locator('.olv-fit-label', { hasText: 'Location & height' })).toBeVisible();

  // Detailed metrics and the surface models are behind the Evidence expander.
  await page.locator('.olv-analyse-details-summary').click();
  // Composite terrain quality score: a single 0–100 number (the exact score now
  // lives here, demoted out of the hero; the per-dimension breakdown is the
  // scorecard above, so the old weighted bars are gone).
  await expect(page.locator('.olv-analyse-score-num')).toBeVisible();
  await expect(page.locator('.olv-analyse-score-num')).toHaveText(/^~?\d{1,3}$/);
  expect(await page.locator('.olv-analyse-score-comp').count()).toBe(0);
  // The status-chip row was retired in the de-dup: scan scope is the scorecard's
  // Integrity row, export is the always-visible Export-readiness line, and the
  // DTM gate is the verdict tier — so the chips no longer duplicate them.
  expect(await page.locator('.olv-analyse-chip').count()).toBe(0);

  // Surface models (inside Evidence): stats + raster preview tiles (canopy
  // height + relief), with one sample hint and one PNG export for them all.
  await expect(page.locator('.olv-analyse-surface-stat').first()).toContainText(/height|Slope/i);
  await expect(page.locator('canvas.olv-analyse-raster').first()).toBeVisible();
  await expect(page.locator('.olv-analyse-relief-toggle').first()).toContainText(/Multi-directional/i);
  await page.getByRole('checkbox', { name: 'Show ground support', exact: true }).check();
  await expect(page.getByText('Filled from neighbouring cells')).toBeVisible();
  await expect(page.getByText('Click the map to sample a point.')).toHaveCount(1);
  await expect(page.locator('.olv-analyse-surface-dl', { hasText: 'Export PNG' })).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Map to export' })).toBeVisible();
  // The grid and interval recommendation are WITHHELD here, and the row says
  // why: the dropped PLY carries no CRS, the ladders are metre ladders, and a
  // recommendation sized from raw coordinates was the defect. This spec used to
  // expect "Recommended grid: N m" on that scan, which the analysis produced
  // only because the live path handed it a placeholder scale of 1 and it read
  // that as a resolved unit. The resolved case is covered by the runner-level
  // unit test with a metre CRS.
  await expect(page.locator('.olv-analyse-reco', { hasText: /No grid recommendation/i })).toBeVisible();
  await expect(page.locator('.olv-analyse-reco', { hasText: /Recommended grid/i })).toHaveCount(0);
  await expect(page.locator('.olv-analyse-reco', { hasText: /contour interval/i })).toHaveCount(0);

  // Export gating (v0.5.9): the export controls no longer sit inline. They are
  // the Contour Studio workspace's export bar, mounted inside the gated
  // `.olv-analyse-contour-deliverable` container, which starts `olv-hidden` and
  // is revealed only when the Terrain Products launcher's action fires. The
  // launcher mounts lazily (a dynamic chunk) once the analysis completes, so
  // wait for its action button, then click it to open the deliverable. For this
  // synthetic scan (coverage but no CRS) the launch state is `exploratory`, so
  // the action reads "Create Exploratory Contours" and the revealed export
  // buttons stay enabled — only an `unavailable` state disables them (that path
  // is unit-tested). The retired inline `.olv-analyse-dl` row still exists as a
  // set of DETACHED backing click-targets the workspace dispatches to, so it is
  // no longer asserted on here.
  // Contour Studio is on the Contours page, under Terrain: Make contours opens
  // it, which reveals the gated deliverable (loses `olv-hidden`), surfacing the
  // real shipped export surface — the workspace `.olv-cs-export-btn` bar.
  await openAnalysePage(page, 'contours');
  await expect(page.locator('.olv-analyse-contour-deliverable')).not.toHaveClass(/olv-hidden/, { timeout: 20_000 });

  // Vector export: this PLY has no CRS, so the WGS 84 GeoJSON cannot be written
  // and its button is off with the reason: no coordinate system, so nothing to
  // convert and no source-CRS GeoJSON to point to. DXF writes in the scan's own frame (exploratory, so not
  // blocked) and stays enabled.
  const geojson = page.locator('.olv-cs-export-btn', { hasText: /^GeoJSON$/ });
  await expect(geojson).toBeVisible();
  await expect(geojson).toBeDisabled();
  await expect(geojson).toHaveAttribute('title', /This scan has no coordinate system, so it cannot be converted to longitude and latitude\./);
  await expect(geojson).not.toHaveAttribute('title', /source CRS/);
  await expect(page.locator('.olv-cs-export-btn', { hasText: /^DXF$/ })).toBeEnabled();
  // The printable map sheet is the main "Contour map sheet (PDF)" button, above
  // the other formats (it opens the pre-export dialog via the panel's backing
  // map-PDF target).
  const mapPdf = page.locator('.olv-cs-export-btn', { hasText: /^Contour map sheet \(PDF\)$/ });
  await expect(mapPdf).toBeVisible();
  await expect(mapPdf).toBeEnabled();
  // The "not survey-grade" honesty caveat must be visible: Contour Studio's
  // Claim line states it, and the panel's one-line note inside that line says
  // why the exports are previews.
  const claim = page.locator('.olv-analyse-contour-deliverable .olv-cs-ladder-claim');
  await expect(claim).toBeVisible();
  await expect(claim).toContainText(/not survey-grade/i);
  await expect(claim.locator('.olv-analyse-dem-note')).toContainText('exports are previews, not survey-grade.');
  // GeoJSON, DXF and the complete package are in view; PNG, SVG, the DEM
  // package and the report fold under one line that names them.
  await expect(page.locator('.olv-cs-export-quick .olv-cs-export-btn')).toHaveText(['GeoJSON', 'DXF', 'Complete (ZIP)']);
  await page.locator('.olv-cs-more > summary').click();
  // The DEM raster package stays enabled regardless of the contour gate (a
  // bare-earth raster is valid either way).
  const dem = page.locator('.olv-cs-export-btn', { hasText: /^DEM \(ZIP\)$/ });
  await expect(dem).toBeVisible();
  await expect(dem).toBeEnabled();
  // The complete deliverable bundle ("Complete (ZIP)") — the purpose-aware
  // curated package — is offered and, exploratory ⇒ enabled (it watermarks
  // rather than blocks). Its per-purpose geometry + provenance stamps are
  // unit-covered in tests/demExport.test.ts; this pins the shipped button.
  const complete = page.locator('.olv-cs-export-btn', { hasText: /^Complete \(ZIP\)$/ });
  await expect(complete).toBeVisible();
  await expect(complete).toBeEnabled();
});

/** Load a scan, run the analysis, open Contour Studio and return a DEM download helper. */
async function openDemExport(page: Page, drop: (page: Page) => Promise<void>) {
  await page.goto('/?test=1');
  await drop(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await openAnalyse(page);
  await page.locator('.olv-analyse-run').click();
  // Contour Studio is on the Contours page, under Terrain; Make contours opens it.
  await openAnalysePage(page, 'contours');
  // The DEM package and its options are under More.
  await page.locator('.olv-cs-more > summary').click();
  const dem = page.locator('.olv-cs-export-btn', { hasText: /^DEM \(ZIP\)$/ });
  return async (): Promise<{ zip: Uint8Array; name: string; entry: (suffix: string) => Uint8Array | null }> => {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), dem.click()]);
    const zip = new Uint8Array(readFileSync((await download.path())!));
    // The package names every file after the scan; the DTM GeoTIFF is always there.
    const m = /([A-Za-z0-9._-]+)-dtm\.tif/.exec(new TextDecoder('latin1').decode(zip));
    expect(m, 'the DTM GeoTIFF is in the package').not.toBeNull();
    return { zip, name: download.suggestedFilename(), entry: (suffix) => extractEntry(zip, `${m![1]}${suffix}`) };
  };
}

test('the DEM package carries the sensitivity and attention rasters only when their options are checked', async ({ page }) => {
  test.setTimeout(120_000);
  const download = await openDemExport(page, dropDenseGridPly);

  const include = page.getByRole('checkbox', { name: 'Include sensitivity' });
  const attention = page.getByRole('checkbox', { name: 'Include attention' });
  await expect(include).toBeVisible();
  await expect(include).not.toBeChecked();
  await expect(attention).not.toBeChecked();
  const box = page.locator('.olv-analyse-dem-sensitivity');
  // The options sit under the DEM (ZIP) button they change.
  await expect(page.locator('.olv-cs-export-group', { hasText: 'Package' }).locator('.olv-analyse-dem-sensitivity')).toBeVisible();
  await expect(box).toContainText('Runs the terrain model three more times.');
  await expect(box).toContainText('Level 0 means no reason was found');

  const off = await download();
  expect(off.entry('_sensitivity.tif')).toBeNull();
  expect(off.entry('_attention.tif')).toBeNull();

  await include.check();
  const on = await download();
  expect(on.entry('_sensitivity.tif')).not.toBeNull();
  expect(on.entry('_attention.tif')).toBeNull();

  await include.uncheck();
  await attention.check();
  const att = await download();
  expect(att.entry('_attention.tif')).not.toBeNull();
  expect(att.entry('_sensitivity.tif')).toBeNull();
});

test('a DEM package with both sensitivity and attention on a projected scan is tier T3', async ({ page }) => {
  test.setTimeout(120_000);
  // The dense PLY has no CRS, so its vertical unit is unresolved and the tier stops at T2.
  const download = await openDemExport(page, dropDenseGridUtmLas);
  await page.getByRole('checkbox', { name: 'Include sensitivity' }).check();
  await page.getByRole('checkbox', { name: 'Include attention' }).check();
  const both = await download();
  const passport = both.entry('-dtm.tif.olv-passport.json');
  expect(passport).not.toBeNull();
  expect(JSON.parse(new TextDecoder().decode(passport!)).demEvidence.tier).toBe('T3');
});

test('noise in the heights is stated, and the DEM package leaves it out when asked', async ({ page }) => {
  test.setTimeout(120_000);
  const download = await openDemExport(page, (p) => dropDenseGridUtmLas(p, { noise: true }));
  const option = page.getByRole('checkbox', { name: 'Leave out classified noise (7, 18)' });
  await expect(option).not.toBeChecked();

  const all = await download();
  expect(all.name).toMatch(/-dem\.zip$/);
  await option.check();
  const free = await download();
  expect(free.name).toMatch(/-dem-noise-excluded\.zip$/);
  expect(free.entry('-dtm.tif')).toEqual(all.entry('-dtm.tif'));
  expect(extractEntry(all.zip, 'surface-policy.json')).toBeNull();
  expect(JSON.parse(new TextDecoder().decode(extractEntry(free.zip, 'surface-policy.json')!))).toMatchObject({ surfacePolicy: 'exclude-noise-7-18', classProvenance: 'source' });
  const highest = (asc: Uint8Array | null): number =>
    Math.max(...new TextDecoder().decode(asc!).split('\n').slice(6).join(' ').split(/\s+/).filter(Boolean).map(Number));
  expect(highest(all.entry('-chm.asc'))).toBeGreaterThan(95);
  expect(highest(free.entry('-chm.asc'))).toBeLessThan(5);

  await openAnalysePage(page, 'terrain');
  const evidence = page.locator('.olv-analyse-details').first();
  if (!(await evidence.evaluate((d) => (d as HTMLDetailsElement).open))) await evidence.locator('summary').first().click();
  const heights = page.locator('.olv-analyse-surface');
  await expect(heights.getByText(/^Above-ground height: .* max without noise /)).toBeVisible();
  await expect(heights).toContainText('The p95 and max include returns classed as noise (7, 18), which change 1 cell.');
});

test('the noise option gives its reason on a scan with no classes', async ({ page }) => {
  test.setTimeout(120_000);
  const download = await openDemExport(page, dropDenseGridPly);
  const option = page.getByRole('checkbox', { name: 'Leave out classified noise (7, 18)' });
  await expect(option).toHaveAttribute('aria-disabled', 'true');
  await option.click({ force: true });
  await expect(option).not.toBeChecked();
  await expect(option).toHaveAccessibleDescription(/no class/i);
  expect((await download()).name).toMatch(/-dem\.zip$/);
});
