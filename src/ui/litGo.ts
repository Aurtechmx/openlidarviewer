/**
 * litGo.ts
 *
 * The round mark at the left of a go pill (`.olv-lt-go`, styled in
 * src/styles/99y6-lit-track.css): the one bright button of a panel. Every
 * panel builds the mark here. It is decoration (`aria-hidden`); the button's
 * text is its name. The icon is built node by node from the shapes below, so
 * no markup string is involved.
 */

import { el } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A stroked path, a filled path, or a stroked circle (centre x, centre y, radius). */
type Shape = { readonly d: string; readonly fill?: true } | { readonly circle: readonly [number, number, number] };

/** One icon per meaning, on a 24 x 24 view box. */
const GLYPH = {
  /** Start or go on. */
  play: [{ d: 'M8 5.5v13l10.5-6.5z', fill: true }],
  /** Finish and keep. */
  tick: [{ d: 'm5 12 5 5L20 7' }],
  /** Go to the next place. */
  arrow: [{ d: 'M5 12h14' }, { d: 'm13 6 6 6-6 6' }],
  /** Save a file. */
  down: [{ d: 'M12 4v11' }, { d: 'm7 10 5 5 5-5' }],
  /** Look at the result. */
  look: [{ circle: [12, 12, 7] }],
  /** Open or send a file in. */
  open: [{ d: 'M12 19V6' }, { d: 'm7 11 5-5 5 5' }],
} as const satisfies Record<string, readonly Shape[]>;

export type GoGlyph = keyof typeof GLYPH;

const SVG_ATTRS: Readonly<Record<string, string>> = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.6',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true',
  focusable: 'false',
};

/** The round mark. It goes first in a `.olv-lt-go` button. */
export function goMark(glyph: GoGlyph = 'play'): HTMLElement {
  const mark = el('span', { className: 'olv-lt-go-mark' });
  mark.setAttribute('aria-hidden', 'true');
  // A minimal test document has no SVG namespace; the mark is then an empty disc.
  if (typeof document.createElementNS !== 'function') return mark;
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries(SVG_ATTRS)) svg.setAttribute(k, v);
  for (const shape of GLYPH[glyph] as readonly Shape[]) {
    if ('circle' in shape) {
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', String(shape.circle[0]));
      circle.setAttribute('cy', String(shape.circle[1]));
      circle.setAttribute('r', String(shape.circle[2]));
      svg.append(circle);
    } else {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', shape.d);
      if (shape.fill) path.setAttribute('fill', 'currentColor');
      svg.append(path);
    }
  }
  mark.append(svg);
  return mark;
}

/**
 * Fill a button with the mark and its text in a label span, and return the
 * span. A caller that rewrites the text later writes to the span, so the mark
 * stays.
 */
export function goLabel(button: HTMLElement, text: string, glyph: GoGlyph = 'play'): HTMLElement {
  const label = el('span', { className: 'olv-lt-go-label', text });
  button.textContent = '';
  button.append(goMark(glyph), label);
  return label;
}

/** Put the mark in front of what a button already holds. */
export function leadWithGoMark(button: HTMLElement, glyph: GoGlyph = 'play'): void {
  button.insertBefore(goMark(glyph), button.firstChild);
}

/**
 * Turn a text button into the panel's go pill: the class, and the mark in
 * front of its text. The mark is a child of the button, so this is for a
 * button whose text is never rewritten; `goLabel` is for one whose text is.
 */
export function asGoPill(button: HTMLElement, glyph: GoGlyph = 'play'): void {
  button.classList.add('olv-lt-go');
  leadWithGoMark(button, glyph);
}
