/**
 * classifyRunTrack.ts
 *
 * The classifier's steps as a small step track, shown beside the step line
 * while Auto-classify or Fill unclassified runs. The steps are the ones the
 * run names (`CLASSIFY_PHASES`), so the track cannot show a step the run does
 * not have. It is decoration (`aria-hidden`): the step line is the live region
 * that says where the run is.
 */

import { el } from './dom';
import { buildTrack, type TrackStepState } from './litTrack';
import { CLASSIFY_PHASES } from '../render/class/classifyCopy';

export interface ClassifyRunTrack {
  readonly element: HTMLElement;
  /**
   * Show the run at `phase`; with no run the track is empty. The track is
   * rebuilt only when the run starts, ends or reaches another step.
   */
  set(running: boolean, phase?: string): void;
}

export function createClassifyRunTrack(): ClassifyRunTrack {
  const element = el('div', { className: 'olv-reclass-track' });
  element.setAttribute('aria-hidden', 'true');
  // What the track shows now: null with no run, else the index of the step.
  // A progress report that changes neither leaves the track alone, so the
  // pulse and the moving dashes are not restarted by every percentage.
  let shown: number | null = null;
  return {
    element,
    set(running, phase) {
      if (!running) {
        if (shown !== null) element.replaceChildren();
        shown = null;
        return;
      }
      // A phase the list does not name (or none yet) marks no step.
      const at = phase ? (CLASSIFY_PHASES as readonly string[]).indexOf(phase) : -1;
      if (shown === at) return;
      shown = at;
      const steps = CLASSIFY_PHASES.map((label, i) => {
        const state: TrackStepState = at < 0 || i > at ? 'later' : i < at ? 'done' : 'next';
        return { label, state };
      });
      element.replaceChildren(buildTrack(steps, { small: true, ...(at > 0 ? { runningInto: at } : {}) }));
    },
  };
}
