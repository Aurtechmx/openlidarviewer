import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { firePaletteAction } from './helpers';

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

/** Each note of a session document, as title and survey position to the millimetre. */
export function notesOf(json: string): Array<[string, number[]]> {
  const s = JSON.parse(json) as {
    origin: number[];
    projectFrame?: { layers: Array<{ layerId: string; sourceOrigin: number[] }> };
    annotations: Array<{ title: string; owner?: { layerId?: string; frame?: string }; localPosition: { x: number; y: number; z: number } }>;
  };
  return s.annotations.map((a) => {
    // Work that waits for its scan is local to that scan's own origin.
    const own = a.owner?.frame === 'source-local' ? s.projectFrame?.layers.find((l) => l.layerId === a.owner!.layerId) : undefined;
    const from = own?.sourceOrigin ?? s.origin;
    return [a.title, [a.localPosition.x, a.localPosition.y, a.localPosition.z].map((c, k) => Math.round((c + from[k]!) * 1e3) / 1e3)];
  });
}

/** Each note of the session that Save session writes. */
export async function savedNotes(page: Page): Promise<Array<[string, number[]]>> {
  const download = page.waitForEvent('download');
  await firePaletteAction(page, 'save session', 'Save session');
  return notesOf(readFileSync((await (await download).path())!, 'utf8'));
}
