/**
 * analyseHomeTrack.ts
 *
 * The pieces the Analyse home is drawn with (styles in
 * src/styles/99y6a-lit-analyse.css): Terrain as the first stop of a vertical
 * rail, a second stop the analyses that read the ground surface branch off
 * (Contours, Flow Pulse, Terrain Access), and the analyses that need no
 * terrain as plain rows under the rail. Each helper lays out nodes the home
 * built; none decides a status or wires a click.
 *
 * Every dot, glyph, line and play mark here is decoration (`aria-hidden`). A
 * row's state is its badge and its reason, which the home writes as text.
 */

import { el } from '../../ui/dom';
import { trackDot, trackIconDot, trackLine, type TrackLineState, type TrackStepState } from '../../ui/litTrack';
import { asGoPill } from '../../ui/litGo';
import { trackMark } from '../../ui/litTrackMarks';

/** The rows drawn as branches of the second stop, in the order the home lists them. */
export type BranchId = 'contours' | 'flow-pulse' | 'terrain-access';

/** The heading of the second stop. */
const USE_SURFACE = 'Use the surface';

/** What a terrain run does, as the three marks of the small track on the Terrain stop. */
const MINI_STEPS: ReadonlyArray<{ readonly label: string; readonly icon: string }> = [
  {
    label: 'Points',
    icon: '<svg viewBox="0 0 12 12" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><circle cx="3" cy="3" r="1.2"/><circle cx="8.5" cy="2.5" r="1.2"/><circle cx="6" cy="6.5" r="1.2"/><circle cx="2.5" cy="9" r="1.2"/><circle cx="9.5" cy="9" r="1.2"/></svg>',
  },
  {
    label: 'Ground',
    icon: '<svg viewBox="0 0 12 12" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="currentColor"><circle cx="2" cy="8" r="1.2"/><circle cx="6" cy="6" r="1.2"/><circle cx="10" cy="8" r="1.2"/></svg>',
  },
  {
    label: 'Surface',
    icon: '<svg viewBox="0 0 12 12" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M1 8.5C3.5 8 4.5 4 6.5 4s2.5 3 4.5 3.5"/></svg>',
  },
];
const MINI_LABEL = 'Points, then ground, then surface';
/** The same while the run is on: the moving dashes are not the only sign of it. */
const MINI_LABEL_RUNNING = 'Running: points, then ground, then surface';

/** One line glyph per branch: contour rings, two streams joining, a route to a flag. */
const BRANCH_GLYPH: Readonly<Record<BranchId, string>> = {
  contours:
    '<svg viewBox="0 0 26 26" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M3 14C3 7 8 3 14 4s10 5 9 11-7 8-13 7c-4-1-7-4-7-8z" stroke-width="1.2" opacity=".6"/><path d="M8 14c0-4 3-6 6-5 3 0 5 3 4 6s-4 3-7 3c-2-1-3-2-3-4z" stroke-width="2"/><circle cx="13.5" cy="13.5" r="1" fill="currentColor" stroke="none"/></svg>',
  'flow-pulse':
    '<svg viewBox="0 0 26 26" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M5 4c1 5 4 7 8 8" stroke-width="1.4" opacity=".7"/><path d="M21 4c-1 5-4 7-8 8" stroke-width="1.4" opacity=".7"/><path d="M13 12v8" stroke-width="2.4"/><circle cx="13" cy="22" r="1.8" fill="currentColor" stroke="none"/></svg>',
  'terrain-access':
    '<svg viewBox="0 0 26 26" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="5" cy="21" r="2" stroke-width="1.6"/><path d="M7 20c6 0 2-10 8-11 3-1 4-2 5-3" stroke-width="2"/><path d="M20 7V2M20 2h4l-1 1.5 1 1.5h-4" stroke-width="1.4" stroke-linejoin="round"/></svg>',
};

/** Put `mark` before a control's own text. */
function lead(control: HTMLElement, mark: HTMLElement): void {
  control.insertBefore(mark, control.firstChild);
}

/** Draw `button` as the home's one bright button: the round play mark, then its text. */
export function asGoButton(button: HTMLElement): void {
  asGoPill(button, 'play');
}

/** Give a branch row's control its round play mark; `after` puts it at the end of a heading. */
export function addPlayMark(control: HTMLElement, after = false): void {
  const mark = trackMark('olv-ah-play', 'play');
  if (after) control.append(mark);
  else lead(control, mark);
}

/**
 * The dot of the Terrain stop. Next while its run is the thing to do, a tick
 * once a ground surface exists and its row reads Ready, a notice when
 * something blocks it, the run was not usable, or the surface it made is held
 * at Review, and a plain ring with no scan open.
 */
export function terrainStepState(o: { hasScan: boolean; hasDtm: boolean; blocked: boolean; review: boolean; offered: boolean }): TrackStepState {
  if (!o.hasScan) return 'later';
  if (o.blocked) return 'note';
  if (o.hasDtm) return o.review ? 'note' : 'done';
  return o.offered ? 'next' : 'later';
}

/** The small track on the Terrain stop: what the run does, with moving dashes while it runs. */
export function miniTrack(running: boolean): HTMLElement {
  const track = el('div', { className: 'olv-lt-track is-small olv-ah-mini' });
  track.setAttribute('role', 'img');
  track.setAttribute('aria-label', running ? MINI_LABEL_RUNNING : MINI_LABEL);
  MINI_STEPS.forEach((step, i) => {
    if (i > 0) track.append(trackLine(running ? 'running' : 'plain'));
    track.append(el('span', { className: 'olv-lt-step' }, [
      trackIconDot(step.icon),
      el('span', { className: 'olv-lt-label', text: step.label }),
    ]));
  });
  return track;
}

/** The Terrain row as the first stop: its dot and the line down, then the row's own parts. */
export function terrainStop(row: HTMLElement, state: TrackStepState, line: TrackLineState, parts: ReadonlyArray<HTMLElement>): HTMLElement {
  row.classList.add('olv-lt-stop', 'olv-ah-step');
  row.dataset.state = state;
  row.append(
    el('div', { className: 'olv-lt-stop-mark' }, [trackDot(state, '1'), trackLine(line)]),
    el('div', { className: 'olv-lt-stop-body' }, [...parts]),
  );
  return row;
}

/**
 * The second stop: its dot, its heading and the branch rows. `open` is true
 * once a usable ground surface exists: the dot then wears the steady ring of
 * the place the reader has reached. It never pulses.
 */
export function surfaceStop(open: boolean, branches: ReadonlyArray<HTMLElement>): HTMLElement {
  const dot = trackDot('later', '2');
  if (open) {
    dot.classList.remove('is-later');
    dot.classList.add('is-here');
  }
  const title = el('div', { className: 'olv-ah-stop-title', text: USE_SURFACE });
  title.id = 'olv-ah-use-surface';
  const list = el('ul', { className: 'olv-ah-branches' }, [...branches]);
  list.setAttribute('aria-labelledby', title.id);
  const stop = el('li', { className: 'olv-ah-stop olv-lt-stop' }, [
    el('div', { className: 'olv-lt-stop-mark' }, [dot, trackLine('plain')]),
    el('div', { className: 'olv-lt-stop-body' }, [title]),
    list,
  ]);
  if (open) stop.classList.add('is-open');
  return stop;
}

/** A row as a branch of the second stop: its round glyph, then the row's own parts. */
export function branchRow(row: HTMLElement, id: BranchId, parts: ReadonlyArray<HTMLElement>): HTMLElement {
  row.classList.add('olv-ah-branch');
  row.append(
    trackMark('olv-ah-glyph', BRANCH_GLYPH[id]),
    el('div', { className: 'olv-ah-branch-body' }, [...parts]),
  );
  return row;
}

/**
 * The small dot at the head of a row under the rail. It repeats the badge:
 * a tick for Ready, an exclamation mark for Review, a plain ring otherwise.
 */
export function addStatusDot(head: HTMLElement, tone: string): void {
  const state: TrackStepState = tone === 'ready' ? 'done' : tone === 'review' ? 'note' : 'later';
  const dot = trackDot(state);
  dot.classList.add('olv-ah-dot');
  lead(head, dot);
}
