/**
 * measureRowParts.ts
 *
 * The parts of a Measurements row that keep it readable in a narrow panel.
 *
 * `readingParts` cuts a measured value into parts for display: each figure
 * with its unit ("256.00 m²") is a part that must stay on one line, and
 * everything between the figures may wrap. The parts joined in order are the
 * text unchanged, so the row lays a value out part by part without altering
 * what it says. It reads the string only: no units logic.
 *
 * `readingValue` builds the value element from those parts, and `savedDot` is
 * the mark at the head of a listed measurement: the done dot of the step
 * track (src/ui/litTrack.ts), as decoration.
 */

import { el } from './dom';
import { trackDot } from './litTrack';

export interface ReadingPart {
  readonly text: string;
  /** True for a figure and its unit: never broken across lines. */
  readonly keep: boolean;
}

/**
 * A number, then an optional unit: either a symbol right after it (° or %),
 * or one space and a short token (m, m², ft, km, %) that ends at a space, a
 * separator or the end. A longer word after a number is prose, not a unit.
 */
const FIGURE = /[+\-\u2212]?\d[\d.,]*(?:[°%]|[ \u00a0](?![×·x/])[^\s\d×·,;:()/]{1,4}(?=$|[\s×·,;:()/]))?/gu;

export function readingParts(text: string): ReadingPart[] {
  const parts: ReadingPart[] = [];
  let at = 0;
  for (const m of text.matchAll(FIGURE)) {
    const start = m.index ?? 0;
    if (start > at) parts.push({ text: text.slice(at, start), keep: false });
    parts.push({ text: m[0], keep: true });
    at = start + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), keep: false });
  return parts;
}

/** The value of a row: a figure and its unit in one unbroken span, the rest as plain text. */
export function readingValue(text: string): HTMLElement {
  return el('span', { className: 'olv-mp-value' }, readingParts(text).map((p) => (p.keep ? el('span', { className: 'olv-mp-num', text: p.text }) : p.text)));
}

/** The dot at the head of a listed measurement. `kind` is its hover title, as before. */
export function savedDot(kind: string): HTMLElement {
  const dot = trackDot('done');
  dot.classList.add('olv-mp-kind');
  dot.title = kind;
  return dot;
}
