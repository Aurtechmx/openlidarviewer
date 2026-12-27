/**
 * redrawKeepingFocus.ts: redraw a list whose rows are built again, and put the
 * focus back on the control with the same `data-focus-key`. Text being typed in
 * it comes back too, with its selection, and is saved on Enter or when the field
 * is left. A field counts as typed in when its value differs from `defaultValue`.
 */
export function redrawKeepingFocus(list: HTMLElement, draw: () => void): void {
  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  const key = active && typeof list.contains === 'function' && list.contains(active) ? active.dataset?.focusKey : undefined;
  if (!active || !key) { draw(); return; }
  const typed = active.tagName === 'INPUT' ? (active as HTMLInputElement) : null;
  const text = typed && typed.value !== typed.defaultValue ? { value: typed.value, from: typed.selectionStart, to: typed.selectionEnd } : null;
  // Taking the field out leaves it, which would save the text half typed.
  const hold = (e: Event): void => e.stopImmediatePropagation();
  list.addEventListener('change', hold, true);
  try { draw(); } finally { list.removeEventListener('change', hold, true); }
  const again = [...list.querySelectorAll<HTMLElement>('[data-focus-key]')].find((e) => e.dataset?.focusKey === key);
  if (!again) return;
  again.focus({ preventScroll: true });
  if (!text) return;
  const field = again as HTMLInputElement;
  field.value = text.value;
  field.setSelectionRange(text.from, text.to);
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
