/**
 * Every interactive control explains itself on hover and on keyboard focus
 * (the maintainer requirement behind lint:control-explanations). Two
 * mechanisms carry this: the native `title` attribute (toolbar, most panel
 * buttons) and the shared `[data-tip]` glass tooltip. The visible tip for the
 * latter is rendered by ONE top-level layer (src/ui/tipLayer.ts), appended to
 * `document.body` and positioned from the hovered/focused control's own
 * `getBoundingClientRect()` — not a per-control `::after` pseudo-element,
 * which broke for any control in a lower stacking context than a sibling
 * panel (a live check found the header theme toggle's tip clipped/covered
 * under `.olv-right-rail`, z-index: 15, no matter what z-index the
 * pseudo-element itself carried). The control still wires an
 * `aria-describedby` text node (src/ui/dom.ts), unchanged by that move. This
 * spec exercises one representative control from each mechanism, plus a
 * color-by chip once a scan is loaded, rather than re-testing every control
 * the unit-level lint already guards.
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { suppressOnboardingTour, dropTinyLas } from './helpers';

const FIXTURE = fileURLToPath(new URL('../fixtures/multichunk.laz', import.meta.url));

test.describe('control explanations', () => {
  test('the theme toggle (data-tip) explains itself on hover, on focus, and hides on Escape', async ({ page }) => {
    // Without this, the onboarding tour's full-screen overlay can pop over
    // the toggle mid-test and steal :hover from underneath it (real cursor
    // position is over the overlay's topmost box, not the button beneath).
    await suppressOnboardingTour(page);
    await page.goto('/');
    const toggle = page.locator('.olv-theme-toggle');
    await expect(toggle).toBeVisible();

    const tip = await toggle.getAttribute('data-tip');
    expect(tip, 'the toggle carries a data-tip explanation').toBeTruthy();
    const describedBy = await toggle.getAttribute('aria-describedby');
    expect(describedBy, 'the toggle points assistive tech at a description').toBeTruthy();
    const desc = page.locator(`#${describedBy}`);
    await expect(desc).toHaveText(tip ?? '');

    const tipLayer = page.locator('.olv-tip-layer');

    // Hover shows the floating tip layer, with the same text as the hidden
    // description. Layout can still be settling right after a fresh load
    // (banner/icon transitions), which can nudge the toggle out from under
    // the cursor a moment after the first `hover()` — re-issuing it inside
    // the retry loop recovers instead of failing on that one race.
    await expect(async () => {
      await toggle.hover();
      await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/);
    }).toPass();
    await expect(tipLayer).toHaveText(tip ?? '');

    // Move away, then reach the same control by keyboard only.
    await page.mouse.move(0, 0);
    await toggle.focus();
    await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/);

    // Escape dismisses it without moving focus away.
    await page.keyboard.press('Escape');
    await expect(tipLayer).not.toHaveClass(/olv-tip-layer--visible/);
  });

  test('a header control next to the right rail shows its tip fully inside the viewport, on desktop and at 320px', async ({ page }) => {
    test.slow();
    await suppressOnboardingTour(page);
    await page.goto('/');
    await dropTinyLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    // The right rail (Scan Intelligence / Streaming) only mounts once a scan
    // is loaded — the theme toggle sits in the header right next to it,
    // which is exactly the control the live check found clipped.
    await expect(page.locator('.olv-right-rail')).toBeVisible();

    const toggle = page.locator('.olv-theme-toggle');
    const tipLayer = page.locator('.olv-tip-layer');

    for (const viewport of [{ width: 1280, height: 860 }, { width: 320, height: 700 }]) {
      await page.setViewportSize(viewport);
      await page.mouse.move(0, 0);
      await expect(async () => {
        await toggle.hover();
        await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/);
      }).toPass();

      const box = await tipLayer.boundingBox();
      expect(box, `tip has a bounding box at ${viewport.width}px`).toBeTruthy();
      if (!box) continue;
      expect(box.x, `tip left edge inside the ${viewport.width}px viewport`).toBeGreaterThanOrEqual(0);
      expect(box.y, `tip top edge inside the ${viewport.width}px viewport`).toBeGreaterThanOrEqual(0);
      expect(
        box.x + box.width,
        `tip right edge inside the ${viewport.width}px viewport`,
      ).toBeLessThanOrEqual(viewport.width);
      expect(
        box.y + box.height,
        `tip bottom edge inside the ${viewport.width}px viewport`,
      ).toBeLessThanOrEqual(viewport.height);

      // The tip layer must actually be the topmost paint at its own center —
      // not a panel sitting above it in a different stacking context, which
      // is exactly the bug this whole mechanism replaced. The layer takes no
      // pointer input, so it is made hittable for this one look.
      const centerX = box.x + box.width / 2;
      const centerY = box.y + box.height / 2;
      const topmostIsTip = await page.evaluate(
        ([x, y]) => {
          const layer = document.querySelector<HTMLElement>('.olv-tip-layer')!;
          layer.style.pointerEvents = 'auto';
          const top = document.elementFromPoint(x, y)?.closest('.olv-tip-layer') != null;
          layer.style.pointerEvents = '';
          return top;
        },
        [centerX, centerY] as const,
      );
      expect(topmostIsTip, `the tip layer paints on top at ${viewport.width}px, not a panel`).toBe(true);

      await page.keyboard.press('Escape');
      await expect(tipLayer).not.toHaveClass(/olv-tip-layer--visible/);
    }
  });

  test('a control under the tip of a focused control takes the first click', async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1280, height: 800 });
    await suppressOnboardingTour(page);
    await page.goto('/');
    await dropTinyLas(page);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 20_000 });
    await page.mouse.move(640, 400);

    // Tab to the first control whose tip covers another button.
    let at: { x: number; y: number } | null = null;
    for (let i = 0; i < 60 && !at; i++) {
      await page.keyboard.press('Tab');
      at = await page.evaluate(() => {
        const from = document.activeElement;
        const tip = document.querySelector('.olv-tip-layer--visible')?.getBoundingClientRect();
        if (!from || !tip) return null;
        for (let x = tip.left + 4; x < tip.right - 3; x += 8) {
          for (let y = tip.top + 3; y < tip.bottom - 2; y += 4) {
            const below = document.elementsFromPoint(x, y).find((e) => !e.closest('.olv-tip-layer'))?.closest('button');
            if (!below || below.disabled || below.contains(from) || from.contains(below)) continue;
            below.addEventListener('click', (e) => { e.stopImmediatePropagation(); below.dataset.clicked = 'yes'; }, { capture: true, once: true });
            return { x, y };
          }
        }
        return null;
      });
    }
    expect(at, 'a tip that covers another button').not.toBeNull();
    await expect(page.locator('.olv-tip-layer')).toHaveClass(/olv-tip-layer--visible/);
    await page.mouse.click(at!.x, at!.y);
    await expect(page.locator('button[data-clicked="yes"]')).toHaveCount(1);
  });

  test('the toolbar and a color-mode chip explain themselves via the native title attribute, once a scan is loaded', async ({ page }) => {
    test.slow();
    await page.goto('/');
    await page.locator('.olv-file-input').first().setInputFiles(FIXTURE);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });

    const frame = page.getByRole('button', { name: 'Frame all', exact: true }).and(page.locator('.olv-tool'));
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('title', /./);

    const heightChip = page.locator('.olv-chip', { hasText: 'Height' }).first();
    await expect(heightChip).toBeVisible();
    await expect(heightChip).toHaveAttribute('title', /./);
  });

  test('a title-only control gets the styled tip on hover without a native double, and on keyboard focus', async ({ page }) => {
    test.slow();
    await suppressOnboardingTour(page);
    await page.goto('/');
    await page.locator('.olv-file-input').first().setInputFiles(FIXTURE);
    await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 60_000 });

    const frame = page.getByRole('button', { name: 'Frame all', exact: true }).and(page.locator('.olv-tool'));
    await expect(frame).toBeVisible();
    const title = await frame.getAttribute('title');
    expect(title, 'Frame carries a native title').toBeTruthy();
    expect(await frame.getAttribute('data-tip'), 'Frame has no data-tip of its own').toBeNull();

    const tipLayer = page.locator('.olv-tip-layer');
    // The toolbar is still filling in after the scan loads, so Frame can slide
    // out from under a pointer aimed at its first box, leaving the pointer over
    // its neighbour (Oblique), whose tip is then correctly shown. Firefox
    // headful under Xvfb also resyncs the pointer to the real, parked X cursor
    // now and then. A visible layer alone therefore proves nothing about
    // Frame: wait on Frame's own text in the layer and its lifted title,
    // re-aiming at Frame's current box on every attempt and nudging inside it
    // so the pointer keeps moving on target.
    await expect(async () => {
      const box = await frame.boundingBox();
      if (!box) throw new Error('Frame has no box yet');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x - 2, y);
      await page.mouse.move(x, y);
      await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/, { timeout: 1000 });
      await expect(tipLayer).toHaveText(title ?? '', { timeout: 1000 });
      // Lifted while the styled tip shows, so the browser's own tooltip can't double it.
      await expect(frame).not.toHaveAttribute('title', /./, { timeout: 1000 });
    }).toPass();

    await page.mouse.move(0, 0);
    await expect(tipLayer).not.toHaveClass(/olv-tip-layer--visible/);
    await expect(frame).toHaveAttribute('title', title ?? '');

    await frame.focus();
    await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/);
    await expect(tipLayer).toHaveText(title ?? '');
    await expect(frame).toHaveAttribute('title', title ?? '');
  });

  test('the header Guide link explains itself with a styled tip', async ({ page }) => {
    await suppressOnboardingTour(page);
    await page.goto('/');
    // Guide lives in the About menu; open it so the link has a box.
    await page.locator('.olv-about-summary').click();
    const guide = page.locator('a.olv-about-link', { hasText: 'Guide' });
    await expect(guide).toHaveAttribute('data-tip', /./);
    const guideTip = (await guide.getAttribute('data-tip')) ?? '';
    const tipLayer = page.locator('.olv-tip-layer');
    // The header's right cluster is right-aligned and still growing after
    // load: the Speed/Quality control mounts left of GitHub once the viewer
    // is up, which slides Guide (and the theme toggle beside it) leftward.
    // A pointer parked on Guide's old spot then sits over the theme toggle,
    // so the tip correctly shows the toggle's text. Wait on the real signal
    // (the Guide text in the layer), re-aiming at Guide's current box each
    // attempt and nudging inside it so the pointer keeps moving on target.
    await expect(async () => {
      const box = await guide.boundingBox();
      if (!box) throw new Error('Guide link has no box yet');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x - 2, y);
      await page.mouse.move(x, y);
      await expect(tipLayer).toHaveClass(/olv-tip-layer--visible/, { timeout: 1000 });
      await expect(tipLayer).toHaveText(guideTip, { timeout: 1000 });
    }).toPass();
  });
});
