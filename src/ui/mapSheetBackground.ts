/**
 * mapSheetBackground.ts: the map sheet dialog's Background choice. Only the
 * Light sheet has a white page, so the choice is disabled, and says why, while
 * the dialog's Sheet style is Dark or Classic.
 */
import type { SheetBackground } from '../export/sheetKit/tokens';
import { BACKGROUND_OPTIONS } from '../render/measure/mapSheetExportOptions';

const LIGHT_ONLY = 'The Light style only. Dark is a dark page, and Classic is already white with lines only.';

/** The Background select for the sheet whose style `styleSelect` picks, opened on `kept`. */
export function mapSheetBackground(styleSelect: HTMLSelectElement, kept: SheetBackground): HTMLSelectElement {
  const select = document.createElement('select');
  select.className = 'olv-modal-input';
  for (const opt of BACKGROUND_OPTIONS) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === kept) o.selected = true;
    select.append(o);
  }
  const sync = (): void => {
    select.disabled = styleSelect.value === 'dark' || styleSelect.value === 'classic';
    select.title = select.disabled ? LIGHT_ONLY : '';
  };
  styleSelect.addEventListener('change', sync);
  sync();
  return select;
}
