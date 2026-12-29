/**
 * redrawKeepingFocus.ts: redraw a list whose rows are built again, and put the
 * focus back on the control with the same `data-focus-key`, or on the button of
 * the same name in the same row. A field keeps its selection. Text being typed
 * in it comes back too, and is saved on Enter or when the field is left. A
 * field counts as typed in when its value differs from `defaultValue`.
 */

/** Identifies a button by the measurement of its row and its own name. A redraw changes neither. */
function nameInRow(list: HTMLElement, button: HTMLElement): string {
  let row: HTMLElement | null = button;
  while (row && row.parentElement !== list) row = row.parentElement;
  const id = (row?.matches('[data-measurement-id]') ? row : row?.querySelector('[data-measurement-id]'))?.getAttribute('data-measurement-id');
  return `${id ?? ''}\n${button.getAttribute('aria-label') ?? button.textContent}`;
}

export function redrawKeepingFocus(list: HTMLElement, draw: () => void): void {
  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  const held = active && typeof list.contains === 'function' && list.contains(active) ? active : null;
  const key = held?.dataset?.focusKey;
  if (!active || !key) {
    const button = held?.tagName === 'BUTTON' ? nameInRow(list, held) : null;
    draw();
    if (button) [...list.querySelectorAll<HTMLButtonElement>('button')].find((b) => !b.disabled && nameInRow(list, b) === button)?.focus({ preventScroll: true });
    return;
  }
  const typed = active.tagName === 'INPUT' ? (active as HTMLInputElement) : null;
  const selected = typed && typed.selectionStart !== null ? ([typed.selectionStart, typed.selectionEnd] as const) : null;
  const text = typed && typed.value !== typed.defaultValue ? typed.value : null;
  // Taking the field out leaves it, which would save the text half typed.
  const hold = (e: Event): void => e.stopImmediatePropagation();
  list.addEventListener('change', hold, true);
  try { draw(); } finally { list.removeEventListener('change', hold, true); }
  const again = [...list.querySelectorAll<HTMLElement>('[data-focus-key]')].find((e) => e.dataset?.focusKey === key);
  if (!again) return;
  again.focus({ preventScroll: true });
  const field = again as HTMLInputElement;
  if (text !== null) field.value = text;
  if (selected) field.setSelectionRange(...selected);
  if (text === null) return;
  // A value set by a script fires no change event of its own, on Enter or when the field is left.
  const save = (e: Event): void => {
    const key = e as KeyboardEvent;
    // The Enter that accepts an input method's candidate is not the end of the name.
    if (e.type === 'keydown' && (key.key !== 'Enter' || key.isComposing || key.keyCode === 229)) return;
    field.removeEventListener('blur', save);
    field.removeEventListener('keydown', save);
    // A field taken out by the next redraw is not saved: its text was carried on.
    if (field.isConnected !== false && field.value !== field.defaultValue) field.dispatchEvent(new Event('change', { bubbles: true }));
  };
  field.addEventListener('blur', save);
  field.addEventListener('keydown', save);
}
