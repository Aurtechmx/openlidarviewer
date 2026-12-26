/**
 * areaSearch.ts: "Find surveys for this area", the part of the public LiDAR
 * picker that looks for tiles by an outline and by acquisition dates.
 *
 * Choosing an area and dates sends nothing. The box, the dates and the provider
 * are listed first, and Search sends exactly those. The outline is compared
 * with the answer here. A tile is requested only when its Open is pressed.
 *
 * A drawn area is dropped as soon as its drawing, its scan or the scan's
 * coordinate system changes, since its box would be for another place.
 *
 * Any change of area or dates drops the list and stops a search in progress,
 * and an answer that arrives for an earlier search is not shown. A search that
 * fails or is cancelled leaves the list of the same area and dates in place.
 *
 * The drawing above the list (`areaMap.ts`) and the rows follow each other: a
 * tile pointed at or chosen in one is marked in the other.
 */
import { el, focusIfLost, politeStatus } from './dom';
import { createAreaMap } from './areaMap';
import { readBoundaryFile } from '../io/analysisBoundary';
import { outgoing, searchSurveys, surveyArea, type AreaRefusal, type SurveyArea, type SurveyMatch, type SurveyQuery, type SurveySearchResult } from '../io/catalog/surveyAreaSearch';
import { dayRange, rangeText, statedDay, utcDay, type DatesRefusal, type DayRange } from '../io/catalog/surveyDates';
import { PLANETARY_COMPUTER_STAC, type PcStacItem } from '../io/catalog/planetaryComputer';
import type { DrawnAreas } from '../app/drawnSearchAreas';

export interface AreaSearchDeps {
  /** Open a listed tile. `mark` shows on its button that it is opening, or that it failed; a failure is written to `status`. */
  readonly open: (button: HTMLButtonElement, item: PcStacItem, title: string, status: HTMLElement, mark: (opening: boolean, failed?: boolean) => void) => void;
  /** Stop following an open that was started from inside `list`. */
  readonly release: (list: HTMLElement) => void;
  /** The areas drawn on the open scan. Absent when the page has none to offer. */
  readonly drawnAreas?: () => Promise<DrawnAreas>;
  /** A plain sentence for a failed search. */
  readonly explain: (raw: string) => string;
}

export interface AreaSearch {
  readonly element: HTMLElement;
  /** Stop a search in progress. */
  cancel(): void;
  /** Stop a search and stop following the drawing in use. */
  dispose(): void;
}

/** Tiles listed before Show more. */
const PAGE = 50;
const HOST = new URL(PLANETARY_COMPUTER_STAC).hostname;
const NO_AREA = 'Choose an area first.';
const NOT_RUNNING = 'No search is running.';
const fmt = (n: number): string => n.toLocaleString('en-US');
const some = (n: number, one: string, many: string): string => `${fmt(n)} ${n === 1 ? one : many}`;

/** The box as it is sent, with each side named. */
const boxText = (b: SurveyArea['bbox']): string => `west ${b[0]}, south ${b[1]}, east ${b[2]}, north ${b[3]}`;

function acquiredText({ acquired }: SurveyMatch): string {
  if (acquired.kind === 'absent') return 'Survey date not stated';
  if (acquired.kind === 'unclear') return `Survey date unclear: ${acquired.why}`;
  const [from, to] = [utcDay(acquired.from), utcDay(acquired.to)];
  return from === to ? `Surveyed ${from} (UTC)` : `Surveyed ${from} to ${to} (UTC)`;
}

/** When the catalogue entry was made and changed, kept apart from the survey date. */
function entryText({ created, updated }: NonNullable<PcStacItem['dates']>): string | null {
  const [added, changed] = [statedDay(created), statedDay(updated)];
  const parts = [added && `added ${added}`, changed && `changed ${changed}`].filter(Boolean);
  return parts.length > 0 ? `Catalogue entry ${parts.join(', ')}` : null;
}

function relationText({ relation, why }: SurveyMatch): string {
  if (relation === 'meets') return 'Meets the area';
  return relation === 'touches' ? 'Touches the boundary only' : `Unconfirmed: ${why}`;
}

/** What a finished search came to, in one paragraph. An empty answer names the days it is for. */
export function resultText({ counts: c, complete }: SurveySearchResult, dates: DayRange): string {
  const days = rangeText(dates);
  const none = days === null ? 'No survey tile' : `No tile surveyed ${days}`;
  const rest = [
    c.touches > 0 ? `${some(c.touches, 'tile touches', 'tiles touch')} its boundary only.` : '',
    c.unconfirmed > 0 ? `${some(c.unconfirmed, 'tile is', 'tiles are')} unconfirmed: only the bounding box meets the area.` : '',
  ].filter(Boolean);
  if (c.meets > 0) return [`${some(c.meets, 'survey tile meets', 'survey tiles meet')} the area.`, ...rest].join(' ');
  const where = complete ? 'in this collection is known to meet the area.' : 'that meets the area is in the records that were read.';
  const otherDays = days === null ? [] : ['Other days were not searched.'];
  return [none, where, ...otherDays, ...rest].join(' ');
}

export function createAreaSearch(d: AreaSearchDeps): AreaSearch {
  const file = el('input', { type: 'file', ariaLabel: 'Boundary file (GeoJSON) of the area to search' });
  file.accept = '.geojson,.json,application/geo+json,application/json';
  file.hidden = true;
  const pick = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Choose a boundary file', title: 'A GeoJSON file with one polygon. It is read on this device.' });
  const drawn = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Use a drawn area', title: 'An area measured and closed on the open scan' });
  const which = el('select', { className: 'olv-catalog-select', ariaLabel: 'Area drawn on the open scan', title: 'Which drawn area to search for' });
  which.hidden = true;
  const areaLine = politeStatus(el('p', { className: 'olv-area-line', text: 'No area chosen.' }));

  const day = (label: string): { readonly input: HTMLInputElement; readonly field: HTMLElement } => {
    const input = el('input', { className: 'olv-area-day', type: 'date' });
    return { input, field: el('label', { className: 'olv-area-field' }, [el('span', { text: label }), input]) };
  };
  const first = day('Surveyed from'), last = day('Surveyed to');
  const dateLine = politeStatus(el('p', { className: 'olv-area-line' }));
  dateLine.id = 'olv-area-dates-note';
  for (const { input } of [first, last]) input.setAttribute('aria-describedby', dateLine.id);

  const sent = el('dl', { className: 'olv-area-facts' });
  const search = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Search', title: NO_AREA });
  const cancel = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Cancel search', title: NOT_RUNNING });
  const status = politeStatus(el('p', { className: 'olv-area-line' }));
  const partial = el('p', { className: 'olv-area-partial' });
  partial.setAttribute('role', 'note');
  partial.hidden = true;
  const counts = el('dl', { className: 'olv-area-facts olv-area-counts' });
  const list = el('ul', { className: 'olv-area-results', ariaLabel: 'Survey tiles found' });
  const more = el('button', { className: 'olv-catalog-btn', type: 'button', text: `Show ${PAGE} more`, title: 'List more of the tiles found' });
  const credit = el('p', {
    className: 'olv-area-line',
    text: 'Data from the U.S. Geological Survey, National Geospatial Program (3DEP), listed and hosted by Microsoft Planetary Computer.',
  });
  const map = createAreaMap({
    choose: (i) => { choose(i); reveal(i); },
    point: (i) => point(i),
    go: (i) => rowOf[i]?.querySelector('button')?.focus(),
  });
  const found = el('section', { className: 'olv-area-found', ariaLabel: 'Surveys found' }, [partial, counts, map.element, list, more, credit]);
  found.hidden = true;

  let area: SurveyArea | null = null;
  /** The dates, or why they cannot be used. */
  let dates: DayRange | DatesRefusal = dayRange('', '');
  let offered: readonly SurveyArea[] = [];
  /** The scan's answer the offered areas came from, and the end of its watch. Null for an area from a file. */
  let source: { readonly drawn: DrawnAreas; readonly stop: () => void } | null = null;
  let running: AbortController | null = null;
  /** Raised by each choice of area; a file or conversion that ends under an older number is dropped. */
  let choice = 0;
  let rows: readonly SurveyMatch[] = [];
  let shown = 0;
  /** The rows listed so far, and the ones marked because of the drawing or of themselves. */
  let rowOf: HTMLElement[] = [];
  let chosen: number | null = null;
  let pointed: number | null = null;

  const refusal = (): string | null => {
    if (running) return 'A search is running.';
    if (!area) return NO_AREA;
    return 'refusal' in dates ? dates.refusal : null;
  };
  const sync = (): void => {
    const why = refusal();
    search.disabled = why !== null;
    search.title = why ?? `Send the values listed here to ${HOST}`;
    cancel.disabled = !running;
    cancel.title = running ? 'Stop the search' : NOT_RUNNING;
    dateLine.textContent = 'refusal' in dates ? dates.refusal : 'Days are UTC and both are included. Leave them empty for every date.';
    const out = area && !('refusal' in dates) ? outgoing({ area, dates }) : null;
    const facts: Array<readonly [string, string]> = [
      ['Provider', `Microsoft Planetary Computer (${HOST}), collection ${out?.collection ?? '3dep-lidar-copc'}`],
      ['Bounding box', area ? `${boxText(area.bbox)} (degrees, WGS 84)` : NO_AREA],
      ['Dates', 'refusal' in dates ? 'The dates need a correction.' : dates.datetime ?? 'None, so every date is asked for'],
    ];
    sent.replaceChildren(...facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
  };

  const stop = (): boolean => {
    if (!running) return false;
    running.abort();
    running = null;
    return true;
  };
  const clearFound = (): void => {
    d.release(list);
    rows = [];
    shown = 0;
    rowOf = [];
    chosen = pointed = null;
    list.replaceChildren();
    map.clear();
    found.hidden = true;
  };
  /** The area or the dates changed: the list and any search belong to the values before. */
  const changed = (): void => {
    status.textContent = stop() ? 'The search was stopped: the area or the dates changed.' : '';
    clearFound();
    sync();
  };

  const setArea = (next: SurveyArea | null, line: string): void => {
    area = next;
    areaLine.textContent = line;
    changed();
  };
  const describe = (a: SurveyArea): string => {
    const line = `${a.name}: ${some(a.vertices, 'vertex', 'vertices')}, kept on this device.`;
    return a.caveat ? `${line} ${a.caveat}` : line;
  };
  const offer = (from: DrawnAreas | null): void => {
    source?.stop();
    source = from && from.areas.length > 0 ? { drawn: from, stop: from.watch(look) } : null;
    const areas = from?.areas ?? [];
    offered = areas;
    which.hidden = areas.length < 2;
    which.replaceChildren(...areas.map((a, i) => { const o = el('option', { text: a.name }); o.value = String(i); return o; }));
  };

  /** Drop a drawn area that does not fit its drawing any more. */
  function look(): void {
    if (!source || !area || source.drawn.current(area)) return;
    const { name } = area;
    const hadFocus = document.activeElement === cancel;
    offer(null);
    setArea(null, `${name} is out of date: the drawing, its scan or the scan's coordinate system changed. Press Use a drawn area to read it again.`);
    if (hadFocus) drawn.focus();
  }

  const take = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    const mine = ++choice;
    offer(null);
    setArea(null, `Reading ${f.name}.`);
    const b = await readBoundaryFile(f);
    if (mine !== choice) return;
    const a = 'refusal' in b ? b : surveyArea(b.label, b.ring);
    if ('refusal' in a) setArea(null, `${f.name} was not used. ${a.refusal}`);
    else setArea(a, describe(a));
  };
  pick.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    // Emptied at once, so that choosing the same file again is a change.
    file.value = '';
    void take(f);
  });

  const useDrawn = async (): Promise<void> => {
    const mine = ++choice;
    const none = (code: AreaRefusal['code'], refusal: string): DrawnAreas => ({ areas: [], refusals: [{ code, refusal }], current: () => false, watch: () => () => {} });
    const r = d.drawnAreas
      ? await d.drawnAreas().catch(() => none('source.unreadable', 'The drawn areas could not be read. Reload the page and try again.'))
      : none('source.missing', 'This page has no drawn areas to offer.');
    if (mine !== choice) return;
    offer(r);
    // The area drawn last.
    const a = r.areas.at(-1);
    const refused = r.refusals.map((x) => x.refusal).join(' ');
    if (!a) { setArea(null, refused); return; }
    which.value = String(r.areas.length - 1);
    setArea(a, [describe(a), refused].filter(Boolean).join(' '));
  };
  drawn.addEventListener('click', () => void useDrawn());
  which.addEventListener('change', () => {
    const a = offered[Number(which.value)];
    choice++;
    if (a) setArea(a, describe(a));
    look();
  });

  const readDates = (): void => {
    // A half-typed or impossible day reads as empty, so the field itself is asked.
    const bad = [first, last].findIndex(({ input }) => input.validity?.badInput === true);
    dates = bad >= 0 ? { code: 'dates.invalid', refusal: `The ${bad === 0 ? 'first' : 'last'} day is not complete, or is not a day of the calendar.` } : dayRange(first.input.value, last.input.value);
    changed();
  };
  for (const { input } of [first, last]) {
    input.addEventListener('input', readDates);
    // Leaving a half-typed field raises no input event in every browser.
    input.addEventListener('blur', () => { if (input.validity?.badInput) readDates(); });
  }

  function choose(i: number): void {
    while (shown <= i && shown < rows.length) showMore();
    if (chosen !== null) {
      rowOf[chosen]?.classList.toggle('is-selected', false);
      rowOf[chosen]?.removeAttribute('aria-current');
    }
    chosen = i;
    rowOf[i]?.classList.toggle('is-selected', true);
    rowOf[i]?.setAttribute('aria-current', 'true');
    map.choose(i);
  }
  function point(i: number | null): void {
    if (pointed !== null) rowOf[pointed]?.classList.toggle('is-pointed', false);
    pointed = i;
    if (i !== null) rowOf[i]?.classList.toggle('is-pointed', true);
    map.point(i);
  }
  /** Scroll the list to a row, and leave the page where it is. */
  function reveal(i: number): void {
    const r = rowOf[i]?.getBoundingClientRect(), box = list.getBoundingClientRect();
    if (r && r.top < box.top) list.scrollTop += r.top - box.top;
    else if (r && r.bottom > box.bottom) list.scrollTop += r.bottom - box.bottom;
  }

  const titleOf = (m: SurveyMatch): string => m.item.title ?? m.item.id;
  const row = (m: SurveyMatch, i: number): HTMLElement => {
    const title = titleOf(m);
    const line = politeStatus(el('p', { className: 'olv-area-row-status' }));
    const open = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Open', ariaLabel: `Open ${title}` });
    const label = (text: string): void => { open.textContent = text; open.setAttribute('aria-label', `${text} ${title}`); };
    open.addEventListener('click', () => d.open(open, m.item, title, line, (opening, failed) => {
      if (opening) line.textContent = '';
      const ended = failed ? 'Try again' : 'Open';
      label(opening ? 'Opening…' : ended);
    }));
    const [w, s, e, n] = m.item.bbox;
    const facts = [
      acquiredText(m), m.item.dates ? entryText(m.item.dates) : null, m.item.epsg ? `EPSG:${m.item.epsg}` : null,
      `Extent ${w.toFixed(3)}, ${s.toFixed(3)} to ${e.toFixed(3)}, ${n.toFixed(3)}`,
    ].filter(Boolean).join(' · ');
    const item = el('li', { className: 'olv-area-row' }, [
      el('div', { className: 'olv-area-row-text' }, [
        el('span', { className: 'olv-area-row-name', text: title }),
        el('span', { className: `olv-area-row-relation is-${m.relation}`, text: relationText(m) }),
        el('span', { className: 'olv-area-row-facts', text: facts }),
        line,
      ]),
      open,
    ]);
    item.addEventListener('pointerenter', () => point(i));
    item.addEventListener('pointerleave', () => point(null));
    // The row's button is its keyboard route, so the focus chooses as a click does.
    for (const act of ['focusin', 'click']) item.addEventListener(act, () => choose(i));
    return item;
  };
  const kept = (): string => (found.hidden ? '' : ' The list below is from the search before.');
  /** List the next tiles, and give the first of them. */
  const showMore = (): HTMLElement | undefined => {
    const next = rows.slice(shown, shown + PAGE).map((m, i) => row(m, shown + i));
    shown += next.length;
    rowOf.push(...next);
    list.append(...next);
    more.hidden = shown >= rows.length;
    return next[0];
  };
  // The button leaves with the last rows, so the focus goes to the first new one.
  more.addEventListener('click', () => showMore()?.querySelector('button')?.focus());

  const show = (r: SurveySearchResult, asked: SurveyQuery): void => {
    clearFound();
    const c = r.counts;
    partial.hidden = r.complete;
    partial.textContent = r.complete ? '' : `Partial results. The search did not finish: ${r.problem}. Tiles can be missing from this list, so it does not show that an area has no survey.`;
    const figures: Array<readonly [string, number]> = [
      ['Meet the area', c.meets], ['Touch its boundary only', c.touches], ['Unconfirmed', c.unconfirmed], ['Records not readable', c.unreadable],
      ['In the box, clear of the area', c.outsideArea], ['Returned, but outside the dates', c.outsideDates], ['Listed without a clear survey date', c.undated],
    ];
    counts.replaceChildren(...figures.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: fmt(v) })]));
    rows = r.matches;
    showMore();
    map.show(asked.area, r, rows.map((m) => `${titleOf(m)}: ${relationText(m)}`));
    found.hidden = false;
    status.textContent = `${r.complete ? '' : 'Partial results. '}${resultText(r, asked.dates)}`;
  };

  search.addEventListener('click', () => {
    look();
    if (!area || 'refusal' in dates || running) return;
    const mine = new AbortController();
    const query: SurveyQuery = { area, dates };
    running = mine;
    status.textContent = 'Searching.';
    sync();
    cancel.focus();
    const settle = (end: () => void): void => {
      look();
      if (running !== mine) return;
      const hadFocus = document.activeElement === cancel;
      running = null;
      sync();
      if (hadFocus) search.focus(); else focusIfLost(search);
      end();
    };
    searchSurveys(query, {
      signal: mine.signal,
      onPage: (pages, records) => { if (running === mine) status.textContent = `Searching: ${some(pages, 'page', 'pages')} read, ${some(records, 'record', 'records')}.`; },
    }).then(
      (r) => settle(() => show(r, query)),
      (err) => settle(() => { status.textContent = `${d.explain(err instanceof Error ? err.message : String(err))}${kept()}`; }),
    );
  });
  cancel.addEventListener('click', () => {
    if (!stop()) return;
    status.textContent = `The search was cancelled.${kept()}`;
    sync();
    search.focus();
  });

  const element = el('div', { className: 'olv-area-search' }, [
    el('p', { className: 'olv-area-line', text: 'Look for USGS 3DEP survey tiles that meet an area, in the dates you give. The collection covers the United States. The area is an outline from a GeoJSON file, or one drawn on the open scan.' }),
    el('div', { className: 'olv-area-actions' }, [file, pick, drawn, which]),
    areaLine,
    el('div', { className: 'olv-area-actions' }, [first.field, last.field]),
    dateLine,
    el('h3', { className: 'olv-area-head', text: 'What Search sends' }),
    sent,
    el('p', {
      className: 'olv-area-line',
      text: 'Search shares the place you are interested in with this provider, as the box above and the dates. The outline, the file, its name and your scan are not sent. The provider also sees your network address. Nothing is sent before Search. Open then sends the address of the chosen tile, to get a link for reading it.',
    }),
    el('div', { className: 'olv-area-actions' }, [search, cancel]),
    status,
    found,
  ]);
  // The page opens a file dropped on it as a scan, so a drop on this part stops here.
  const keep = (e: DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    document.body.classList.remove('olv-dragging');
  };
  element.addEventListener('dragover', keep);
  element.addEventListener('drop', (e) => {
    keep(e);
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    if (files.length === 1) { void take(files[0]); return; }
    choice++;
    offer(null);
    setArea(null, `${fmt(files.length)} files were dropped and one is read at a time. Drop one.`);
  });
  sync();
  const halt = (): void => {
    if (!stop()) return;
    status.textContent = `The search was stopped.${kept()}`;
    sync();
  };
  return { element, cancel: halt, dispose: () => { halt(); offer(null); } };
}
