/**
 * litDataParts.ts
 *
 * Small DOM pieces the Data tab, the Classes page, the two Field Simulation
 * labs and the streaming panel share on top of the step track
 * (src/ui/litTrack.ts), styled by src/styles/99y6d-lit-data.css: a notice
 * line with its amber dot, a share bar, and a stage track that is built once
 * and then only told which stage it is at.
 * Presentation only: nothing here reads or changes a scan or a run.
 */

import { el } from './dom';
import { buildTrack, trackDot, type TrackStepState } from './litTrack';

/**
 * A notice: the amber dot beside the line it marks. The line keeps its own
 * element, classes and text; this only adds the dot and the note colour.
 */
export function noticeLine(line: HTMLElement): HTMLElement {
  line.classList.add('olv-lt-note');
  return el('div', { className: 'olv-lt-notice' }, [trackDot('note'), line]);
}

export interface ShareBarPart {
  /** Share of the whole, in any unit; the parts are drawn in proportion. */
  readonly share: number;
  readonly color: readonly [number, number, number];
}

/**
 * One bar split by share. Decoration (`aria-hidden`): the list beside it
 * carries the names and the figures. A part with no share draws nothing.
 */
export function shareBar(): { readonly element: HTMLElement; set(parts: readonly ShareBarPart[]): void } {
  const element = el('div', { className: 'olv-lt-sharebar' });
  element.setAttribute('aria-hidden', 'true');
  const set = (parts: readonly ShareBarPart[]): void => {
    const drawn = parts.filter((p) => p.share > 0);
    element.hidden = drawn.length === 0;
    element.replaceChildren(...drawn.map((p) => {
      const part = el('span', { className: 'olv-lt-sharebar-part' });
      part.style.flexGrow = String(p.share);
      part.style.background = `rgb(${p.color[0]}, ${p.color[1]}, ${p.color[2]})`;
      return part;
    }));
  };
  set([]);
  return { element, set };
}

export interface StageTrack {
  readonly element: HTMLElement;
  /**
   * Show the stages in these states. `runningInto` is the index of the stage
   * being worked on now, whose line shows moving dashes. The track is rebuilt
   * only when what it shows has changed, so a status poll does not restart
   * the pulse.
   */
  set(states: readonly TrackStepState[], runningInto?: number): void;
  /** The stage at `current` is next, the ones before it are done, the rest are ahead. */
  setCurrent(current: number): void;
}

/** A small horizontal track over a fixed list of stage names. */
export function stageTrack(labels: readonly string[], ariaLabel: string): StageTrack {
  const element = el('div', { className: 'olv-lt-stages' });
  let shown = '';
  const set = (states: readonly TrackStepState[], runningInto?: number): void => {
    const key = `${states.join(',')}|${runningInto ?? ''}`;
    if (key === shown) return;
    shown = key;
    element.replaceChildren(buildTrack(
      labels.map((label, i) => ({ label, state: states[i] ?? 'later' })),
      { label: ariaLabel, small: true, runningInto },
    ));
  };
  const setCurrent = (current: number): void => {
    set(labels.map((_, i) => (i < current ? 'done' : i === current ? 'next' : 'later')));
  };
  return { element, set, setCurrent };
}
