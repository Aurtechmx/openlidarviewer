/**
 * exportRefusalNote.ts: a profile sheet export that is refused says why,
 * beside the control that was pressed.
 *
 * The sheet flow throws a ProfileExportRefusal when the export cannot be made
 * (the scan closed, open twice, a depth frame). Its message is a sentence the
 * user can act on, so it is shown, not logged. It is told apart by its name,
 * as the Results list does, so the panels need not load the flow's chunk to
 * recognise it.
 */
import { el } from './dom';

/** The refusal's sentence, or null when `err` is a failure rather than a refusal. */
export function exportRefusalText(err: unknown): string | null {
  return err instanceof Error && err.name === 'ProfileExportRefusal' && err.message ? err.message : null;
}

/**
 * An empty polite line, placed under an export control. Empty, it has no
 * class and takes no room; it is in the page from the start so a screen
 * reader hears the refusal when it is written.
 */
export function exportRefusalNote(): HTMLElement {
  const note = el('div');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  return note;
}

/** Write `text` on the line, in the panel's caveat style, or clear it with null. */
export function setExportRefusalNote(note: HTMLElement | undefined, text: string | null): void {
  if (!note) return;
  note.className = text ? 'olv-mp-chart-caveat' : '';
  note.textContent = text ?? '';
}
