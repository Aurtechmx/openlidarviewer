/**
 * qaChecks.ts — independent quality checks (Phase 2 foundation).
 *
 * A set of INDEPENDENT diagnostics over a loaded scan, each returning its own
 * PASS / REVIEW / BLOCK verdict with a reason. Deliberately NO single global
 * "quality score": a failed spatial-reference check must not drag down an
 * unrelated cloud-quality check, and collapsing them into one number hides which
 * property is actually wrong. Each check reads the same fail-closed ScanFacts the
 * capability model reads, so QA and eligibility can never disagree about the raw
 * facts. Diagnostics, not evidence claims — pure and side-effect-free.
 */

import type { ScanFacts, SpacingWithheld } from '../process/ProcessPlan';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { mercatorGridOfCrs, mercatorGridReason, type MercatorGrid } from '../geo/CrsValidation';
import { TRUNCATED_REASON } from '../io/truncation';
import { untrustedClassesSentence } from '../process/scanFacts';

export type QaStatus = 'pass' | 'review' | 'block';

export interface QaCheck {
  /** Stable UPPER_SNAKE id — greppable. */
  readonly id: string;
  /** Short human label. */
  readonly label: string;
  readonly status: QaStatus;
  /** One sentence: what was checked and why it landed here. */
  readonly reason: string;
}

/**
 * File integrity: is there actually any point data to work with?
 *
 * Three answers, because there are three facts. A stated positive total passes.
 * A stated ZERO blocks — the scan is empty, and saying so is a measurement. An
 * UNSTATED total (a 3D Tiles tileset states none) is neither: it is a check that
 * could not be run, which is `review`, the same verdict cloud quality gives an
 * unmeasured spacing. Blocking on it would report an empty scan that is drawn on
 * screen; passing it would quote a figure nothing measured.
 */
function fileIntegrity(f: ScanFacts): QaCheck {
  if (f.pointCount == null) {
    return { id: 'FILE_INTEGRITY', label: 'File integrity', status: 'review', reason: "The source states no point total, so the scan's size could not be checked." };
  }
  if (f.pointCount <= 0) {
    return { id: 'FILE_INTEGRITY', label: 'File integrity', status: 'block', reason: 'No points are present in the scan.' };
  }
  return { id: 'FILE_INTEGRITY', label: 'File integrity', status: 'pass', reason: `${f.pointCount.toLocaleString('en-US')} points present.` };
}

/** The scan's Mercator grid whose units are not ground metres, or null. */
const gridOf = (f: ScanFacts): MercatorGrid | null => mercatorGridOfCrs(f.crs);

/** Spatial reference: is the horizontal unit known? Unknown blocks metric work. */
function spatialReference(f: ScanFacts): QaCheck {
  const grid = gridOf(f);
  if (grid !== null) {
    return { id: 'SPATIAL_REFERENCE', label: 'Spatial reference', status: 'review', reason: mercatorGridReason(grid) };
  }
  if (isLinearUnitKnown(f.crs)) {
    return { id: 'SPATIAL_REFERENCE', label: 'Spatial reference', status: 'pass', reason: 'A coordinate reference with a known linear unit is present.' };
  }
  return {
    id: 'SPATIAL_REFERENCE', label: 'Spatial reference', status: 'block',
    reason: 'No coordinate reference with a known linear unit: metric products are blocked until it is set.',
  };
}

/**
 * Cloud quality: is the point spacing measured and reasonable? The figure is
 * `medianNeighbourSpacing` (terrain/objectMetrics.ts): the median
 * nearest-neighbour distance of a strided sample, scaled by √(sample / total).
 * That scaling assumes randomly scattered points on one surface, so on a
 * regular grid or a layered scan it reads below the true median
 * nearest-neighbour distance (0.20 m on a 0.25 m grid). The text calls it an
 * estimate and names the method. A truncated file is scaled to the records
 * read, and the text names that count.
 */
function spacingEstimateMethod(pointsRead: number | undefined, withheld?: SpacingWithheld): string {
  const scaledTo = pointsRead === undefined ? 'the full point count' : `the ${pointsRead.toLocaleString('en-US')} points read`;
  const left = withheld && withheld.excluded > 0
    ? `${withheld.excluded.toLocaleString('en-US')} of the ${withheld.loaded.toLocaleString('en-US')} loaded points are Withheld and left out of the sample and the count`
      + (withheld.scaled ? ', which is reduced by the share kept. ' : '. ')
    : '';
  return `the median nearest-neighbour distance in a sample of the points, scaled to ${scaledTo}. `
    + left + SPACING_ESTIMATE_CAVEAT;
}
const SPACING_ESTIMATE_CAVEAT =
  'It assumes randomly scattered points on one surface, so it can read low on gridded or layered scans.';

function cloudQuality(f: ScanFacts): QaCheck {
  if (f.medianSpacing === undefined || !Number.isFinite(f.medianSpacing)) {
    const grid = gridOf(f);
    if (grid !== null) {
      return { id: 'CLOUD_QUALITY', label: 'Cloud quality', status: 'review', reason: `Point spacing is not given: ${grid} grid units are not ground metres.` };
    }
    return { id: 'CLOUD_QUALITY', label: 'Cloud quality', status: 'review', reason: 'Point spacing has not been measured yet.' };
  }
  if (f.medianSpacing <= 0) {
    return { id: 'CLOUD_QUALITY', label: 'Cloud quality', status: 'review', reason: 'Measured point spacing is not positive; treat density as unverified.' };
  }
  return { id: 'CLOUD_QUALITY', label: 'Cloud quality', status: 'pass', reason: `Point spacing estimate ~${f.medianSpacing.toFixed(2)} m: ${spacingEstimateMethod(f.spacingPointsRead, f.spacingWithheld)}` };
}

/** Coverage honesty: a resident-only streaming view is not the whole cloud. */
function coverage(f: ScanFacts): QaCheck {
  if (f.coverage === 'full') {
    return { id: 'COVERAGE', label: 'Coverage', status: 'pass', reason: 'The whole cloud is available to the operation.' };
  }
  if (f.coverage === 'partial') {
    return { id: 'COVERAGE', label: 'Coverage', status: 'review', reason: TRUNCATED_REASON };
  }
  if (f.coverage === 'sampled') {
    return { id: 'COVERAGE', label: 'Coverage', status: 'review', reason: 'Only a sampled subset is available; whole-dataset products are limited.' };
  }
  return { id: 'COVERAGE', label: 'Coverage', status: 'review', reason: 'The resident set of a streamed scan changes with the view, so whole-dataset products cannot be produced from this view.' };
}

/** Why the class checks wait on a streamed scan whose class codes have not arrived. */
export const STREAM_CLASSES_PENDING =
  'No class codes have streamed in yet, so this check cannot be made. Let more of the scan stream in.';

/**
 * A streamed scan's class codes arrive with its nodes, so none yet is not none
 * in the file. A source that declares no classification channel never sends
 * any, so for it none is final.
 */
function streamClassesPending(f: ScanFacts): boolean {
  return f.classification === 'none' && f.kind === 'streaming' && f.streamHasClassChannel !== false;
}

/** Classification: is any producer/derived classification present? */
function classification(f: ScanFacts): QaCheck {
  if (streamClassesPending(f)) {
    return { id: 'CLASSIFICATION', label: 'Classification', status: 'review', reason: STREAM_CLASSES_PENDING };
  }
  if (f.classification === 'none') {
    return { id: 'CLASSIFICATION', label: 'Classification', status: 'review', reason: 'No classification is present; classify before class-dependent products.' };
  }
  // Presence below `full` also covers classes that are not the producer's,
  // whatever their coverage, so those say why rather than calling them partial.
  const prov = f.classificationProvenance;
  if (prov === 'derived' || prov === 'manual' || prov === 'cleared' || prov === 'unknown') {
    return { id: 'CLASSIFICATION', label: 'Classification', status: 'review', reason: `${untrustedClassesSentence(f)} Class-dependent products need review.` };
  }
  if (f.classification === 'partial') {
    return { id: 'CLASSIFICATION', label: 'Classification', status: 'review', reason: 'Classification is partial; some class-dependent products may be incomplete.' };
  }
  return { id: 'CLASSIFICATION', label: 'Classification', status: 'pass', reason: 'A full classification is present.' };
}

/** Terrain readiness: is there trustworthy ground for a bare-earth surface? */
function terrainReadiness(f: ScanFacts): QaCheck {
  if (f.groundClassified) {
    return { id: 'TERRAIN_READINESS', label: 'Terrain readiness', status: 'pass', reason: 'Producer class 2 ground is present in the file. A terrain run checks whether it can use it as delivered or must derive ground with the SMRF filter.' };
  }
  if (streamClassesPending(f)) {
    return { id: 'TERRAIN_READINESS', label: 'Terrain readiness', status: 'review', reason: STREAM_CLASSES_PENDING };
  }
  return { id: 'TERRAIN_READINESS', label: 'Terrain readiness', status: 'review', reason: 'No trusted ground; a DTM would need ground to be derived first.' };
}

/**
 * Run every independent check over one scan. Order is stable and each check is
 * self-contained; the caller renders them side by side, never as a single score.
 */
export function runQaChecks(f: ScanFacts): QaCheck[] {
  return [
    fileIntegrity(f),
    spatialReference(f),
    cloudQuality(f),
    coverage(f),
    classification(f),
    terrainReadiness(f),
  ];
}

/**
 * The most severe status across a set of checks — block beats review beats pass.
 * This is a SEVERITY roll-up for a headline banner, explicitly NOT a quality
 * score: it tells the reader whether anything needs attention, and the checks
 * themselves say what.
 */
export function worstStatus(checks: readonly QaCheck[]): QaStatus {
  if (checks.some((c) => c.status === 'block')) return 'block';
  if (checks.some((c) => c.status === 'review')) return 'review';
  return 'pass';
}
