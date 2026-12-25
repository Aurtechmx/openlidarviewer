/**
 * processCapabilities.ts — the single eligibility evaluator (v0.6.5 Phase 1).
 *
 * {@link evaluateCapabilities} turns a plain-data {@link ProcessInputs} into a
 * {@link ProcessPlan}. It is the ONE place product eligibility is decided; the
 * Process Studio UI and every exporter read its verdicts rather than re-deriving
 * their own, so a product can never be offered in one surface and refused in
 * another.
 *
 * Fail-closed is the rule. A metric product (contours, footprint area, volume)
 * needs a confirmed linear unit and, for cross-epoch work, a shared vertical
 * reference. When those are missing the product is `blocked` or `review`, never
 * `ready`. Coverage honesty carries through too: a resident-only streaming scan
 * cannot back a full-dataset product, so those degrade to `review`.
 *
 * Pure — no DOM, no I/O, no three.js. Reuses the v0.6.4 unit guard
 * ({@link isLinearUnitKnown}) so "unit known" means exactly what it means
 * everywhere else.
 */

import type {
  ProcessInputs,
  ProcessPlan,
  ProductCapability,
  ProductId,
  ScanFacts,
} from './ProcessPlan';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { mercatorGridOfCrs, type MercatorGrid } from '../geo/CrsValidation';
import { TRUNCATED_REASON } from '../io/truncation';
import { untrustedClassesSentence } from './scanFacts';
import { autoClassifyRefusal, fillUnclassifiedRefusal, type ClassActionRefusal, type ClassifyOfferCloud } from '../render/class/classifyOffer';

/** Build one capability verdict. */
function cap(
  product: ProductId,
  readiness: ProductCapability['readiness'],
  reasonCode: string,
  reason: string,
): ProductCapability {
  return { product, readiness, reasonCode, reason };
}

/**
 * The condition a scan's point total puts on a product, or null when the total
 * is stated and positive.
 *
 * ZERO and UNSTATED are different facts and get different answers. A stated
 * zero is a measurement — the scan is empty, and "the scan has no points" is
 * true of it, so the product is refused. An unstated total says nothing about
 * whether points exist: a 3D Tiles tileset carries no count in `tileset.json`
 * and its per-tile figures are decode-admission estimates, yet the scan it
 * mounts is drawn, picked and measured like any other.
 *
 * An unstated total is therefore REVIEW, not blocked. The count is a readiness
 * signal here, never an input: the surface is gridded, and the classifier runs,
 * over the points the source actually delivers, so refusing would withhold a
 * product that genuinely works. What it cannot back is the graded deliverable,
 * whose provenance would have to state a size nobody measured — which is what
 * `review` already means everywhere else in this model for a fact that is
 * unverified rather than known-bad.
 *
 * It keeps the slot the count check already held, at the head of each product's
 * chain, so no other verdict moves: a scan that states a total reads exactly as
 * it did before.
 */
function pointTotalCondition(
  scan: ScanFacts,
  product: ProductId,
  verb: 'classify' | 'grid',
): ProductCapability | null {
  if (scan.pointCount == null) {
    return cap(
      product,
      'review',
      'POINT_TOTAL_UNSTATED',
      `The source states no point total, so the scan's size is unconfirmed; it can be ${verb === 'grid' ? 'gridded' : 'classified'} for inspection over the points the source delivers, and a graded whole-dataset product is withheld.`,
    );
  }
  if (scan.pointCount <= 0) {
    return cap(product, 'blocked', 'NO_POINTS', `The scan has no points to ${verb}.`);
  }
  return null;
}

/** True when the scan can back a full-dataset product (not resident-only). */
function isFullCoverage(scan: ScanFacts): boolean {
  return scan.coverage === 'full';
}

/** A datum label that carries no real identity — never a match, even to itself. */
const VERTICAL_DATUM_PLACEHOLDERS = new Set(['', 'unknown', 'unspecified', 'n/a', 'none']);

/**
 * The vertical identity a scan declares, normalised, or `null` when it declares
 * none. Trimming and lower-casing so 'NAVD88' and 'navd88' are one identity, and
 * rejecting placeholder labels so two undeclared scans both stamped 'unknown' do
 * NOT read as a shared reference (the fail-OPEN a raw `===` would allow).
 */
function verticalIdentityOf(scan: ScanFacts): string | null {
  const raw = scan.crs?.verticalDatum;
  if (raw == null) return null;
  const norm = raw.trim().toLowerCase();
  return norm.length > 0 && !VERTICAL_DATUM_PLACEHOLDERS.has(norm) ? norm : null;
}

/** The structured outcome of comparing two scans' vertical references. */
type VerticalReferenceVerdict =
  | { readonly ok: true }
  /** A missing/placeholder datum on either side, or two proven-different datums. */
  | { readonly ok: false; readonly code: 'VERTICAL_REF_DIFFERS' }
  /** Same datum, but a proven-different vertical UNIT (e.g. NAVD88 ft vs NAVD88 m). */
  | { readonly ok: false; readonly code: 'VERTICAL_UNIT_CONFLICT' };

/**
 * Compare two scans' vertical references, structured and fail-closed. Two scans
 * share a usable reference only when both declare the SAME real vertical datum
 * AND no proven vertical-unit conflict exists between them. A missing or
 * mismatched datum, or a same-datum pair whose vertical units are both known and
 * differ, each fails closed — cross-epoch height math across either mismatch is
 * exactly the silent wrong number the model exists to prevent. A same-datum pair
 * whose units are not both known is left to pass on the datum evidence (an
 * unproven unit is unverified, not a proven conflict).
 */
function compareVerticalReference(a: ScanFacts, b: ScanFacts): VerticalReferenceVerdict {
  const va = verticalIdentityOf(a);
  const vb = verticalIdentityOf(b);
  if (va == null || vb == null || va !== vb) return { ok: false, code: 'VERTICAL_REF_DIFFERS' };

  // Same datum: reject only a PROVEN unit conflict (both known, positive, unequal).
  const ua = a.crs?.verticalUnitToMetres;
  const ub = b.crs?.verticalUnitToMetres;
  const uaKnown = typeof ua === 'number' && Number.isFinite(ua) && ua > 0;
  const ubKnown = typeof ub === 'number' && Number.isFinite(ub) && ub > 0;
  if (uaKnown && ubKnown) {
    const differ = Math.abs(ua - ub) > Math.max(Math.abs(ua), Math.abs(ub)) * 1e-12;
    if (differ) return { ok: false, code: 'VERTICAL_UNIT_CONFLICT' };
  }
  return { ok: true };
}

/**
 * A stand-in cloud for the class state the facts alone settle, so the
 * fallback below asks the actions' own gates rather than restating them.
 * Null where the facts cannot settle it (some codes may be the file's).
 */
function settledClassCloud(scan: ScanFacts): ClassifyOfferCloud | null {
  const prov = scan.classificationProvenance;
  if (scan.classification === 'none' || prov === 'none') return { pointCount: 0, classificationProvenance: 'none' };
  if (prov === 'cleared' || prov === 'derived') return { pointCount: 0, classificationProvenance: prov };
  if (prov === 'unknown') return { pointCount: 1, classification: [2], classificationProvenance: 'source', classMark: { originUnknown: true } };
  // Every point carries a class from the file.
  if (scan.classification === 'full') return { pointCount: 1, classification: [2], classificationProvenance: 'source' };
  return null;
}

/**
 * Why Fill unclassified does not run on this scan, or null when it runs. The
 * action's own gate on the live cloud when the shell read it; otherwise the
 * same gate asked about what the facts settle (a streaming scan, no classes,
 * cleared, derived, of unknown origin, or every point classified).
 */
export function fillUnclassifiedRefusalOf(scan: ScanFacts): ClassActionRefusal | null {
  if (scan.classActions) return scan.classActions.fill;
  if (scan.kind === 'streaming') return fillUnclassifiedRefusal(null, { streaming: true });
  const settled = settledClassCloud(scan);
  return settled ? fillUnclassifiedRefusal(settled) : null;
}

/** Why Auto-classify does not run on this scan, or null; read as {@link fillUnclassifiedRefusalOf} is. */
export function autoClassifyRefusalOf(scan: ScanFacts): ClassActionRefusal | null {
  if (scan.classActions) return scan.classActions.auto;
  if (scan.kind === 'streaming') return autoClassifyRefusal(null, { streaming: true });
  const settled = settledClassCloud(scan);
  return settled ? autoClassifyRefusal(settled) : null;
}

/**
 * Fill unclassified: classification of the unclassified points, keeping the
 * file's classes. The action's own gate decides whether it runs at all (see
 * {@link fillUnclassifiedRefusalOf}), so this row never reads ready where the
 * action refuses. The classifier is geometry-driven but its thresholds are
 * PHYSICAL (a 20 m object size, a 1 m structural neighbourhood, 0.5/2/5 m
 * height bands), so a known source unit is needed to normalize them. With the
 * unit unconfirmed the classifier falls back to a factor of 1, treating one
 * source unit as one metre, and the same physical geometry expressed in feet
 * or metres can classify differently. Classification for inspection is still
 * allowed; the confirmed-unit result is what a graded product needs.
 */
function classifyGaps(scan: ScanFacts): ProductCapability {
  const p: ProductId = 'classify-gaps';
  const points = pointTotalCondition(scan, p, 'classify');
  if (points !== null && points.readiness === 'blocked') return points;
  const refused = fillUnclassifiedRefusalOf(scan);
  if (refused) return cap(p, 'blocked', refused.code, refused.reason);
  if (points !== null) return points;
  if (!isFullCoverage(scan)) {
    return partialCoverage(
      p,
      scan,
      'review',
      'Classification would cover the resident streaming set, which changes with the view; it is labelled as such.',
      'Only a sample of the scan was read, so classification would cover part of the scan; it is labelled as such.',
      'PARTIAL_COVERAGE',
    );
  }
  const grid = gridOf(scan);
  if (grid !== null) {
    return cap(p, 'review', GRID_CODE, `Classification can be derived for inspection, but ${gridFact(grid)}, so its neighbourhood sizes are in source units.`);
  }
  if (!isLinearUnitKnown(scan.crs)) {
    return cap(p, 'review', 'UNIT_UNKNOWN', 'Classification can be derived for inspection, but its physical neighbourhood and height thresholds cannot be normalized until the source unit is confirmed, so the same geometry in another unit may classify differently.');
  }
  return cap(p, 'ready', 'GAPS_CLASSIFIABLE', `Unclassified points can be classified from geometry while ${keptClassesPhrase(scan)} are preserved.`);
}

/** The classes a gap fill keeps, named only as far as their origin is known. */
function keptClassesPhrase(scan: ScanFacts): string {
  if (scan.classificationProvenance === 'producer') return 'producer classes';
  if (scan.classificationProvenance === 'manual') return "the producer's classes, edited in the viewer,";
  return 'the existing classes';
}

/**
 * The partial-coverage verdict, named for the coverage that actually fired.
 *
 * `isFullCoverage` rejects `'sampled'` and `'resident-only'` alike, so one
 * message covered both and told the reader of a strided file that "the resident
 * streaming set is loaded" — a claim about a scan that is not streaming. The
 * two states also differ in what the reader can do: a resident streaming set
 * grows as nodes arrive, a sample never does until the scan is read again.
 * `toolPreflight` has keyed its interactive vocabulary on `Coverage` since it
 * was written (`SAMPLED_COVERAGE` beside `STREAMING_RESIDENT_ONLY`); this
 * brings the product path to the same split.
 */
function partialCoverage(
  p: ProductId,
  scan: ScanFacts,
  status: 'review' | 'blocked',
  residentMessage: string,
  sampledMessage: string,
  residentCode: 'RESIDENT_ONLY' | 'PARTIAL_COVERAGE' = 'RESIDENT_ONLY',
): ProductCapability {
  if (scan.coverage === 'partial') {
    return cap(p, status, 'TRUNCATED', TRUNCATED_REASON);
  }
  if (scan.coverage === 'resident-only') return cap(p, status, residentCode, residentMessage);
  if (!scan.drawnArea) return cap(p, status, 'SAMPLED', sampledMessage);
  return cap(p, status, 'SAMPLED', sampledMessage.replace(SAMPLE_LEAD, scan.importedArea ? BOUNDARY_LEAD : AREA_LEAD));
}

/** How a sampled-coverage verdict opens, and how it opens for a drawn-area run instead. */
const SAMPLE_LEAD = 'Only a sample of the scan was read';
const AREA_LEAD = 'Only the drawn area was analysed';
const BOUNDARY_LEAD = 'Only the boundary area was analysed';

/**
 * The surface verdict on a streamed scan. It does not say part of the scan is
 * missing: every record can be resident, and the export panel then reads the
 * point basis as the full file. The resident set still moves with the view.
 */
const RESIDENT_SURFACE_REASON =
  'A surface can be built from the resident streaming set for inspection. A whole-dataset product is withheld, because the resident set of a streamed scan changes with the view.';

/** A Mercator grid whose units are not ground metres. */
const GRID_CODE = 'GRID_NOT_GROUND';
const gridOf = (scan: ScanFacts): MercatorGrid | null => mercatorGridOfCrs(scan.crs);
const gridFact = (grid: MercatorGrid): string => `${grid} grid units are not ground metres`;

/**
 * The surface verdict on a Mercator grid, or null on any other frame. Terrain
 * analysis scales a Web Mercator grid at the scan's latitude and refuses the
 * other grids.
 */
function surfaceOnGrid(scan: ScanFacts, p: ProductId): ProductCapability | null {
  const grid = gridOf(scan);
  if (grid === null) return null;
  return grid === 'Web Mercator'
    ? cap(p, 'review', GRID_CODE, `${gridFact(grid)}. Distances on the surface are scaled to the ground at the scan's latitude.`)
    : cap(p, 'blocked', GRID_CODE, `${gridFact(grid)}, so terrain analysis does not run on this grid. Reproject the scan to a local projected system first.`);
}

/**
 * What the point total, the grid and the coverage say of a surface, or null
 * when none of them limits it. A scan with no points and a grid terrain analysis
 * refuses block it whatever part of the scan is loaded. On Web Mercator a
 * coverage limit keeps its code and its reason, with the grid stated after it.
 */
function surfaceLimit(scan: ScanFacts, p: ProductId): ProductCapability | null {
  const points = pointTotalCondition(scan, p, 'grid');
  if (points?.readiness === 'blocked') return points;
  const grid = surfaceOnGrid(scan, p);
  if (grid?.readiness === 'blocked') return grid;
  const coverage = points ?? (isFullCoverage(scan) ? null : partialCoverage(
    p,
    scan,
    'review',
    RESIDENT_SURFACE_REASON,
    'Only a sample of the scan was read, so a surface can be built for inspection but a whole-dataset product is withheld until the full cloud is analysed.',
  ));
  if (coverage === null) return grid;
  return grid === null ? coverage : cap(p, coverage.readiness, coverage.reasonCode, `${coverage.reason} ${grid.reason}`);
}

/** Bare-earth DTM — needs ground and full coverage; unit gates georeferenced use. */
function dtm(scan: ScanFacts): ProductCapability {
  const p: ProductId = 'dtm';
  const limit = surfaceLimit(scan, p);
  if (limit !== null) return limit;
  if (!isLinearUnitKnown(scan.crs)) {
    return cap(p, 'review', 'UNIT_UNKNOWN', 'The linear unit is unconfirmed, so the surface can be built for inspection but its georeferenced export is withheld.');
  }
  if (!scan.groundClassified) {
    if (scan.groundSource === 'smrf') {
      return cap(p, 'review', 'GROUND_DERIVED', "Ground for this run came from the SMRF filter, not the producer's class 2, so the surface carries lower confidence than one built from producer ground.");
    }
    return cap(p, 'review', 'GROUND_DERIVED', "Ground is not confirmed as the producer's class 2 as delivered, so the surface carries lower confidence than one built from producer ground.");
  }
  if (scan.sourceStepNote) return cap(p, 'review', 'SOURCE_STEP', scan.sourceStepNote);
  return cap(p, 'ready', 'GROUND_TRUSTED', 'Trusted ground points and a known unit support a bare-earth DTM.');
}

/** Upper-surface DSM — needs full coverage; no ground requirement. */
function dsm(scan: ScanFacts): ProductCapability {
  const p: ProductId = 'dsm';
  const limit = surfaceLimit(scan, p);
  if (limit !== null) return limit;
  if (!isLinearUnitKnown(scan.crs)) {
    return cap(p, 'review', 'UNIT_UNKNOWN', 'The linear unit is unconfirmed, so the surface can be built for inspection but its georeferenced export is withheld.');
  }
  return cap(p, 'ready', 'SURFACE_READY', 'The upper surface can be gridded from all returns.');
}

/** Contours — a confirmed unit is required for a VALIDATED contour, but an exploratory one can be produced for inspection. */
function contours(scan: ScanFacts, dtmVerdict: ProductCapability): ProductCapability {
  const p: ProductId = 'contours';
  if (dtmVerdict.readiness === 'blocked') {
    return cap(p, 'blocked', 'NO_DTM', 'Contours derive from a DTM, which is not available for this scan.');
  }
  if (!isLinearUnitKnown(scan.crs)) {
    return cap(p, 'review', 'UNIT_UNKNOWN', 'The linear unit is unconfirmed, so a validated metric interval cannot be claimed; exploratory contours can still be produced for inspection with the deliverable withheld: the same output the Contour Studio launcher offers.');
  }
  if (dtmVerdict.readiness === 'review') {
    return cap(p, 'review', 'DTM_REVIEW', 'The underlying DTM is for review, so its contours carry the same caveat.');
  }
  return cap(p, 'ready', 'DTM_READY', 'A trusted DTM and a known unit support evidence-graded contours.');
}

/** Building footprints — need building points and a known unit (area is metric). */
function buildingFootprints(scan: ScanFacts): ProductCapability {
  const p: ProductId = 'building-footprints';
  const grid = gridOf(scan);
  if (grid !== null) return cap(p, 'blocked', GRID_CODE, `${gridFact(grid)}, so a footprint area on it is not a ground area.`);
  if (!isLinearUnitKnown(scan.crs)) {
    return cap(p, 'blocked', 'UNIT_UNKNOWN', 'Footprint area is a metric quantity, so an unconfirmed linear unit blocks extraction.');
  }
  if (!isFullCoverage(scan)) {
    return partialCoverage(
      p,
      scan,
      'blocked',
      'Footprints need every building return; a resident-only streaming view cannot back them.',
      'Footprints need every building return; a sample of the scan cannot back them.',
    );
  }
  if (scan.hasBuildingClass) {
    return cap(p, 'ready', 'BUILDING_CLASS_PRESENT', 'Building-class points support footprint extraction.');
  }
  if (scan.classification === 'none') {
    return cap(p, 'review', 'NEEDS_CLASSIFICATION', 'No building class is present; classifying first would supply the candidates, so extraction is offered for review.');
  }
  if (scan.untrustedBuildingClass) {
    return cap(p, 'review', 'NO_BUILDING_CLASS', `Building points are present but not trusted. ${untrustedClassesSentence(scan)} Any footprints need review.`);
  }
  return cap(p, 'review', 'NO_BUILDING_CLASS', 'The scan is classified but carries no building class, so any footprints come from derived candidates and need review.');
}

/**
 * A two-scan product (change raster or volume) — needs exactly two scans, a
 * compatible frame, and a shared vertical reference. Reused by both cross-epoch
 * change and cut/fill volume, which share the same eligibility.
 */
function twoScanProduct(product: ProductId, inputs: ProcessInputs, noun: string): ProductCapability {
  const [a, b] = inputs.scans;
  if (inputs.scans.length !== 2 || a == null || b == null) {
    return cap(product, 'blocked', 'NEED_TWO_SCANS', `${noun} needs exactly two loaded scans.`);
  }
  const grid = gridOf(a) ?? gridOf(b);
  if (grid !== null) return cap(product, 'blocked', GRID_CODE, `${noun} is a metric product, and ${gridFact(grid)}. Reproject the scan to a local projected system first.`);
  if (!isLinearUnitKnown(a.crs) || !isLinearUnitKnown(b.crs)) {
    return cap(product, 'blocked', 'UNIT_UNKNOWN', `${noun} is a metric product, so an unconfirmed linear unit on either scan blocks it.`);
  }
  const vref = compareVerticalReference(a, b);
  if (!vref.ok) {
    return vref.code === 'VERTICAL_UNIT_CONFLICT'
      ? cap(product, 'blocked', 'VERTICAL_UNIT_CONFLICT', `${noun} compares heights, and the two scans share a vertical datum but declare different vertical units: one factor cannot convert both, so it is blocked.`)
      : cap(product, 'blocked', 'VERTICAL_REF_DIFFERS', `${noun} compares heights, so a missing or differing vertical reference between the two scans blocks it.`);
  }
  if (inputs.projectFrameCompatible !== true) {
    return cap(product, 'review', 'FRAME_UNPROVEN', `The two scans' spatial frames are not yet proven compatible, so ${noun.toLowerCase()} is offered for review pending alignment.`);
  }
  // Coverage honesty, symmetric with the single-scan surface products: a full-
  // dataset change/volume product needs the WHOLE of both scans. If either is
  // resident-only or sampled, the result would cover only the resident overlap,
  // so it is offered for review scoped to that overlap, never as a full product.
  if (a.coverage !== 'full' || b.coverage !== 'full') {
    // Waiting only helps while a scan is still streaming; a sample is what the
    // read returned, so the two shortfalls carry different codes and actions.
    return a.coverage === 'resident-only' || b.coverage === 'resident-only'
      ? cap(product, 'review', 'RESIDENT_OVERLAP_ONLY', `${noun} needs the whole of both scans; one is still streaming, so the result would cover only the resident overlap and is offered for review scoped to that overlap.`)
      : cap(product, 'review', 'SAMPLED_OVERLAP_ONLY', `${noun} needs the whole of both scans; at least one was read as a sample, so the result would cover only the sampled overlap and is offered for review scoped to that overlap.`);
  }
  return cap(product, 'ready', 'COMPATIBLE', `Two scans in a compatible frame with a shared vertical reference support ${noun.toLowerCase()}.`);
}

/**
 * Evaluate what the loaded dataset(s) can safely produce. The single source of
 * product eligibility for Process Studio and every exporter.
 */
export function evaluateCapabilities(inputs: ProcessInputs): ProcessPlan {
  const products: ProductCapability[] = [];
  const primary = inputs.scans[0];

  if (primary != null) {
    const dtmVerdict = dtm(primary);
    products.push(classifyGaps(primary));
    products.push(dtmVerdict);
    products.push(dsm(primary));
    products.push(contours(primary, dtmVerdict));
    products.push(buildingFootprints(primary));
  }

  products.push(twoScanProduct('cross-epoch-change', inputs, 'Cross-epoch change'));
  products.push(twoScanProduct('volume-cut-fill', inputs, 'Cut/fill volume'));

  return { products };
}

/** Convenience: look up one product's verdict in a plan. */
export function capabilityFor(plan: ProcessPlan, product: ProductId): ProductCapability | undefined {
  return plan.products.find((c) => c.product === product);
}
