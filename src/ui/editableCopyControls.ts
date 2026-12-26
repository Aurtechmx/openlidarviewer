/**
 * editableCopyControls.ts: the button that opens an editable copy of the clip
 * of a streamed scan, and the note shown while such a copy is held only in
 * memory. The Classes page and the Export panel place them; the host
 * (`app/editableCopyHost.ts`) decides when they apply.
 */
import { clipOn } from '../render/clip/clipScope';
import { el } from './dom';

/** What the controls ask of the app. */
export interface EditableCopyHost {
  /** Whether the open scan can be copied: a streamed COPC scan open on its own. */
  offered(): boolean;
  open(): void;
  /** The scan the active copy was made from while the copy is unsaved, else null. */
  unsaved(): string | null;
  /** Whether an export holds every point of the active copy. */
  exported?(): boolean;
  /** Told that an export wrote `points` points of the active scan. */
  noteExport?(points: number): void;
  /** Download the active copy as it was opened. */
  save(): void;
}

/** A control and the call that brings it in line with the open scan. */
export interface EditableCopyControl {
  readonly element: HTMLElement;
  refresh(): void;
}

/** The button with one line saying what it needs or does. */
export function editableCopyOffer(host: EditableCopyHost): EditableCopyControl {
  const button = el('button', { className: 'olv-chip olv-copy-open', type: 'button', text: 'Open editable copy', tip: 'Reads every point inside the clip box and opens them as a loaded scan in place of the open one. The source file is not changed.' });
  button.addEventListener('click', () => host.open());
  const hint = el('span', { className: 'olv-export-fullres-hint olv-copy-hint' });
  const element = el('div', { className: 'olv-export-fullres olv-copy-offer' }, [button, hint]);
  const refresh = (): void => {
    element.classList.toggle('olv-hidden', !host.offered());
    hint.textContent = clipOn() === 'keep-inside'
      ? 'Opens the points inside the clip box as a loaded scan whose classes can be edited.'
      : 'Needs a Keep inside clip box.';
  };
  refresh();
  return { element, refresh };
}

/**
 * The note for a copy that has not been saved, with Save copy. The note goes
 * when the copy is saved, and `returnFocus` takes the keyboard focus it held.
 */
export function unsavedCopyControl(host: EditableCopyHost, returnFocus?: () => void): EditableCopyControl {
  const text = el('p', { className: 'olv-export-fullres-hint' });
  const button = el('button', { className: 'olv-chip olv-copy-save', type: 'button', text: 'Save copy', tip: 'Downloads the copy as it was opened, without later class edits.' });
  button.addEventListener('click', () => host.save());
  const element = el('div', { className: 'olv-cl-streamnote olv-copy-unsaved' }, [text, button]);
  element.setAttribute('role', 'note');
  const refresh = (): void => {
    const of = host.unsaved();
    const held = of === null && element.contains(document.activeElement);
    element.classList.toggle('olv-hidden', of === null);
    text.textContent = of === null ? '' : host.exported?.()
      ? `This scan is a copy of a clip of ${of}. An export holds all its points. Save copy writes it as it was opened, the file a saved session looks for; export the scan again to keep later class edits.`
      : `This scan is a copy of a clip of ${of} and exists only in memory. Save copy writes it as it was opened; export the scan to keep class edits.`;
    if (held) returnFocus?.();
  };
  refresh();
  return { element, refresh };
}
