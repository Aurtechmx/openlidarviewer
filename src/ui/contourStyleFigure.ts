/**
 * contourStyleFigure.ts
 *
 * A small drawing of the two contour line styles for the Contours in 3D
 * card: four evenly spaced rings of one rounded hill. The second ring from
 * the outside is the index line. Each style is named on its own ring, the
 * word interrupting the line as a contour label does: "Index" on the index
 * ring, "Intermediate" on the ring inside it. It is a drawing of the styles,
 * not of the user's contours: no numbers, no elevations, no scale.
 *
 * The drawing follows three settings. With index emphasis on, the index ring
 * takes the brighter colour the scene gives an index line and is slightly
 * heavier, no more: the scene shows emphasis as brightness, not as width.
 * With it off the index ring matches the others. The line group takes the layer's
 * opacity, held at a floor so the figure stays readable. A lift moves the
 * rings, and the words on them, up a few pixels.
 *
 * The line colours are the scene's own (model/contourLayerStyle.ts). The
 * lines are hidden from assistive technology; the image has a short name and
 * the two words are real text. Nothing moves. Built with createElementNS and
 * presentation attributes: no markup strings, no inline style.
 */

import { contourLineCssColour } from '../model/contourLayerStyle';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const FIGURE_WIDTH = 227;
export const FIGURE_HEIGHT = 72;
/** Stroke of an intermediate line, and of the index line without emphasis. */
export const LINE_WIDTH = 0.8;
/** Stroke of the emphasised index line: a hint of weight beside its brighter colour. */
export const INDEX_BOLD_WIDTH = 1.2;
/** The figure never fades past this, whatever the layer's opacity. */
export const MIN_FIGURE_OPACITY = 0.2;
/** Pixels the rings move up per unit of lift, and the most they move. */
export const LIFT_PX_PER_UNIT = 3;
export const MAX_LIFT_PX = 6;

/** The hill's centre, a little left of the middle so the rings do not read as a target. */
const CX = 100;
const CY = 38;
/** Ring radii, outside first, evenly spaced. */
const RINGS: ReadonlyArray<readonly [number, number]> = [[96, 32], [72, 24], [48, 16], [24, 8]];
/** The index line: the second ring from the outside. */
export const INDEX_RING = 1;
/** The ring that carries the word for the other style. */
const LABELLED_PLAIN_RING = 2;

export interface ContourFigureState {
  readonly indexEmphasis: boolean;
  /** 0..1. */
  readonly opacity: number;
  /** Display lift, in the scan's vertical unit. */
  readonly heightOffset: number;
}

export interface ContourStyleFigure {
  readonly element: SVGElement;
  update(state: ContourFigureState): void;
}

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

const n1 = (v: number): string => (Math.round(v * 10) / 10).toString();

/**
 * One ring as a path. `gap` leaves the stroke open for a word: at the ring's
 * right side (half the gap's height) or at its bottom (half its width).
 */
function ringPath(rx: number, ry: number, gap?: { readonly side: 'right' | 'bottom'; readonly half: number }): string {
  if (!gap) {
    return `M${n1(CX - rx)} ${CY}A${rx} ${ry} 0 1 1 ${n1(CX + rx)} ${CY}A${rx} ${ry} 0 1 1 ${n1(CX - rx)} ${CY}`;
  }
  if (gap.side === 'right') {
    const dy = Math.min(gap.half, ry * 0.9);
    const dx = rx * Math.sqrt(1 - (dy / ry) ** 2);
    // From just under the gap, the long way round, to just over it.
    return `M${n1(CX + dx)} ${n1(CY + dy)}A${rx} ${ry} 0 1 1 ${n1(CX + dx)} ${n1(CY - dy)}`;
  }
  const dx = Math.min(gap.half, rx * 0.9);
  const dy = ry * Math.sqrt(1 - (dx / rx) ** 2);
  // From the left edge of the gap, over the top, to its right edge.
  return `M${n1(CX - dx)} ${n1(CY + dy)}A${rx} ${ry} 0 1 1 ${n1(CX + dx)} ${n1(CY + dy)}`;
}

/** Create the figure, drawn for the default settings until `update` is called. */
export function createContourStyleFigure(): ContourStyleFigure {
  const root = svgEl('svg', {
    class: 'olv-contour-fig',
    viewBox: `0 0 ${FIGURE_WIDTH} ${FIGURE_HEIGHT}`,
    role: 'img',
    'aria-label': 'Index and intermediate contour lines',
    focusable: 'false',
  });
  const lines = svgEl('g', {
    class: 'olv-contour-fig-lines',
    'aria-hidden': 'true',
    fill: 'none',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  const paths = RINGS.map(([rx, ry], i) => {
    const gap = i === INDEX_RING
      ? ({ side: 'right', half: 7 } as const)
      : i === LABELLED_PLAIN_RING
        ? ({ side: 'bottom', half: 32 } as const)
        : undefined;
    const path = svgEl('path', { d: ringPath(rx, ry, gap), fill: 'none' });
    if (i === INDEX_RING) path.setAttribute('class', 'is-index');
    lines.append(path);
    return path;
  });
  // The words sit in the gaps: centred on the ring, so they move with it.
  const words = svgEl('g', { class: 'olv-contour-fig-words' });
  const word = (text: string, cls: string, x: number, y: number): SVGElement => {
    const node = svgEl('text', { class: `olv-contour-fig-label ${cls}`, x: n1(x), y: n1(y), 'text-anchor': 'middle', 'dominant-baseline': 'central' });
    node.textContent = text;
    return node;
  };
  words.append(
    word('Index', 'is-index', CX + RINGS[INDEX_RING][0], CY),
    word('Intermediate', 'is-plain', CX, CY + RINGS[LABELLED_PLAIN_RING][1]),
  );
  root.append(lines, words);

  const update = (state: ContourFigureState): void => {
    paths.forEach((path, i) => {
      const bold = state.indexEmphasis && i === INDEX_RING;
      path.setAttribute('stroke', contourLineCssColour(bold));
      path.setAttribute('stroke-width', String(bold ? INDEX_BOLD_WIDTH : LINE_WIDTH));
    });
    const opacity = Number.isFinite(state.opacity) ? Math.min(1, Math.max(MIN_FIGURE_OPACITY, state.opacity)) : 1;
    lines.setAttribute('opacity', String(opacity));
    const lift = Number.isFinite(state.heightOffset) ? Math.min(MAX_LIFT_PX, Math.max(0, state.heightOffset * LIFT_PX_PER_UNIT)) : 0;
    const move = `translate(0 ${lift === 0 ? '0' : `-${n1(lift)}`})`;
    lines.setAttribute('transform', move);
    words.setAttribute('transform', move);
  };
  update({ indexEmphasis: true, opacity: 1, heightOffset: 0 });
  return { element: root, update };
}
