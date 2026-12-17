/**
 * sessionStyle.ts: the sheet style chosen on this device.
 *
 * Shared by every drawn export (map sheet, contour SVG and PNG, profile sheet
 * and section image, the text reports, the floor plan and the Studio image
 * card), so one choice styles them all. The choice is kept in device storage
 * beside the remembered company details (safeStorage.ts), and a session file
 * records the style shown when it was saved. Light until the user picks
 * another; a stored value that is not one of the three styles reads as Light.
 * Opening a session shows its style for the page without changing the stored
 * choice. When storage is blocked or full the choice holds for the page only.
 */
import { storageGet, storageSet } from '../../ui/safeStorage';

export type SheetStyleChoice = 'light' | 'dark' | 'classic';

/** The device-storage key of the chosen style. */
export const SHEET_STYLE_KEY = 'olv.deliverable.sheetStyle:v1';

/** Whether `v` is one of the three styles. */
export const isChoice = (v: unknown): v is SheetStyleChoice => v === 'light' || v === 'dark' || v === 'classic';

let current: SheetStyleChoice | null = null;
const listeners = new Set<(style: SheetStyleChoice) => void>();

/** The style the next drawn export uses. */
export function sheetStyle(): SheetStyleChoice {
  if (current === null) {
    const stored = storageGet(SHEET_STYLE_KEY);
    current = isChoice(stored) ? stored : 'light';
  }
  return current;
}

/** Remember the style the user chose and tell every style control on the page. */
export function setSheetStyle(style: SheetStyleChoice): void {
  if (!isChoice(style) || style === sheetStyle()) return;
  current = style;
  storageSet(SHEET_STYLE_KEY, style);
  for (const fn of [...listeners]) fn(style);
}

/** Show the style a session file carries. The style remembered on this device stays as it was. */
export function restoreSheetStyle(style: SheetStyleChoice): void {
  if (!isChoice(style) || style === sheetStyle()) return;
  current = style;
  for (const fn of [...listeners]) fn(style);
}

/** Call `fn` whenever the style changes. Returns the unsubscribe function. */
export function onSheetStyleChange(fn: (style: SheetStyleChoice) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
