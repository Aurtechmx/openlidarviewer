/**
 * areaMap.ts: the drawing beside the list of an area search. It holds the
 * searched outline, the outline of each listed tile, and hatching where no
 * listed tile lies over the area.
 *
 * The drawing is one stop for the Tab key. Arrow keys go through the tiles in
 * the order of the list, and Enter goes to the row's button. A click takes the
 * smallest tile at that place, and another click there takes the next one. A
 * paragraph says in words what the hatching shows.
 *
 * It draws what the search already returned and asks for nothing.
 */
import { el } from './dom';
import type { SurveyArea, SurveySearchResult } from '../io/catalog/surveyAreaSearch';
import { drawingText, surveyDrawing, type SurveyDrawing } from '../io/catalog/surveyDrawing';

export interface AreaMapDeps {
  /** A tile was chosen in the drawing, by its place in the list. */
  readonly choose: (index: number) => void;
  /** The pointer is over this tile, or over none. */
  readonly point: (index: number | null) => void;
  /** Go to the button of the chosen tile's row. */
  readonly go: (index: number) => void;
}

export interface AreaMap {
  readonly element: HTMLElement;
  /** Draw a finished search. `names` describe the listed tiles, in their order. */
  show(area: SurveyArea, result: SurveySearchResult, names: readonly string[]): void;
  clear(): void;
  choose(index: number): void;
  point(index: number | null): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const HINT = 'Choose a tile here or in the list to see it in both. A second press at one place takes the next tile there. By keyboard, arrow keys go through the tiles and Enter goes to Open.';
let made = 0;

function svg(tag: string, attrs: Readonly<Record<string, string | number>>, children: readonly SVGElement[] = []): SVGElement {
  const e = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') for (const c of String(v).split(' ')) e.classList.add(c);
    else e.setAttribute(k, String(v));
  }
  e.append(...children);
  return e;
}

export function createAreaMap(d: AreaMapDeps): AreaMap {
  const id = `olv-area-map-${++made}`;
  const map = svg('svg', { class: 'olv-area-map', role: 'listbox', tabindex: 0, 'aria-label': 'Drawing of the searched area and the listed tiles', 'aria-describedby': `${id}-text` });
  const text = el('p', { className: 'olv-area-line olv-area-map-text' });
  text.id = `${id}-text`;
  const name = el('p', { className: 'olv-area-line olv-area-map-name' });
  const key = el('ul', { className: 'olv-area-key', ariaLabel: 'Key to the drawing' });
  const element = el('div', { className: 'olv-area-map-box' }, [map as unknown as HTMLElement, name, key, text, el('p', { className: 'olv-area-line', text: HINT })]);
  element.hidden = true;

  let drawing: SurveyDrawing | null = null;
  let names: readonly string[] = [];
  let shapes: SVGElement[] = [];
  let chosen: number | null = null;
  let pointed: number | null = null;

  /** Name a tile: the one pointed at or chosen last. */
  const say = (i: number | null): void => {
    name.textContent = i === null || names[i] === undefined ? 'No tile chosen.' : names[i];
  };
  const point = (index: number | null): void => {
    if (index === pointed) return;
    if (pointed !== null) shapes[pointed]?.classList.toggle('is-pointed', false);
    pointed = index;
    if (index !== null) shapes[index]?.classList.toggle('is-pointed', true);
    say(index ?? chosen);
  };
  const mark = (index: number, on: boolean): void => {
    const shape = shapes[index];
    shape?.classList.toggle('is-selected', on);
    shape?.setAttribute('aria-selected', String(on));
  };
  const choose = (index: number): void => {
    if (chosen !== null) mark(chosen, false);
    chosen = index;
    mark(index, true);
    if (shapes[index]) map.setAttribute('aria-activedescendant', `${id}-${index}`);
    else map.removeAttribute('aria-activedescendant');
    say(index);
  };

  /** The tiles under the pointer, smallest first. */
  const under = (e: MouseEvent): readonly number[] => {
    const m = (map as SVGSVGElement).getScreenCTM()?.inverse();
    if (!m || !drawing) return [];
    return drawing.at(m.a * e.clientX + m.c * e.clientY + m.e, m.b * e.clientX + m.d * e.clientY + m.f);
  };
  map.addEventListener('pointermove', (e) => {
    const first = under(e)[0] ?? null;
    if (first !== pointed) d.point(first);
  });
  map.addEventListener('pointerleave', () => d.point(null));
  map.addEventListener('click', (e) => {
    const there = under(e);
    if (there.length > 0) d.choose(there[(chosen === null ? 0 : there.indexOf(chosen) + 1) % there.length]!);
  });
  map.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const last = shapes.length - 1;
    const to: Partial<Record<string, number>> = {
      ArrowDown: Math.min((chosen ?? -1) + 1, last), ArrowRight: Math.min((chosen ?? -1) + 1, last),
      ArrowUp: Math.max((chosen ?? 0) - 1, 0), ArrowLeft: Math.max((chosen ?? 0) - 1, 0), Home: 0, End: last,
    };
    const next = to[e.key];
    if (next === undefined && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    // The page has its own uses for these keys.
    e.stopPropagation();
    if (next !== undefined) d.choose(next);
    else if (chosen !== null) d.go(chosen);
  });

  const clear = (): void => {
    drawing = null;
    names = [];
    shapes = [];
    chosen = null;
    pointed = null;
    map.replaceChildren();
    map.removeAttribute('aria-activedescendant');
    element.hidden = true;
  };

  const show = (area: SurveyArea, result: SurveySearchResult, labels: readonly string[]): void => {
    clear();
    if (result.matches.length === 0) return;
    const plan = surveyDrawing(area, result.matches);
    drawing = plan;
    names = labels;
    const { width, height } = plan;
    const frame = { x: 0, y: 0, width, height };
    const evenOdd = { 'fill-rule': 'evenodd' };
    // Two tiles that share an edge can be drawn a few steps apart, which is no gap.
    const seam = { fill: 'black', stroke: 'black', 'stroke-width': 4 * plan.step };
    const gaps = plan.left > 0 ? [] : [
      svg('defs', {}, [
        svg('pattern', { id: `${id}-hatch`, width: 22, height: 22, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [svg('rect', { class: 'olv-area-hatch', width: 7, height: 22 })]),
        svg('mask', { id: `${id}-open`, maskUnits: 'userSpaceOnUse', ...frame }, [
          svg('rect', { fill: 'white', ...frame }),
          ...plan.tiles.flatMap((t) => t.paths.map((path) => svg('path', { d: path, ...evenOdd, ...seam }))),
        ]),
      ]),
      svg('path', { class: 'olv-area-gap', d: plan.outline, ...evenOdd, fill: `url(#${id}-hatch)`, mask: `url(#${id}-open)`, 'aria-hidden': 'true' }),
    ];
    shapes = plan.tiles.map((t, i) => svg('g', {
      class: `olv-area-tile${t.extentOnly ? ' is-extent' : ''}`, id: `${id}-${i}`, role: 'option',
      'aria-selected': 'false', 'aria-label': labels[i] ?? '', 'aria-posinset': i + 1, 'aria-setsize': plan.tiles.length,
    }, t.paths.map((path) => svg('path', { d: path, ...evenOdd }))));
    map.setAttribute('viewBox', `0 0 ${width.toFixed(1)} ${height.toFixed(1)}`);
    map.replaceChildren(...gaps, ...plan.order.map((i) => shapes[i]!), svg('path', { class: 'olv-area-outline', d: plan.outline, 'aria-hidden': 'true' }));

    const sample = (cls: string): SVGElement => svg('svg', { class: 'olv-area-swatch', viewBox: '0 0 28 14', 'aria-hidden': 'true' }, [
      svg('g', { class: cls }, [cls === 'olv-area-gap'
        ? svg('path', { class: 'olv-area-hatch', d: 'M2 13L8 1H12L6 13ZM11 13L17 1H21L15 13ZM20 13L26 1H28V5L24 13Z' })
        : svg('path', { d: 'M2 2H26V12H2Z' })]),
    ]);
    const entries: Array<readonly [string, string]> = [['olv-area-outline', 'Searched area'], ['olv-area-tile', 'Outline of a listed tile']];
    if (plan.tiles.some((t) => t.extentOnly)) entries.push(['olv-area-tile is-extent', 'Tile without a usable outline, drawn by its extent']);
    if (plan.left === 0) entries.push(['olv-area-gap', 'In the area, under no listed tile']);
    key.replaceChildren(...entries.map(([cls, label]) => el('li', {}, [sample(cls) as unknown as HTMLElement, el('span', { text: label })])));
    text.textContent = drawingText(plan, result.complete);
    say(null);
    element.hidden = false;
  };

  return { element, show, clear, choose, point };
}
