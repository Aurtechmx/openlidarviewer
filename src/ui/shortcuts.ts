/**
 * shortcuts.ts
 *
 * Focus-guard predicates and the measure-tool key reading shared by the global
 * shortcut table (`ui/keyBindings.ts`). The routing — which key runs which
 * action, and in what precedence — now lives in that declarative table; this
 * module keeps only the pure decision helpers, which the table and the tests
 * both import.
 *
 * `isTypingTarget` / `isEditableTarget` are deliberately two DISTINCT checks
 * (activeElement vs an ancestor walk of the event target); each shortcut site
 * uses the one it always used, so neither is unified into the other.
 */

/**
 * Whether a text-entry element currently holds focus. The former `bindShortcuts`
 * used this; the global-action bindings in `keyBindings.ts` still do. Suppresses
 * a shortcut so a keystroke meant for a note or a title is never also read as a
 * tool shortcut.
 */
export function isTypingTarget(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active) return false;
  if (active instanceof HTMLElement && active.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
}

/**
 * Whether a key event originates inside a text-entry element.
 *
 * The ancestor walk is the point: a keystroke inside a contenteditable lands
 * on the deepest node under the caret, so a check against the event target
 * alone reads a styled span as non-editable and steals the user's own undo.
 * Structural, not DOM-typed, so the decision stays testable outside a browser.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  type Node = {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    parentElement?: Node | null;
  };
  for (let node = target as Node | null; node; node = node.parentElement ?? null) {
    const tag = node.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (node.isContentEditable) return true;
    const attr = node.getAttribute?.('contenteditable');
    if (attr != null && attr !== 'false') return true;
  }
  return false;
}

/** What a key press means to an armed measurement tool, or null for nothing. */
type MeasureKeyAction = 'finish' | 'undo' | 'redo';

/**
 * Read a key event as a measure-tool action, given whether a measurement is
 * mid-draft. Callers act on a non-null result and consume the event.
 *
 * Undo answers to Backspace and to the platform chord (Cmd+Z on macOS,
 * Ctrl+Z elsewhere; both accepted, since a chord that silently does nothing
 * is worse than one that fires on the other platform's modifier). Both count
 * whether or not a draft is open: with nothing drafted the tool says there is
 * nothing to undo, so the chord never silently falls through to the
 * annotation or class undo while the Measure tool is open. A focused text
 * field keeps its own undo. The delete toast's Undo listens ahead of this.
 *
 * Shift+Cmd+Z and Cmd/Ctrl+Y are redo. There is no measurement redo, but they
 * are claimed for the same reason as undo: falling through, they would redo an
 * unrelated annotation or class edit while a measurement is open.
 */
export function measureKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'> & {
    target?: EventTarget | null;
  },
  drafting: boolean,
): MeasureKeyAction | null {
  if (isEditableTarget(e.target ?? null)) return null;
  // With nothing drafted there is nothing to finish, so Enter stays with the
  // focused control (the rail's Back button, a launcher row).
  if (e.key === 'Enter') return drafting ? 'finish' : null;
  if (e.key === 'Backspace') return 'undo';
  const chord = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
  if (chord && (e.key === 'z' || e.key === 'Z')) return 'undo';
  const redoChord = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (redoChord && e.shiftKey && (e.key === 'z' || e.key === 'Z')) return 'redo';
  if (redoChord && (e.key === 'y' || e.key === 'Y')) return 'redo';
  return null;
}
