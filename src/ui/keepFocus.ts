/**
 * keepFocus.ts: draw controls again without losing the keyboard focus.
 *
 * When the control that has the focus is replaced, the page is left with none
 * and a keyboard user starts again from the top. The control drawn in its
 * place carries the same text.
 */

const textOf = (e: Element): string | null => (e.tagName.toLowerCase() === 'input' ? e.closest('label') : e)?.textContent ?? null;

/**
 * Run `draw`, which may replace controls inside `root`, then give the focus
 * back to the control that had it. In the blocks `group` selects, each named by
 * its first child, a control that cannot be pressed after the draw passes the
 * focus to the first one of its block that can.
 */
export function keepFocus(root: HTMLElement, draw: () => void, group?: string): void {
  const active = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
  const held = active && root.contains(active) ? active : null;
  const block = group ? held?.closest(group)?.firstChild?.textContent : null;
  const text = held && textOf(held);
  draw();
  if (!held) return;
  let next: HTMLElement | null | undefined = held;
  if (!root.contains(held)) {
    const area = group && block != null ? Array.from(root.querySelectorAll<HTMLElement>(group)).find((g) => g.firstChild?.textContent === block) : root;
    const controls = Array.from(area?.querySelectorAll<HTMLButtonElement>(held.tagName) ?? []).filter((c) => !c.disabled);
    next = controls.find((c) => textOf(c) === text) ?? (block == null ? null : controls[0]);
  }
  if (next && document.activeElement !== next) next.focus({ preventScroll: true });
}
