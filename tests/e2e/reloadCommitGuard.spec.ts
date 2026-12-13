import { test, expect, type Page } from '@playwright/test';
import { openReducedLas } from './reducedLas';

/**
 * "Reload at higher density" never replaces a layer whose classes changed.
 *
 * The reload reopens the layer's file and then removes the old layer. Class
 * edits made on the old layer in between would go with it, so the replacement
 * is refused and the original kept.
 *
 * Two windows exist. While the confirm dialog is open, its backdrop covers the
 * canvas, so the edit here comes from outside the dialog (the test seam); the
 * guard is a re-check at confirm time. While the file decodes, nothing covers
 * the canvas or the tools (the only progress UI is a small toast), so a real
 * lasso edit can land. The seam stands in for the lasso in both.
 */

const N = 2_400_000;

type LayerState = { name: string; classAt0: number; epoch: number; canUndo: boolean };
type Api = {
  seedUniformClass(c: number): number;
  classAt(i: number): number;
  layerClassStates(): LayerState[];
  activeScan(): { activeName: string | null };
};

const api = <T>(page: Page, f: (a: Api) => T): Promise<T> =>
  page.evaluate(`(${f.toString()})(window.__OLV_TEST_API__)`) as Promise<T>;

/** What the viewer and the layer panel hold, for the assertion messages. */
async function layerReport(page: Page): Promise<string> {
  const viewer = await api(page, (a) => a.layerClassStates());
  const active = await api(page, (a) => a.activeScan().activeName);
  return JSON.stringify({ viewer, active, panelRows: await layerCount(page), toasts: await toasts(page) });
}

/** Run a check and, if it fails, add what the viewer and panel held at that moment. */
async function withReport(page: Page, check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (e) {
    (e as Error).message += `\nlayers at failure: ${await layerReport(page).catch(() => 'unreadable')}`;
    throw e;
  }
}

async function loadingRow(page: Page): Promise<string> {
  return page.evaluate(() => {
    for (const row of Array.from(document.querySelectorAll('.olv-layerhealth-row'))) {
      if (row.querySelector('dt')?.textContent === 'Loading') return row.querySelector('dd')?.childNodes[0]?.textContent ?? '';
    }
    return '';
  });
}

async function openAndReachLoadingRow(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __toasts: string[] };
    w.__toasts = [];
    new MutationObserver(() => {
      const t = document.querySelector('.olv-lasso-toast.olv-visible .olv-lasso-toast-msg')?.textContent ?? '';
      if (t && w.__toasts[w.__toasts.length - 1] !== t) w.__toasts.push(t);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await openReducedLas(page, N, 4);
  await expect.poll(async () => {
    await page.locator('.olv-ss-basis').dispatchEvent('click').catch(() => {});
    return loadingRow(page);
  }, { timeout: 0, intervals: [5_000] }).toMatch(/^display sample: [\d,]+ of 2,400,000 declared points resident$/);
}

const toasts = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts);
const layerCount = (page: Page): Promise<number> => page.evaluate(() => document.querySelectorAll('.olv-layerhealth-layer').length);

test('a class edit made while the confirm dialog is open stops the reload', async ({ page }) => {
  test.setTimeout(1_200_000);
  await openAndReachLoadingRow(page);
  const link = page.locator('.olv-ss-fullfile [data-full-file="reload"]');
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.dispatchEvent('click');
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Reload', exact: true });
  await expect(confirm).toBeVisible({ timeout: 20_000 });

  // The dialog's backdrop is what sits over the canvas.
  const top = await page.evaluate(() => {
    const c = document.querySelector('canvas')!.getBoundingClientRect();
    return document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)?.className?.toString() ?? '';
  });
  expect(top, 'the element over the canvas while the dialog is open').not.toBe('olv-canvas');

  await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.seedUniformClass(2));
  await confirm.dispatchEvent('click');

  await expect.poll(() => toasts(page), { timeout: 60_000 }).toEqual(expect.arrayContaining([expect.stringContaining('classes differ from the file')]));
  expect(await layerCount(page)).toBe(1);
  expect(await loadingRow(page)).toMatch(/^display sample: /);
  expect(await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.classAt(0))).toBe(2);
});

test('a class edit made while the file decodes keeps the original layer', async ({ page }) => {
  test.setTimeout(1_500_000);
  await openAndReachLoadingRow(page);
  const link = page.locator('.olv-ss-fullfile [data-full-file="reload"]');
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.dispatchEvent('click');
  await page.getByRole('dialog').getByRole('button', { name: 'Reload', exact: true }).dispatchEvent('click');

  // The decode is under way. Nothing covers the canvas, so a lasso edit can land.
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 20_000 });
  const top = await page.evaluate(() => {
    const c = document.querySelector('canvas')!.getBoundingClientRect();
    return document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)?.className?.toString() ?? '';
  });
  expect(top, 'the element over the canvas while the file decodes').toBe('olv-canvas');
  await page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Api }).__OLV_TEST_API__.seedUniformClass(2));

  await expect.poll(() => toasts(page), { timeout: 0, intervals: [5_000] })
    .toEqual(expect.arrayContaining([expect.stringMatching(/^The reload was refused: its classes changed while it ran\./)]));
  const refusal = (await toasts(page)).find((t) => t.startsWith('The reload was refused'))!;
  expect(refusal).toContain('original layer and its edits are kept');
  // One layer remains, and it is the edited original: the viewer holds one
  // cloud, it carries the edit and its undo, and it is the active layer. The
  // refusal closes the reloaded copy and reactivates the original before it
  // shows this toast, so the viewer side is read once, in one call, rather
  // than polled. The layer panel redraws on its own schedule; it is waited
  // for without a fixed limit, as the decode above is, because on a slow
  // software-rendered runner each read of the page can take seconds. A
  // failure message records both sides.
  await withReport(page, async () => {
    const after = await api(page, (a) => ({ layers: a.layerClassStates(), active: a.activeScan().activeName, classAt0: a.classAt(0) }));
    expect(after.layers, 'the viewer holds one layer after the refusal').toHaveLength(1);
    const [kept] = after.layers;
    expect(kept!.classAt0, 'the kept layer has the edited class').toBe(2);
    expect(kept!.epoch, 'the kept layer carries a class edit').toBeGreaterThan(0);
    expect(kept!.canUndo, 'the kept layer can undo the edit').toBe(true);
    expect(after.active, 'the kept layer is active').toBe(kept!.name);
    expect(after.classAt0).toBe(2);
    await expect.poll(() => layerCount(page), { timeout: 0, intervals: [1_000] }).toBe(1);
  });
});
