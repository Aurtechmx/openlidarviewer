import { chromium, test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { firePaletteAction, openAnalysePanel, openClipAdvanced, openToolPage, showWorkspaceMode, useAdvancedInspector } from './helpers';
import { analyse, gapPoints, openAndAnalyse, openInspection, watch } from './terrainInspectionScan';

/**
 * Inspect terrain away from its main path: a finding saved with no typed text,
 * an undo, a cancelled run, sensitivity, typed text that is not saved, terrain
 * that goes out of date, a Y-up scan, a page served over plain HTTP, and the
 * panel in each theme, forced colours and high zoom.
 */

const row = (panel: Locator, title: string): Locator => panel.locator('.olv-inspection-row', { hasText: title }).first();
const button = (panel: Locator, name: string): Locator => panel.getByRole('button', { name, exact: true });

async function openPackageDialog(page: Page): Promise<Locator> {
  await firePaletteAction(page, 'create review package', 'Create review package');
  const make = page.getByRole('dialog', { name: 'Create review package' });
  await expect(make).toBeVisible({ timeout: 30_000 });
  return make;
}

/** Every file of the downloaded package as text. */
async function packageText(page: Page, make: Locator): Promise<Map<string, string>> {
  await make.getByRole('checkbox', { name: 'Scan report (PDF)' }).uncheck();
  await make.getByRole('button', { name: 'Create package' }).click();
  const save = page.locator('.olv-review-panel').getByRole('button', { name: 'Download package' });
  await expect(save).toBeVisible({ timeout: 60_000 });
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), save.click()]);
  const { readZipDirectory, readZipEntry } = await import('../../src/io/zipRead');
  const blob = new Blob([new Uint8Array(readFileSync((await d.path())!))]);
  const out = new Map<string, string>();
  for (const e of await readZipDirectory(blob)) out.set(e.name, new TextDecoder().decode(await readZipEntry(blob, e)));
  return out;
}

const FIGURES = /Highest level|Level [123]:|interpolated|residual|Columns \d|terrainFinding|gridId/;

test('a finding saved with nothing typed packages no terrain figure, and an undone one can be saved again', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  watch(page, errors);
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await row(panel, 'Long interpolation').click();
  await expect(panel.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('');
  const save = button(panel, 'Save as finding');
  await save.click();
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await expect(button(panel, 'Show cells')).toBeEnabled();

  await page.keyboard.press('ControlOrMeta+z');
  await expect(button(panel, 'Show cells')).toHaveCount(0);
  await expect(panel).toContainText('That note was removed. Save as finding adds it again.');
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  await save.click();
  await expect(button(panel, 'Show cells')).toBeEnabled();

  const make = await openPackageDialog(page);
  await expect(make.locator('.olv-review-dialog-finding')).toHaveCount(1);
  await expect(make.getByRole('checkbox', { name: /^Include the terrain record/ })).not.toBeChecked();
  const files = await packageText(page, make);
  expect(JSON.parse(files.get('review.json')!)).toMatchObject({ version: 1, findings: [{ title: expect.stringMatching(/^Long interpolation, \d+ terrain cells$/) }] });
  for (const [name, text] of files) if (/\.(json|olvsession)$/.test(name)) expect(text, name).not.toMatch(FIGURES);

  // Both panels show: side by side, or the inspection under the edge of the other.
  const review = page.locator('.olv-review-panel:not(.olv-inspection-panel)');
  const [a, b] = [(await panel.boundingBox())!, (await review.boundingBox())!];
  expect(a.x + a.width).toBeLessThanOrEqual(b.x);
  await page.setViewportSize({ width: 800, height: 720 });
  await expect.poll(async () => (await panel.boundingBox())!.x).toBeLessThan(60);
  expect((await review.boundingBox())!.x - (await panel.boundingBox())!.x).toBeGreaterThan(200);
  await review.getByRole('button', { name: 'Close' }).click();
  await expect(review).toHaveCount(0);
  await expect.poll(async () => { const x = (await panel.boundingBox())!; return Math.round(800 - x.x - x.width); }).toBeLessThan(20);
  expect(errors).toEqual([]);
});

test('from the keyboard: sensitivity is cancelled, then included, and the typed note and the focus stay', async ({ page }) => {
  test.setTimeout(240_000);
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await row(panel, 'Long interpolation').focus();
  await page.keyboard.press('Enter');
  const note = panel.getByRole('textbox', { name: 'Note', exact: true });
  await note.fill('Resurvey this gap before April');

  const include = button(panel, 'Include sensitivity');
  const cancel = button(panel, 'Cancel');
  await include.focus();
  await page.keyboard.press('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toContainText('The run was cancelled.');
  await expect(include).toBeFocused();
  await expect(panel).toContainText('Sensitivity is not included');

  await page.keyboard.press('Enter');
  await expect(panel).toContainText('Sensitivity is included', { timeout: 120_000 });
  await expect(panel.locator('.olv-inspection-results :focus')).toHaveText(/^Sensitivity is included/);
  await expect(note).toHaveValue('Resurvey this gap before April');
  await expect(panel.locator('.olv-inspection-row[aria-pressed="true"]')).toHaveCount(1);

  await panel.locator('.olv-inspection-steps > summary').click();
  await panel.getByLabel('Height floor (m)').fill('0.5');
  await panel.getByLabel('Ratio to the change beside it').fill('3');
  const search = button(panel, 'Search');
  await search.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toContainText('With a floor of 0.5 m', { timeout: 30_000 });
  await expect(search).toBeFocused();

  await note.focus();
  await page.keyboard.press('Escape');
  const ask = page.getByRole('dialog', { name: 'Close the inspection?' });
  await expect(ask).toContainText('A typed note is not saved.');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('Resurvey this gap before April');
  await page.keyboard.press('Escape');
  await ask.getByRole('button', { name: 'Close without saving' }).click();
  await expect(panel).toHaveCount(0);
});

test('the inspection ends when the clip box, the coordinate system or a class changes', async ({ page }) => {
  test.setTimeout(240_000);
  await useAdvancedInspector(page);
  await openAndAnalyse(page);
  const changes: ReadonlyArray<readonly [string, () => Promise<void>]> = [
    ['clip box', async () => {
      await openToolPage(page, 'Clip box');
      const clip = page.locator('.olv-clip-panel');
      await expect(clip).toBeVisible({ timeout: 20_000 });
      if (await clip.evaluate((e) => e.classList.contains('olv-collapsed'))) await clip.locator('.olv-panel-head').click();
      await clip.locator('label', { hasText: 'Clip the scan to this box' }).click();
      await openClipAdvanced(clip);
      const max = clip.locator('input.olv-clip-num').nth(1);
      await max.fill(String(Number(await max.inputValue()) - 5));
      await max.press('Enter');
    }],
    ['class', () => page.evaluate(() => { (window as unknown as { __OLV_TEST_API__: { seedUniformClass(c: number): number } }).__OLV_TEST_API__.seedUniformClass(2); })],
    // The inspection covers the scan's own panel, so the section is opened from the keyboard.
    ['coordinate system', async () => {
      await showWorkspaceMode(page, 'data');
      const crs = page.locator('summary', { hasText: 'Coordinate system' }).first();
      if (!(await crs.evaluate((e) => (e.parentElement as HTMLDetailsElement).open))) await crs.press('Enter');
      await page.locator('.olv-crs-select').first().selectOption('32613');
    }],
  ];
  for (const [what, change] of changes) {
    const panel = await openInspection(page);
    await panel.locator('.olv-inspection-row').first().click();
    await panel.getByRole('textbox', { name: 'Note', exact: true }).fill(`Typed before the ${what} changed`);
    await change();
    await expect(panel, what).toContainText('The terrain result changed', { timeout: 30_000 });
    await expect(panel.locator('.olv-inspection-row').first()).toBeHidden();
    await expect(panel.getByRole('textbox', { name: 'Typed text that is not saved' })).toHaveValue(new RegExp(`: Typed before the ${what} changed$`));
    await button(panel, 'Close').click();
    await page.getByRole('dialog', { name: 'Close the inspection?' }).getByRole('button', { name: 'Close without saving' }).click();
    await expect(panel).toHaveCount(0);
    await analyse(page);
    await expect(page.locator('.olv-inspection-launch')).toBeEnabled({ timeout: 60_000 });
  }
});

interface SceneApi {
  layerProjectPoints(i: number): { project: [number, number, number] }[];
  projectToClient(p: { x: number; y: number; z: number }): { x: number; y: number } | null;
}

/**
 * A picture of part of the 3D view with the page over it hidden: the Project
 * ready card closes by itself. A constructed sheet, because the page's content
 * policy refuses an injected style element.
 */
async function sceneShot(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('body * { visibility: hidden !important; transition: none !important; } canvas.olv-canvas { visibility: visible !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  try {
    return await page.screenshot({ clip });
  } finally {
    await page.evaluate(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1); });
  }
}

test('the cells of a Y-up scan are drawn over the gap in its points', async ({ page }) => {
  test.setTimeout(180_000);
  const { xs, ys, zs } = gapPoints();
  const lines = xs.map((x, i) => `${x} ${(zs[i]! - 100).toFixed(4)} ${-ys[i]!}`);
  const ply = `ply\nformat ascii 1.0\nelement vertex ${lines.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${lines.join('\n')}\n`;
  await page.goto('/?test=1');
  await dropBytes(page, new TextEncoder().encode(ply), 'gap.ply');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 60_000 });
  await openAnalysePanel(page);
  await page.locator('.olv-analyse-run').click();
  await expect(page.locator('.olv-inspection-launch')).toBeEnabled({ timeout: 60_000 });
  const panel = await openInspection(page);
  await row(panel, 'Long interpolation').click();
  const show = panel.getByRole('checkbox', { name: 'Show in the scene' });
  await show.uncheck();
  await page.waitForTimeout(500);
  // The scene left of the panel and right of the side rail.
  const clip = { x: 420, y: 70, width: 420, height: 560 };
  const without = await sceneShot(page, clip);
  await show.check();
  await page.waitForTimeout(500);
  const drawn = await sceneShot(page, clip);
  const found = await page.evaluate(async ({ a, b, first, area }) => {
    const pixels = async (src: string) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(src), (k) => k.charCodeAt(0))], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext('2d')!;
      g.drawImage(bitmap, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    };
    const [p, q] = [await pixels(a), await pixels(b)];
    let [n, x, y] = [0, 0, 0];
    for (let i = 0; i < p.data.length; i += 4) {
      if (Math.abs(p.data[i]! - q.data[i]!) + Math.abs(p.data[i + 1]! - q.data[i + 1]!) + Math.abs(p.data[i + 2]! - q.data[i + 2]!) < 60) continue;
      n++;
      x += (i / 4) % p.width;
      y += Math.floor(i / 4 / p.width);
    }
    const scale = p.width / area.width;
    const api = (window as unknown as { __OLV_TEST_API__: SceneApi }).__OLV_TEST_API__;
    const at = api.layerProjectPoints(0)[0]!.project;
    // Scene position of a scan position, from the first point of the file.
    const scene = (sx: number, sy: number, sz: number) => api.projectToClient({ x: at[0]! + sx - first[0]!, y: at[1]! + sy - first[1]!, z: at[2]! + sz - first[2]! })!;
    const mid = (1 + Math.sin(21.5 / 6) + Math.cos(15.5 / 5)) - 1;
    const corners = [[18, -12], [25, -12], [25, -19], [18, -19]].map(([sx, sz]) => scene(sx!, mid, sz!));
    return { n, centre: { x: area.x + x / n / scale, y: area.y + y / n / scale }, gap: scene(21.5, mid, -15.5), width: Math.max(...corners.map((k) => k.x)) - Math.min(...corners.map((k) => k.x)) };
  }, { a: without.toString('base64'), b: drawn.toString('base64'), first: [xs[0]!, zs[0]! - 100, -ys[0]!], area: clip });
  expect(found.n).toBeGreaterThan(200);
  expect(Math.hypot(found.centre.x - found.gap.x, found.centre.y - found.gap.y)).toBeLessThan(found.width * 0.25);
});

test('a finding is saved and packaged with its record on a page served over plain HTTP', async ({ baseURL }, info) => {
  // Only Chromium takes the flag that maps the host name.
  test.skip(info.project.name !== 'deterministic', 'the host mapping is a Chromium flag');
  test.setTimeout(180_000);
  const browser = await chromium.launch({ channel: info.project.use.channel, args: ['--host-resolver-rules=MAP 10.9.9.9 localhost'] });
  try {
    const context = await browser.newContext({ storageState: info.project.use.storageState as string | undefined, viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const errors: string[] = [];
    watch(page, errors);
    await openAndAnalyse(page, `http://10.9.9.9:${new URL(baseURL!).port}/?test=1`);
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.subtle])).toEqual([false, 'undefined']);
    const panel = await openInspection(page);
    await row(panel, 'Long interpolation').click();
    await button(panel, 'Save as finding').click();
    const make = await openPackageDialog(page);
    await make.getByRole('checkbox', { name: /^Include the terrain record/ }).check();
    const files = await packageText(page, make);
    const manifest = JSON.parse(files.get('review.json')!) as { artifacts: Array<{ path: string; sha256: string }> };
    const { createHash } = await import('node:crypto');
    const record = manifest.artifacts.find((x) => x.path === 'analysis/terrain-finding-1.json')!;
    expect(record.sha256).toBe(createHash('sha256').update(files.get(record.path)!).digest('hex'));
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

/** Lowest contrast between the text of `l` and the flat colours painted behind it. */
const contrastOf = (l: Locator): Promise<number> => l.evaluate((e) => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const luminance = (): number => {
    const [r, gr, b] = [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * gr! + 0.0722 * b!;
  };
  const back: string[] = [];
  for (let n: Element | null = e; n; n = n.parentElement) back.unshift(getComputedStyle(n).backgroundColor);
  for (const c of back) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); }
  const behind = luminance();
  g.fillStyle = getComputedStyle(e).color;
  g.fillRect(0, 0, 1, 1);
  const text = luminance();
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
});

test('the panel is readable in every theme, in forced colours, and at 400 % zoom', async ({ page }, info) => {
  test.setTimeout(240_000);
  await openAndAnalyse(page);
  const panel = await openInspection(page);
  await row(panel, 'Long interpolation').click();
  await button(panel, 'Save as finding').click();
  const parts = {
    'group title': panel.locator('.olv-inspection-row strong').first(),
    'group figures': panel.locator('.olv-inspection-row span').first(),
    'selected title': panel.locator('.olv-inspection-results h3[tabindex]').first(),
    'field label': panel.locator('.olv-inspection-field span').first(),
    'count name': panel.locator('.olv-inspection-counts dt').first(),
    'saved figures': panel.locator('.olv-inspection-saved p').first(),
    button: button(panel, 'Focus'),
  };
  for (const theme of [[], ['olv-theme-field'], ['olv-theme-high-contrast']]) {
    await page.evaluate((on) => {
      document.body.classList.remove('olv-theme-field', 'olv-theme-high-contrast');
      document.body.classList.add(...on);
    }, theme);
    for (const [name, part] of Object.entries(parts)) await expect.poll(() => contrastOf(part), { message: `${name}, ${theme[0] ?? 'default theme'}` }).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: info.outputPath(`${theme[0] ?? 'default'}.png`) });
  }
  await page.evaluate(() => document.body.classList.remove('olv-theme-high-contrast'));

  await page.emulateMedia({ forcedColors: 'active' });
  const edge = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e); return [s.borderTopStyle, parseFloat(s.borderTopWidth), s.borderTopColor].join(' '); });
  const pressed = panel.locator('.olv-inspection-row[aria-pressed="true"]').first();
  const plain = panel.locator('.olv-inspection-row[aria-pressed="false"]').first();
  expect(await edge(pressed)).toMatch(/^solid/);
  expect(await edge(pressed)).not.toBe(await edge(plain));
  // The keys beside the map keep the colours the map is painted with.
  const keys = await panel.locator('.olv-review-swatch').evaluateAll((all) => all.map((e) => getComputedStyle(e).backgroundColor));
  expect(new Set(keys).size).toBeGreaterThanOrEqual(4);
  await page.screenshot({ path: info.outputPath('forced.png') });
  await page.emulateMedia({ forcedColors: 'none' });

  // 1280 by 960 at 400 %.
  await page.setViewportSize({ width: 320, height: 240 });
  for (const l of [button(panel, 'Close'), row(panel, 'Long interpolation'), panel.getByRole('textbox', { name: 'Note', exact: true }), button(panel, 'Draw profile'), button(panel, 'Include sensitivity'), button(panel, 'Show cells')]) {
    await l.scrollIntoViewIfNeeded();
    await expect(l).toBeInViewport();
    const box = (await l.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // Focus folds the panel, and the button that opens it again has the focus.
  await button(panel, 'Focus').focus();
  await page.keyboard.press('Enter');
  await expect(button(panel, 'Show panel')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button(panel, 'Save as finding')).toBeVisible();
});
