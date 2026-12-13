/**
 * ShortcutSheet.ts
 *
 * The keyboard-shortcut reference sheet (open via `?`). Sibling to
 * `CommandPalette` but with a different purpose:
 *
 *   - Palette: "I know what I want — let me fuzzy-search to fire it".
 *   - Sheet:   "What CAN I do? Show me every binding, grouped, so I
 *              can discover features I didn't know existed."
 *
 * Both consume the SAME action registry — there is exactly one source
 * of truth for the app's actions, and adding a new action to that
 * registry surfaces it in both surfaces automatically.
 *
 * Layout:
 *   - Modal overlay with a backdrop.
 *   - Search input at the top — substring-filters action title +
 *     section + keys.
 *   - List grouped by section. Each row: action title, optional hint,
 *     and a key-chip on the right.
 *   - Clicking a row fires the action (same as the palette) so a user
 *     who finds it via discovery doesn't have to remember it
 *     immediately.
 *
 * The component is DOM-bound. Its pure-data dependency is the action
 * registry from `actionRegistry.ts` — the same module the palette
 * reads. Adding a new action surfaces it in both surfaces.
 */

import { el } from './dom';
import { wireDialogA11y, wireBackdropDismiss, dialogOpen, type DialogA11yHandle } from './Modal';
import { groupBySection, rankActions, type Action } from './actionRegistry';

/**
 * Format a key string for display. Adds OS-appropriate symbols when
 * the action's `keys` field uses the canonical "Cmd-K" / "Cmd-Shift-U"
 * shape. Other key chips render verbatim ("?", "Esc", "L", "T").
 */
export function formatShortcutKeys(keys: string | undefined): string {
  if (!keys) return '';
  // ⇧ and ⌥ are the macOS key glyphs. Rendering them everywhere put a macOS Option
  // symbol in front of a Windows shortcut, so "Cmd-Shift-U" read as "Ctrl ⇧ U"
  // on Windows for a chord that is written Ctrl+Shift+U there. Each platform
  // gets the notation its own users read.
  if (isMacOrIosPlatform()) {
    return keys
      .replace(/\bCmd\b/g, '⌘')
      .replace(/\bShift\b/g, '⇧')
      .replace(/\bAlt\b/g, '⌥')
      .replaceAll('-', ' ');
  }
  return keys.replace(/\bCmd\b/g, 'Ctrl').replaceAll('-', '+');
}

/**
 * Whether this is a macOS or iOS platform, for notation only.
 *
 * `navigator.platform` is deprecated and frozen in some engines, so
 * `userAgentData.platform` is preferred where present and the old property is
 * the fallback rather than the source.
 */
function isMacOrIosPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const withData = navigator as Navigator & { userAgentData?: { platform?: string } };
  const modern = withData.userAgentData?.platform;
  if (typeof modern === 'string' && modern.length > 0) return /mac/i.test(modern);
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

export class ShortcutSheet {
  /** The overlay element — mount into the stage overlay. */
  readonly element: HTMLElement;
  private readonly _backdrop: HTMLElement;
  private readonly _card: HTMLElement;
  private readonly _input: HTMLInputElement;
  private readonly _list: HTMLElement;
  private readonly _empty: HTMLElement;

  private _actions: readonly Action[] = [];
  /** Whether the sheet is open. */
  private _open = false;
  /** Escape-anywhere + Tab-trap + focus-restore, wired for the life of one open(). */
  private _a11y: DialogA11yHandle | null = null;

  constructor() {
    this._input = el('input', {
      className: 'olv-shortcuts-input',
      ariaLabel: 'Filter shortcuts',
    });
    this._input.type = 'text';
    this._input.placeholder = 'Filter shortcuts…';
    this._input.spellcheck = false;
    this._input.autocomplete = 'off';

    this._list = el('div', { className: 'olv-shortcuts-list' });
    this._empty = el('div', {
      className: 'olv-shortcuts-empty olv-hidden',
      text: 'No matching shortcuts. Try a shorter search, or press Cmd/Ctrl-K to search the command palette.',
    });

    const hint = el('div', { className: 'olv-shortcuts-hint' }, [
      el('span', { className: 'olv-shortcuts-hint-key olv-key', text: '?' }),
      el('span', { text: 'open this sheet' }),
      el('span', { className: 'olv-shortcuts-hint-key olv-key', text: 'Esc' }),
      el('span', { text: 'close' }),
    ]);

    // v0.3.10 — Explicit X close. The Esc-to-close hint at the foot of
    // the sheet teaches the keyboard shortcut, but mouse users expect
    // a click target. The X sits at the top-right so the sheet reads
    // as a normal closable card.
    const dismiss = el('button', {
      className: 'olv-shortcuts-close',
      text: '×',
      title: 'Close (Esc)',
      ariaLabel: 'Close shortcuts',
    });
    dismiss.addEventListener('click', () => this.close());
    const titleEl = el('div', { className: 'olv-shortcuts-title', text: 'Keyboard shortcuts' });
    titleEl.id = 'olv-shortcuts-title';
    const headerTitles = el('div', { className: 'olv-shortcuts-header-titles' }, [
      titleEl,
      el('div', {
        className: 'olv-shortcuts-subtitle',
        text: 'Every action: search by name, section, or key.',
      }),
    ]);
    const header = el('div', { className: 'olv-shortcuts-header' }, [
      headerTitles,
      dismiss,
    ]);

    this._card = el('div', { className: 'olv-shortcuts-card' }, [
      header,
      this._input,
      this._list,
      this._empty,
      hint,
    ]);
    this._card.setAttribute('role', 'dialog');
    this._card.setAttribute('aria-modal', 'true');
    this._card.setAttribute('aria-labelledby', titleEl.id);
    this._backdrop = el('div', { className: 'olv-shortcuts-backdrop' });
    this.element = el('div', { className: 'olv-shortcuts olv-hidden' }, [
      this._backdrop,
      this._card,
    ]);

    this._input.addEventListener('input', () => this._refresh());
    wireBackdropDismiss(this._backdrop, this._card, () => this.close());
  }

  /** Replace the action registry. Safe to call while closed. */
  setActions(actions: readonly Action[]): void {
    this._actions = actions;
    if (this._open) this._refresh();
  }

  /** Whether the sheet is currently visible. */
  get isOpen(): boolean {
    return this._open;
  }

  /** Open the sheet and focus the filter input. */
  open(): void {
    if (this._open) return;
    this._open = true;
    this.element.classList.remove('olv-hidden');
    this._input.value = '';
    this._refresh();
    // Wired before the deferred focus below, so it captures the trigger
    // (not the filter input) as the element to restore focus to on close.
    this._a11y = wireDialogA11y(this._card, { onEscape: () => this.close() });
    queueMicrotask(() => this._input.focus());
  }

  /** Close the sheet. */
  close(): void {
    if (!this._open) return;
    this._open = false;
    this.element.classList.add('olv-hidden');
    // Restores focus to whatever triggered the sheet (Tab-trap teardown).
    this._a11y?.teardown();
    this._a11y = null;
  }

  /** Open if closed; close if open. Never opens over another open dialog. */
  toggle(): void {
    if (this._open) this.close();
    else if (!dialogOpen()) this.open();
  }

  // ── internals ───────────────────────────────────────────────────

  /** Re-rank against the current filter and re-render. */
  private _refresh(): void {
    const query = this._input.value;
    const ranked = rankActions(query, this._actions.filter((a) => query.trim() !== '' || !a.searchOnly));
    this._render(ranked);
  }

  /** Repaint the list from a ranked action list. */
  private _render(
    ranked: ReadonlyArray<{ action: Action; score: number }>,
  ): void {
    this._list.replaceChildren();
    if (ranked.length === 0) {
      this._empty.classList.remove('olv-hidden');
      return;
    }
    this._empty.classList.add('olv-hidden');
    const grouped = groupBySection(ranked);
    for (const { section, rows } of grouped) {
      const header = el('div', {
        className: 'olv-shortcuts-section',
        text: section,
      });
      this._list.append(header);
      for (const { action } of rows) {
        const row = el('button', {
          className: 'olv-shortcuts-row',
          ariaLabel: action.title,
        });
        const textChildren: Node[] = [
          el('div', {
            className: 'olv-shortcuts-row-title',
            text: action.title,
          }),
        ];
        if (action.hint) {
          textChildren.push(
            el('div', {
              className: 'olv-shortcuts-row-hint',
              text: action.hint,
            }),
          );
        }
        row.append(
          el('div', { className: 'olv-shortcuts-row-text' }, textChildren),
        );
        if (action.keys) {
          row.append(
            el('span', {
              className: 'olv-shortcuts-row-key olv-key',
              text: formatShortcutKeys(action.keys),
            }),
          );
        } else {
          // Empty slot keeps alignment consistent — actions without a
          // bound key still appear (they're discoverable, just via the
          // command palette / menu rather than a keystroke).
          row.append(el('span', { className: 'olv-shortcuts-row-key-empty' }));
        }
        row.addEventListener('click', () => {
          this.close();
          try {
            action.run();
          } catch {
            /* swallow — host actions are expected to be defensive */
          }
        });
        this._list.append(row);
      }
    }
  }
}
