import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForLoadIdle, WORKBENCH_WIDE, type MeasureTestApi } from './helpers';

/**
 * The line of sight in the Profile Workbench on a scan with a roof and one
 * noise return: refused before terrain analysis, clear over bare earth, blocked
 * by the roof on the top surface, and taken down when the line's section changes.
 * Also the narrow layouts and Cancel.
 */
async function dropRoofLas(page: Page): Promise<void> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= { version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z' };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const { wktForEpsg } = await import('../../src/io/epsgWkt');
  const returns: [number, number, number, number][] = [];
  const N = 60;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) returns.push([(i * 10) / (N - 1), (j * 10) / (N - 1), 100, 2]);
  for (let i = 0; i <= 15; i++) for (let j = 0; j <= 20; j++) returns.push([4.5 + i * 0.1, 4 + j * 0.1, 103, 6]);
  returns.push([2.5, 5, 130, 18]);
  const of = (k: 0 | 1 | 2 | 3, base = 0): Float64Array => Float64Array.from(returns, (r) => base + r[k]);
  const bytes = writeLas14(
    { count: returns.length, x: of(0, 500_000), y: of(1, 4_000_000), z: of(2), classification: Uint8Array.from(of(3)) },
    { wkt: wktForEpsg(26912)!, epsg: 26912, linearUnitCode: 9001, verticalEpsg: 5703, verticalUnitCode: 9001 },
  );
  const dt = await page.evaluateHandle((b) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(b)], 'roof.las'));
    return d;
  }, [...bytes]);
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  await expect(page.locator('.olv-empty').first()).toBeHidden({ timeout: 60_000 });
  await page.waitForFunction(() => '__OLV_TEST_API__' in window);
}

async function analyseTerrain(page: Page): Promise<void> {
  await page.locator('.olv-ws-tab[data-mode="analyse"]').first().evaluate((e: HTMLElement) => e.click());
  const run = page.locator('.olv-analyse-run').first();
  if (!(await run.isVisible())) await page.locator('.olv-ah-row[data-analysis="terrain"] .olv-ah-open').first().evaluate((e: HTMLElement) => e.click());
  await run.click();
  await expect(run).toHaveText('Re-run analysis', { timeout: 60_000 });
}

/** A profile along y = 5 m from x = 1 m to 9 m, over the roof and under the noise return. */
async function openTool(page: Page): Promise<Locator> {
  await page.locator('.olv-tool', { hasText: 'Measure' }).first().evaluate((e: HTMLElement) => e.click());
  await expect(page.locator('.olv-measure-bar')).toBeVisible();
  await page.evaluate(() => {
    const api = (window as unknown as { __OLV_TEST_API__?: MeasureTestApi }).__OLV_TEST_API__!;
    api.setMeasureKind('profile');
    api.placeMeasurementPoint({ x: 1, y: 5, z: 0 });
    api.placeMeasurementPoint({ x: 9, y: 5, z: 0 });
    api.finishMeasurement?.();
  });
  await expect(page.locator('.olv-mp-row')).toHaveCount(1, { timeout: 5_000 });
  await page.locator('.olv-mp-chart-wrap').first().click();
  const panel = page.locator('.olv-workbench');
  await expect(panel.locator('.olv-workbench-detail-row').first()).toBeVisible({ timeout: 15_000 });
  const toggle = panel.getByRole('button', { name: 'Line of sight (experimental)' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();
  return panel;
}

test('before terrain analysis it says what to run', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(WORKBENCH_WIDE);
  await page.goto('/?test=1');
  await dropRoofLas(page);
  const panel = await openTool(page);
  const status = panel.locator('.olv-sightline').getByRole('status');
  await expect(status).toContainText('Run terrain analysis on the scan this profile was drawn on first.');
  await panel.getByRole('button', { name: 'Check line of sight' }).click();
  await expect(status).toContainText('Run terrain analysis');
  await expect(panel.locator('.olv-sightline-result')).toBeEmpty();
});

/** Rows of the plot, above the terrain strip at its foot, that hold the surface line’s grey in three columns; the grid rules are fainter. */
function surfaceRows(canvas: Locator): Promise<number[]> {
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const foot = c.height - Math.ceil((c.height / c.clientHeight) * 8);
    // Read from a copy: reading pixels can change how the browser draws the plot's own canvas.
    const copy = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height }).getContext('2d')!;
    copy.drawImage(c, 0, 0);
    return [0.23, 0.37, 0.71].map((f) => {
      const d = copy.getImageData(Math.floor(c.width * f), 0, 1, foot).data;
      let rows = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3]! >= 110 && d[i]! >= 75 && Math.abs(d[i]! - d[i + 1]!) <= 12 && Math.abs(d[i + 1]! - d[i + 2]!) <= 22) rows++;
      return rows;
    });
  });
}

/** Load the scan, analyse its terrain and open the tool. */
async function openAnalysed(page: Page): Promise<{ panel: Locator; tool: Locator; status: Locator; canvas: Locator; go: Locator; picture: () => Promise<string> }> {
  await page.setViewportSize(WORKBENCH_WIDE);
  await page.goto('/?test=1');
  await dropRoofLas(page);
  await analyseTerrain(page);
  const panel = await openTool(page);
  const tool = panel.locator('.olv-sightline');
  const canvas = panel.locator('.olv-workbench-canvas');
  await expect(tool.getByLabel('Observer height (m)')).toHaveValue('2');
  // The panel narrows the plot; wait until the plot is drawn at its new width.
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => Math.abs(c.width - c.clientWidth * devicePixelRatio))).toBeLessThanOrEqual(1);
  return {
    panel, tool, canvas, status: tool.getByRole('status'), go: tool.getByRole('button', { name: 'Check line of sight' }),
    picture: () => canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL()),
  };
}

test('clear over bare earth, blocked by a roof, and taken down when the section changes', async ({ page }) => {
  test.setTimeout(300_000);
  const { panel, tool, status, canvas, go, picture } = await openAnalysed(page);
  await expect(tool.getByLabel('Observer stands on')).toHaveValue('bare-earth');
  const before = await picture();
  expect(await surfaceRows(canvas)).toEqual([0, 0, 0]);

  await go.focus();
  await page.keyboard.press('Enter');
  await expect(status).toContainText('Clear. Every cell on the line is measured and below the ray.', { timeout: 20_000 });
  await expect(go).toBeFocused();
  await expect(tool).toContainText('above bare earth at 100.00 m');
  expect(await picture()).not.toBe(before);
  // The ground is level and is the lowest height drawn; its line still shows above the terrain strip.
  for (const rows of await surfaceRows(canvas)) expect(rows).toBeGreaterThan(0);
  await page.screenshot({ path: test.info().outputPath('sightline-clear.png') });

  // The noise return 30 m up is on the line and is left out; the roof is not.
  await tool.getByLabel('Obstruction surface').selectOption('top');
  await expect(status).toContainText('The settings changed.');
  expect(await picture()).toBe(before);
  await go.click();
  await expect(status).toContainText('Blocked.', { timeout: 20_000 });
  await expect(status).toContainText('−1.0000 m');
  await expect(tool).toContainText('1 return classed as noise (7, 18) left out');
  const intervals = tool.getByRole('group', { name: 'Intervals of the line, by distance from the start' }).locator('.olv-workbench-detail-row');
  await expect(intervals).toHaveCount(3);
  await expect(intervals.nth(0)).toContainText('Clear, lowest clearance +2.0000 m');
  await expect(intervals.nth(1)).toContainText('Blocked, lowest clearance −1.0000 m');
  await expect(tool).toContainText('Earth curvature, refraction and detail smaller than a cell are left out');
  await page.screenshot({ path: test.info().outputPath('sightline-wide.png') });

  const [png] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), panel.getByRole('button', { name: 'Export this section as a PNG image' }).click()]);
  await png.saveAs(test.info().outputPath('sightline-section.png'));

  // The Measurements list is drawn again when the scan's coordinate system is
  // resolved after loading. That drops an edit still waiting to apply, so the
  // edit is repeated until it holds.
  await expect(async () => {
    await page.getByLabel(/^Corridor half-width/).first().evaluate((e: HTMLInputElement) => {
      e.value = '2';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(status).toContainText('The line of sight was taken down.', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(tool.locator('.olv-sightline-result')).toBeEmpty();
  await go.click();
  await expect(status).toContainText('Re-read the section');
});

test('at tablet width every control is inside the window; at phone width the tool is hidden and comes back', async ({ page }) => {
  test.setTimeout(120_000);
  const { panel, tool, status, go } = await openAnalysed(page);
  await go.click();
  await expect(status).toContainText('Clear.', { timeout: 20_000 });
  await page.setViewportSize({ width: 800, height: 1100 });
  await expect(tool).toBeVisible();
  const controls = await tool.locator('input, select, button').all();
  expect(controls).toHaveLength(6);
  for (const control of controls) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(800);
  }
  await page.screenshot({ path: test.info().outputPath('sightline-tablet.png') });

  const toggle = panel.locator('[aria-controls="olv-workbench-sightline"]');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toggle).toBeHidden();
  await expect(tool).toBeHidden();
  await page.setViewportSize(WORKBENCH_WIDE);
  await expect(toggle).toBeVisible();
  await expect(status).toContainText('Clear.');
});

test('Cancel ends a running trace, and nothing is drawn or written afterwards', async ({ page }) => {
  test.setTimeout(120_000);
  // Hold back the message to the line-of-sight worker, so the trace is still running at Cancel.
  await page.addInitScript(() => {
    const w = window as unknown as { Worker: typeof Worker; olvHeld: { hold: boolean; asked: number; ended: number } };
    w.olvHeld = { hold: true, asked: 0, ended: 0 };
    w.Worker = class extends w.Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('profileSightlineWorker')) return;
        const send = this.postMessage.bind(this) as (m: unknown, t: Transferable[]) => void;
        const end = this.terminate.bind(this);
        this.postMessage = ((m: unknown, t: Transferable[]) => {
          w.olvHeld.asked++;
          if (w.olvHeld.hold) setTimeout(() => send(m, t), 1000);
          else send(m, t);
        }) as Worker['postMessage'];
        this.terminate = () => { w.olvHeld.ended++; end(); };
      }
    };
  });
  const { tool, status, go, picture } = await openAnalysed(page);
  const held = () => page.evaluate(() => (window as unknown as { olvHeld: { asked: number; ended: number } }).olvHeld);
  const before = await picture();
  await go.click();
  await expect.poll(async () => (await held()).asked).toBe(1);
  await tool.getByRole('button', { name: 'Cancel' }).click();
  await expect(status).toHaveText('Cancelled.');
  await expect.poll(async () => (await held()).ended).toBe(1);
  await page.waitForTimeout(1500); // past the held message
  await expect(status).toHaveText('Cancelled.');
  await expect(tool.locator('.olv-sightline-result')).toBeEmpty();
  expect(await picture()).toBe(before);

  await page.evaluate(() => { (window as unknown as { olvHeld: { hold: boolean } }).olvHeld.hold = false; });
  await go.click();
  await expect(status).toContainText('Clear.', { timeout: 20_000 });
});
