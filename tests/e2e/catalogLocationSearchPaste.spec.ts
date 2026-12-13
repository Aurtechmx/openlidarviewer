import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * tests/e2e/catalogLocationSearchPaste.spec.ts
 *
 * Pasting into the location search's Latitude field (the empty state's
 * "Search by location" disclosure).
 *
 * - A "lat, lon" pair fills both fields, and the browser's own paste is
 *   stopped so the number field does not refuse the line.
 * - "52,52", a latitude written with a decimal comma, is not a pair: the
 *   Longitude already typed stays, and the browser's own paste is left to go
 *   ahead (the event is not cancelled).
 *
 * The paste is a dispatched ClipboardEvent carrying the text, so no clipboard
 * permission is needed. A dispatched event performs no default insertion, so
 * the spec reads whether the page cancelled it rather than the field's text.
 */

/** Dispatch a paste of `text` on `field`; true when the page cancelled the browser's own paste. */
async function paste(field: Locator, text: string): Promise<boolean> {
  return field.evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    // Firefox's ClipboardEvent constructor drops `clipboardData`, so the data
    // is set on the event itself.
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }, text);
}

async function openLocationSearch(page: Page): Promise<{ lat: Locator; lon: Locator }> {
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  await page.locator('.olv-empty-formats-summary', { hasText: 'Search by location' }).click();
  const lat = page.getByRole('spinbutton', { name: 'Latitude', exact: true });
  const lon = page.getByRole('spinbutton', { name: 'Longitude', exact: true });
  await expect(lat).toBeVisible();
  return { lat, lon };
}

test('a pasted "lat, lon" pair fills both fields', async ({ page }) => {
  const { lat, lon } = await openLocationSearch(page);
  expect(await paste(lat, '39.74, -104.99')).toBe(true);
  await expect(lat).toHaveValue('39.74');
  await expect(lon).toHaveValue('-104.99');
});

test('a pasted decimal-comma latitude leaves the longitude alone', async ({ page }) => {
  const { lat, lon } = await openLocationSearch(page);
  await lon.fill('13.4');
  expect(await paste(lat, '52,52')).toBe(false);
  await expect(lon).toHaveValue('13.4');
  await expect(lat).not.toHaveValue('52');
});
