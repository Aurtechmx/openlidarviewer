/**
 * savedViewRow.ts: one row of the Saved views list in the Inspector.
 *
 * The row owns its current name. A rename updates the input, the Go and
 * Delete titles and their accessible names in place, so the list is not
 * rebuilt while the pointer is on one of its buttons.
 */

import { el } from './dom';

/** What a row asks of its owner. */
export interface SavedViewRowCallbacks {
  /** The user committed a new, non-empty, changed name. */
  readonly rename: (name: string) => void;
  /** Glide the camera to this view. */
  readonly apply: () => void;
  /** Delete this view. */
  readonly remove: () => void;
}

/** A rendered saved-view row. */
export interface SavedViewRow {
  readonly element: HTMLElement;
  /** The name the row shows now. */
  readonly name: () => string;
  /** Show `name`: the input (unless the user is editing it) and both buttons' labels. */
  readonly setName: (name: string) => void;
}

/** Build one saved-view row: name field, Go and Delete. */
export function savedViewRow(initial: string, cb: SavedViewRowCallbacks): SavedViewRow {
  let current = initial;
  const nameInput = el('input', {
    className: 'olv-view-name',
    type: 'text',
    title: 'Rename this saved view',
  });
  nameInput.value = current;
  nameInput.maxLength = 60;
  const go = el('button', { className: 'olv-view-go', text: 'Go' });
  const del = el('button', { className: 'olv-layer-x', text: '×' });

  const setName = (name: string): void => {
    current = name;
    if (nameInput.value !== name) nameInput.value = name;
    go.title = `Glide the camera back to ${name}`;
    go.setAttribute('aria-label', `Go to ${name}`);
    del.title = `Delete ${name}`;
    del.setAttribute('aria-label', `Delete ${name}`);
  };
  setName(current);

  nameInput.addEventListener('change', () => {
    const next = nameInput.value.trim();
    if (next && next !== current) cb.rename(next);
    else nameInput.value = current;
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') nameInput.blur();
    else if (e.key === 'Escape') {
      nameInput.value = current;
      nameInput.blur();
    }
  });
  go.addEventListener('click', () => cb.apply());
  del.addEventListener('click', () => cb.remove());

  const element = el('div', { className: 'olv-view-row' }, [nameInput, go, del]);
  return { element, name: () => current, setName };
}
