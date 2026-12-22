import { expect, type Page } from '@playwright/test';

/**
 * Place a note on the scan with a real click and save it under `title`. A
 * click between two points finds nothing, so a few points near the middle of
 * the view are tried in turn.
 */
export async function placeNote(page: Page, title: string): Promise<void> {
  await page.locator('.olv-tool', { hasText: 'Annotate' }).click();
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('the scene canvas has no box');
  const editor = page.locator('.olv-anno-editor');
  await expect(async () => {
    for (const [fx, fy] of [[0.5, 0.5], [0.46, 0.46], [0.54, 0.54], [0.5, 0.42], [0.5, 0.58]]) {
      await page.mouse.click(box.x + box.width * fx!, box.y + box.height * fy!);
      if (await editor.waitFor({ state: 'visible', timeout: 1_000 }).then(() => true, () => false)) return;
    }
    throw new Error('no click found a point of the scan');
  }).toPass({ timeout: 30_000 });
  await page.locator('.olv-anno-editor-title').fill(title);
  await page.locator('.olv-anno-editor-save').click();
  await expect(editor).toBeHidden();
  await expect(noteRow(page, title)).toHaveCount(1);
}

/** The row of the note called `title` in the Annotate panel. */
export const noteRow = (page: Page, title: string) =>
  page.locator('.olv-anno-panel .olv-ap-row', { has: page.locator('.olv-ap-name', { hasText: title }) });
