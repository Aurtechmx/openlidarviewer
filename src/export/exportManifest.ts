/**
 * exportManifest.ts
 *
 * The evidence-gated export manifest (v0.5.9 spec §19). Every scientific Contour
 * Studio exporter is REGISTERED here with the claim it exports; the intended
 * contract is that every functional export path resolves its decision through
 * {@link resolveExportDecision}. That decision can only ever downgrade — a
 * product the registry marks validated is still capped to exploratory when the
 * launch context isn't fully supported, and never the reverse.
 *
 * STATUS: the resolver is ENFORCED for every Contour Studio export product.
 * Every GeoJSON, DXF, SVG, contour map-PDF, DEM raster package, complete
 * deliverable ZIP and terrain intelligence report export is minted through
 * `resolveContourExportPermit` → {@link resolveExportDecision}; the caller
 * refuses when the permit is blocked (writer-level for the vectors, map PDF and
 * deliverable ZIP; adapter-level for the DEM package and report, whose writers
 * keep a stampless direct-button path) and stamps the decision (validated /
 * exploratory + watermark) into the exported file's provenance. The separate,
 * older `evidenceStatus` gate remains wired for the live measurement exports.
 *
 * This builds on the existing evidence registry (`evidenceStatus` / `exportGate`)
 * rather than inventing a parallel gate. The decision type is named
 * `ScientificExportDecision` to avoid colliding with the registry's own
 * `ExportDecision`.
 */

import type { ProductCapability, ProductId } from '../process/ProcessPlan';
import type { AuthorizationCheck } from '../process/ProcessService';
import { governingClaim } from '../validation/evidenceComposition';
import {
  evidenceStatus as registryEvidenceStatus,
  type EvidenceStatus,
} from '../validation/exportEvidenceNote';
// Import the note from its dependency-free leaf module, NOT from exportProvenance:
// the gate is reached eagerly (Contour Studio mints permits synchronously), so
// pulling in exportProvenance here would collapse its deliberately-lazy chunk.
import { NOT_SURVEY_GRADE_NOTE } from '../terrain/export/exportNotes';

/** The caveat of every exploratory permit whose product is below its evidence level. */
export const BELOW_EVIDENCE_LEVEL = 'The product has not reached its required evidence level.';
import type { PrecisionPermit } from '../geo/inMemoryPrecision';

export type ScientificProduct =
  | 'contour-map-pdf'
  | 'contours-geojson-analytical'
  | 'contours-geojson-cartographic'
  | 'contours-dxf-cartographic'
  | 'contours-svg-cartographic'
  | 'contours-png-cartographic'
  | 'dtm-raster'
  | 'deliverable-package'
  | 'terrain-intelligence-report';

export interface ScientificExporterRegistration {
  readonly exporterId: string;
  readonly product: ScientificProduct;
  /**
   * EVERY claim this product's evidence rests on. The permit resolves the
   * weakest (`governingClaim`) — the same composition the provenance stamp uses,
   * so authorization and provenance can never disagree about one artifact.
   *
   * Before this, every contour exporter named the analytical CONTOURS claim
   * alone. A generalized line could be authorised as "Internal validation" while
   * its own provenance stamped it exploratory, and the deliverable package was
   * authorised on CONTOURS while carrying a DTM that had not met its bar.
   */
  readonly claimIds: readonly string[];
  /** Structural marker: a registered scientific exporter always gates. */
  readonly requiresEvidenceDecision: true;
}

/** The registered scientific exporters. A product not here cannot be exported. */
export const SCIENTIFIC_EXPORTERS: readonly ScientificExporterRegistration[] = [
  { exporterId: 'contour.pdf', product: 'contour-map-pdf', claimIds: ['CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  { exporterId: 'contour.geojson.analytical', product: 'contours-geojson-analytical', claimIds: ['CONTOURS', 'DTM'], requiresEvidenceDecision: true },
  { exporterId: 'contour.geojson.cartographic', product: 'contours-geojson-cartographic', claimIds: ['CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  { exporterId: 'contour.dxf.cartographic', product: 'contours-dxf-cartographic', claimIds: ['CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  // SVG is a cartographic vector sheet (never analytical): a smoothed/rounded
  // print line is stamped as such, so it shares the CONTOURS claim but is
  // registered distinctly so it can never be minted as exact analytical geometry.
  { exporterId: 'contour.svg.cartographic', product: 'contours-svg-cartographic', claimIds: ['CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  // The PNG is the SVG sheet drawn to pixels: the same cartographic claim.
  { exporterId: 'contour.png.cartographic', product: 'contours-png-cartographic', claimIds: ['CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  { exporterId: 'contour.dem', product: 'dtm-raster', claimIds: ['DTM'], requiresEvidenceDecision: true },
  { exporterId: 'contour.package', product: 'deliverable-package', claimIds: ['CONTOURS', 'CONTOURS-CARTOGRAPHIC', 'DTM'], requiresEvidenceDecision: true },
  // The terrain intelligence report presents the DTM-derived analysis (verdicts,
  // coverage, accuracy), so its evidence is governed by the same DTM claim as
  // the raster — the report can never claim more than the surface it summarises.
  { exporterId: 'contour.report', product: 'terrain-intelligence-report', claimIds: ['DTM'], requiresEvidenceDecision: true },
] as const;

export function exporterRegistration(exporterId: string): ScientificExporterRegistration | undefined {
  return SCIENTIFIC_EXPORTERS.find((e) => e.exporterId === exporterId);
}

export type ScientificExportDecision =
  | { readonly status: 'validated'; readonly badge: string; readonly caveats: readonly string[]; readonly claimIds: readonly string[] }
  | { readonly status: 'exploratory'; readonly badge: string; readonly watermark: string; readonly caveats: readonly string[]; readonly claimIds: readonly string[] }
  | { readonly status: 'blocked'; readonly reasons: readonly string[] };

export interface ExportDecisionContext {
  /** The Contour Studio launch state for this scan. */
  readonly launchStatus: 'available' | 'exploratory' | 'unavailable' | 'not-analyzed';
  /** Whether metric contour support may be claimed (PR3 contourUnitClaim). */
  readonly unitClaim: 'metric-supported' | 'cartographic-only';
  /** Reasons to attach when blocked (from the launch state). */
  readonly blockedReasons?: readonly string[];
  /**
   * The in-memory Float32 precision permit for the scan this product is built
   * from (`app/scanPrecision.ts`), or `null` when no scan frame was available
   * to measure.
   *
   * REQUIRED, not optional, and deliberately so: an optional field is a field a
   * call site can forget, and a forgotten precision term reads exactly like a
   * passing one. `null` is the honest "not measured" and is spelled out at each
   * call site; a refused permit is a hard block, on the same footing as a failed
   * launch prerequisite, because a deliverable minted past the budget would
   * carry coordinates finer than the buffer it came from can distinguish.
   */
  readonly precision: PrecisionPermit | null;
  /** Injectable evidence lookup (defaults to the claim registry) — for tests. */
  readonly evidenceStatusOf?: (claimId: string) => EvidenceStatus;
  /**
   * The capability verdict for the product this exporter delivers, from the
   * same `ProcessService` (same `ScanFacts`) Process Studio shows. A `blocked`
   * verdict blocks the export with its reason; `review` caps the decision to
   * exploratory with the reason appended; `ready` leaves it alone. An ABSENT
   * verdict is not a passing one: without it the permit cannot know whether
   * the scan was sampled, resident-only, unit-unknown or built on derived
   * ground, so it caps to exploratory and says so. The registry can therefore
   * never be the only thing standing between a partial read and "validated".
   */
  readonly capability?: ExportCapabilityVerdict;
  /**
   * The claim ids the ARTIFACT carries (`contourArtifactClaims` /
   * `dtmArtifactClaims`), so the permit and the provenance stamp resolve from
   * one set. The decision governs over the union of these and the exporter's
   * registered ids; the granted permit returns that union for the stamp.
   */
  readonly claimIds?: readonly string[];
  /**
   * The state-bound authorization for the product this exporter delivers: a
   * token minted by `ProcessService.authorize` and the live service to verify
   * it against. `validated` requires a token that is authentic, for this
   * product and minted on the current scientific state; otherwise the
   * decision caps to exploratory and says so. Exploratory and blocked need no
   * token, so review-grade work stays reachable.
   */
  readonly authorization?: ExportAuthorization;
}

/** A minted authorization and the service that judges its freshness. */
export interface ExportAuthorization {
  readonly product: ProductId;
  readonly token: unknown;
  readonly verify: (token: unknown, product: ProductId) => AuthorizationCheck;
}

const STALE_AUTHORIZATION = 'Authorization is stale or absent for the current scientific state.';

/** The three fields of a `ProductCapability` the permit consumes. */
export type ExportCapabilityVerdict = Pick<ProductCapability, 'readiness' | 'reasonCode' | 'reason'>;

const NO_CAPABILITY_VERDICT =
  'No capability verdict reached the export permit, so whole-dataset support is not claimed.';

const EXPLORATORY_WATERMARK = 'EXPLORATORY';

/**
 * Resolve the export decision for a registered exporter. Throws for an
 * unregistered exporter (§19: no scientific download bypasses the gate). The
 * decision is the MINIMUM of the registry evidence and the launch/unit context —
 * it never promotes.
 */
export function resolveExportDecision(
  exporterId: string,
  ctx: ExportDecisionContext,
): ScientificExportDecision {
  const reg = exporterRegistration(exporterId);
  if (!reg) {
    throw new Error(
      `exportManifest: "${exporterId}" is not a registered scientific exporter; it must be registered before it can export.`,
    );
  }

  // Hard block: nothing to export, or the launch prerequisites failed.
  if (ctx.launchStatus === 'not-analyzed' || ctx.launchStatus === 'unavailable') {
    return {
      status: 'blocked',
      reasons: ctx.blockedReasons && ctx.blockedReasons.length > 0
        ? ctx.blockedReasons
        : ['No usable terrain deliverable is available for this scan.'],
    };
  }

  // Hard block: the representation cannot hold the precision this product
  // would claim. Checked after the launch block, because "there is no surface"
  // is the more fundamental answer when both are true.
  if (ctx.precision !== null && !ctx.precision.ok) {
    return { status: 'blocked', reasons: ctx.precision.reasons };
  }

  // Hard block: the capability model refuses the product outright (no scan,
  // no two scans for a comparison, a vertical reference conflict). Its reason
  // is the one the user already saw in Process Studio.
  const cap = ctx.capability;
  if (cap && cap.readiness === 'blocked') {
    return { status: 'blocked', reasons: [cap.reason] };
  }

  // The weakest constituent governs, over ONE set: the exporter's registered
  // ids plus whatever the artifact itself carries. The stamp resolves over the
  // same set, so a file's permit and its Evidence line cannot contradict.
  const claimIds = unionClaimIds(reg.claimIds, ctx.claimIds);
  const status = (ctx.evidenceStatusOf ?? registryEvidenceStatus)(governingClaim(claimIds));
  if (status === 'refused') {
    return { status: 'blocked', reasons: [`The ${reg.product} product is not exportable at its current evidence level.`] };
  }

  const caveats = [NOT_SURVEY_GRADE_NOTE];

  // Validated requires the registry validated AND a fully-supported launch AND
  // a metric-supported unit claim AND a capability verdict of `ready`. Any
  // shortfall caps to exploratory.
  const fullySupported =
    status === 'validated'
    && ctx.launchStatus === 'available'
    && ctx.unitClaim === 'metric-supported'
    && cap?.readiness === 'ready';

  // The validated branch is state-bound: an authentic token for this product,
  // minted on the current scientific state. Absent or stale caps to exploratory.
  const auth = ctx.authorization;
  const fresh = auth != null && auth.verify(auth.token, auth.product).ok;

  if (fullySupported && fresh) {
    return { status: 'validated', badge: 'Internal validation', caveats, claimIds };
  }

  const reasons: string[] = [];
  if (ctx.launchStatus === 'exploratory') reasons.push('One or more scientific prerequisites are incomplete.');
  if (ctx.unitClaim !== 'metric-supported') reasons.push('Metric contour support is not claimed (unknown vertical unit or geographic CRS).');
  if (status === 'exploratory') reasons.push(BELOW_EVIDENCE_LEVEL);
  // The capability fact follows the registry shortfall, so a stamped caveat
  // list reads: what the evidence says, then what the scan itself allowed.
  if (!cap) reasons.push(NO_CAPABILITY_VERDICT);
  else if (cap.readiness === 'review') reasons.push(cap.reason);
  if (fullySupported && !fresh) reasons.push(STALE_AUTHORIZATION);

  return {
    status: 'exploratory',
    badge: 'Exploratory',
    watermark: EXPLORATORY_WATERMARK,
    caveats: [...caveats, ...reasons],
    claimIds,
  };
}

/** The registered ids plus the artifact's, each once, registry order first. */
export function unionClaimIds(registered: readonly string[], artifact?: readonly string[]): readonly string[] {
  const out = [...registered];
  for (const id of artifact ?? []) if (!out.includes(id)) out.push(id);
  return out;
}
