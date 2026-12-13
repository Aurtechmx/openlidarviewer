import { test, expect, type Page } from '@playwright/test';
import { backToModeHome, dropTinyPly, dropTinyLas, openClassesPage, showWorkspaceMode } from './helpers';

/**
 * Auto-classify scan: unsupervised classification of an UNclassified scan.
 *
 * The pure classifier + the worker/fallback bridge are covered by unit tests
 * (deriveClassification.test.ts, deriveClassificationAsync.test.ts). This spec
 * exercises the real user surface: a class-less cloud, the command-palette
 * "Auto-classify scan" action, and the result landing in the legend as DERIVED
 * (honest caption) with filterable class rows.
 *
 * Fixture choice:
 *   `tiny.ply` carries RGB only, no classification — so it drives both the
 *   pre-classify empty state and the derive path. `tiny.las` already carries a
 *   classification, so it drives the "already classified → no-op" guard.
 *
 * Runs against the production preview (see playwright.config.ts); the load +
 * worker path needs a real WebGL/WebGPU context and won't run in a GPU-less
 * sandbox.
 */

const LEGEND = '.olv-class-panel';
const ROW = '.olv-cl-row';
const CHECK = '.olv-cl-check';
const BANNER = '.olv-cl-banner';
const EMPTY = '.olv-cl-empty';
const DERIVED = '.olv-cl-derived';

/** Open the palette and fire the Classify action. */
async function runClassify(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.locator('.olv-palette')).toBeVisible();
  await page.locator('.olv-palette-input').fill('Auto-classify');
  // The action row must exist before we fire it.
  await expect(
    page.locator('.olv-palette-row', { hasText: 'Auto-classify scan' }),
  ).toBeVisible();
  await page.locator('.olv-palette-input').press('Enter');
  await expect(page.locator('.olv-palette')).toBeHidden();
}

test('deriving a classification for a class-less scan fills the legend, flagged DERIVED', async ({
  page,
}) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  // Before: the legend is in its empty (no-classification) state.
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`${LEGEND} ${EMPTY}`)).toBeVisible();
  await expect(page.locator(`${LEGEND} ${ROW}`)).toHaveCount(0);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeHidden();

  await runClassify(page);

  // After: the derived caption is shown (honest provenance) and the legend now
  // lists at least one derived class row. Generous timeout — the derive runs in
  // a worker (or the main-thread fallback) before the legend repopulates.
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toContainText(/not survey-grade/i);
  const rows = page.locator(`${LEGEND} ${ROW}`);
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  expect(await rows.count()).toBeGreaterThan(0);
  // The empty-state message is gone once classes exist.
  await expect(page.locator(`${LEGEND} ${EMPTY}`)).toBeHidden();
});

test('the first derive on a PLY adds the Class colour chip and keeps the colours', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  // The colour-mode rail: the one chip row that always offers Height.
  const rail = page.locator('.olv-chips').filter({ has: page.locator('.olv-chip', { hasText: /^Height$/ }) }).first();
  const classChip = rail.locator('.olv-chip', { hasText: /^Class$/ });
  // A PLY with no class channel offers no Class chip before the derive.
  await expect(classChip).toHaveCount(0);
  const before = await rail.locator('.olv-chip[aria-pressed="true"]').textContent();

  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });
  await runClassify(page);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });

  // The Class chip appears, and the scene keeps the colour mode it had.
  await expect(classChip).toHaveCount(1, { timeout: 20_000 });
  await expect(classChip).toHaveAttribute('aria-pressed', 'false');
  await expect(rail.locator('.olv-chip[aria-pressed="true"]')).toHaveText(before ?? '');
});

test('on a PLY with no classes the hand-edit lasso waits for Auto-classify scan', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });

  const arm = page.locator('[data-testid="reclass-arm"]');
  const need = page.locator('[data-testid="reclass-needs-classes"]');
  await expect(arm).toBeDisabled({ timeout: 20_000 });
  await expect(need).toBeVisible();
  await expect(need).toHaveText('Hand edits need classes. Run Auto-classify scan first.');

  await page.locator('[data-testid="reclass-auto"]').click();
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });
  await expect(arm).toBeEnabled();
  await expect(need).toBeHidden();
});

test('a derived class is filterable from the legend (GPU mask wired)', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });

  await runClassify(page);
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeVisible({ timeout: 20_000 });

  const rows = page.locator(`${LEGEND} ${ROW}`);
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });

  // Hiding a derived class must raise the filtered banner — proof the derived
  // codes drive the GPU class-visibility mask, not just the colours.
  const firstCheck = rows.first().locator(CHECK);
  await expect(firstCheck).toBeChecked();
  await firstCheck.uncheck();
  await expect(page.locator(`${LEGEND} ${BANNER}`)).toBeVisible();
});

test('Classify is a no-op on a scan that already carries a classification', async ({
  page,
}) => {
  await page.goto('/');
  // tiny.las already has ASPRS classes — the derive guard must not overwrite it
  // and must not stamp the legend as derived.
  await dropTinyLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`${LEGEND} ${ROW}`).first()).toBeVisible({ timeout: 20_000 });

  await runClassify(page);

  // The file's classification stays authoritative: no derived caption appears.
  await expect(page.locator(`${LEGEND} ${DERIVED}`)).toBeHidden();
});

test('the empty Classes page leads with Auto-classify, and its button runs the derive', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openClassesPage(page);
  const legend = page.locator(LEGEND);
  await expect(legend).toBeVisible({ timeout: 20_000 });

  // The empty state names the next step; the footer has no rows to act on.
  const empty = legend.locator(EMPTY);
  await expect(empty).toBeVisible();
  await expect(empty.locator('.olv-cl-empty-title')).toHaveText('No classes in this file');
  await expect(empty.locator('.olv-cl-empty-line')).toContainText('Auto-classify can estimate ground, vegetation and buildings');
  await expect(empty.locator('.olv-cl-empty-line')).toContainText('labelled as derived');
  await expect(legend.locator('.olv-cl-footer')).toBeHidden();

  // The Auto-classify section comes first, right under the empty state.
  const auto = page.locator('[data-testid="reclass-auto"]');
  await expect(auto).toBeVisible({ timeout: 20_000 });
  await expect(legend.locator('.olv-reclass-section .olv-reclass-head').first()).toHaveText('Auto-classify');
  const emptyBox = await empty.boundingBox();
  const autoBox = await auto.boundingBox();
  expect(emptyBox && autoBox && autoBox.y > emptyBox.y + emptyBox.height - 1).toBe(true);
  await expect(page.locator('[data-testid="reclass-fill"]')).toBeHidden();

  await auto.click();
  await expect(legend.locator(DERIVED)).toBeVisible({ timeout: 20_000 });
  await expect(legend.locator(DERIVED)).toContainText("not the producer's classes");
  await expect(legend.locator(EMPTY)).toBeHidden();
  await expect(legend.locator('.olv-cl-footer')).toBeVisible();
});

test('a derive on a PLY leaves a result card with its counts, caveats and next steps', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openClassesPage(page);
  await expect(page.locator(LEGEND)).toBeVisible({ timeout: 20_000 });
  const rail = page.locator('.olv-chips').filter({ has: page.locator('.olv-chip', { hasText: /^Height$/ }) }).first();

  const card = page.locator('[data-testid="reclass-result"]');
  await expect(card).toBeHidden();
  await page.locator('[data-testid="reclass-auto"]').click();
  await expect(card).toBeVisible({ timeout: 20_000 });

  // The step line is a live region and is empty once the run is done.
  await expect(page.locator('[data-testid="reclass-status"]')).toHaveAttribute('role', 'status');
  await expect(page.locator('[data-testid="reclass-status"]')).toHaveText('');
  await expect(page.locator('[data-testid="reclass-cancel"]')).toBeHidden();

  // Counts with shares, one honest derived line, the support figure.
  await expect(card.locator('.olv-reclass-result-title')).toHaveText('Derived classes');
  await expect(card.locator('.olv-reclass-result-line')).toContainText("not the producer's classes");
  await expect(card.locator('.olv-reclass-result-line')).toContainText('Not survey-grade');
  expect(await card.locator('.olv-reclass-result-row').count()).toBeGreaterThan(0);
  await expect(card.locator('.olv-reclass-result-row').first()).toContainText('%');
  await expect(card.locator('.olv-reclass-result-support')).toContainText(/Ground support \d\.\d\d \(heuristic, not accuracy\)/);
  // Details holds the gloss and the limits, closed until asked.
  const details = page.locator('[data-testid="reclass-result-details"]');
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').click();
  await expect(details).toContainText('not accuracy');
  await expect(details).toContainText('no wires, poles, water, bridges or noise');

  // Show class colours picks the Class chip; then the button goes.
  const colours = page.locator('[data-testid="reclass-result-colours"]');
  await expect(colours).toBeVisible();
  await colours.click();
  await expect(rail.locator('.olv-chip', { hasText: /^Class$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(colours).toBeHidden();

  // Fix by hand moves focus to the class picker of the hand-edit section.
  await page.locator('[data-testid="reclass-result-fix"]').click();
  await expect(page.locator('[data-testid="reclass-class"]')).toBeFocused();
  // A PLY had no classes before, so there is nothing earlier to restore.
  await expect(page.locator('[data-testid="reclass-result-restore"]')).toBeHidden();

  // Undo takes the run back, and its card with it.
  await page.locator('[data-testid="reclass-undo"]').click();
  await expect(card).toBeHidden();
});

test.describe('the result card on a 320 px phone', () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('fits the width and keeps its buttons at the touch floor', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await dropTinyPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
    await openClassesPage(page);
    const auto = page.locator('[data-testid="reclass-auto"]');
    await expect(auto).toBeVisible({ timeout: 20_000 });
    await auto.click();
    const card = page.locator('[data-testid="reclass-result"]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.scrollIntoViewIfNeeded();
    // Nothing in the card runs past its own width or the screen's.
    const fit = await card.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, right: el.getBoundingClientRect().right }));
    expect(fit.scroll).toBeLessThanOrEqual(fit.client + 1);
    expect(fit.right).toBeLessThanOrEqual(320 + 1);
    for (const id of ['reclass-result-colours', 'reclass-result-fix']) {
      const box = await page.locator(`[data-testid="${id}"]`).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.height, id).toBeGreaterThanOrEqual(44 - 1);
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(320 + 1);
    }
    const summary = await page.locator('[data-testid="reclass-result-details"] summary').boundingBox();
    expect(summary!.height).toBeGreaterThanOrEqual(44 - 1);
    // The class rows and their Solo reach the floor too.
    const solo = await page.locator(`${LEGEND} .olv-cl-solo`).first().boundingBox();
    expect(solo!.height).toBeGreaterThanOrEqual(44 - 1);
    expect(solo!.width).toBeGreaterThanOrEqual(44 - 1);
  });
});

test('the Data tab offers Auto-classify on a PLY, then says the classes are derived', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await showWorkspaceMode(page, 'data');
  const row = page.locator('.olv-data-row', { hasText: 'Classes' });
  await expect(row).toContainText('None · can be derived', { timeout: 20_000 });
  const derive = page.locator('.olv-data-class-derive');
  await expect(derive).toHaveText('Auto-classify scan');
  await derive.click();
  // The run opens the Classes page, where its result lands.
  await expect(page.locator('[data-testid="reclass-result"]')).toBeVisible({ timeout: 20_000 });
  await backToModeHome(page, 'data');
  await expect(page.locator('.olv-data-class-toggle')).toContainText(/\d+ derived/, { timeout: 20_000 });
  await expect(page.locator('.olv-data-class-prov')).toHaveText("Derived by Auto-classify, not the producer's classes.");
});
