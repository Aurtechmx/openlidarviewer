/**
 * Give focus back to the control a panel or dialog was opened from. A list
 * that redrew while the panel was open has replaced that control; the
 * replacement carries the same `data-focus-key`, so focus goes to it.
 */
export function returnFocus(target: HTMLElement | null | undefined, options?: FocusOptions): void {
  if (!target || typeof document === 'undefined') return;
  if (document.contains(target)) {
    target.focus(options);
    return;
  }
  const key = target.dataset?.focusKey;
  if (!key) return;
  const match = [...document.querySelectorAll<HTMLElement>('[data-focus-key]')].find((e) => e.dataset.focusKey === key);
  match?.focus(options);
}
