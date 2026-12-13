/**
 * classifyOffer.ts
 *
 * Which whole-scan classify action a scan is offered: Auto-classify scan,
 * Fill unclassified points, or neither, with the reason. One rule for the
 * Classes panel's button and for the run's own gate, so the panel never
 * offers an action the run then refuses. Pure; reads only the cloud's codes
 * and its class mark.
 *
 * The class-action gates ({@link fillUnclassifiedRefusal},
 * {@link autoClassifyRefusal}) are the runs' own refusals. The runs call them,
 * and the Process Studio reads the same answers, so a step is never shown as
 * ready where its action refuses.
 */

import { classificationCoverage } from './classificationCoverage';
import { AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME, NEEDS_LOADED_SCAN } from './classifyCopy';
import { classesHandEdited, type ClassOriginFacts } from '../../model/PointCloud';

/** The cloud fields the offer reads. */
export interface ClassifyOfferCloud extends ClassOriginFacts {
  readonly pointCount: number;
  readonly classification?: ArrayLike<number> | null;
  readonly classificationProvenance?: string;
  readonly classMark?: { readonly filled?: boolean; readonly edited?: boolean; readonly originUnknown?: boolean };
  /** The codes Restore earlier classes brings back (`PointCloud.originalClassification`). */
  readonly originalClassification?: ArrayLike<number> | null;
  /** Whether those codes are of unknown origin (`PointCloud.sourceClassOriginUnknown`). */
  readonly sourceClassOriginUnknown?: boolean;
}

/** Whether Restore earlier classes has something to bring back. */
export function canRestoreOriginal(cloud: { readonly classificationProvenance?: string; readonly originalClassification?: ArrayLike<number> | null } | null | undefined): boolean {
  return !!cloud?.originalClassification && cloud.classificationProvenance !== 'source';
}

/**
 * Whether Restore earlier classes brings back the file's classes, of known
 * origin, rather than codes of unknown origin. Only the first whole-scan
 * replace of source codes keeps a copy, so a kept copy is the file's.
 */
function restoresFileClasses(cloud: ClassifyOfferCloud): boolean {
  return canRestoreOriginal(cloud) && cloud.sourceClassOriginUnknown !== true;
}

/** Whether Restore earlier classes brings back file classes with gaps Fill unclassified could fill. */
function restoreLetsFill(cloud: ClassifyOfferCloud): boolean {
  if (!restoresFileClasses(cloud)) return false;
  const cov = classificationCoverage(cloud.originalClassification, cloud.pointCount);
  return cov.producer > 0 && cov.unclassified > 0;
}

/** Why a filled scan is not filled again, naming Undo and Restore only where Restore can bring the gaps back. */
function alreadyFilledReason(cloud: ClassifyOfferCloud, advise: boolean): string {
  const kept = classesHandEdited(cloud) ? "the file's classes kept, with hand edits made in the viewer" : "the file's own classes kept";
  const fact = `The gaps are already filled and ${kept}.`;
  return advise && restoreLetsFill(cloud) ? `${fact} Undo or Restore earlier classes to fill them again.` : fact;
}

export type ClassifyOfferKind = 'auto' | 'fill' | 'none';

export interface ClassifyOffer {
  readonly kind: ClassifyOfferKind;
  /** Points still class 0 or 1, for the Fill offer's caption. */
  readonly unclassified?: number;
  /** Why neither action is offered, in the user's words. */
  readonly reason?: string;
  /** Why the offered action cannot run in the active frame, as a sentence; unset when it can. */
  readonly frameRefusal?: string;
}

/**
 * How many points carry a producer class that a whole-scan derive must not
 * overwrite. A whole-scan derive's own codes and cleared codes are not the
 * producer's (the originals are kept aside for Undo and Restore), so they
 * count as none. Codes Fill unclassified kept are still the producer's.
 * Codes of unknown origin (an earlier build changed them without saying how)
 * are not known to be the producer's: they count as none too, so Auto-classify
 * may replace them (Restore brings them back) and Fill unclassified is not
 * offered, as it would claim to keep producer classes.
 */
export function producerClassesLive(cloud: ClassifyOfferCloud): number {
  return liveCoverage(cloud)?.producer ?? 0;
}

/** The coverage of codes a derive must respect, or null when none are the producer's. */
function liveCoverage(cloud: ClassifyOfferCloud): { readonly unclassified: number; readonly producer: number } | null {
  const prov = cloud.classificationProvenance;
  if (prov === 'cleared' || (prov === 'derived' && !cloud.classMark?.filled) || (prov === 'source' && cloud.classMark?.originUnknown)) return null;
  return classificationCoverage(cloud.classification, cloud.pointCount);
}

/** The action to offer for this cloud. One pass over the codes at most. */
export function classifyOfferFor(cloud: ClassifyOfferCloud | null | undefined, ctx: ClassActionContext = {}): ClassifyOffer {
  if (!cloud) return { kind: 'none' };
  const cov = liveCoverage(cloud);
  // In a frame neither run works in, advice to Undo, Restore or Clear first
  // would lead to a run that refuses: say the fact and the frame instead. The
  // frame clause is a full sentence already.
  const frame = frameText(ctx);
  const frameRefusal = frame ? capital(frame) : undefined;
  if (!cov || cov.producer === 0) return frameRefusal ? { kind: 'auto', frameRefusal } : { kind: 'auto' };
  if (cloud.classificationProvenance === 'derived' && cloud.classMark?.filled) {
    return { kind: 'none', reason: frameRefusal ? `${alreadyFilledReason(cloud, false)} ${frameRefusal}` : alreadyFilledReason(cloud, true) };
  }
  const { unclassified } = cov;
  if (unclassified > 0) return frameRefusal ? { kind: 'fill', unclassified, frameRefusal } : { kind: 'fill', unclassified };
  const from = classesHandEdited(cloud) ? "from the file, with hand edits made in the viewer" : 'from the file';
  return { kind: 'none', reason: `Every point already has a class ${from}. ${frameRefusal ?? 'To replace them, press Clear classes first.'}` };
}

/**
 * Why the height bands cannot be applied in this frame, or null. The classifier
 * states its height thresholds in metres and restates them in the cloud's
 * vertical unit; a vertical unit the source declares but that cannot be read
 * has no such restatement, and the horizontal unit is not evidence about Z.
 */
export function classifierVerticalRefusal(ctx: ClassifierFrame): string | null {
  return ctx.verticalScaleState === 'invalid'
    ? 'the height unit of this scan\u2019s coordinate system could not be read, so the metre height bands cannot be applied. Correct the vertical unit of the CRS first.'
    : null;
}

/**
 * Why the classifier cannot run in this frame's horizontal units, or null. Its
 * cell sizes and object sizes are metres restated in the source unit; a
 * geographic frame counts in degrees, where no such restatement holds, so the
 * whole tile would fall into a cell or two.
 */
export function classifierHorizontalRefusal(ctx: ClassifierFrame): string | null {
  return ctx.isGeographic
    ? 'this scan\u2019s coordinates are in degrees, so the metre thresholds cannot be applied. Reproject it to a projected CRS first.'
    : null;
}

/** The frame facts the classifier's refusals read: two fields of the spatial context. */
export interface ClassifierFrame {
  readonly isGeographic: boolean;
  readonly verticalScaleState: 'valid' | 'absent' | 'invalid';
}

/** Why a whole-scan class action does not run, as a stable code. */
export type ClassActionRefusalCode =
  | 'NO_SCAN'
  | 'STREAMING_SCAN'
  | 'ALREADY_FILLED'
  | 'CLASSES_DERIVED'
  | 'CLASSES_CLEARED'
  | 'NO_FILE_CLASSES'
  | 'CLASS_ORIGIN_UNKNOWN'
  | 'ALREADY_CLASSIFIED'
  | 'FILE_CLASSES_PRESENT'
  | 'COORDINATES_IN_DEGREES'
  | 'HEIGHT_UNIT_UNREADABLE';

/** A class action's refusal: the code, the reason as a panel states it, and the run's own note. */
export interface ClassActionRefusal {
  readonly code: ClassActionRefusalCode;
  /** Why, and what to do, as a sentence that stands on its own. */
  readonly reason: string;
  /** The same refusal as the run's toast and button note say it. */
  readonly message: string;
}

/** What the gates read besides the cloud. */
export interface ClassActionContext {
  /** A scan is open but not resident (a streaming source, or an id with no cloud). */
  readonly streaming?: boolean;
  /** The active frame. Omitted: the frame is not checked. */
  readonly frame?: ClassifierFrame | null;
}

/** The labels the two runs say their notes under. */
const FILL_LABEL = 'Fill unclassified';
const AUTO_LABEL = 'Auto-classify';

const refusal = (code: ClassActionRefusalCode, label: string, reason: string, message?: string): ClassActionRefusal =>
  ({ code, reason, message: message ?? `${label} · ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` });

/** The refusal for a scan that is not open, or not resident. Null when a cloud is there. */
function scanRefusal(label: string, cloud: unknown, ctx: ClassActionContext): ClassActionRefusal | null {
  if (cloud) return null;
  return ctx.streaming
    ? refusal('STREAMING_SCAN', label, `${label} ${NEEDS_LOADED_SCAN}`, `${label} ${NEEDS_LOADED_SCAN}`)
    : refusal('NO_SCAN', label, 'Open a scan first.', `${label} · open a scan first.`);
}

const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** Why the frame stops both runs, as a clause, or null. */
function frameText(ctx: ClassActionContext): string | null {
  const frame = ctx.frame;
  if (!frame) return null;
  return classifierHorizontalRefusal(frame) ?? classifierVerticalRefusal(frame);
}

/**
 * What a notice says in place of advice to run `runs` when the frame stops
 * them, or null when they run. A notice that names Restore earlier classes
 * and then a run must not do so in a frame where the run then refuses: Restore
 * would replace the classes and the run would not bring them back.
 */
export function classRunsFrameStop(runs: readonly string[], frame: ClassifierFrame | null | undefined): string | null {
  const why = runs.length > 0 ? frameText({ frame }) : null;
  return why ? `${runs.join(' and ')} cannot run here: ${why}` : null;
}

/** The refusal the frame puts on either run, or null. */
function frameRefusal(label: string, ctx: ClassActionContext): ClassActionRefusal | null {
  const frame = ctx.frame;
  if (!frame) return null;
  const horizontal = classifierHorizontalRefusal(frame);
  if (horizontal) return refusal('COORDINATES_IN_DEGREES', label, capital(horizontal), `${label} · not run: ${horizontal}`);
  const vertical = classifierVerticalRefusal(frame);
  if (vertical) return refusal('HEIGHT_UNIT_UNREADABLE', label, capital(vertical), `${label} · not run: ${vertical}`);
  return null;
}

/**
 * A refusal whose advice names the other class action (`other`), Restore or
 * Clear. In a frame where neither run goes ahead the advice gives way to the
 * frame's own: the fact stays, the other action is said to refuse too, and the
 * fix is the frame's. So no reason sends the user to an action that would
 * refuse, or to a step whose run would then refuse.
 */
function advised(code: ClassActionRefusalCode, label: string, fact: string, advice: string | null, other: string | null, ctx: ClassActionContext): ClassActionRefusal {
  if (!advice) return refusal(code, label, fact);
  const frame = frameText(ctx);
  if (!frame) return refusal(code, label, `${fact} ${advice}`);
  return refusal(code, label, other ? `${fact} ${other} cannot run here either: ${frame}` : `${fact} Also, ${frame}`);
}

/**
 * Why Fill unclassified does not run on this scan, or null when it runs. The
 * run's own gate: it keeps the file's classes and derives only the class 0
 * and 1 points, so it needs file classes whose origin is known, some points
 * still unclassified, and a frame the classifier's metre thresholds hold in.
 */
export function fillUnclassifiedRefusal(cloud: ClassifyOfferCloud | null | undefined, ctx: ClassActionContext = {}): ClassActionRefusal | null {
  const label = FILL_LABEL;
  const scan = scanRefusal(label, cloud, ctx);
  if (scan || !cloud) return scan;
  const prov = cloud.classificationProvenance;
  const auto = `Use ${AUTO_CLASSIFY_NAME} for the whole scan.`;
  if (prov === 'derived' && cloud.classMark?.filled) {
    // Done already: in a frame no run goes ahead in, only the fact is said.
    return refusal('ALREADY_FILLED', label, alreadyFilledReason(cloud, frameText(ctx) === null));
  }
  // Restore is named only where it brings back file classes with gaps to
  // fill. Auto-classify is not: the scan is derived already, and a second
  // derive leaves the fill refused.
  if (prov === 'derived') {
    return advised('CLASSES_DERIVED', label, `These classes were derived by ${AUTO_CLASSIFY_NAME}, not the producer's, so there are no producer classes to keep.`,
      restoreLetsFill(cloud) ? "Restore earlier classes first to bring the file's classes back." : null, null, ctx);
  }
  if (prov === 'cleared') {
    const fact = restoresFileClasses(cloud) ? "The file's classes were cleared, so there are none to keep." : 'The classes were cleared, so there are no file classes to keep.';
    return advised('CLASSES_CLEARED', label, fact,
      restoreLetsFill(cloud) ? `Restore earlier classes first, or use ${AUTO_CLASSIFY_NAME} for the whole scan.` : auto, AUTO_CLASSIFY_NAME, ctx);
  }
  if (prov !== 'source' || !cloud.classification) {
    return advised('NO_FILE_CLASSES', label, 'The scan has no classes from the file to keep.', auto, AUTO_CLASSIFY_NAME, ctx);
  }
  // Codes of unknown origin are not known to be the producer's, so a fill
  // could not truthfully say it kept the producer classes.
  if (cloud.classMark?.originUnknown) {
    return advised('CLASS_ORIGIN_UNKNOWN', label, "These classes were changed in an earlier OpenLiDARViewer build and their origin is unknown, so they are not kept as the producer's.", auto, AUTO_CLASSIFY_NAME, ctx);
  }
  const cov = classificationCoverage(cloud.classification, cloud.pointCount);
  if (cov.producer === 0) {
    return advised('NO_FILE_CLASSES', label, 'Every point is unclassified, so there are no file classes to keep.', auto, AUTO_CLASSIFY_NAME, ctx);
  }
  if (cov.unclassified === 0) {
    return refusal('ALREADY_CLASSIFIED', label, 'Every point already carries a class, so there is nothing to fill.');
  }
  return frameRefusal(label, ctx);
}

/**
 * Why Auto-classify does not run on this scan, or null when it runs. The run's
 * own gate: it replaces every code, so it does not run while the file's
 * classes are live (see {@link producerClassesLive}), nor in a frame the
 * classifier's metre thresholds do not hold in.
 */
export function autoClassifyRefusal(cloud: ClassifyOfferCloud | null | undefined, ctx: ClassActionContext = {}): ClassActionRefusal | null {
  const label = AUTO_LABEL;
  const scan = scanRefusal(label, cloud, ctx);
  if (scan || !cloud) return scan;
  const cov = liveCoverage(cloud);
  if (cov && cov.producer > 0) {
    const gaps = cloud.classMark?.filled ? 0 : cov.unclassified;
    return advised('FILE_CLASSES_PRESENT', label, `This scan already has classes from the file${classesHandEdited(cloud) ? ', with hand edits made in the viewer' : ''}, so they stay.`, gaps > 0
      ? `Use ${FILL_UNCLASSIFIED_NAME} to classify only the unclassified ones.`
      : 'Press Clear classes first to replace them.', gaps > 0 ? FILL_UNCLASSIFIED_NAME : null, ctx);
  }
  return frameRefusal(label, ctx);
}
