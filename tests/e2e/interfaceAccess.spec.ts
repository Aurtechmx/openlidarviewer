import { test, expect, type Page } from '@playwright/test';
import { dropDenseGridPly, dropTerrainAccessUtmLas, expectHittable, showWorkspaceMode } from './helpers';

/**
 * Layout and accessibility checks for the start screen and the workspace:
 * one main landmark, named layer boxes, a 24 px Saved views summary, a hidden
 * toast that keeps no focusable action, the sample button showing its size on
 * a narrow phone, and header controls a landscape phone can reach. Then the
 * keyboard: viewer keys wait behind an open dialog, Space on a button presses
 * the button, a held V saves one view, the palette runs the row it shows, a
 * saved view rename keeps the next click, the recorder settings name their
 * controls, the tour card fits a phone, and the note fields' placeholders
 * are readable.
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
      // Both boxes read in one frame, once the panel layout has settled.
      await expect.poll(() => page.evaluate(() => {
        const s = [...document.querySelectorAll('summary.olv-section-summary')].find((e) => e.textContent!.includes('Saved views'))!;
        const n = document.querySelector('.olv-di-story-link')!;
        return n.getBoundingClientRect().top - s.getBoundingClientRect().bottom;
      })).toBeGreaterThanOrEqual(-0.5);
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
  // The viewport is set when the page is made: Firefox does not resize a page that emulates a phone.
  for (const [width, height] of [[568, 320], [844, 390]] as const) {
    test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test(`the scan status strip leaves the header reachable at ${width}x${height}`, async ({ page }) => {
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
    });
  }
});

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const markers = (page: Page): Promise<number> => page.locator('g.olv-anno-marker').count();

/** Open the dense grid with Annotate on. */
async function openAnnotate(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await dropDenseGridPly(page);
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
  await page.locator('.olv-tool', { hasText: 'Annotate' }).click();
  await showWorkspaceMode(page, 'work');
}

/** Click near the canvas centre until the annotation editor opens. */
async function openEditor(page: Page): Promise<void> {
  const box = (await page.locator('canvas').first().boundingBox())!;
  const editor = page.locator('.olv-anno-editor');
  for (const [x, y] of [[0.5, 0.5], [0.46, 0.46], [0.54, 0.54], [0.5, 0.42], [0.5, 0.58]]) {
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    try {
      await expect(editor).toBeVisible({ timeout: 2_000 });
      return;
    } catch {
      // missed the grid; try the next point
    }
  }
  throw new Error('no canvas point opened the annotation editor');
}

test.describe('keyboard', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('viewer keys wait behind the command palette and the shortcut sheet', async ({ page }) => {
    await openAnnotate(page);
    await openEditor(page);
    await page.locator('.olv-anno-editor-title').fill('Kept');
    await page.locator('.olv-anno-editor-save').click();
    await expect.poll(() => markers(page)).toBe(1);

    await page.keyboard.press(`${MOD}+k`);
    const close = page.getByRole('button', { name: 'Close command palette' });
    await expect(close).toBeVisible();
    await close.focus();
    const toast = page.locator('.olv-lasso-toast');
    for (const key of ['Delete', 'Backspace', `${MOD}+z`, `${MOD}+y`, `${MOD}+Shift+z`, 'l', 'v', 't', 'b']) {
      await page.keyboard.press(key);
    }
    await page.waitForTimeout(300);
    expect(await markers(page)).toBe(1);
    await expect(close).toBeFocused();
    await expect(page.locator('.olv-view-row')).toHaveCount(0);
    await expect(toast).not.toContainText(/Lasso volume|Camera ·|Reference plane on/);
    // Typing in the palette search still types.
    await page.getByRole('combobox', { name: 'Search commands' }).focus();
    await page.keyboard.type('lv');
    await expect(page.getByRole('combobox', { name: 'Search commands' })).toHaveValue('lv');
    await page.keyboard.press('Escape');
    await expect(close).toBeHidden();

    // With the palette closed, one Delete and one undo each act once.
    await page.locator('.olv-anno-marker').first().click({ force: true }).catch(() => {});
    await page.keyboard.press('Escape');
    await page.mouse.move(5, 400);
    await page.locator('body').focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => markers(page)).toBe(0);
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(() => markers(page)).toBe(1);

    // The shortcut sheet: T and B on a focused row change nothing behind it.
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    const sheetRow = page.locator('.olv-shortcuts-row').first();
    await expect(sheetRow).toBeVisible();
    await sheetRow.focus();
    await page.keyboard.press('t');
    await page.keyboard.press('b');
    await page.waitForTimeout(300);
    await expect(toast).not.toContainText(/Camera ·|Reference plane on/);
    await expect(page.getByRole('dialog').filter({ has: sheetRow })).toBeVisible();
  });

  test('Space on a focused Save button saves once; a Space hold on the scene still moves the view', async ({ page }) => {
    await openAnnotate(page);
    await openEditor(page);
    await page.locator('.olv-anno-editor-title').fill('Space');
    await page.locator('.olv-anno-editor-save').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.olv-anno-editor')).toBeHidden();
    await expect.poll(() => markers(page)).toBe(1);
    await page.waitForTimeout(300);
    expect(await markers(page)).toBe(1);

    const move = page.locator('.olv-ati-move');
    await expect(move).toBeVisible();
    await page.locator('body').focus();
    await page.keyboard.down('Space');
    await expect(move).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.up('Space');
    await expect(move).toHaveAttribute('aria-pressed', 'false');
  });

  test('a held V saves one saved view', async ({ page }) => {
    await page.goto('/?test=1');
    await dropTerrainAccessUtmLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 30_000 });
    await page.locator('body').focus();
    await page.keyboard.down('v');
    for (let i = 0; i < 5; i++) await page.dispatchEvent('body', 'keydown', { key: 'v', code: 'KeyV', repeat: true });
    await page.keyboard.up('v');
    await page.waitForTimeout(300);
    await expect(page.locator('.olv-view-row')).toHaveCount(1);
  });

  test('the palette runs the row it shows after a filter, and an exact title comes first', async ({ page }) => {
    await openScan(page);
    await page.keyboard.press(`${MOD}+k`);
    const input = page.getByRole('combobox', { name: 'Search commands' });
    await expect(input).toBeFocused();
    for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.type('save view');
    const state = await page.evaluate(() => {
      const list = document.querySelector('.olv-palette-list')!.getBoundingClientRect();
      const active = document.querySelector('.olv-palette-row-active')!;
      const r = active.getBoundingClientRect();
      return {
        visible: r.top >= list.top - 1 && r.bottom <= list.bottom + 1,
        id: active.id,
        activedescendant: document.querySelector('.olv-palette-input')!.getAttribute('aria-activedescendant'),
        title: active.querySelector('.olv-palette-row-title')!.textContent,
      };
    });
    expect(state.visible).toBe(true);
    expect(state.activedescendant).toBe(state.id);
    expect(state.title).toBe('Save current view');

    for (const typed of ['Measure', 'Annotate', 'Clip box', 'Go to Contours']) {
      await input.fill(typed);
      await expect(page.locator('.olv-palette-row-active .olv-palette-row-title')).toHaveText(typed);
    }
  });

  test('renaming a saved view keeps the next click on Delete and Go', async ({ page }) => {
    await openScan(page);
    await page.locator('body').focus();
    await page.keyboard.press('v');
    await page.keyboard.press('v');
    await page.keyboard.press('v');
    await expect(page.locator('.olv-view-row')).toHaveCount(3);
    await page.evaluate(() => { (document.querySelector('.olv-views')!.closest('details') as HTMLDetailsElement).open = true; });
    const names = page.locator('.olv-view-name');
    await names.nth(0).fill('Bench 1');
    await page.locator('.olv-view-row').nth(1).locator('.olv-layer-x').click();
    await expect(page.locator('.olv-view-row')).toHaveCount(2);
    await expect(names.nth(0)).toHaveValue('Bench 1');
    await expect(page.getByRole('button', { name: 'Go to Bench 1' })).toHaveCount(1);

    await names.nth(0).fill('Bench 2');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Go to Bench 2' })).toBeFocused();
    await names.nth(1).fill('Kept');
    await page.locator('.olv-view-row').nth(0).locator('.olv-view-go').click();
    await expect(page.getByRole('button', { name: 'Go to Kept' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Go to Bench 2' })).toHaveCount(1);
  });
});

test.describe('workflow recorder settings', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('controls are named and a chosen option keeps the focus', async ({ page }) => {
    await page.goto('/?test=1');
    await page.keyboard.press(`${MOD}+k`);
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Workflow recorder settings');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /workflow/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Loop replay' })).toHaveCount(1);
    const shortcut = dialog.getByRole('button', { name: /^Workflow shortcut: / });
    await expect(shortcut).toHaveCount(1);
    await expect(shortcut).toHaveAccessibleDescription(/press a key combo/);
    const compact = dialog.getByRole('button', { name: 'Compact' });
    await compact.focus();
    await page.keyboard.press('Enter');
    await expect(compact).toHaveAttribute('aria-pressed', 'true');
    await expect(compact).toBeFocused();
    await compact.click();
    await expect(compact).toBeFocused();
    await expect(page.locator('.olv-tip-layer--visible')).toHaveCount(0);
  });
});

test.describe('tour on a phone', { tag: '@touch' }, () => {
  // The viewport is set when the page is made: Firefox does not resize a page that emulates a phone.
  for (const [width, height] of [[320, 568], [568, 320], [390, 844]] as const) {
    test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
    test(`Next and Skip stay on screen and answer a tap at ${width}x${height}`, async ({ page }) => {
      await page.goto('/?test=1');
      await page.getByRole('button', { name: /Take the tour/i }).first().tap();
      const card = page.locator('.olv-tour-card:not(.olv-hidden)');
      await expect(card).toBeVisible();
      for (let step = 0; step < 2; step++) {
        for (const name of [/^(Next|Done)$/, /Skip tour/]) {
          const b = card.getByRole('button', { name });
          await expect(b).toBeInViewport({ ratio: 1 });
          await expectHittable(b);
        }
        const box = (await card.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
        if (step === 0) await card.getByRole('button', { name: /^Next$/ }).tap();
      }
      await card.getByRole('button', { name: /Skip tour/ }).tap();
      await expect(page.locator('.olv-tour-root')).toHaveClass(/olv-hidden/);
    });
    });
  }
});

test.describe('annotation note fields', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('placeholders reach 4.5:1 in every theme', async ({ page }) => {
    await openAnnotate(page);
    await openEditor(page);
    const ratios: Record<string, number> = {};
    for (let i = 0; i < 3; i++) {
      const r = await page.evaluate(() => {
        const lum = (rgb: number[]): number => {
          const [R, G, B] = rgb.map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * R + 0.7152 * G + 0.0722 * B;
        };
        const parse = (s: string): number[] => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const theme = document.querySelector('.olv-theme-toggle')!.getAttribute('aria-label') ?? '';
        const out: Record<string, number> = {};
        for (const sel of ['.olv-anno-editor-title', '.olv-anno-editor-note']) {
          const field = document.querySelector(sel)!;
          const fg = parse(getComputedStyle(field, '::placeholder').color);
          // Composite the backgrounds from the first opaque ancestor up to the field.
          const layers: Array<{ rgb: number[]; a: number }> = [];
          for (let node: Element | null = field; node; node = node.parentElement) {
            const c = getComputedStyle(node).backgroundColor;
            const m = (c.match(/[\d.]+/g) ?? []).map(Number);
            const a = m.length > 3 ? m[3]! : 1;
            if (a > 0) layers.push({ rgb: m.slice(0, 3), a });
            if (a >= 1) break;
          }
          let bg = [0, 0, 0];
          for (const l of layers.reverse()) bg = bg.map((v, k) => v * (1 - l.a) + l.rgb[k]! * l.a);
          const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
          out[`${theme} ${sel}`] = (hi + 0.05) / (lo + 0.05);
        }
        return out;
      });
      Object.assign(ratios, r);
      await page.locator('.olv-theme-toggle').click();
    }
    expect(Object.keys(ratios)).toHaveLength(6);
    for (const [k, v] of Object.entries(ratios)) expect(v, k).toBeGreaterThanOrEqual(4.5);
  });
});
