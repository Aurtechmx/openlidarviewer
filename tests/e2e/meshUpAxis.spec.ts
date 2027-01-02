import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dropBytes } from './geomFixtures';
import { bringPhoneToastForward, gotoSettled, openToolPage, reloadSettled, showWorkspaceMode, waitForLoadIdle } from './helpers';

/**
 * A PLY with no coordinate system does not state which axis is up. A room
 * written Z up is read Z up from its points: heights, navigation and the
 * panels follow it, the notice says so, the axis can be changed under
 * Coordinate system, and a saved session brings the choice back.
 */

interface Seam {
  setMeasureKind(k: string): void;
  placeMeasurementPoint(p: { x: number; y: number; z: number }): void;
  getMeasurementCount(): number;
  sceneUp(): { world: number[]; camera: number[] };
}

/** A 6 x 8 m room, 2.8 m high, turned 30 degrees, written with Z or with Y as its height. */
function roomPly(up: 'y' | 'z'): Uint8Array {
  const rows: string[] = [];
  const put = (x: number, y: number, z: number): void => {
    const e = (x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6)).toFixed(3);
    const n = (x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6)).toFixed(3);
    rows.push(up === 'z' ? `${e} ${n} ${z.toFixed(3)}` : `${e} ${z.toFixed(3)} ${(-Number(n)).toFixed(3)}`);
  };
  for (let x = 0; x <= 6; x += 0.1) for (let y = 0; y <= 8; y += 0.1) { put(x, y, 0); put(x, y, 2.8); }
  for (let z = 0; z <= 2.8; z += 0.1) {
    for (let x = 0; x <= 6; x += 0.1) { put(x, 0, z); put(x, 8, z); }
    for (let y = 0; y <= 8; y += 0.1) { put(0, y, z); put(6, y, z); }
  }
  return new TextEncoder().encode(`ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${rows.join('\n')}\n`);
}

const upAxis = (page: Page) => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__.sceneUp());
const Z_UP = { world: [0, 0, 1], camera: [0, 0, 1] };
const Y_UP = { world: [0, 1, 0], camera: [0, 1, 0] };

async function open(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  await dropBytes(page, bytes, name);
  await expect(page.locator('.olv-layer', { hasText: name })).toHaveCount(1, { timeout: 30_000 });
  await waitForLoadIdle(page);
}

/** A height between two points 2 m apart in Y and 2.5 m apart in Z. */
async function measureHeight(page: Page): Promise<void> {
  await openToolPage(page, 'Measure');
  await page.evaluate(() => {
    const a = (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__;
    a.setMeasureKind('height');
    a.placeMeasurementPoint({ x: 1, y: 1, z: 0.25 });
    a.placeMeasurementPoint({ x: 1, y: 3, z: 2.75 });
  });
}

async function heightIs(page: Page, value: RegExp): Promise<void> {
  await openToolPage(page, 'Measure');
  await expect(page.locator('.olv-mp-value')).toHaveText(value);
}

/** Press Save session and read the file. The press and the file have their own time, and a missing file names what the page shows. */
async function savedSession(page: Page): Promise<string> {
  await openToolPage(page, 'Measure');
  const file = page.waitForEvent('download', { timeout: 60_000 }).catch(() => null);
  await page.evaluate(() => {
    const got: string[] = ((window as unknown as { __pressed: string[] }).__pressed = []);
    for (const type of ['pointerdown', 'pointerup', 'click', 'blur']) {
      document.addEventListener(type, (e) => got.push(`${type} ${(e.target as Element).tagName} ${((e.target as Element).textContent ?? '').slice(0, 24)}`), true);
    }
  });
  await page.locator('.olv-mp-action', { hasText: 'Save session' }).click({ timeout: 20_000 });
  const download = await file;
  const shown = download ? [] : await page.locator('[role="status"], [role="alert"], [role="dialog"], .olv-toast').allInnerTexts();
  const pressed = download ? [] : await page.evaluate(() => (window as unknown as { __pressed: string[] }).__pressed);
  expect(download, `no session file; the page got: ${pressed.join(', ')}; it shows: ${shown.filter(Boolean).join(' | ')}`).not.toBeNull();
  return readFileSync((await download!.path())!, 'utf8');
}

async function axisPicker(page: Page) {
  await showWorkspaceMode(page, 'data');
  const crs = page.locator('summary', { hasText: 'Coordinate system' }).first();
  if (!(await crs.evaluate((s) => (s.parentElement as HTMLDetailsElement).open))) await crs.click();
  return page.getByRole('combobox', { name: 'Up axis' });
}

test('a Z-up room with no coordinate system is measured along Z, and the axis can be changed and saved', async ({ page }) => {
  test.slow();
  const room = roomPly('z');
  await gotoSettled(page, '/?test=1');
  await open(page, room, 'room.ply');
  const notice = page.getByRole('status').filter({ hasText: 'Up axis read from the points: Z.' });
  await expect(notice.getByRole('button', { name: 'Use Y up' })).toBeVisible();
  expect(await upAxis(page)).toEqual(Z_UP);
  await measureHeight(page);
  await heightIs(page, /^2\.5/);

  await (await axisPicker(page)).selectOption('y');
  await expect.poll(() => upAxis(page)).toEqual(Y_UP);
  await heightIs(page, /^2(\.0+)?\b/);
  await expect(await axisPicker(page)).toHaveValue('y');

  const text = await savedSession(page);
  expect(JSON.parse(text)).toMatchObject({ upFrame: { axis: 'y', basis: 'chosen' }, upChoices: [{ axis: 'y' }] });

  await reloadSettled(page);
  await open(page, room, 'room.ply');
  expect(await upAxis(page)).toEqual(Z_UP);
  await dropBytes(page, new TextEncoder().encode(text), 'room.olvsession');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __OLV_TEST_API__: Seam }).__OLV_TEST_API__.getMeasurementCount()), { timeout: 20_000 }).toBe(1);
  await expect.poll(() => upAxis(page)).toEqual(Y_UP);
  await heightIs(page, /^2(\.0+)?\b/);

  // Back to what the points show.
  await (await axisPicker(page)).selectOption('');
  await expect.poll(() => upAxis(page)).toEqual(Z_UP);
  await heightIs(page, /^2\.5/);
});

test('the space report of a room is measured again when its up axis changes', async ({ page }) => {
  test.slow();
  await gotoSettled(page, '/?test=1');
  await open(page, roomPly('z'), 'room.ply');
  const figures = () => page.locator('.olv-object-panel .olv-object-body').evaluate((e) => e.textContent ?? '');
  const height = async () => /Dimensions \(L×W×H\)[\d.]+ × [\d.]+ × ([\d.]+)/.exec(await figures())?.[1];
  await expect.poll(height, { timeout: 20_000 }).toBe('2.80');
  const read = await figures();
  await (await axisPicker(page)).selectOption('y');
  await expect.poll(height, { timeout: 20_000 }).toBe('9.93');
  await (await axisPicker(page)).selectOption('');
  await expect.poll(figures, { timeout: 20_000 }).toBe(read);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the up axis notice shows alone, with its one button', async ({ page }) => {
    await gotoSettled(page, '/?test=1');
    await open(page, roomPly('z'), 'room.ply');
    await bringPhoneToastForward(page);
    const toast = page.locator('.olv-lasso-toast.olv-visible');
    await expect(toast).toContainText('Up axis read from the points: Z.');
    await expect(toast).not.toContainText('ready');
    await expect(toast.locator('.olv-lasso-toast-action')).toHaveText(['Use Y up']);
  });
});

test('a Y-up room opens Y up, and the notice offers Z', async ({ page }) => {
  await gotoSettled(page, '/?test=1');
  await open(page, roomPly('y'), 'room-y.ply');
  const notice = page.getByRole('status').filter({ hasText: 'Up axis read from the points: Y.' });
  await expect(notice.getByRole('button', { name: 'Use Z up' })).toBeVisible();
  expect(await upAxis(page)).toEqual(Y_UP);
  const picker = await axisPicker(page);
  await expect(picker).toHaveValue('');
  await expect(page.locator('.olv-crs-up option').first()).toHaveText('From the points: Y up');

  // The section is drawn again by the pick, and the menu keeps the keyboard.
  await picker.focus();
  await picker.selectOption('z');
  await expect.poll(() => upAxis(page)).toEqual(Z_UP);
  await expect(picker).toHaveValue('z');
  await expect(picker).toBeFocused();
});
