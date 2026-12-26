/**
 * redrawKeepingFocus.ts: redraw a list whose rows are built again, and put the
 * focus back on the control with the same `data-focus-key`. Text being typed in
 * it comes back too, with its selection, and is saved when the field is left.
 */
export function redrawKeepingFocus(list: HTMLElement, draw: () => void): void {
  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  const key = active && typeof list.contains === 'function' && list.contains(active) ? active.dataset?.focusKey : undefined;
  if (!active || !key) { draw(); return; }
  const typed = active.tagName === 'INPUT' ? (active as HTMLInputElement) : null;
  const text = typed && { value: typed.value, from: typed.selectionStart, to: typed.selectionEnd };
  // Taking the field out leaves it, which would save the text half typed.
  const hold = (e: Event): void => e.stopImmediatePropagation();
  list.addEventListener('change', hold, true);
  try { draw(); } finally { list.removeEventListener('change', hold, true); }
  const again = [...list.querySelectorAll<HTMLElement>('[data-focus-key]')].find((e) => e.dataset?.focusKey === key);
  if (!again) return;
  again.focus({ preventScroll: true });
  if (!text) return;
  const field = again as HTMLInputElement;
  if (field.value === text.value) { field.setSelectionRange(text.from, text.to); return; }
  field.value = text.value;
  field.setSelectionRange(text.from, text.to);
  // A value set by a script fires no change event of its own.
  field.addEventListener('blur', () => field.dispatchEvent(new Event('change', { bubbles: true })), { once: true });
}
