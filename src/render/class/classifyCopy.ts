/**
 * classifyCopy.ts
 *
 * The words every classify surface shares: the two action names, what the
 * classifier finds, how the derived support figure is stated, the honest line
 * every derived result carries, and the step names of a run. One module, so
 * the toast, the legend caption, the result card, the Data tab, the Dataset
 * Story, the palette and the button cannot drift apart, and so the figure is
 * never called a confidence. Strings only; small enough for the startup shell
 * and the classifier worker.
 */

/** The whole-scan derive, as the button and the palette name it. */
export const AUTO_CLASSIFY_NAME = 'Auto-classify scan';

/** The gaps-only derive that keeps the producer classes. */
export const FILL_UNCLASSIFIED_NAME = 'Fill unclassified points';

/**
 * What the heuristic classifier does and does not find, stated wherever it
 * runs. A predicate: callers put "Auto-classify" or "It" in front.
 */
export const AUTO_CLASSIFY_LIMITS =
  'finds ground, vegetation and buildings only (buildings by a heuristic); ' +
  'no wires, poles, water, bridges or noise.';

/** "1 point" or "1,234 points", the exact count, for the classify toasts and card. */
export function pointCountText(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'point' : 'points'}`;
}

/** Said when a whole-scan class action is asked of a scan that is not resident. */
export const NEEDS_LOADED_SCAN = 'needs a fully loaded scan and does not run on a streaming one.';

/**
 * "Ground support 0.31 (heuristic, not accuracy)": the run's 0..1 figure with
 * the caveat it must always carry. It is the mean support of the ground
 * surface, tempered by density and grid size, so it says nothing about how
 * right the vegetation or building classes are, and the name says so.
 */
export function derivedSupportText(support01: number): string {
  return `Ground support ${support01.toFixed(2)} (heuristic, not accuracy)`;
}

/** What the support figure measures, for the result card's Details. */
export const DERIVED_SUPPORT_GLOSS =
  'Ground support is how much of the ground surface rests on measured points, from 0 to 1. It is a heuristic score, not accuracy, and it does not rate the vegetation or building classes.';

/**
 * The one honest line a whole-scan derived result carries everywhere it shows.
 * It says the classes are not the producer's, which holds for a run in this
 * session and for derived classes read back from a file that records them.
 */
export const DERIVED_CLASSES_LINE =
  "Derived by Auto-classify from the scan's shape, not the producer's classes. Not survey-grade: check it before you rely on it.";

/**
 * The caption derived classes carry once the coordinate system changed after
 * they were derived: their metre thresholds were converted under the previous
 * frame, so Analyse leaves them out until Classify runs again in this one.
 */
export const FRAME_STALE_CLASSES_LINE =
  'Out of date: the coordinate system or up axis changed after these classes were derived. Analyse leaves them out until Classify runs again.';

/** The same line for Fill unclassified, which keeps the file's own classes. */
export const FILLED_CLASSES_LINE =
  "Unclassified points filled by Auto-classify from the scan's shape. The other classes are the file's own. Not survey-grade: check them before you rely on them.";

/** The same line when the classes the fill kept held hand edits made in the viewer. */
export const FILLED_EDITED_CLASSES_LINE =
  "Unclassified points filled by Auto-classify from the scan's shape. The other classes are the file's own with hand edits made in the viewer. Not survey-grade: check them before you rely on them.";

/** How derived classes are kept: Save session when they fit in the file, and the LAS export. */
export const SESSION_KEEP_LINE = 'Save session stores these classes when they fit in the file. Exporting as LAS also keeps them.';

/** On derived classes a session put back: the run's caveats are not in the file. */
export const RESTORED_CLASSES_LINE =
  'Restored from a session file. The caveats of the run that made them are not kept: run Auto-classify again to see them.';

/**
 * The same for filled classes a session put back. Auto-classify does not run
 * on a filled scan and the gaps are already filled, so it names no step.
 */
export const RESTORED_FILLED_CLASSES_LINE =
  'Restored from a session file. The caveats of the run that made them are not kept.';

/** The Classes page on a scan with no class channel. */
export const EMPTY_CLASSES_TITLE = 'No classes in this file';
export const EMPTY_CLASSES_LINE =
  'Auto-classify can estimate ground, vegetation and buildings from the shape of the scan. The result stays labelled as derived.';

/**
 * The classifier's steps, in the order every run (Auto-classify and Fill
 * unclassified alike) names them. deriveClassification reads its phase names
 * from here, so the step count shown to the user cannot drift from the run.
 */
export const CLASSIFY_PHASES = ['Building ground surface', 'Filtering ground', 'Height above ground', 'Classifying'] as const;

/** "Step 2 of 4: filtering ground"; a phase outside the list is named as it is. */
export function classifyPhaseText(phase: string): string {
  const i = (CLASSIFY_PHASES as readonly string[]).indexOf(phase);
  if (i < 0) return phase;
  return `Step ${i + 1} of ${CLASSIFY_PHASES.length}: ${phase.charAt(0).toLowerCase()}${phase.slice(1)}`;
}
