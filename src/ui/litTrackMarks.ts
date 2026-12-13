/**
 * litTrackMarks.ts
 *
 * The round marks of the Analyse home's branch rows: a play triangle on a
 * row's own control, and a row's glyph. A mark is decoration (`aria-hidden`);
 * the control's own text names what it does. The mark of a go pill is not
 * made here: src/ui/litGo.ts makes it.
 */

import { trackIconDot } from './litTrack';

const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><path d="M7 4.5v15l12-7.5z"/></svg>',
} as const;

/**
 * A mark with the given class holding a static icon. Built by the track's own
 * icon holder, the one place a trusted icon string becomes markup.
 */
export function trackMark(className: string, icon: keyof typeof ICON | string): HTMLElement {
  const mark = trackIconDot(icon in ICON ? ICON[icon as keyof typeof ICON] : icon);
  mark.className = className;
  return mark;
}
