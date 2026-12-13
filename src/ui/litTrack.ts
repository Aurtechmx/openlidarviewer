/**
 * litTrack.ts
 *
 * DOM helpers for the step track styled by src/styles/99y6-lit-track.css: a
 * round dot per step, a line between two steps, a horizontal track built from
 * a list of `{ label, state }`, and one stop of a vertical rail.
 *
 * A track is for work that has a real order. The dot is decoration
 * (`aria-hidden`): its state shows as a glyph or a number as well as a colour,
 * and the step beside it carries the state for assistive tech (`data-state`,
 * and `aria-current="step"` on the next step).
 */

import { el } from './dom';
import { svg } from './dockIcons';

/** What a step is: finished, the one to do now, still ahead, a notice to read, or one that can be skipped. */
export type TrackStepState = 'done' | 'next' | 'later' | 'note' | 'optional';

/** The line between two steps: not reached, finished, or being worked on now. */
export type TrackLineState = 'plain' | 'lit' | 'running';

export interface TrackStepDef {
  readonly label: string;
  readonly state: TrackStepState;
}

export interface TrackOptions {
  /** The accessible name of the list. */
  readonly label?: string;
  /** Index of the step being worked on: the line into it shows moving dashes. */
  readonly runningInto?: number;
  /** The compact size, for a track inside a card. */
  readonly small?: boolean;
}

export interface RailStopDef {
  readonly state: TrackStepState;
  /** The number on a next or later dot. */
  readonly mark?: string;
  /** The line down to the following stop. Leave it out on the last stop. */
  readonly line?: TrackLineState;
}

/** A tick, an exclamation mark and a plus: the glyph is the state, the colour only repeats it. */
const GLYPH: Partial<Record<TrackStepState, string>> = {
  done: svg('<path d="m5 12 5 5L20 7"/>'),
  note: svg('<path d="M12 7v6"/><path d="M12 17h.01"/>'),
  optional: svg('<path d="M12 6v12"/><path d="M6 12h12"/>'),
};

/** One dot. `mark` is the number a next or later dot shows; the other states draw their own glyph. */
export function trackDot(state: TrackStepState, mark?: string): HTMLElement {
  const glyph = GLYPH[state];
  const dot = glyph
    ? el('span', { className: `olv-lt-dot is-${state}`, unsafeHtml: glyph })
    : el('span', { className: `olv-lt-dot is-${state}`, text: mark ?? '' });
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/**
 * A dot holding a caller's icon and no state of its own: the element that
 * holds it sets the look (a tab on the tab track, lit or current). `icon` is
 * trusted static SVG markup written in the source, never user text.
 */
export function trackIconDot(icon: string): HTMLElement {
  const dot = el('span', { className: 'olv-lt-dot', unsafeHtml: icon });
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/** The line between two steps. Decoration: the steps on either side carry the state. */
export function trackLine(state: TrackLineState = 'plain'): HTMLElement {
  const line = el('span', { className: 'olv-lt-line' });
  if (state === 'lit') line.classList.add('is-lit');
  else if (state === 'running') line.classList.add('is-running');
  line.setAttribute('aria-hidden', 'true');
  return line;
}

/**
 * A horizontal track: each step is a dot over its label, joined by lines. The
 * line after a finished step is lit; the line into `runningInto` shows moving
 * dashes while that step is being worked on.
 */
export function buildTrack(steps: ReadonlyArray<TrackStepDef>, opts: TrackOptions = {}): HTMLElement {
  const root = el('div', { className: 'olv-lt-track' });
  if (opts.small) root.classList.add('is-small');
  root.setAttribute('role', 'list');
  if (opts.label) root.setAttribute('aria-label', opts.label);
  steps.forEach((step, i) => {
    if (i > 0) {
      const lineState: TrackLineState =
        opts.runningInto === i ? 'running' : steps[i - 1].state === 'done' ? 'lit' : 'plain';
      root.append(trackLine(lineState));
    }
    const item = el('div', { className: `olv-lt-step is-${step.state}` }, [
      trackDot(step.state, String(i + 1)),
      el('span', { className: 'olv-lt-label', text: step.label }),
    ]);
    item.setAttribute('role', 'listitem');
    item.dataset.state = step.state;
    if (step.state === 'next') item.setAttribute('aria-current', 'step');
    root.append(item);
  });
  return root;
}

/**
 * One stop of a vertical rail: the dot with its line down on the left, the
 * stop's own content on the right. Stack the stops inside an `.olv-lt-rail`.
 */
export function buildRailStop(def: RailStopDef, body: ReadonlyArray<Node | string>): HTMLElement {
  const mark = el('div', { className: 'olv-lt-stop-mark' }, [trackDot(def.state, def.mark)]);
  if (def.line) mark.append(trackLine(def.line));
  const stop = el('div', { className: `olv-lt-stop is-${def.state}` }, [
    mark,
    el('div', { className: 'olv-lt-stop-body' }, [...body]),
  ]);
  stop.dataset.state = def.state;
  return stop;
}
