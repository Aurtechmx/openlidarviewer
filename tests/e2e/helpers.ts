/**
 * tests/e2e/helpers.ts
 *
 * Shared helpers for the Playwright e2e suite. Centralised here so a change
 * to the empty-state DOM doesn't ripple through twelve spec files.
 *
 * Background:
 *   The empty state historically shipped two bundled samples named
 *   "Drone survey" and "Phone scan". They were removed in favour of a
 *   single streaming demo card; the spec files written against those
 *   names broke silently in CI because Playwright's `getByText` times
 *   out without surfacing a useful message. Using a stable fixture drop
 *   instead of fragile text matching makes the suite resilient to
 *   empty-state copy changes.
 */

import { expect, test, type Locator, type Page, type Download } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The onboarding tour (v0.3.9) auto-launches on the first session per
 * browser and renders a full-canvas SVG overlay that intercepts pointer
 * events. Every Playwright run is a "first session" because the context
 * starts with an empty localStorage, so the overlay reliably blocks the
 * test's first click. Seeding the storage key BEFORE the page loads is
 * the cleanest fix — no spec changes, no flaky "wait for skip button"
 * dance. The key string mirrors `STORAGE_KEY` in src/ui/onboarding/
 * tourSteps.ts; if that changes, this string follows.
 */
/**
 * Activate a desktop-workspace left mode (Data / Work / Analyse / Output). The
 * workspace shows ONE mode at a time (v0.6.5), so a panel that lives in a
 * non-active mode is `display:none` until its tab is selected. A no-op before a
 * scan (the tab strip is absent), so callers can invoke it unconditionally after
 * a scan loads. At a phone width the rail is hidden and the mode is opened
 * through the bottom sheet's tab instead.
 */
export async function showWorkspaceMode(
  page: Page,
  mode: 'data' | 'work' | 'analyse' | 'output',
): Promise<void> {
  const tab = page.locator(`.olv-ws-tab[data-mode="${mode}"]`);
  // Phone layout: the desktop rail is hidden and its modes are the bottom
  // sheet's tabs, so the mode is reached through the sheet.
  const sheetTab = page.locator(`.olv-mobile-sheet .olv-msheet-tab[data-tab="${mode}"]`);
  // Wait for one route to exist: an instant check can miss a shell still mounting.
  // Filter to visible first: both tabs exist at some widths and the rail's may be hidden.
  await expect(tab.or(sheetTab).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
  if (await tab.isVisible()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    return;
  }
  await activate(sheetTab);
}

/**
 * Open the Data mode's Classes page, where the class legend lives. The Data
 * home lists the classes open; the full legend is one click away.
 */
export async function openClassesPage(page: Page): Promise<void> {
  await showWorkspaceMode(page, 'data');
  // Data remembers its page: when Classes is already open there is no row to click.
  if (await page.locator('#olv-ws-mode-data .olv-ws-task-title', { hasText: 'Classes' }).isVisible()) return;
  await page.locator(':is(.olv-data-class-open, .olv-data-row):visible', { hasText: 'Classes' }).click({ timeout: 20_000 });
  // The pointer would rest over whatever the page puts under the row; park it
  // so a hover tip does not cover the page's controls.
  await page.mouse.move(1, 1);
}

/**
 * Drop the dense-grid fixture, switch to `mode`, and return `selector`'s
 * panel expanded — clicking its header if it opened collapsed. The setup
 * several a11y specs need before asserting on a panel's controls (ARIA
 * toggle state, keyboard focus order, …), so one change to how a panel
 * shows/collapses doesn't need to ripple through each of them.
 */
/**
 * The Back that leaves a mode's task page. While the header location bar
 * shows a Back to the parent (the root carries `olv-has-header-back`), the
 * rail's task header shows only the title, so this is the header's Back; on a
 * phone, on a desktop page (whose own Back is the one Back), or while a
 * workspace's own close holds the header Back, it is the rail's. One
 * selector picks by the same class the stylesheet reads, so it matches
 * exactly one control in every state.
 */
export function taskBack(page: Page, mode: string): Locator {
  return page.locator(
    `html.olv-has-header-back .olv-topbar > .olv-loc > .olv-loc-back, html:not(.olv-has-header-back) #olv-ws-mode-${mode} > .olv-ws-task > .olv-ws-back`,
  );
}

/**
 * Wait until the location bar has repainted for the current route. It repaints
 * once per animation frame, so after a navigation or a workspace opening the
 * header Back (and which of the two Backs shows) can be one frame behind.
 */
export async function settleLocation(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** Click a mode's task Back once the location bar has caught up. */
export async function clickTaskBack(page: Page, mode: string): Promise<void> {
  await settleLocation(page);
  await taskBack(page, mode).click();
}

/** Go Back until the mode shows its home. */
export async function backToModeHome(page: Page, mode: string): Promise<void> {
  await settleLocation(page);
  while (await taskBack(page, mode).isVisible()) {
    await taskBack(page, mode).click();
    await settleLocation(page);
  }
}

/**
 * Open a scene tool's page in the Tools mode through its launcher row. The
 * Tools home shows only the launcher; each tool's panel is a page of its own.
 */
export async function openToolPage(page: Page, title: 'Measure' | 'Annotate' | 'Clip box'): Promise<void> {
  await showWorkspaceMode(page, 'work');
  const heading = page.locator('#olv-ws-mode-work .olv-ws-task-title');
  // Tools shows its remembered page once that page has content, which can hide the launcher at any moment.
  await expect(async () => {
    if ((await heading.isVisible()) && (await heading.textContent({ timeout: 2_000 })) === title) return;
    await backToModeHome(page, 'work');
    await page.locator('.olv-tool-launcher .olv-tl-row', { hasText: title }).click({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
}

const TOOL_PAGES: Record<string, 'Measure' | 'Annotate' | 'Clip box'> = {
  '.olv-clip-panel': 'Clip box',
  '.olv-measure-panel': 'Measure',
  '.olv-anno-panel': 'Annotate',
};

export async function openExpandedPanel(
  page: Page,
  mode: 'data' | 'work' | 'analyse' | 'output',
  selector: string,
): Promise<Locator> {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  if (mode === 'work' && TOOL_PAGES[selector]) await openToolPage(page, TOOL_PAGES[selector]);
  else await showWorkspaceMode(page, mode);

  const panel = page.locator(selector);
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (await panel.evaluate((el) => el.classList.contains('olv-collapsed'))) {
    await panel.locator('.olv-panel-head').click();
  }
  return panel;
}

/**
 * Open an Analyse page through the Analyse home. The home lists one row per
 * analysis; Terrain, Objects & Space, Feature candidates and Range frames are
 * pages of their own, and Contours is a page under Terrain.
 */
export async function openAnalysePage(
  page: Page,
  target: 'terrain' | 'contours' | 'objects' | 'features' | 'range',
): Promise<void> {
  await showWorkspaceMode(page, 'analyse');
  const heading = page.locator('#olv-ws-mode-analyse .olv-ws-task-title');
  const want = { terrain: 'Terrain', contours: 'Contours', objects: 'Objects & Space', features: 'Feature candidates', range: 'Range frames' }[target];
  if ((await heading.isVisible()) && (await heading.textContent()) === want) return;
  await backToModeHome(page, 'analyse');
  const row = target === 'contours' ? 'terrain' : target;
  await page.locator(`.olv-ah-row[data-analysis="${row}"] .olv-ah-open`).click({ timeout: 20_000 });
  if (target === 'contours') await page.locator('.olv-at-link').click();
  await expect(heading).toHaveText(want);
}

/**
 * Open the Analyse panel on its Terrain page. Shared by `flowPulseLab.spec.ts`
 * and `terrainAccessLab.spec.ts` (Sonar-flagged as a verbatim duplicate).
 */
export async function openAnalysePanel(page: Page): Promise<void> {
  await openAnalysePage(page, 'terrain');
  await expect(page.locator('.olv-analyse-panel')).toBeVisible({ timeout: 20_000 });
}

/**
 * Open the command palette, type `query`, wait for a row containing
 * `rowText`, then click that row to run it. Shared by `flowPulseLab.spec.ts`
 * and `terrainAccessLab.spec.ts` (Sonar-flagged as a verbatim duplicate).
 */
export async function firePaletteAction(page: Page, query: string, rowText: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(page.locator('.olv-palette')).toBeVisible();
  await page.locator('.olv-palette-input').fill(query);
  const row = page.locator('.olv-palette-row', { hasText: rowText }).first();
  await expect(row).toBeVisible();
  // The row itself: a Go to entry for the same page can rank first.
  await row.click();
  await expect(page.locator('.olv-palette')).toBeHidden();
}

export async function suppressOnboardingTour(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('olv:tour:v1:completed', '1');
    } catch {
      // Storage may be blocked (private mode, content settings); the
      // tour just runs as it would for a user. Tests in that mode will
      // see the overlay and need to dismiss it explicitly.
    }
  });
}

/**
 * Open the Navigation panel (Camera and Views rows) from the first scan, as a
 * user who has opened it before would see it. It starts closed otherwise.
 */
export async function pinNavigationPanel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('olv.nav.helpPinned', '1');
    } catch {
      // Storage blocked: the panel starts closed and the spec sees that.
    }
  });
}

/**
 * Wait until the camera stops moving: the pose from the test API reads the
 * same across two polls three animation frames apart. Needs a page opened
 * with `?test=1`. Use it after a scan opens instead of a fixed sleep, so a
 * click never lands mid-way through the opening glide on a slow renderer.
 */
export async function waitForCameraSettled(page: Page, timeout = 30_000): Promise<void> {
  const pose = () => page.evaluate(() => {
    const api = (window as unknown as {
      __OLV_TEST_API__?: { getCameraPose?: () => { position: number[]; target: number[] } };
    }).__OLV_TEST_API__;
    const p = api?.getCameraPose?.();
    return p ? JSON.stringify({ position: p.position, target: p.target }) : '';
  });
  const threeFrames = () => page.evaluate(() => new Promise<void>((resolve) => {
    let n = 0;
    const tick = (): void => {
      n += 1;
      if (n >= 3) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  const deadline = Date.now() + timeout;
  let last = await pose();
  if (last === '') throw new Error('no camera pose: open the page with ?test=1');
  for (;;) {
    await threeFrames();
    const next = await pose();
    if (next === last) return;
    if (Date.now() > deadline) throw new Error(`the camera was still moving after ${timeout} ms`);
    last = next;
  }
}

/**
 * Where a freshly framed scan's centre lands, in page coordinates. The opening
 * fit keeps the scan above the navigation bar's mode triangle with a lens
 * shift, so on desktop the centre sits in the middle of the band above the
 * triangle (less the fit's 12 px gap), not the canvas centre. Where the bar
 * does not lay out (phones) it is the canvas centre.
 */
export async function framedScanCentre(page: Page): Promise<{ x: number; y: number }> {
  const canvas = await page.locator('canvas').first().boundingBox();
  if (!canvas) throw new Error('canvas has no bounding box');
  const rowTop = await page.evaluate(() => {
    const row = document.querySelector('.olv-navbar .olv-nav-row');
    const r = row?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? r.y : null;
  });
  const bottom = rowTop === null ? canvas.y + canvas.height : rowTop - 12;
  return { x: canvas.x + canvas.width / 2, y: (canvas.y + bottom) / 2 };
}

/**
 * Pre-seed the stale-chunk recovery cooldown (staleChunkReload.ts), so the
 * first aborted chunk in a test takes the no-reload branch and reaches the
 * failure toast instead of reloading the page.
 */
export async function seedStaleReloadCooldown(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('olv:stale-reload-at', String(Date.now()));
    } catch {
      // Storage may be blocked; the failure path still runs, through one reload.
    }
  });
}

/**
 * Drop a 70 x 70 synthesised height field as a positions-only PLY. With no
 * colour channel it opens coloured by height, so the colour bar is up.
 */
export async function dropHillsPly(page: Page): Promise<void> {
  const N = 70;
  const rows: string[] = [];
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const u = i / (N - 1);
      const v = j / (N - 1);
      const h = 380 + 40 * Math.sin(u * 3.1) * Math.cos(v * 2.2) + 15 * u;
      // PLY is Y-up: the height goes in the second column.
      rows.push(`${(u * 60 - 30).toFixed(3)} ${h.toFixed(3)} ${(v * 60 - 30).toFixed(3)}`);
    }
  }
  const text =
    `ply\nformat ascii 1.0\nelement vertex ${N * N}\nproperty float x\nproperty float y\nproperty float z\nend_header\n` +
    rows.join('\n') + '\n';
  const dataTransfer = await page.evaluateHandle((t) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], 'hills.ply'));
    return dt;
  }, text);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Wait until no open or session import holds the one-load-at-a-time flag. A
 * drop made while it is held is refused ("Already loading"), so a spec that
 * drops straight after a measurement, a layer or a session appears can lose
 * its file on a loaded machine. On a page opened with `?test`, it first waits
 * up to 20 s for the seam to mount, which happens once the viewer has
 * started, so a drop is not sent to a page that has not finished starting.
 * A build without the seam (a deploy root) never mounts it; the wait then
 * ends and the idle check passes as before.
 */
export async function waitForLoadIdle(page: Page, timeout = 60_000): Promise<void> {
  const seamWanted = await page.evaluate(() => new URLSearchParams(window.location.search).has('test'));
  if (seamWanted) {
    await page.waitForFunction(
      () => (window as unknown as { __OLV_TEST_API__?: unknown }).__OLV_TEST_API__ !== undefined,
      undefined,
      { timeout: Math.min(timeout, 20_000) },
    ).catch(() => undefined);
  }
  await page.waitForFunction(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: { isLoading?: () => boolean } }).__OLV_TEST_API__;
    return !api?.isLoading || !api.isLoading();
  }, undefined, { timeout });
}

/**
 * Drop the bundled `tiny.ply` fixture onto the page body via a synthesised
 * DataTransfer. Exercises the same load → render → validate path a real
 * dragged file takes, and works whether or not the empty-state sample
 * card exists. Use this anywhere a test previously clicked a sample.
 */
export async function dropTinyPly(page: Page): Promise<void> {
  const bytes = readFileSync(
    fileURLToPath(new URL('../fixtures/tiny.ply', import.meta.url)),
  );
  const dataTransfer = await page.evaluateHandle((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(b)], 'tiny.ply'));
    return dt;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/** Drop any file from `tests/fixtures` by name onto the page. */
export async function dropFixtureFile(page: Page, name: string): Promise<void> {
  const bytes = readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
  const dataTransfer = await page.evaluateHandle(
    ([b, n]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(b as number[])], n as string));
      return dt;
    },
    [[...bytes], name] as const,
  );
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Drop the bundled `tiny.las` fixture — same as `dropTinyPly` but
 * exercises the LAS decoder path instead of PLY.
 */
export async function dropTinyLas(page: Page): Promise<void> {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../public/samples/tiny.las', import.meta.url)),
  );
  const dataTransfer = await page.evaluateHandle((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(b)], 'tiny.las'));
    return dt;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Drop the bundled `terrain-access-utm.las` fixture — a 30×30 grid (900
 * points) georeferenced to WGS 84 / UTM zone 13N via a GeoKeys VLR (see
 * `scripts/gen-terrain-access-fixture.ts`, which regenerates it). Terrain
 * Access refuses outright on an unresolved horizontal scale
 * (UNITS_UNRESOLVED), so the drag-and-drop fixture used elsewhere in this
 * suite (`dropDenseGridPly`, a local/unreferenced PLY) can never reach the
 * routing/export happy path — this fixture exists so that path actually
 * runs in CI instead of only being unit-tested against a hand-built grid.
 */
export async function dropTerrainAccessUtmLas(page: Page): Promise<void> {
  const bytes = readFileSync(
    fileURLToPath(new URL('../fixtures/terrain-access-utm.las', import.meta.url)),
  );
  const dataTransfer = await page.evaluateHandle((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(b)], 'terrain-access-utm.las'));
    return dt;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  await dataTransfer.dispose();
}

/** Where the raised box of {@link dropTerrainAccessBoxLas} sits, in the scan CRS. */
export const TERRAIN_ACCESS_BOX = Object.freeze({
  originX: 500_000, originY: 4_100_000, sizeM: 12,
  xMin: 4.5, xMax: 7.5, yMin: 1.5, yMax: 10.5, heightM: 3,
});

/**
 * Drop a LAS (UTM zone 13N, metres) of a 12 m square of ground at 0.125 m
 * spacing, a gentle 1 cm/m east-rising plane classified ground (ASPRS 2), with
 * a raised box: a second return 3 m above the ground, classified building
 * (ASPRS 6), over x 4.5..7.5 m and y 1.5..10.5 m. The ground under the box is
 * still measured, so the DTM stays continuous and only the DSM carries the
 * box; the strips below y 1.5 m and above y 10.5 m leave a way round. The
 * spacing is half the 0.25 m cell the terrain run picks for this extent, so
 * every cell holds returns.
 */
export async function dropTerrainAccessBoxLas(page: Page): Promise<void> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas } = await import('../../src/convert/writeLas');
  const b = TERRAIN_ACCESS_BOX;
  const step = 0.125;
  const n = Math.round(b.sizeM / step);
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const cls: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const px = (i + 0.5) * step;
      const py = (j + 0.5) * step;
      const ground = 200 + 0.01 * px;
      xs.push(b.originX + px); ys.push(b.originY + py); zs.push(ground); cls.push(2);
      if (px >= b.xMin && px <= b.xMax && py >= b.yMin && py <= b.yMax) {
        xs.push(b.originX + px); ys.push(b.originY + py); zs.push(ground + b.heightM); cls.push(6);
      }
    }
  }
  const bytes = writeLas({
    count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs),
    classification: Uint8Array.from(cls),
  }, { epsg: 32613, isGeographic: false, linearUnitCode: 9001 });
  const dataTransfer = await page.evaluateHandle((data) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(data)], 'terrain-access-box-utm.las'));
    return dt;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Drop a synthesised PTX — a scanner file that carries its ACQUISITION GRID.
 *
 * PTX is one of the two formats whose loader builds an `OrganizedRangeFrame`,
 * so this is the drop that must reveal the Range Frame Workbench launcher.
 * The grid is 6 columns by 4 rows and NON-SQUARE on purpose, and PTX orders its
 * samples down each column, so the body is written column by column.
 *
 * One sample is the format's `0 0 0` no-return marker, so the validity view has
 * something other than one flat colour to draw and the launcher is exercised on
 * a grid that is not uniformly valid.
 */
export async function dropTinyPtx(page: Page): Promise<void> {
  const cols = 6;
  const rows = 4;
  const lines: string[] = [
    String(cols),
    String(rows),
    '0 0 0',
    '1 0 0',
    '0 1 0',
    '0 0 1',
    '1 0 0 0',
    '0 1 0 0',
    '0 0 1 0',
    '0 0 0 1',
  ];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (c === 2 && r === 1) {
        lines.push('0 0 0 0'); // the scanner looked and nothing came back
        continue;
      }
      const x = (c - cols / 2) * 0.9;
      const y = (r - rows / 2) * 0.9;
      const z = Math.sin(c * 0.7) * Math.cos(r * 0.7) * 1.2;
      lines.push(`${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} 0.5`);
    }
  }
  const text = lines.join('\n');
  const dataTransfer = await page.evaluateHandle((t) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], 'setup.ptx'));
    return dt;
  }, text);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/** The exact bytes `dropDenseGridPly` drops. */
export function denseGridPlyBytes(): Uint8Array {
  const N = 60;
  const points: string[] = [];
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const u = i / (N - 1);
      const v = j / (N - 1);
      const x = u * 10 - 5;
      const y = v * 10 - 5;
      // Gentle 3D surface — gives the cloud volume so framing produces a
      // reasonable orbit pose instead of a degenerate flat plane.
      const z = Math.sin(u * 3.14159) * Math.cos(v * 3.14159) * 1.5;
      points.push(`${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} 200 200 200 255`);
    }
  }
  const header =
    `ply\n` +
    `format ascii 1.0\n` +
    `element vertex ${N * N}\n` +
    `property float x\n` +
    `property float y\n` +
    `property float z\n` +
    `property uchar red\n` +
    `property uchar green\n` +
    `property uchar blue\n` +
    `property uchar alpha\n` +
    `end_header\n`;
  const text = header + points.join('\n') + '\n';
  return new TextEncoder().encode(text);
}

/** The measurement file an export saves. A CSV comes with a provenance note, and the two can arrive in either order. */
export const measurementDownload = (page: Page): Promise<Download> =>
  page.waitForEvent('download', (d) => !d.suggestedFilename().endsWith('.provenance.txt'));

/**
 * Drop a denser synthesised PLY — a 60×60 grid of 3 600 points across a small
 * 3D surface (sinusoidal Z) so the framing puts the cloud in an orbit-friendly
 * pose and the picker has a dense canopy to hit. Built inline so the bundled
 * fixtures stay small; the 10-point `tiny.ply` is too sparse for a centre-of-
 * canvas click to land on a point.
 */
export async function dropDenseGridPly(page: Page): Promise<void> {
  const bytes = denseGridPlyBytes();
  const dataTransfer = await page.evaluateHandle((b) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(b)], 'dense-grid.ply'));
    return dt;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
}

/**
 * Wait until the desktop rail chrome has finished its mount animation.
 *
 * Two rules in 72-panel-rails.css keep the rail moving after a scan mounts:
 * `.olv-left-panels:not(.olv-rail-collapsed) > *` runs the 380ms
 * `olv-rail-panel-in` entrance, and each grabber tab transitions its `left` /
 * `right` offset over 420ms on `--ease-spring`. `.olv-ws-body` is a direct
 * child of the rail, so the whole scroller and every control inside it is
 * still translating while that entrance plays.
 *
 * Only those two are awaited. The rail also hosts decorative animations that
 * never end (status-dot pulse, the Analyse shimmer, the reclassify spinner),
 * so a blanket "nothing is running" wait would never return.
 */
export async function railChromeSettled(page: Page, timeout = 15_000): Promise<void> {
  // A style change queued in this frame has no running animation yet, so a
  // check made straight away would pass before the entrance even starts. Let
  // two frames go by first: that is a frame boundary, not a duration.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await page.waitForFunction(
    () => {
      const SETTLING = new Set(['left', 'right', 'width', 'transform', 'opacity']);
      return document.getAnimations().every((a) => {
        if (a.playState !== 'running') return true;
        const anim = a as Animation & { animationName?: string; transitionProperty?: string };
        if (anim.animationName === 'olv-rail-panel-in') return false;
        if (anim.transitionProperty === undefined) return true;
        const target = (a.effect as KeyframeEffect | null)?.target ?? null;
        if (target === null) return true;
        const inRail =
          target.closest('.olv-left-panels, .olv-right-rail, .olv-rail-tab, .olv-right-rail-tab') !==
          null;
        return !(inRail && SETTLING.has(anim.transitionProperty));
      });
    },
    undefined,
    { timeout },
  );
}

/**
 * Wait until `locator` is the element the browser actually hits at its own
 * centre, then assert it. The layer row's rightmost control clears the
 * `.olv-ws-body` client edge by 4px, so a few pixels of un-settled transform
 * put that centre inside the scroller's reserved scrollbar gutter and
 * `.olv-ws-body` wins the hit test. This waits for the condition the click
 * needs rather than for a duration, and it keeps the interception check that
 * `{ force: true }` would switch off.
 */
export async function expectHittable(locator: Locator, timeout = 15_000): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout });
  await expect
    .poll(
      async () => {
        // A click scrolls its target into view before it hits anything, and the
        // rail scrolls, so do the same here. Without it the centre of a control
        // below the fold is outside the viewport and nothing is hit at all.
        await locator.scrollIntoViewIfNeeded({ timeout: 5_000 });
        return locator.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (hit === null) return 'nothing';
          if (hit === el || el.contains(hit)) return 'target';
          return hit.className || hit.tagName;
        });
      },
      { timeout, message: 'the element at the target centre is still something else' },
    )
    .toBe('target');
}

/**
 * Activate a control the way the running device actually would.
 *
 * The mobile specs run under two projects: `deterministic` (Desktop Chrome,
 * no touch) and `webkit-mobile` (iPhone 15, touch). Those need different
 * gestures, and picking the wrong one is quietly misleading in both
 * directions. `tap()` throws where `hasTouch` is unset, so it cannot simply
 * be used everywhere. `click()` synthesizes a mouse event, which a handler
 * bound only to touch events can ignore, so a click-based mobile test can
 * pass against a control that does nothing under a real thumb.
 *
 * Reading `hasTouch` off the project rather than sniffing the user agent
 * keeps this honest: it reports what Playwright actually configured.
 */
export async function activate(locator: Locator): Promise<void> {
  const hasTouch = test.info().project.use.hasTouch === true;
  if (hasTouch) {
    await locator.tap();
    return;
  }
  await locator.click();
}

/** The `?test=1` seam (`window.__OLV_TEST_API__`) profile placement drives,
 * shared by profileWorkbench.spec.ts and keyboardInspection.spec.ts. */
export interface MeasureTestApi {
  setMeasureKind: (k: string) => void;
  placeMeasurementPoint: (p: { x: number; y: number; z: number }) => void;
  finishMeasurement?: () => void;
}

/** Wide enough that the docked workbench (not the narrow focus view) opens. */
export const WORKBENCH_WIDE = { width: 1440, height: 900 };

/**
 * Load the dense fixture, arm Measure, and place one profile across it via
 * `__OLV_TEST_API__` — placement this way does not depend on a raycast
 * landing on a particular pixel. The dense grid fixture spans about
 * [-5, +5] on each axis, so a run along X sits inside it with points either
 * side of the corridor.
 */
/** `drop` opens the scan; the default one has no return on the line itself. */
export async function placeProfile(page: Page, drop: (page: Page) => Promise<void> = dropDenseGridPly): Promise<void> {
  await page.setViewportSize(WORKBENCH_WIDE);
  await page.goto('/?test=1');
  await drop(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
  await page.waitForTimeout(500); // the test API mounts on viewerLoaded
  await page.locator('.olv-tool', { hasText: 'Measure' }).click();
  await expect(page.locator('.olv-measure-bar')).toBeVisible();

  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__;
    if (!api) throw new Error('__OLV_TEST_API__ not mounted — was ?test=1 set?');
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: -4, y: 0, z: 0 });
    api.placeMeasurementPoint({ x: 4, y: 0, z: 0 });
    api.finishMeasurement?.();
  });

  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 5_000 });
}

/**
 * Wait until the current page has no requests in flight. After `load` the app
 * still fetches its lazy chunks; navigating away while one is pending makes
 * Firefox cancel it, and the cancelled import plus the new navigation end in
 * NS_BINDING_ABORTED (or NS_ERROR_FAILURE) on the goto or reload.
 */
export async function settleNavigation(page: Page): Promise<void> {
  if (page.url() === 'about:blank') return;
  await page.waitForLoadState('networkidle');
}

/** page.goto that first lets the current page finish its own loading. */
export async function gotoSettled(page: Page, url: string): Promise<void> {
  await settleNavigation(page);
  await page.goto(url);
}

/** page.reload that first lets the current page finish its own loading. */
export async function reloadSettled(page: Page): Promise<void> {
  await settleNavigation(page);
  await page.reload();
}

/** Place a two-point distance through the test API (needs `?test=1`). */
export async function placeTestDistance(page: Page): Promise<void> {
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: {
      setMeasureKind: (k: string) => void;
      placeMeasurementPoint: (p: { x: number; y: number; z: number }) => void;
    } }).__OLV_TEST_API__;
    if (!api) throw new Error('__OLV_TEST_API__ not mounted');
    api.setMeasureKind('distance');
    api.placeMeasurementPoint({ x: 0, y: 0, z: 0 });
    api.placeMeasurementPoint({ x: 1, y: 0, z: 0 });
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 5_000 });
}

/**
 * A digest of what the terrain run and the contour step put on screen: the
 * evidence text, the fitness verdict, the Contour Studio launcher and the
 * raster pixels. Each node is tagged, so a re-render (which replaces the
 * nodes) shows as a missing tag even when the text matches.
 */
export function terrainResultDigest(page: Page, tag: string): Promise<{ digest: string; tagged: number; count: number }> {
  return page.evaluate(async (t) => {
    const nodes = [
      ...document.querySelectorAll('.olv-analyse-readiness .olv-analyse-ready, .olv-fit-row, .olv-analyse-score, .olv-analyse-validation, .olv-analyse-contour-launcher > *'),
    ] as (HTMLElement & { __probe?: string })[];
    let tagged = 0;
    for (const n of nodes) {
      if (n.__probe === t) tagged++;
      n.__probe ??= t;
    }
    const rasters = [...document.querySelectorAll('canvas.olv-analyse-raster')] as HTMLCanvasElement[];
    const text = nodes.map((n) => n.textContent ?? '').join('\n') + rasters.map((c) => c.toDataURL()).join('\n');
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return { digest: [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''), tagged, count: nodes.length };
  }, tag);
}

/**
 * The dense-grid surface as a LAS 1.4 in EPSG:32633 with a NAVD88 metre
 * vertical axis, so the vertical unit resolves and the tier can reach T3.
 * `noise` classes the points ground, but for one 100 m up that is noise (7).
 */
export async function dropDenseGridUtmLas(page: Page, opts: { name?: string; dz?: number; noise?: boolean } = {}): Promise<void> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const N = 60;
  const x = new Float64Array(N * N);
  const y = new Float64Array(N * N);
  const z = new Float64Array(N * N);
  for (let k = 0; k < N * N; k++) {
    const u = Math.floor(k / N) / (N - 1);
    const v = (k % N) / (N - 1);
    x[k] = 500_000 + u * 10;
    y[k] = 5_000_000 + v * 10;
    z[k] = 200 + (opts.dz ?? 0) + Math.sin(u * Math.PI) * Math.cos(v * Math.PI) * 1.5;
  }
  const classification = opts.noise ? new Uint8Array(N * N).fill(2) : undefined;
  if (classification) {
    const mid = (N / 2) * N + N / 2;
    z[mid] += 100;
    classification[mid] = 7;
  }
  const bytes = writeLas14({ count: N * N, x, y, z, ...(classification && { classification }) }, {
    wkt: wktForEpsg(32633), epsg: 32633, linearUnitCode: 9001, verticalEpsg: 5703, verticalUnitCode: 9001,
  });
  const dt = await page.evaluateHandle(({ b, name }) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(b)], name));
    return d;
  }, { b: [...bytes], name: opts.name ?? 'dense-grid-utm.las' });
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/**
 * Wait for the Project card and close it. On a phone the colour legend steps
 * aside while the card is up (7 s when it is left alone).
 */
export async function closeProjectCard(page: Page): Promise<void> {
  const card = page.locator('.olv-project-card.olv-visible');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.locator('.olv-pc-dismiss').evaluate((e) => (e as HTMLElement).click());
  await expect(card).toHaveCount(0);
}

/**
 * On the phone layout the scan-ready toast takes its turn in the transient
 * lane (src/ui/transientLane.ts) after the Project card and the touch hint.
 * Wait for the card, close it, then close the hint until the toast is the card
 * on screen. Conditions only: the card is raised after the load settles and
 * goes in front of whatever is showing, so nothing here depends on timing.
 */
export async function bringPhoneToastForward(page: Page): Promise<void> {
  await closeProjectCard(page);
  const toast = page.locator('.olv-lasso-toast.olv-visible:not(.olv-lane-wait)');
  const hint = page.locator('.olv-touch-hint.olv-visible:not(.olv-lane-wait) .olv-touch-hint-x');
  await expect.poll(async () => {
    if (await hint.isVisible()) await hint.evaluate((e) => (e as HTMLElement).click());
    return toast.isVisible();
  }, { timeout: 10_000 }).toBe(true);
}

/**
 * Close the scan from the tool dock. On a phone the control is filed under
 * More, so the tray opens first. When the scan holds work that closing would
 * discard, the confirmation appears and is accepted; pass `expectPrompt: true`
 * to fail when it does not, and `false` to fail when it does.
 */
export async function closeScanFromDock(page: Page, opts: { expectPrompt?: boolean } = {}): Promise<void> {
  const close = page.locator('.olv-tool-close');
  // Only a phone shows More beside a hidden Close; elsewhere click waits for the dock to appear.
  const more = page.locator('.olv-tool-more');
  if (!(await close.isVisible()) && (await more.isVisible()) && (await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  await close.click();
  const confirm = page.locator('.olv-modal .olv-confirm-ok');
  const empty = page.locator('.olv-empty');
  // Whichever shows first ends the wait. A software renderer can take over 20 s
  // to finish the frames queued before the click when a large scan has just opened.
  const sawConfirm = confirm.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true);
  const sawEmpty = empty.waitFor({ state: 'visible', timeout: 45_000 }).then(() => false);
  sawConfirm.catch(() => {}); // the loser of the race may time out unobserved
  sawEmpty.catch(() => {});
  const shown = await Promise.race([sawConfirm, sawEmpty]);
  if (opts.expectPrompt === false && shown) throw new Error('The close confirmation appeared for a scan with no work');
  if (shown) await confirm.click();
  else if (opts.expectPrompt === true) throw new Error('The close confirmation did not appear');
}

/**
 * Start the View Inspector in Advanced detail, for specs that drive its
 * technician sections (Provenance, Scan report, Reference plane, filters,
 * navigation). New users get Basic; this stores the Advanced choice the way
 * the switch does, unless the page already holds a choice.
 */
export async function useAdvancedInspector(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      const key = 'openlidarviewer.prefs.v1';
      const prefs = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
      const sections = (prefs.inspectorSections ?? {}) as Record<string, boolean>;
      if (!('mode.advanced' in sections)) {
        prefs.inspectorSections = { ...sections, 'mode.advanced': true };
        localStorage.setItem(key, JSON.stringify(prefs));
      }
    } catch {
      // Storage blocked: the spec sees Basic.
    }
  });
}

/** Assign a projected CRS to the open scan: LAS 1.4 point formats 6 and 7 are refused without one. */
export async function assignScanCrs(page: Page, epsg = '32613'): Promise<void> {
  await showWorkspaceMode(page, 'data');
  const crs = page.locator('summary', { hasText: 'Coordinate system' }).first();
  if (!(await crs.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await crs.click();
  await page.locator('.olv-crs-select').first().selectOption(epsg);
}


/**
 * Open the clip panel's Advanced section and wait until it is open. The
 * section can still be moving when the press lands, so it is pressed again
 * until it opens.
 */
export async function openClipAdvanced(scope: Locator): Promise<void> {
  const advanced = scope.locator('details.olv-clip-advanced');
  await expect(async () => {
    if (!(await advanced.evaluate((d) => (d as HTMLDetailsElement).open))) await advanced.locator('summary').click();
    await expect(advanced).toHaveAttribute('open', '', { timeout: 500 });
  }).toPass({ timeout: 10_000 });
}
