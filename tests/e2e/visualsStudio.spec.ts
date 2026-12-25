import { test, expect, type Page } from '@playwright/test';
import { dropTinyPly, useAdvancedInspector } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

// These specs drive the Inspector's Advanced sections.
test.beforeEach(async ({ page }) => useAdvancedInspector(page));

/**
 * v0.3.8 Stream A — Visuals Studio e2e.
 *
 * The collapsible "Visuals Studio" Inspector section surfaces four
 * chip rails — Workflow (v0.4.5 presets) / RGB / Depth (EDL) /
 * Background. This spec pins:
 *   - the section is present once a scan is loaded
 *   - opening it reveals each chip rail with the documented chip
 *     count
 *   - clicking a chip flips the .olv-chip-active class to the right
 *     button (the syncVisuals round-trip)
 *
 * Rail order inside `.olv-visuals-body` (mount order in Inspector.ts):
 * nth(0) Workflow · nth(1) RGB · nth(2) Background.
 *
 * Reconstruction maths is unit-tested at the data layer
 * (`tests/rgbAppearance.test.ts`, `tests/edlPresets.test.ts`,
 * `tests/localDensitySizeAndSky.test.ts`); this spec is the live-DOM
 * contract.
 */

async function loadSampleAndOpenVisuals(page: Page): Promise<void> {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  // Visuals Studio opens by default. Guard against a future default
  // change by clicking the summary only when the <details> isn't open.
  // Reading the `open` attribute keeps the assertion order-independent.
  const visualsDetails = page.locator('details.olv-section-collapsible', {
    has: page.locator('summary', { hasText: 'Visuals Studio' }),
  });
  const isOpen = await visualsDetails.evaluate((el) => (el as HTMLDetailsElement).open);
  if (!isOpen) {
    await visualsDetails.locator('summary').click();
  }
}


/**
 * Workflow, RGB and Background are collapsible sub-groups inside the Studio
 * and start closed. Open one by label.
 */
async function expandVisualsGroup(page: Page, label: string): Promise<void> {
  const group = page.locator('.olv-visuals-body > details.olv-section-collapsible', {
    has: page.locator('summary', { hasText: label }),
  });
  const isOpen = await group.first().evaluate((el) => (el as HTMLDetailsElement).open);
  if (!isOpen) await group.locator('summary').first().click();
}

test('Visuals Studio surfaces its three chip rails', async ({ page }) => {
  await loadSampleAndOpenVisuals(page);
  // Three collapsible groups.
  for (const label of ['Workflow', 'RGB', 'Background']) {
    await expect(
      page.locator('.olv-visuals-body > details.olv-section-collapsible > summary', {
        hasText: label,
      }),
    ).toBeVisible();
  }
});

test('Workflow rail has six presets plus the inert Custom chip', async ({ page }) => {
  await loadSampleAndOpenVisuals(page);
  await expandVisualsGroup(page, 'Workflow');
  // v0.4.5 — the Workflow preset rail leads the Studio: six job presets
  // plus the disabled "Custom" state chip (7 chips total).
  const rails = page.locator('.olv-visuals-body .olv-chips');
  const workflowRail = rails.nth(0);
  await expect(workflowRail.locator('.olv-chip')).toHaveCount(7);
  for (const label of ['Terrain', 'Construction', 'Mining', 'Forestry', 'Hydrology', 'Archaeology']) {
    await expect(workflowRail.locator('.olv-chip', { hasText: label })).toBeVisible();
  }
  const custom = workflowRail.locator('.olv-chip', { hasText: 'Custom' });
  await expect(custom).toBeVisible();
  await expect(custom).toBeDisabled();
  // Clicking a preset marks it active AND pressed (aria-pressed is the
  // screen-reader leg of the same state).
  const mining = workflowRail.locator('.olv-chip', { hasText: 'Mining' });
  await mining.click();
  await expect(mining).toHaveClass(/olv-chip-active/);
  await expect(mining).toHaveAttribute('aria-pressed', 'true');
});

test('a Workflow look on a streamed scan marks its own chip and the panel chip, and a colour picked by hand returns to Custom', async ({ page }) => {
  await page.goto('/');
  await page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE);
  const panel = page.locator('.olv-streaming-panel');
  await expect(panel).toContainText('Current view ready', { timeout: 60_000 });
  const chip = (name: string) => panel.locator('.olv-chip', { hasText: new RegExp(`^${name}$`) });
  await chip('Intensity').click();
  await expect(chip('Intensity')).toHaveAttribute('aria-pressed', 'true');
  await expandVisualsGroup(page, 'Workflow');
  const rail = page.locator('.olv-visuals-body .olv-chips').nth(0);
  const look = (name: string) => rail.locator('.olv-chip', { hasText: name });
  await look('Terrain').click();
  await expect(look('Terrain')).toHaveClass(/olv-chip-active/);
  await expect(look('Custom')).not.toHaveClass(/olv-chip-active/);
  await expect(chip('Height')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip('Intensity')).toHaveAttribute('aria-pressed', 'false');
  await page.screenshot({ path: test.info().outputPath('streamed-terrain.png') });
  await chip('Intensity').click();
  await expect(look('Custom')).toHaveClass(/olv-chip-active/);
  await expect(look('Terrain')).not.toHaveClass(/olv-chip-active/);
});

for (const [first, open] of [
  ['streamed', (page: Page) => page.locator('.olv-file-input').first().setInputFiles(COPC_FIXTURE)],
  ['loaded', dropTinyPly],
] as const) {
  test(`a look on a ${first} scan is not marked on the next scan, which opens in another colour`, async ({ page }) => {
    await page.goto('/');
    await open(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });
    await expandVisualsGroup(page, 'Workflow');
    const rail = page.locator('.olv-visuals-body .olv-chips').nth(0);
    const look = (label: string) => rail.locator('.olv-chip', { hasText: label });
    await look('Terrain').click();
    await expect(look('Terrain')).toHaveAttribute('aria-pressed', 'true');
    await dropTinyPly(page);
    await expect(look('Terrain')).toHaveAttribute('aria-pressed', 'false', { timeout: 30_000 });
    await expect(look('Custom')).toHaveClass(/olv-chip-active/);
  });
}

test('RGB rail has six chips and clicking one flips .olv-chip-active', async ({ page }) => {
  await loadSampleAndOpenVisuals(page);
  await expandVisualsGroup(page, 'RGB');
  // Rail mount order: Workflow(0) → RGB(1) → EDL(2) → Background(3).
  const rails = page.locator('.olv-visuals-body .olv-chips');
  const rgbRail = rails.nth(1);
  await expect(rgbRail.locator('.olv-chip')).toHaveCount(6);

  const drone = rgbRail.locator('.olv-chip', { hasText: 'Drone RGB' });
  await drone.click();
  await expect(drone).toHaveClass(/olv-chip-active/);
});

test('the Studio has no EDL rail: Eye Dome Lighting is the Speed/Quality control\'s', async ({ page }) => {
  await loadSampleAndOpenVisuals(page);
  await expect(page.locator('.olv-visuals-group-label', { hasText: 'Depth (EDL)' })).toHaveCount(0);
  await expect(page.locator('.olv-visuals-body .olv-chips')).toHaveCount(3);
});

test('Background rail has five chips and Black is selectable', async ({ page }) => {
  await loadSampleAndOpenVisuals(page);
  await expandVisualsGroup(page, 'Background');
  const rails = page.locator('.olv-visuals-body .olv-chips');
  const skyRail = rails.nth(2);
  await expect(skyRail.locator('.olv-chip')).toHaveCount(5);
  const black = skyRail.locator('.olv-chip', { hasText: 'Black' });
  await black.click();
  await expect(black).toHaveClass(/olv-chip-active/);
});

test('Desktop applies the rich radial gradient on the canvas parent', async ({ page }) => {
  // Wider-than-767 viewport gets the full gradient — the radial
  // string `background-image` reads as a `radial-gradient(...)`.
  await page.setViewportSize({ width: 1280, height: 800 });
  await loadSampleAndOpenVisuals(page);
  await expandVisualsGroup(page, 'Background');
  const rails = page.locator('.olv-visuals-body .olv-chips');
  await rails.nth(2).locator('.olv-chip', { hasText: 'Studio Dark' }).click();
  await page.waitForTimeout(120);
  const bgImage = await page
    .locator('.olv-canvas')
    .evaluate((el) => {
      const parent = el.parentElement;
      return parent ? getComputedStyle(parent).backgroundImage : null;
    });
  expect(bgImage).toContain('radial-gradient');
});

test('Phone uses the flat fallback colour (no gradient bleed under chrome)', async ({ page }) => {
  // Below the 767 px breakpoint the gradient is suppressed so the
  // sky does not bleed behind the bottom sheet / topbar. On phones
  // the Inspector is a peek-and-expand bottom sheet — the head bar
  // is always visible and tap toggles it open. The standalone
  // floating Scan Info launcher was retired in v0.3.9.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(800);
  // v0.4.6 — the Inspector lives in the bottom sheet's "View" tab.
  const viewTab = page.locator('.olv-mobile-sheet .olv-msheet-tab[data-tab="view"]');
  await expect(viewTab).toBeVisible({ timeout: 8_000 });
  await viewTab.click();
  await expect(page.locator('.olv-msheet-slot[data-tab="view"].is-active')).toBeVisible({
    timeout: 4_000,
  });
  const visualsDetails = page.locator('details.olv-section-collapsible', {
    has: page.locator('summary', { hasText: 'Visuals Studio' }),
  });
  if ((await visualsDetails.count()) > 0) {
    const isOpen = await visualsDetails
      .first()
      .evaluate((el) => (el as HTMLDetailsElement).open);
    if (!isOpen) await visualsDetails.locator('summary').first().click();
  }

  await expandVisualsGroup(page, 'Background');
  const rails = page.locator('.olv-visuals-body .olv-chips');
  await rails.nth(2).locator('.olv-chip', { hasText: 'Studio Dark' }).click();
  await page.waitForTimeout(120);
  const bgImage = await page
    .locator('.olv-canvas')
    .evaluate((el) => {
      const parent = el.parentElement;
      return parent ? getComputedStyle(parent).backgroundImage : null;
    });
  // CSS `background: <flat-hex>` resolves to `background-image: none`
  // — the radial gradient is intentionally absent on phones.
  expect(bgImage).toBe('none');
});

test('Background chip click actually updates the canvas container background', async ({ page }) => {
  // Regression guard for the "Background buttons do nothing" report.
  // Two layers must update on click:
  //   1. CSS background on the canvas parent (visible at sheet edges
  //      + matches the rendered colour for screenshots).
  //   2. The renderer's scene background (what the canvas actually
  //      clears to each frame). We can't reach into Three.js from
  //      Playwright easily, but the CSS leg is a faithful proxy:
  //      `_applySkyPreset` updates both atomically, so a successful
  //      CSS change proves the call ran end-to-end.
  await loadSampleAndOpenVisuals(page);
  await expandVisualsGroup(page, 'Background');
  const rails = page.locator('.olv-visuals-body .olv-chips');
  const skyRail = rails.nth(2);

  // Click Black — fallback colour is #000000.
  await skyRail.locator('.olv-chip', { hasText: 'Black' }).click();
  await page.waitForTimeout(120);
  const blackBg = await page
    .locator('.olv-canvas')
    .evaluate((el) => {
      const parent = el.parentElement;
      return parent ? getComputedStyle(parent).backgroundColor : null;
    });
  expect(blackBg).toBe('rgb(0, 0, 0)');

  // Click Studio Dark — fallback #0B0F14 → rgb(11, 15, 20).
  await skyRail.locator('.olv-chip', { hasText: 'Studio Dark' }).click();
  await page.waitForTimeout(120);
  const studioBg = await page
    .locator('.olv-canvas')
    .evaluate((el) => {
      const parent = el.parentElement;
      return parent ? getComputedStyle(parent).backgroundColor : null;
    });
  expect(studioBg).toBe('rgb(11, 15, 20)');
});

// (Advanced disclosure / WB sliders / Auto-balance were removed —
// the RGB preset chips above carry the same intent in one click.)
