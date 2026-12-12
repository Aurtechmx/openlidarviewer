/**
 * contourExportNote.ts
 *
 * The one note line under Contour Studio's exports that says why the last
 * export wrote nothing. The workspace places it (one per Studio, kept across a
 * purpose repaint, so a new result starts without it); the export adapter,
 * which only sees the button the user pressed, finds it from that button,
 * writes the reason, and clears it when an export starts writing again.
 *
 * A button outside the Studio (the Export tab's terrain lane, a test stub
 * without `closest`) finds no line, and the adapter writes nothing visible.
 */

/** The note line's class; it also carries the export note style. */
export const CONTOUR_EXPORT_STATUS_CLASS = 'olv-cs-export-status';

/** The Studio workspace root the line is looked up from. */
export const CONTOUR_STUDIO_ROOT_CLASS = 'olv-contour-studio-workspace';

/** The part of an element the note needs: its text and whether it shows. */
export type ContourExportNote = Pick<HTMLElement, 'textContent' | 'hidden'>;

/** The Studio note line for the pressed button, or null outside the Studio. */
export function contourExportNoteFor(btn: HTMLButtonElement): ContourExportNote | null {
  const closest = (btn as Partial<Pick<Element, 'closest'>>).closest;
  if (typeof closest !== 'function') return null;
  const root = closest.call(btn, `.${CONTOUR_STUDIO_ROOT_CLASS}`);
  return root?.querySelector<HTMLElement>(`.${CONTOUR_EXPORT_STATUS_CLASS}`) ?? null;
}

/** Show `text` on the line, or empty and hide it for null. */
export function setContourExportNote(note: ContourExportNote | null, text: string | null): void {
  if (!note) return;
  note.textContent = text ?? '';
  note.hidden = !text;
}
