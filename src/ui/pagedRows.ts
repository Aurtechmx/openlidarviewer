/**
 * pagedRows.ts: a table that holds one page of its rows at a time, for lists
 * too long to put in the page at once.
 */
import { el } from './dom';

export const PAGE_ROWS = 100;

export interface PagedRows {
  readonly element: HTMLElement;
  /** Replace the rows and show the page that holds the row at `place`, the first by default. */
  setRows(rows: ArrayLike<number>, place?: number): void;
  /** Turn to the page that holds the row at `place` in the list. */
  showPlace(place: number): void;
}

const n = (v: number): string => v.toLocaleString('en-US');

/** `row` builds one table row from an entry of the list; `onPage` runs before a page is built and `onShown` once it is in place. `of` names what is listed, for a dialog that holds more than one list. */
export function createPagedRows(o: { readonly head: readonly string[]; readonly of?: string; readonly row: (entry: number) => HTMLTableRowElement; readonly onPage?: () => void; readonly onShown?: () => void }): PagedRows {
  let rows: ArrayLike<number> = [];
  let page = 0;
  const body = el('tbody', {});
  const where = el('span', {});
  const field = el('input', { type: 'number', ariaLabel: o.of ? `Page of ${o.of}` : 'Page', title: 'Type a page number' });
  const turn = (text: string, to: () => number): HTMLButtonElement => {
    const b = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text, type: 'button', ...(o.of ? { ariaLabel: `${text} page of ${o.of}` } : {}) });
    b.addEventListener('click', () => go(to()));
    return b;
  };
  /** At an end of the list the button stays focusable, so turning to the last page leaves the focus on it; `go` keeps the page in range. */
  const end = (b: HTMLButtonElement, at: boolean, does: string, why: string): void => {
    b.setAttribute('aria-disabled', String(at));
    b.title = at ? why : does;
  };
  const back = turn('Previous', () => page - 1);
  const next = turn('Next', () => page + 1);
  const pager = el('div', { className: 'olv-paged-rows-pager' }, [back, el('label', {}, ['Page ', field]), where, next]);
  const table = el('table', {}, [el('thead', {}, [el('tr', {}, o.head.map((h) => el('th', { text: h })))]), body]);
  const element = el('div', { className: 'olv-paged-rows' }, [el('div', { className: 'olv-checkpoint-table' }, [table]), pager]);

  const pages = (): number => Math.max(1, Math.ceil(rows.length / PAGE_ROWS));
  const redraw = (): void => {
    const from = page * PAGE_ROWS;
    const shown: HTMLTableRowElement[] = [];
    o.onPage?.();
    for (let i = from; i < Math.min(rows.length, from + PAGE_ROWS); i++) shown.push(o.row(rows[i]!));
    body.replaceChildren(...shown);
    pager.hidden = pages() === 1;
    field.value = String(page + 1);
    field.min = '1';
    field.max = String(pages());
    where.textContent = rows.length === 0 ? '' : `of ${n(pages())}: rows ${n(from + 1)} to ${n(from + shown.length)} of ${n(rows.length)}`;
    end(back, page === 0, 'Show the page before this one', 'This is the first page');
    end(next, page >= pages() - 1, 'Show the page after this one', 'This is the last page');
    o.onShown?.();
  };
  const go = (to: number): void => {
    page = Math.min(Math.max(0, Number.isFinite(to) ? Math.trunc(to) : page), pages() - 1);
    redraw();
  };
  field.addEventListener('change', () => go(Number(field.value) - 1));

  return {
    element,
    setRows(list, place = 0) {
      rows = list;
      go(Math.floor(place / PAGE_ROWS));
    },
    showPlace: (place) => {
      if (Math.floor(place / PAGE_ROWS) !== page) go(Math.floor(place / PAGE_ROWS));
    },
  };
}
