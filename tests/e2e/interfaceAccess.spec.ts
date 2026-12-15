import { test, expect, type Page } from '@playwright/test';
import { dropTerrainAccessUtmLas, expectHittable } from './helpers';

/**
 * Layout and accessibility checks for the start screen and the workspace:
 * one main landmark, named layer boxes, a 24 px Saved views summary, a hidden
 * toast that keeps no focusable action, the sample button showing its size on
 * a narrow phone, and header controls a landscape phone can reach.
 */

async function openScan(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropTerrainAccessUtmLas(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
}

const mainCount = (page: Page): Promise<number> =>
  page.evaluate(() => document.querySelectorAll('main, [role="main"]').length);

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('one main landmark holds the start screen, then the workspace', async ({ page }) => {
    await page.goto('/?test=1');
    expect(await mainCount(page)).toBe(1);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(main.locator('.olv-url-input')).toHaveCount(1);
    // The public dataset hint points at the URL field, which comes after it.
    await expect(page.locator('.olv-catalog-hint')).toContainText('use the field below');
    const urlAfterCatalog = await page.evaluate(() => {
      const catalog = document.querySelector('.olv-catalog');
      const url = document.querySelector('.olv-url-input');
      return !!catalog && !!url && !!(catalog.compareDocumentPosition(url) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(urlAfterCatalog).toBe(true);

    await dropTerrainAccessUtmLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
    expect(await mainCount(page)).toBe(1);
    await expect(page.getByRole('main').locator('canvas.olv-canvas')).toHaveCount(1);
  });

  test('layer visibility boxes are named after the layer', async ({ page }) => {
    await openScan(page);
    await expect(page.getByRole('checkbox', { name: 'Show terrain-access-utm.las' })).toBeChecked();
  });

  test('the Saved views summary is a 24 px target', async ({ page }) => {
    await openScan(page);
    const summary = page.locator('summary.olv-section-summary', { hasText: 'Saved views' });
    await expect(summary).toBeVisible();
    const box = await summary.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(24);
    const next = page.locator('.olv-di-story-link').first();
    if (await next.isVisible()) {
      const nb = await next.boundingBox();
      expect(nb!.height).toBeGreaterThanOrEqual(24);
      expect(nb!.y).toBeGreaterThanOrEqual(box!.y + box!.height - 0.5);
    }
  });

  test('an expired toast is inert and its action takes no focus', async ({ page }) => {
    await openScan(page);
    const toast = page.locator('.olv-lasso-toast');
    await expect(toast).toHaveClass(/olv-visible/, { timeout: 20_000 });
    await expect(toast).not.toHaveClass(/olv-visible/, { timeout: 20_000 });
    const state = await toast.evaluate((el: HTMLElement) => {
      const action = el.querySelector<HTMLButtonElement>('.olv-lasso-toast-action');
      action?.focus();
      return { inert: el.inert, actionFocused: !!action && document.activeElement === action };
    });
    expect(state).toEqual({ inert: true, actionFocused: false });
    await expect(toast).toHaveAttribute('role', 'status');
  });
});

test.describe('narrow phone start screen', { tag: '@touch' }, () => {
  for (const width of [320, 390]) {
    test(`the sample button shows its whole size at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?test=1');
      const button = page.locator('.olv-try-sample');
      await expect(button).toBeVisible();
      await expect(button).toHaveText(/87\.9 MB$/);
      const fit = await button.evaluate((btn) => {
        const size = btn.querySelector('.olv-try-sample-size')!;
        const range = document.createRange();
        range.selectNodeContents(size);
        const r = range.getBoundingClientRect();
        const b = btn.getBoundingClientRect();
        return { inside: r.left >= b.left - 0.5 && r.right <= b.right + 0.5, oneLine: r.height < 30, noOverflow: btn.scrollWidth <= btn.clientWidth };
      });
      expect(fit).toEqual({ inside: true, oneLine: true, noOverflow: true });
    });
  }
});

test.describe('landscape phone', { tag: '@touch' }, () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const [width, height] of [[568, 320], [844, 390]] as const) {
    test(`the scan status strip leaves the header reachable at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openScan(page);
      const strip = page.locator('.olv-state-strip');
      await expect(strip).toBeVisible({ timeout: 20_000 });
      const geo = await page.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        return { strip: r('.olv-state-strip').toJSON(), header: r('.olv-topbar').toJSON(), dock: r('.olv-dock').toJSON() };
      });
      expect(geo.strip.top).toBeGreaterThanOrEqual(geo.header.bottom);
      expect(geo.strip.left).toBeGreaterThanOrEqual(geo.dock.right);
      for (const sel of ['.olv-fs-toggle', '.olv-theme-toggle', '.olv-quality-button', '.olv-about-summary']) {
        const control = page.locator(sel);
        const box = await control.boundingBox();
        expect(box!.x + box!.width, `${sel} on screen`).toBeLessThanOrEqual(width);
        await expectHittable(control);
      }
    });
  }
});
