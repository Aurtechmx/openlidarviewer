/**
 * batchTrack.ts
 *
 * What the batch converter's step track and per-file dots show, worked out
 * from the dialog's own state. No DOM here: BatchConverter.ts draws the result
 * with the helpers in litTrack.ts.
 *
 * The steps are the dialog's sections in the order they are laid out, then the
 * run. A step is finished once nothing in it blocks the run, the first one
 * that does block it is the step to do now, and the ones after it wait.
 */

import type { BatchPhase } from '../convert/convertRunner';
import type { TrackStepDef, TrackStepState } from './litTrack';

/** The section titles of the dialog, then its run button. */
export const CONVERTER_STEP_LABELS = ['Files', 'Output format', 'Coordinate system', 'Convert'] as const;

/** The section whose input stops the run: no file queued, or an EPSG field. */
export type ConverterBlock = 'files' | 'crs';

export interface ConverterTrackState {
  /** Files in the queue. */
  readonly files: number;
  /** The section the validation refused, when the queue is not empty. */
  readonly blockedAt?: ConverterBlock;
}

/** The four steps with their states. */
export function converterSteps(state: ConverterTrackState): TrackStepDef[] {
  const at = state.files === 0 ? 0 : state.blockedAt === 'crs' ? 2 : 3;
  return CONVERTER_STEP_LABELS.map((label, i) => {
    const step: TrackStepState = i < at ? 'done' : i === at ? 'next' : 'later';
    return { label, state: step };
  });
}

/** Where one queued file stands in the run. */
export type BatchFileState = 'waiting' | 'running' | 'done' | 'withheld' | 'checked' | 'failed';

/**
 * The state as a word, for a reader who cannot see the dot. A file that waits
 * has none: its row is only its name and size.
 */
export const FILE_STATE_WORD: Readonly<Record<BatchFileState, string>> = {
  waiting: '',
  running: 'Converting',
  done: 'Converted',
  withheld: 'Withheld',
  checked: 'Losses listed',
  failed: 'Failed',
};

/** The state a file is in once the run reports `phase` for it. */
export function fileStateAfter(phase: BatchPhase): BatchFileState {
  if (phase === 'done') return 'done';
  if (phase === 'review') return 'withheld';
  if (phase === 'checked') return 'checked';
  if (phase === 'error') return 'failed';
  return 'running';
}
