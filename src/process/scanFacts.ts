/**
 * scanFacts.ts — normalise loose scan signals into the ScanFacts the capability
 * evaluator reasons over, fail-closed.
 *
 * The shell assembles scan facts from several existing sources (scan report,
 * CRS resolver, streaming coverage, classification presence), each of which may
 * be missing or not-yet-known. This is the one place that turns those loose
 * signals into a clean ScanFacts, and it defaults every unknown to the SAFE
 * side: an unknown CRS is null (not assumed metre), an unknown streaming
 * coverage is resident-only (not full), ground is trusted only when
 * classification actually carries it. So a fact the shell failed to supply can
 * only make the capability model MORE conservative, never falsely enable a
 * product. Pure and worker-safe — no live objects.
 */

import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { ScanFacts, Coverage, ClassPresence, ClassificationProvenance, ClassActionGates, SpacingWithheld } from './ProcessPlan';

/** Loose, possibly-incomplete signals from the shell. Every field is optional. */
export interface RawScanSignals {
  readonly kind?: 'static' | 'streaming';
  readonly coverage?: Coverage;
  readonly crs?: CrsInfo | ResolvedCrs | null;
  /** The total the source STATES. Omitted (or null) when it states none —
   *  a format without a point total, not a scan that is empty. */
  readonly pointCount?: number | null;
  readonly hasRgb?: boolean;
  readonly hasIntensity?: boolean;
  readonly hasGpsTime?: boolean;
  readonly hasReturnNumber?: boolean;
  readonly hasPointSourceId?: boolean;
  readonly classification?: ClassPresence;
  /** Streaming only: whether the source declares a classification channel. */
  readonly streamHasClassChannel?: boolean;
  /** Where the classification came from. Omitted ⇒ `producer` (the historical
   *  assumption); the live shell supplies it explicitly so OLV-derived ground
   *  is not mistaken for surveyed ground. */
  readonly classificationProvenance?: ClassificationProvenance;
  readonly groundClassified?: boolean;
  readonly hasBuildingClass?: boolean;
  /** Derived codes Fill unclassified made, which kept the file's other classes:
   *  `filledEdited` when those kept classes hold hand edits. Read only with a
   *  `derived` provenance. */
  readonly classesFilled?: 'filled' | 'filledEdited';
  readonly medianSpacing?: number;
  /** A truncated file's records read, which `medianSpacing` is scaled to. */
  readonly spacingPointsRead?: number;
  /** Withheld points the spacing probe left out, when any were. */
  readonly spacingWithheld?: SpacingWithheld;
  /** The class actions' own gates on the live cloud; kept as given. */
  readonly classActions?: ClassActionGates;
}

/**
 * Turn loose signals into ScanFacts with fail-closed defaults.
 *
 * - `kind` defaults to `static` (a whole-file cloud).
 * - `coverage`: a static cloud is `full`; a streaming cloud whose coverage the
 *   shell did not report is `resident-only` (the honest floor — we cannot claim
 *   to have seen more than the resident set). An explicit coverage is kept.
 * - `crs` defaults to null — an unknown CRS is never assumed to be anything.
 * - `pointCount` is null when the caller states none. It is NOT defaulted to 0:
 *   zero is a stated measurement ("this scan is empty") and inventing it for a
 *   source that simply carries no total is a false claim about the data. A
 *   stated but non-finite figure still falls to 0, unchanged — garbage in is
 *   fail-closed, silence is not.
 * - feature flags default to false; `classification` defaults to `none`.
 * - `groundClassified` is true only when it is explicitly true AND some
 *   classification is present, so "trusted ground" can never sit on an
 *   unclassified cloud.
 */
export function deriveScanFacts(raw: RawScanSignals): ScanFacts {
  const kind = raw.kind ?? 'static';
  const coverage: Coverage = raw.coverage ?? (kind === 'streaming' ? 'resident-only' : 'full');
  const classification: ClassPresence = raw.classification ?? 'none';
  // Provenance: none when unclassified, else the shell's word. An OMITTED
  // provenance is `unknown` (fail-closed) — we cannot assert producer authority
  // for a signal that never claimed it, so trust is withheld until a caller
  // states the source. The live path always sets it explicitly (producer /
  // derived / none), so this default only guards callers that forget to.
  const classificationProvenance: ClassificationProvenance =
    classification === 'none' ? 'none' : (raw.classificationProvenance ?? 'unknown');
  // Only PRODUCER classes are trusted for a `ready` verdict: OLV-derived or
  // manually-edited ground/buildings are estimates, so they set neither flag and
  // fall to `review` in the capability model (never falsely GROUND_TRUSTED).
  const trusted = classificationProvenance === 'producer';
  const groundClassified = raw.groundClassified === true && classification !== 'none' && trusted;
  const facts: ScanFacts = {
    kind,
    coverage,
    crs: raw.crs ?? null,
    pointCount:
      raw.pointCount == null
        ? null
        : (Number.isFinite(raw.pointCount) ? Math.max(0, raw.pointCount) : 0),
    hasRgb: raw.hasRgb === true,
    hasIntensity: raw.hasIntensity === true,
    hasGpsTime: raw.hasGpsTime === true,
    hasReturnNumber: raw.hasReturnNumber === true,
    hasPointSourceId: raw.hasPointSourceId === true,
    classification,
    classificationProvenance,
    groundClassified,
    hasBuildingClass: raw.hasBuildingClass === true && trusted,
  };
  return {
    ...facts,
    ...(raw.hasBuildingClass === true && classification !== 'none' && !trusted ? { untrustedBuildingClass: true } : {}),
    ...(classificationProvenance === 'derived' && raw.classesFilled ? { classesFilled: raw.classesFilled } : {}),
    ...(raw.medianSpacing !== undefined && Number.isFinite(raw.medianSpacing) ? { medianSpacing: raw.medianSpacing } : {}),
    ...(raw.medianSpacing !== undefined && raw.spacingPointsRead !== undefined ? { spacingPointsRead: raw.spacingPointsRead } : {}),
    ...(raw.medianSpacing !== undefined && raw.spacingWithheld !== undefined ? { spacingWithheld: raw.spacingWithheld } : {}),
    ...(raw.classActions ? { classActions: raw.classActions } : {}),
    ...(kind === 'streaming' && raw.streamHasClassChannel !== undefined ? { streamHasClassChannel: raw.streamHasClassChannel } : {}),
  };
}

/**
 * Why the classes on a scan are not trusted, for a reason that must not call
 * a class it holds absent. A fill says the other classes are the file's own.
 * A clear says only that it happened, which holds with or without later hand
 * edits.
 */
export function untrustedClassesSentence(scan: Pick<ScanFacts, 'classificationProvenance' | 'classesFilled'>): string {
  switch (scan.classificationProvenance) {
    case 'derived':
      if (scan.classesFilled === 'filledEdited') return "Auto-classify filled the unclassified points. The other classes are the file's own with hand edits made in the viewer.";
      if (scan.classesFilled === 'filled') return "Auto-classify filled the unclassified points. The other classes are the file's own.";
      return "The classes were derived by Auto-classify, not the producer's.";
    case 'manual': return 'The classes hold hand edits made in the viewer.';
    case 'cleared': return "The file's classes were cleared in the viewer.";
    default: return 'The origin of the classes is not known.';
  }
}
