import { classifyLoadError, reportChunkFailure } from '../app/staleChunkReload';
import { el } from './dom';
import { wireDialogA11y, wireBackdropDismiss, dialogOpen, type DialogA11yHandle } from './Modal';
import {
  groupBySection,
  rankActions,
  type Action,
  type RankedAction,
} from './actionRegistry';

/**
 * CommandPalette.ts
 *
 * The DOM overlay for the v0.3.9 command palette (Cmd-K / Ctrl-K).
 *
 *   - Opens on Cmd-K (macOS) / Ctrl-K (Windows + Linux), or via
 *     `palette.open()` from the host.
 *   - Closes on Esc, click outside, or its Close button.
 *   - Lists the fixed actions plus the entries a listener hands it when it
 *     opens: the location bar answers the `olv-palette-open` event with one
 *     "Go to" entry per registered page and workspace, and closes any open
 *     popover. An entry that cannot run now is shown disabled with its reason.
 *   - Search input filters the action registry through the pure
 *     `rankActions` function from commandPalette.ts.
 *   - Arrow keys move the selection; Enter fires the active row's
 *     callback and closes the palette.
 *   - Mouse hover updates the selection so click-to-fire feels
 *     instant.
 *
 * The component owns:
 *   - its overlay DOM (a backdrop + a centred card)
 *   - the selected row index
 *   - the live search query
 *
 * It does NOT own:
 *   - the action registry itself (passed in via `setActions`)
 *   - the keystroke binding (the host wires `window.keydown` to
 *     `palette.toggle()` once at boot)
 */
export class CommandPalette {
  /** The overlay element — mount into the stage overlay. */
  readonly element: HTMLElement;

  private readonly _backdrop: HTMLElement;
  private readonly _card: HTMLElement;
  private readonly _input: HTMLInputElement;
  private readonly _list: HTMLElement;
  private readonly _empty: HTMLElement;

  private _actions: readonly Action[] = [];
  /** Entries handed in on open (the location bar's Go to list). */
  private _extra: readonly Action[] = [];
  private _ranked: RankedAction[] = [];
  /** Index into `_ranked` of the currently-highlighted row, or -1. */
  private _selected = -1;
  /** The query the list was last ranked for; null forces a fresh list. */
  private _query: string | null = null;
  /** Whether the palette is open. */
  private _open = false;
  /** Escape-anywhere + Tab-trap + focus-restore, wired for the life of one open(). */
  private _a11y: DialogA11yHandle | null = null;
  /** The reason each row was drawn unavailable with, and the check that redraws the list when one changes, as when a scan opens. */
  private _reasons: ReadonlyArray<string | undefined> = [];
  private _reasonCheck: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this._input = el('input', {
      className: 'olv-palette-input',
      ariaLabel: 'Search commands',
    });
    this._input.type = 'text';
    this._input.placeholder = 'Search commands…';
    this._input.spellcheck = false;
    this._input.autocomplete = 'off';

    this._list = el('div', { className: 'olv-palette-list' });
    // Combobox over a listbox: the input owns the list, the highlighted row is
    // its active descendant, so a screen reader hears the selection move.
    this._list.id = 'olv-palette-list';
    this._list.setAttribute('role', 'listbox');
    this._list.setAttribute('aria-label', 'Commands');
    this._input.setAttribute('role', 'combobox');
    this._input.setAttribute('aria-controls', this._list.id);
    this._input.setAttribute('aria-autocomplete', 'list');
    this._input.setAttribute('aria-expanded', 'false');
    this._empty = el('div', {
      className: 'olv-palette-empty olv-hidden',
      text: 'No matching commands. Try a shorter search, or press Esc and then ? for every shortcut.',
    });

    const hint = el('div', { className: 'olv-palette-hint' }, [
      el('span', { className: 'olv-palette-hint-key olv-key', text: '↑↓' }),
      el('span', { text: 'navigate' }),
      el('span', { className: 'olv-palette-hint-key olv-key', text: '↵' }),
      el('span', { text: 'run' }),
      el('span', { className: 'olv-palette-hint-key olv-key', text: 'Esc' }),
      el('span', { text: 'close' }),
    ]);

    const closeBtn = el('button', {
      className: 'olv-palette-close',
      type: 'button',
      text: 'Close',
      ariaLabel: 'Close command palette',
    });
    closeBtn.addEventListener('click', () => this.close());

    this._card = el('div', { className: 'olv-palette-card' }, [
      el('div', { className: 'olv-palette-head' }, [this._input, closeBtn]),
      this._list,
      this._empty,
      hint,
    ]);
    this._card.setAttribute('role', 'dialog');
    this._card.setAttribute('aria-modal', 'true');
    this._card.setAttribute('aria-label', 'Command palette');
    this._backdrop = el('div', { className: 'olv-palette-backdrop' });
    this.element = el('div', { className: 'olv-palette olv-hidden' }, [
      this._backdrop,
      this._card,
    ]);

    // ── interactions ──────────────────────────────────────────────
    this._input.addEventListener('input', () => this._refresh());
    this._input.addEventListener('keydown', (e) => this._handleKey(e));
    wireBackdropDismiss(this._backdrop, this._card, () => this.close());
  }

  /** Replace the action registry. Safe to call while the palette is closed. */
  setActions(actions: readonly Action[]): void {
    this._actions = actions;
    if (this._open) this._refresh();
  }

  /** Whether the palette is currently visible. */
  get isOpen(): boolean {
    return this._open;
  }

  /** Open the palette and focus the search input. */
  open(): void {
    if (this._open) return;
    this._extra = [];
    this.element.dispatchEvent(new CustomEvent('olv-palette-open', {
      bubbles: true,
      detail: { add: (list: readonly Action[]) => { this._extra = list; } },
    }));
    this._open = true;
    this.element.classList.remove('olv-hidden');
    this._input.setAttribute('aria-expanded', 'true');
    this._input.value = '';
    this._query = null; // a fresh open starts at the top of the list
    this._refresh();
    // Wired before the deferred focus below, so it captures the trigger
    // (not the search input) as the element to restore focus to on close.
    this._a11y = wireDialogA11y(this._card, { onEscape: () => this.close() });
    this._reasonCheck = setInterval(() => this._redrawReasons(), 500);
    // Defer focus to the next tick so the show transition starts
    // before the input demands attention.
    queueMicrotask(() => this._input.focus());
  }

  /** Close the palette without firing anything. */
  close(): void {
    if (!this._open) return;
    this._open = false;
    this.element.classList.add('olv-hidden');
    this._input.setAttribute('aria-expanded', 'false');
    this._input.removeAttribute('aria-activedescendant');
    // Restores focus to whatever triggered the palette (Tab-trap teardown).
    this._a11y?.teardown();
    this._a11y = null;
    if (this._reasonCheck !== null) clearInterval(this._reasonCheck);
    this._reasonCheck = null;
  }

  /** Open if closed; close if open. Never opens over another open dialog. */
  toggle(): void {
    if (this._open) this.close();
    else if (!dialogOpen()) this.open();
  }

  // ── internals ───────────────────────────────────────────────────

  /** Re-rank the action list against the current input and re-render. */
  private _refresh(): void {
    const query = this._input.value;
    // A new query starts at the best match at the top of the list. A refresh
    // for the same query (new actions handed in) keeps the selected command.
    const sameQuery = query === this._query;
    const keepId = sameQuery ? this._ranked[this._selected]?.action.id : undefined;
    this._query = query;
    // In painted order: rows are grouped by section, and a row's index must name the command it shows.
    const listed = [...this._actions, ...this._extra].filter((a) => query.trim() !== '' || !a.searchOnly);
    this._ranked = groupBySection(rankActions(query, listed)).flatMap((g) => g.rows);
    const kept = keepId === undefined ? -1 : this._ranked.findIndex((r) => r.action.id === keepId);
    if (kept >= 0) this._selected = kept;
    else this._selected = this._ranked.length > 0 ? 0 : -1;
    const scrollTop = this._list.scrollTop;
    this._render();
    // The rebuilt list keeps its old scroll offset, so a new query scrolls back
    // to the top and the row Enter runs is the row on screen.
    this._list.scrollTop = kept >= 0 ? scrollTop : 0;
    this._revealSelected();
  }

  /** Scroll the highlighted row into view inside the list. */
  private _revealSelected(): void {
    const row = this._list.querySelectorAll<HTMLElement>('.olv-palette-row')[this._selected];
    row?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Redraw the list in place when a command became available, or stopped being so, since it was drawn. */
  private _redrawReasons(): void {
    if (this._ranked.every((r, i) => r.action.unavailable === this._reasons[i])) return;
    const scrollTop = this._list.scrollTop;
    this._render();
    this._list.scrollTop = scrollTop;
  }

  /** Repaint the list from `_ranked` + `_selected`. */
  private _render(): void {
    this._reasons = this._ranked.map((r) => r.action.unavailable);
    this._list.replaceChildren();
    if (this._ranked.length === 0) {
      this._empty.classList.remove('olv-hidden');
      this._input.removeAttribute('aria-activedescendant');
      return;
    }
    this._empty.classList.add('olv-hidden');
    const grouped = groupBySection(this._ranked);
    let absoluteRow = 0;
    for (const { section, rows } of grouped) {
      const header = el('div', {
        className: 'olv-palette-section',
        text: section,
      });
      this._list.append(header);
      for (const { action } of rows) {
        const hint = action.unavailable ?? action.hint;
        // The name reads what the row shows, in order: the title, the hint (or
        // the reason it is unavailable) and the shortcut; aria-disabled says
        // unavailable. The spaces between the parts draw nothing in the flex
        // layout but keep them separate words in the row's text.
        const row = el('button', {
          className: 'olv-palette-row',
          ariaLabel: [action.title, hint, action.keys].filter(Boolean).join(', '),
        });
        row.id = `olv-palette-opt-${absoluteRow}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(absoluteRow === this._selected));
        if (absoluteRow === this._selected) {
          row.classList.add('olv-palette-row-active');
        }
        const textChildren: (Node | string)[] = [
          el('div', { className: 'olv-palette-row-title', text: action.title }),
        ];
        if (hint) {
          textChildren.push(
            ' ',
            el('div', { className: 'olv-palette-row-hint', text: hint }),
          );
        }
        if (action.unavailable) {
          row.setAttribute('aria-disabled', 'true');
          row.classList.add('olv-palette-row-unavailable');
        }
        row.append(el('div', { className: 'olv-palette-row-text' }, textChildren));
        if (action.keys) {
          row.append(
            ' ',
            el('span', { className: 'olv-palette-row-key olv-key', text: action.keys }),
          );
        }
        const idxInRanked = absoluteRow;
        // Hover follows the pointer only when it moves. Firefox fires
        // `mouseenter` on whichever row appears under a stationary pointer,
        // which moved the selection off the first row before the user touched
        // anything; `mousemove` never fires without movement.
        row.addEventListener('mousemove', () => {
          if (this._selected === idxInRanked) return;
          this._selected = idxInRanked;
          this._paintSelection();
        });
        row.addEventListener('click', () => {
          this._fire(idxInRanked);
        });
        this._list.append(row);
        absoluteRow += 1;
      }
    }
    const active = this._ranked.length > 0 && this._selected >= 0
      ? `olv-palette-opt-${this._selected}`
      : null;
    if (active) this._input.setAttribute('aria-activedescendant', active);
    else this._input.removeAttribute('aria-activedescendant');
  }

  /** Update only the active-row highlight without rebuilding the list. */
  private _paintSelection(): void {
    const rows = this._list.querySelectorAll<HTMLElement>('.olv-palette-row');
    rows.forEach((row, i) => {
      const on = i === this._selected;
      row.classList.toggle('olv-palette-row-active', on);
      row.setAttribute('aria-selected', String(on));
    });
    // Scroll the active row into view if it's outside the viewport.
    const active = rows[this._selected];
    if (active) {
      active.scrollIntoView?.({ block: 'nearest' });
      this._input.setAttribute('aria-activedescendant', active.id);
    } else {
      this._input.removeAttribute('aria-activedescendant');
    }
  }

  /** Run the action at `idx`, then close. No-op if `idx` is out of range. */
  private _fire(idx: number): void {
    const row = this._ranked[idx];
    if (!row || row.action.unavailable) return;
    // Close BEFORE firing so the action's own UI (toast, modal, etc.)
    // doesn't fight the palette overlay during the transition.
    this.close();
    try {
      settle(row.action.run() as unknown);
    } catch {
      // Swallow — the host's actions are expected to be defensive,
      // and a thrown action shouldn't bubble back into the palette
      // and leave the overlay in an undefined state.
    }
  }

  /** Keyboard handler for the search input. Escape is handled by the
   * window-level dialog wiring (see `open()`) so it works even once Tab has
   * moved focus off the input; ArrowUp/Down/Enter stay local. */
  private _handleKey(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (this._selected >= 0) this._fire(this._selected);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (this._ranked.length === 0) return;
      this._selected = Math.min(this._selected + 1, this._ranked.length - 1);
      this._paintSelection();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (this._ranked.length === 0) return;
      this._selected = Math.max(this._selected - 1, 0);
      this._paintSelection();
    }
  }
}

/**
 * Take the rejection of an action that returned a promise: the palette has
 * already closed, and it must not surface as unhandled. A failed chunk is said
 * in a toast; an action reports any other failure itself.
 */
export function settle(result: unknown): void {
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    Promise.resolve(result).catch((err: unknown) => {
      if (classifyLoadError(err) === 'stale-chunk') reportChunkFailure('This command');
    });
  }
}
