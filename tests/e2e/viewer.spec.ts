import { test, expect, type Page } from '@playwright/test';
import { dropTinyPly, reloadSettled, closeScanFromDock } from './helpers';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Drop-and-render coverage. The sample buttons load the bundled fixture
 * scans (a local fetch — no upload), exercising the same
 * load → render → validate path a dropped file takes.
 */

test('loads a drone survey sample and shows the scan report', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();

  await dropTinyPly(page);

  // The empty state gives way to the rendered cloud.
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1);
  // The Scan Report is populated. The rows are inside a collapsed `<details>`
  // by default (Inspector first-view density), so this asserts on count
  // rather than visibility — the contract is that the rows exist.
  await expect
    .poll(() => page.locator('.olv-report-row').count(), { timeout: 5_000 })
    .toBeGreaterThan(0);
});

test('loads a second scan as a separate layer', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1);

  // The empty-state sample buttons are gone once a scan is open, so a second
  // scan arrives the way a real one does — dropped onto the window. Simulate
  // dropping the bundled .ply fixture on the document body.
  const ply = readFileSync(
    fileURLToPath(new URL('../../public/samples/tiny.ply', import.meta.url)),
  );
  const dataTransfer = await page.evaluateHandle((bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'second-scan.ply'));
    return dt;
  }, [...ply]);
  await page.dispatchEvent('body', 'drop', { dataTransfer });

  await expect(page.locator('.olv-layer')).toHaveCount(2, { timeout: 20_000 });
});

test('opens a dropped E57 scan', async ({ page }) => {
  // E57 is the heaviest decode path (from-scratch parser); on a loaded CI runner
  // the full sniff → parse → render exceeds the 30s default. Triple the budget.
  test.slow();
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();

  // Drop the bundled (licensed) E57 fixture — exercises the full
  // sniff → parse → render path.
  const e57 = readFileSync(
    fileURLToPath(new URL('../pumpARowColumnIndexNoInvalidPoints.e57', import.meta.url)),
  );
  const dataTransfer = await page.evaluateHandle((bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'pump.e57'));
    return dt;
  }, [...e57]);
  await page.dispatchEvent('body', 'drop', { dataTransfer });

  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1);
  // The report rows are analysis-module output, so they land AFTER the attach
  // the line above waits on, on the same heaviest-decode path this test already
  // calls `test.slow()` for. A 5 s budget here was the tightest in the test and
  // sat on its slowest step, which is how a loaded runner failed it twice in one
  // run while every other job on the same commit passed. Matched to the budget
  // the attach already gets.
  await expect
    .poll(() => page.locator('.olv-report-row').count(), { timeout: 20_000 })
    .toBeGreaterThan(0);
});

test('embed mode strips the top bar', async ({ page }) => {
  await page.goto('/?embed=1');
  await expect(page.locator('.olv-topbar')).toHaveCount(0);
  await expect(page.locator('.olv-canvas')).toBeVisible();
});

test('switches navigation modes and reveals the speed control', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  // The nav bar appears with Orbit selected by default.
  await expect(page.locator('.olv-mode-active')).toHaveText('Orbit');

  // Switching to Fly activates that mode and reveals the speed slider.
  await page.locator('.olv-mode', { hasText: 'Fly' }).click();
  await expect(page.locator('.olv-mode-active')).toHaveText('Fly');
  await expect(page.locator('.olv-nav-speed')).toBeVisible();

  // The keyboard shortcut '2' switches to Walk mode.
  await page.keyboard.press('Digit2');
  await expect(page.locator('.olv-mode-active')).toHaveText('Walk');
});

test('interface controls carry hover tooltips', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  // Tool-dock buttons explain themselves on hover.
  await expect(page.locator('.olv-tool', { hasText: 'Frame' })).toHaveAttribute(
    'title',
    /view/i,
  );
  await expect(page.locator('.olv-tool', { hasText: 'Measure' })).toHaveAttribute(
    'title',
    /measure/i,
  );
  // Colour-mode chips carry a hint describing the mode.
  await expect(page.locator('.olv-chip', { hasText: 'Height' })).toHaveAttribute(
    'title',
    /height/i,
  );
});

test('remembers a settings change across a page reload', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  // v0.3.8: the Fixed point-sizing chip lives inside the Rendering
  // collapsible section, which defaults closed for first-paint
  // density. Open it before reaching for the chip.
  async function openRendering(): Promise<void> {
    const d = page.locator('details.olv-section-collapsible', {
      has: page.locator('summary', { hasText: 'Rendering' }),
    });
    const isOpen = await d.evaluate((el) => (el as HTMLDetailsElement).open);
    if (!isOpen) await d.locator('summary').click();
  }
  await openRendering();

  // Switch point sizing to Fixed — a persisted preference.
  await page.locator('.olv-chip', { hasText: 'Fixed' }).click();
  await expect(page.locator('.olv-chip', { hasText: 'Fixed' })).toHaveClass(
    /olv-chip-active/,
  );

  // Reload the page and open a scan again — the choice should have survived.
  await reloadSettled(page);
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await openRendering();
  await expect(page.locator('.olv-chip', { hasText: 'Fixed' })).toHaveClass(
    /olv-chip-active/,
  );
});

test('closes a scan and returns to the empty state, ready for another', async ({ page }) => {
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1);

  // Close the scan — the empty state returns and the layer is gone.
  await closeScanFromDock(page);
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await expect(page.locator('.olv-layer')).toHaveCount(0);

  // A second scan can be loaded straight away from the empty state.
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('.olv-layer')).toHaveCount(1);
});

test('?debug=1 shows the performance overlay and fills in load telemetry', async ({ page }) => {
  await page.goto('/?debug=1');
  // The overlay is present from startup, before any scan is open.
  const overlay = page.locator('.olv-debug');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText('no scan loaded yet');

  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  // The live block reports a backend, and the telemetry block fills in.
  await expect(overlay).toContainText(/WebGPU|WebGL 2/);
  await expect(overlay).toContainText('total', { timeout: 10_000 });
});

/** The dock buttons that a part of the performance overlay takes clicks from. */
const coveredByOverlay = (page: Page) => page.evaluate(() => {
  const overlay = document.querySelector('.olv-debug')!;
  return [...document.querySelectorAll<HTMLElement>('.olv-dock .olv-tool')]
    .filter((b) => b.offsetWidth > 0)
    .filter((b) => {
      const r = b.getBoundingClientRect();
      const hit = [0.1, 0.5, 0.9].map((f) => document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2));
      return hit.some((e) => !!e && overlay.contains(e));
    })
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);
});

/** The space between the overlay and the dock below it, in px. */
const overlayGap = (page: Page) => page.evaluate(() =>
  document.querySelector('.olv-dock')!.getBoundingClientRect().top - document.querySelector('.olv-debug')!.getBoundingClientRect().bottom);

// Wider buttons stand in for the wider fonts of other systems, which bring the dock closer to the overlay.
for (const width of [1440, 1280, 1120]) {
  test(`the performance overlay leaves every dock button clickable at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?debug=1');
    await dropTinyPly(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('.olv-debug')).toContainText('total', { timeout: 10_000 });
    await page.locator('.olv-dock .olv-tool').evaluateAll((all) => { for (const b of all) (b as HTMLElement).style.paddingInline = '16px'; });
    expect(await coveredByOverlay(page)).toEqual([]);
    expect(await overlayGap(page)).toBeGreaterThanOrEqual(0);
    // The same before the height of the dock has been measured (panelChrome.ts).
    await page.evaluate(() => document.documentElement.style.removeProperty('--olv-dock-clear'));
    expect(await coveredByOverlay(page)).toEqual([]);
    expect(await overlayGap(page)).toBeGreaterThanOrEqual(0);
  });
}

test('?benchmark=1 emits a benchmark result into the overlay', async ({ page }) => {
  await page.goto('/?benchmark=1');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });

  await expect(page.locator('.olv-debug')).toContainText('benchmark', {
    timeout: 10_000,
  });
  // The overlay prints "time to first render" once the benchmark runs;
  // the partial substring "first render" matches that line.
  await expect(page.locator('.olv-debug')).toContainText('first render');
});

test('a normal session shows no debug overlay', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.olv-debug')).toHaveCount(0);
});

test('the start screen offers an open-from-URL field for remote COPC', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();

  // The remote-COPC entry point is present on the empty state.
  const urlInput = page.locator('.olv-url-input');
  await expect(urlInput).toBeVisible();
  await expect(page.locator('.olv-url-btn')).toBeVisible();

  // A non-http(s) URL, rejected by the remote-COPC guard with a clear message. Deterministic,
  // no network request.
  await urlInput.fill('ftp://example.com/scan.copc.laz');
  await page.locator('.olv-url-btn').click();
  const toast = page.locator('.olv-toast.olv-toast-error');
  await expect(toast).toBeVisible();
  await expect(toast).toContainText(/https?:\/\//);
});

test('arrow keys orbit the camera in orbit mode', async ({
  page,
  context,
  browserName,
}) => {
  // CAPABILITY GAP — clipboard-read permission. Only Chromium implements it in
  // Playwright; Firefox and WebKit both reject `grantPermissions` outright with
  // "Unknown permission: clipboard-read", and WebKit's
  // `navigator.clipboard.readText()` additionally resolves to an empty string
  // rather than the copied text. The camera oracle below IS the clipboard, so
  // off Chromium there is nothing to read and the assertion would be measuring
  // the harness, not the viewer. The orbit maths itself is pinned
  // engine-independently by tests/navMath.test.ts.
  test.skip(
    browserName !== 'chromium',
    `${browserName} (Playwright) supports no clipboard-read permission, so the share-link pose oracle cannot be read`,
  );
  // The same runner behaviour the E57 test above calls `test.slow()` for. This
  // one drops a scan, waits out the framing tween and then makes two clipboard
  // round trips through a tool button: locally it takes 12 to 21 seconds of the
  // 30-second default, and on a loaded runner it took 34.6 and 35.4 across a
  // run where every other job on the same commit passed. The assertions are
  // unchanged; only the budget is.
  test.slow();

  // The Share link encodes the camera pose; reading it before and after a
  // keyboard orbit proves the arrow keys actually moved the camera.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await dropTinyPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  // Let the load-framing tween settle so the camera starts at rest.
  await page.waitForTimeout(1500);

  const readShareLink = async (): Promise<string> => {
    // v0.3.10: "Share" was renamed to "Copy view link" — the link only
    // reproduces the camera angle, not the scan (local-first), so the
    // button label now says so explicitly.
    await page.locator('.olv-tool', { hasText: 'Copy view link' }).click();
    await page.waitForTimeout(200);
    return page.evaluate(() =>
      navigator.clipboard.readText().catch(() => window.location.hash),
    );
  };

  const before = await readShareLink();

  // Hold ArrowLeft to orbit, then let the eased motion settle.
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(900);
  await page.keyboard.up('ArrowLeft');
  await page.waitForTimeout(700);

  const after = await readShareLink();

  // The encoded camera pose must have changed — keyboard orbit moved it.
  expect(before).not.toBe('');
  expect(after).not.toBe(before);
});
