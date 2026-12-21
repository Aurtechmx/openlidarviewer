/**
 * terrainAccessLab.ts — the Field Simulation Lab's Terrain Access view.
 *
 * Opened from the Analyse home or the command palette and loaded on demand, exactly like
 * `flowPulseLab.ts`: the routing core, the preview and this view ride their
 * own chunk, so a session that never asks for a Terrain Access run never
 * downloads any of it.
 *
 * The view decides nothing about the run. `runTerrainAccess` (the search) and
 * `prepareTerrainAccessPreview` (everything up to it) own the order of the
 * steps, the refusals and the wording of every limitation; this module turns
 * the analysed DTM into their inputs and turns their answer into rows and a
 * grid. Every refusal is shown with its NAMED reason (§30) as the core wrote
 * it, never paraphrased.
 *
 * ── FLOW: PROFILE → PREVIEW → START/GOAL → RUN ──────────────────────────────
 * A mobility profile alone already determines the traversability map (which
 * cells are eligible, and how costly each one is) — it says nothing about a
 * route until two endpoints are chosen. After the Ground surface stage (the
 * DTM the Lab reads), the view has four steps in order:
 *   1. the profile form, blank until the reader types the limits or picks
 *      an example to start from (see `terrainAccessProfileForm.ts`);
 *   2. the traversability-map preview, once the profile parses and
 *      `prepareTerrainAccessPreview` accepts it, where start/goal are chosen
 *      on the result grid (keyboard: arrows + Enter/Space) and any cell can
 *      be inspected with "Inspect a cell" without needing a route at all (§12.11);
 *   3. the completed run (§12.9 diagnostics, the route drawn on the grid and,
 *      when the caller supplies scene membership, in 3D through
 *      `TerrainAccessOverlay`);
 *   4. export, refused on a stale result exactly as Flow Pulse refuses one.
 *
 * §22: nothing here, or in any string this module builds, calls a route
 * "safe", "drivable" or "passable" — see `renderTerrainAccessRunCard`.
 */

import type { ExportDigests } from '../../science/exportDigestRecord';
import type { SourceInterpretationRecord } from '../../science/sourceInterpretation';
import type { CrsLinearUnit } from '../../io/crs';
import { showBusyScan } from '../busyScan';
import { showRunCard } from '../runCard';
import { el } from '../dom';
import { hideTip } from '../tipLayer';
import { labStatRow } from './labStats';
import type { ModalHandle } from '../Modal';
import { openLabSurface } from '../labSurface';
import {
  TERRAIN_ACCESS_DEFAULTS,
  runTerrainAccess,
  type TerrainAccessParams,
  type TerrainAccessResult,
  type TerrainAccessRefusal,
} from '../../simulation/terrainAccess/terrainAccessRunner';
import {
  prepareTerrainAccessPreview,
  type TerrainAccessPreview,
} from '../../simulation/terrainAccess/terrainAccessPreview';
import { whyNotSentence, type ElevationReference, type GridCell } from '../../simulation/terrainAccess/terrainAccessGridCursor';
import {
  aboveGroundAlignmentProblem, type AboveGroundSurface, type HorizontalScale,
} from '../../simulation/terrainAccess/dtmTerrainAccessGrid';
import { aboveGroundBindingProblem } from '../../simulation/terrainAccess/aboveGroundSurface';
import { ABOVE_GROUND_UNAVAILABLE } from '../../simulation/terrainAccess/terrainAccessPrepare';
import { type TerrainAccessProfile } from '../../simulation/terrainAccess/terrainAccessTypes';
import type { RouteDiagnostics } from '../../simulation/terrainAccess/routeDiagnostics';
import { costDriversSentence, TERRAIN_ACCESS_CONSTRAINT_LABEL } from '../../simulation/terrainAccess/terrainAccessExplain';
import { buildIdentityProvenance } from '../../build/buildIdentity';
import { verticalUnitLabel } from '../../units/units';
import { TerrainAccessResultGrid, maskFromIndices, terrainAccessGridLegend } from './terrainAccessResultGrid';
import {
  howToRead, labDetails, labHeader, methodDetails, needsGround, nextStep, preparingGround, readinessList, statusChip, type ChipFacts,
} from '../labGuide';
import { leadWithGoMark } from '../litGo';
import { noticeLine } from '../litDataParts';
import { firstBlocker, labReadiness, tangentToDegrees } from '../../process/labGuideCopy';
import {
  buildTerrainAccessMapBuffers,
  buildTerrainAccessRouteBuffers,
  terrainAccessOverlayFrame,
  type TerrainAccessOverlayFrame,
  type TerrainAccessOverlayLineBuffers,
} from '../../render/terrainAccessOverlayGeometry';
import { TerrainAccessOverlay, type TerrainAccessOverlayHost } from '../../render/TerrainAccessOverlay';
import {
  describeProfileProblem,
  EMPTY_TERRAIN_ACCESS_PROFILE_FORM,
  EVIDENCE_GAP_POLICY_LABEL,
  parseTerrainAccessProfileForm,
  profileOriginText,
  TERRAIN_ACCESS_EXAMPLES,
  TERRAIN_ACCESS_EXAMPLES_NOTE,
  terrainAccessExampleForm,
  UNKNOWN_POLICY_LABEL,
  type TerrainAccessExampleId,
  type TerrainAccessProfileFormValues,
} from './terrainAccessProfileForm';
import { loadTerrainAccessPackage, registerTerrainAccessOverlayInvalidator } from '../../lazyChunks';
import { downloadBytes } from '../../io/download';
import { singleLine } from '../../export/safeText';
import type { buildTerrainAccessPackage, TerrainAccessGridPlacement } from '../../export/terrainAccessPackage';
import type { DtmGrid } from '../../terrain/ground/cellConfidence';
import { labRun, labSurfaceStanding, onTerrainSurfacesChanged, publishLabRun, takeResultReopen } from '../../app/results/resultSignals';
import { overlayRegistry } from '../../app/overlayRegistry';
import {
  runTerrainAccessRouteJob, type JobIdentityFacts, type TerrainAccessPreviewJob, type TerrainAccessRouteJob,
} from '../../app/fieldSimulation/fieldSimulationJobs';
import { createFieldSimulationRunner, type FieldSimulationPhase } from '../../app/fieldSimulation/fieldSimulationWorkerClient';
import { labRunCoverageOf } from '../../process/flowTerrainCaveat';

/** The analysed surface and the frame facts a Terrain Access run needs. */
export interface TerrainAccessLabInput {
  /** Source-file digest and CRS origin for the export package, resolved on export. */
  readonly exportDigests?: () => Promise<ExportDigests>;
  /** Probe interpretation level and data basis of the analysed scan, for export provenance. */
  readonly sourceInterpretation?: SourceInterpretationRecord;
  /** The terrain result's own grid: the workspace and Results name the surface by this object. */
  readonly dtm: DtmGrid;
  /**
   * 'sampled' when the terrain run analysed a sample of a scan whose grid says
   * 'full'; a drawn area is read from `sourceInterpretation`. Passed beside
   * `dtm`, never as a copy of it, so the run keeps the surface identity the
   * workspace checks.
   */
  readonly inputCoverage?: DtmGrid['coverageMode'];
  readonly scale: HorizontalScale;
  readonly layerId: string | null;
  readonly filename: string | null;
  /**
   * Optional above-ground surface with its frame (§12.4), built from the DSM
   * of the same terrain run and bound to its DTM. Without an aligned, bound
   * one the obstruction control is disabled and a profile that asks for the
   * limit anyway is refused.
   */
  readonly dsm?: AboveGroundSurface | null;
  readonly sceneUpAxis?: 'z' | 'y' | null;
  readonly overlayHost?: TerrainAccessOverlayHost | null;
  readonly isStale?: () => boolean;
  /**
   * Whether the DTM's own claimed vertical factor actually resolved — the
   * same fact `AnalyseContoursResult.verticalScaleResolved` carries for Flow
   * Pulse. Absent/undefined is treated as unresolved, never as resolved by
   * default: the readout withholds an elevation and the readiness list holds
   * Apply off until this is true.
   */
  readonly verticalScaleResolved?: boolean;
  /**
   * The load-time recentring origin and CRS/georeferencing facts the result
   * grid's real-elevation readout and the export package's real corner need
   * — the same `worldOrigin`/`wkt`/`crsName` `flowPulseLab.ts` reads off
   * `getMapContext()`. All null when the scene has no single resolved
   * origin or CRS.
   */
  readonly worldOriginX?: number | null;
  readonly worldOriginY?: number | null;
  readonly worldOriginZ?: number | null;
  readonly wkt?: string | null;
  readonly crsName?: string | null;
  /** The resolved horizontal unit, 'unknown' when withheld; decides whether a `.prj` can be built from the EPSG code. */
  readonly linearUnit?: CrsLinearUnit | null;
}

/**
 * How to recover a real elevation from the routed grid's local z — the same
 * rule `flowPulseLab.ts`'s `flowElevationReference` uses: the DTM's own
 * claimed vertical factor, gated on the caller's own statement that the
 * vertical scale actually resolved, never the geometry placeholder a
 * CRS-less scan pins to 1.
 */
export function terrainAccessElevationReference(input: TerrainAccessLabInput): ElevationReference {
  const zFactor = input.verticalScaleResolved !== true
    ? null
    : (input.dtm.verticalUnitToMetres ?? null);
  const unitLabel = zFactor == null ? 'units' : verticalUnitLabel(zFactor);
  return { originZ: input.worldOriginZ ?? null, unitLabel, metresPerVerticalUnit: zFactor };
}

/**
 * Whether this input carries above-ground evidence aligned to its terrain, so
 * an obstruction limit could be evaluated. A surface that cannot even be read
 * counts as unavailable.
 */
export function terrainAccessAboveGroundAvailable(input: TerrainAccessLabInput | null): boolean {
  if (!input?.dsm) return false;
  try {
    return aboveGroundAlignmentProblem(input.dtm, input.dsm) === null
      && aboveGroundBindingProblem(input.dtm, input.dsm) === null;
  } catch {
    return false;
  }
}

const NO_IDENTITY = {
  layerId: null, filename: null, sourceDigest: null, analysisInputDigest: '',
  build: '', id: '', generatedAt: '', processingManifestHead: null,
} as const;

/** The identity facts only the page knows; the digests are taken where the job runs. */
function labIdentityFacts(input: TerrainAccessLabInput): JobIdentityFacts {
  return {
    layerId: input.layerId,
    filename: input.filename,
    build: buildIdentityProvenance(),
    id: globalThis.crypto?.randomUUID?.() ?? `terrain-access-${Date.now()}`,
    generatedAt: new Date().toISOString(),
  };
}

const PREVIEW_PARAMS = (): TerrainAccessParams => ({ ...TERRAIN_ACCESS_DEFAULTS });
/** The run parameters for this input: the defaults, its surface and the coverage the terrain run analysed. */
const inputParams = (input: TerrainAccessLabInput): TerrainAccessParams => {
  const coverage = labRunCoverageOf(input.sourceInterpretation?.dataBasis, input.dtm.coverageMode, input.inputCoverage);
  return { ...PREVIEW_PARAMS(), dsm: input.dsm ?? null, ...(coverage ? { inputCoverage: coverage } : {}) };
};

/**
 * §18: the same staleness gate `flowClickGuard.ts`'s `STALE_INPUT` refusal
 * enforces for Flow Pulse. The Lab is a modal that can outlive the terrain it
 * was opened over (a re-run, a classification edit, a closed scan); a click
 * or a run that lands after that would act on a field no longer drawn. Named
 * so the caller shows the SAME sentence at both gates (selection and run)
 * rather than two independently-worded refusals for one fact.
 */
export const TERRAIN_ACCESS_STALE_REASON =
  'The terrain behind this preview has changed since it was built. Re-apply the mobility '
  + 'profile before selecting a cell or running Terrain Access.';

/** A staleness refusal the Lab itself detects (§18), not one `runTerrainAccess`
 * produces — the core is a synchronous pure function with no notion of "since
 * this preview was built"; only the Lab, which holds a preview open across
 * time, can observe that. Kept as its own code rather than one of
 * {@link TerrainAccessRefusalCode} so the core's own refusal union is never
 * stretched to cover a precondition it cannot check itself. */
export interface TerrainAccessStaleRefusal {
  readonly ok: false;
  readonly code: 'STALE_INPUT' | 'RUN_FAILED';
  readonly reason: string;
}

/** The refusal shown when the preview or the run throws, so the controls come back instead of hanging. */
export function terrainAccessFailure(err: unknown): TerrainAccessStaleRefusal {
  // The message can carry file-derived text: no line breaks, controls or
  // invisible characters reach the user.
  const msg = singleLine(err instanceof Error ? err.message : String(err));
  return {
    ok: false, code: 'RUN_FAILED',
    reason: `Terrain Access could not finish: ${msg}. Re-apply the mobility profile and try again.`,
  };
}

export type TerrainAccessLabOutcome = TerrainAccessResult | TerrainAccessRefusal | TerrainAccessStaleRefusal;

/** Build the preview (grid/features/eligibility/map) from the lab input and a parsed profile. */
export function buildLabPreview(
  input: TerrainAccessLabInput | null,
  profile: TerrainAccessProfile,
): TerrainAccessPreview | TerrainAccessRefusal {
  if (!input) {
    return {
      ok: false, code: 'NO_DTM',
      reason: 'No terrain surface is available. Run terrain analysis on a loaded scan first.',
    };
  }
  return prepareTerrainAccessPreview(input.dtm, input.scale, profile, inputParams(input));
}

/**
 * Run Terrain Access from `startIndex` to `endIndex` on the analysed surface.
 * `preview` is the map the reader picked the cells on: the run reuses its
 * grid, features, eligibility and map when they were built from the same
 * inputs (see `runTerrainAccess`).
 */
export function runLabTerrainAccess(
  input: TerrainAccessLabInput | null,
  profile: TerrainAccessProfile,
  startIndex: number,
  endIndex: number,
  preview: TerrainAccessPreview | null = null,
): TerrainAccessResult | TerrainAccessRefusal {
  if (!input) {
    return runTerrainAccess(null, { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: false }, profile, startIndex, endIndex, PREVIEW_PARAMS(), NO_IDENTITY);
  }
  return runTerrainAccessRouteJob(terrainAccessRouteJobOf(input, profile, startIndex, endIndex, preview), preview);
}

/** The map preview as a job: every input by value, for the background worker or the page. */
function terrainAccessPreviewJobOf(input: TerrainAccessLabInput, profile: TerrainAccessProfile): TerrainAccessPreviewJob {
  return {
    kind: 'terrain-access-preview', dtm: input.dtm, scale: input.scale, profile,
    params: inputParams(input),
  };
}

/** One route search as a job. `preview` is named by its digest; the map itself stays on the page. */
function terrainAccessRouteJobOf(
  input: TerrainAccessLabInput,
  profile: TerrainAccessProfile,
  startIndex: number,
  endIndex: number,
  preview: TerrainAccessPreview | null,
): TerrainAccessRouteJob {
  return {
    kind: 'terrain-access-route', dtm: input.dtm, scale: input.scale, profile, startIndex, endIndex,
    params: inputParams(input),
    identity: labIdentityFacts(input),
    previewDigest: preview?.preparationDigest ?? null,
  };
}

/** What the waiting page says about where a job is. */
export const TERRAIN_ACCESS_RUN_STATUS: Readonly<Record<'preview' | 'route', Readonly<Record<FieldSimulationPhase, string>>>> = {
  preview: {
    sent: 'Sending the ground surface to the background.',
    computing: 'Building the traversability map in the background. You can keep using the page.',
    'on-page': 'Background work is not available in this browser, so this step is on the page. The page may respond slowly until it finishes.',
  },
  route: {
    sent: 'Sending the route search to the background.',
    computing: 'Searching for a route in the background. You can keep using the page.',
    'on-page': 'Background work is not available in this browser, so this search is on the page. The page may respond slowly until it finishes.',
  },
};
export const TERRAIN_ACCESS_PREVIEW_CANCELLED = 'Cancelled. The profile was not applied.';
export const TERRAIN_ACCESS_ROUTE_CANCELLED = 'Route search cancelled. The result shown is the one from before.';
export const TERRAIN_ACCESS_ROUTE_CANCELLED_NONE = 'Route search cancelled. There is no route yet.';

/** Result of {@link buildTerrainAccessExport}: bytes/filename to download, or a refusal reason. */
export type TerrainAccessExportOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly filename: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The real-world placement facts the export package needs to georeference
 * its raster/GeoJSON — see `FlowPulseGeoref`, which this mirrors exactly.
 * All null when the scene has no single resolved origin or CRS, in which
 * case the package writes a local (0, 0) origin and no .prj, and says so in
 * its README. A WKT or CRS name without a world origin (open layers whose
 * origins disagree) is not placed either: the package writes no .prj and marks
 * the CRS as not applied.
 */
export interface TerrainAccessGeoref {
  readonly digests?: ExportDigests | null;
  /** Probe interpretation level and data basis of the analysed scan, for export provenance. */
  readonly sourceInterpretation?: SourceInterpretationRecord;
  readonly worldOrigin: { readonly x: number; readonly y: number } | null;
  /** The grid's own position in the scan (`DtmGrid.originH1/originH2/cellSizeM`). */
  readonly gridPlacement?: TerrainAccessGridPlacement | null;
  readonly crsName: string | null;
  readonly wkt: string | null;
  readonly linearUnit?: CrsLinearUnit | null;
}

/** The grid's placement in the scan, read from the DTM the run was built on. */
export function terrainAccessGridPlacement(dtm: DtmGrid): TerrainAccessGridPlacement {
  return { originH1: dtm.originH1, originH2: dtm.originH2, cellSize: dtm.cellSizeM };
}

/** Build the export package from the CURRENT run, refusing on a stale result. Pure and DOM-free. */
export function buildTerrainAccessExport(
  outcome: TerrainAccessLabOutcome | null,
  stale: boolean,
  filename: string | null,
  layerId: string | null,
  build: typeof buildTerrainAccessPackage,
  georef: TerrainAccessGeoref | null = null,
): TerrainAccessExportOutcome {
  if (!outcome || !outcome.ok) {
    return { ok: false, reason: 'Terrain Access has not produced a run to export.' };
  }
  if (stale) {
    return { ok: false, reason: 'The result is stale; rerun Terrain Access before exporting.' };
  }
  const basename = filename ?? layerId ?? 'terrain-access';
  const bytes = build(outcome, {
    basename,
    worldOrigin: georef?.worldOrigin ?? null,
    gridPlacement: georef?.gridPlacement ?? null,
    crsName: georef?.crsName ?? null,
    wkt: georef?.wkt ?? null,
    linearUnit: georef?.linearUnit ?? null,
    sourceInterpretation: georef?.sourceInterpretation ?? null,
    digests: georef?.digests ?? null,
  });
  return { ok: true, bytes, filename: `${basename}-terrain-access.zip` };
}

/** Export is offered only once a run has produced a route, and not while one is in flight. */
export function terrainAccessExportReady(outcome: TerrainAccessLabOutcome | null, busy: boolean, exportBusy: boolean): boolean {
  return !!outcome && outcome.ok && !busy && !exportBusy;
}

function row(label: string, value: string): HTMLElement {
  return el('div', { className: 'olv-story-row' }, [
    el('span', { className: 'olv-story-k', text: label }),
    el('span', { className: 'olv-story-v', text: value }),
  ]);
}

/** Measured/interpolated provenance of the route's cells, then the share below the profile's minimum confidence. */
export function evidenceSplitText(d: RouteDiagnostics): string {
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  const below = d.fractionBelowProfileConfidence == null
    ? 'not recorded'
    : `${pct(d.fractionBelowProfileConfidence)} below the profile's minimum confidence (${d.profileMinimumTerrainConfidence})`;
  if (d.fractionMeasured == null || d.fractionInterpolated == null) return `provenance not recorded; ${below}`;
  return `${pct(d.fractionMeasured)} measured, ${pct(d.fractionInterpolated)} interpolated; ${below}`;
}

/**
 * The above-ground obstruction status the run record carries, in words. Every
 * status the runner writes has its own wording; "unavailable" is kept for a
 * run with no above-ground surface, never for one that used it under an estimate.
 */
export function obstructionStatusText(status: unknown, unknownPolicy: unknown): string {
  const noReturn = unknownPolicy === 'block'
    ? 'cells with no return blocked (conservative)'
    : 'cells with no return allowed and disclosed (exploratory)';
  switch (status) {
    case 'evaluated': return `evaluated against the above-ground surface; ${noReturn}`;
    case 'estimated': return `estimated against the above-ground surface (see the note below); ${noReturn}`;
    case 'disabled': return 'off in this profile';
    case 'unavailable': return ABOVE_GROUND_UNAVAILABLE;
    default: return 'not recorded';
  }
}

/**
 * The minimum-confidence status the run record carries, in words: a hard
 * block under the `block` unknown policy (`evaluated`), a reported share only
 * under `penalize` (`disclosed`).
 */
export function minimumConfidenceStatusText(status: unknown, minimum: number): string {
  switch (status) {
    case 'evaluated': return `cells below ${minimum} blocked (block policy)`;
    case 'disclosed': return `share of route cells below ${minimum} reported, not enforced (penalize policy)`;
    default: return 'not recorded';
  }
}

/** The derivative-support row: the route's share of cells whose slope used a synthesised neighbour. */
export function derivativeSupportText(d: RouteDiagnostics, policy: unknown): string {
  if (policy === 'block') return 'cells with a synthesised neighbour blocked (conservative)';
  const share = d.fractionDerivativeSynthesised == null ? 'not recorded' : `${Math.round(d.fractionDerivativeSynthesised * 100)}% of route cells`;
  return `${share}, allowed and disclosed (exploratory)`;
}

/**
 * The limits a run applied, in the units the form takes them in: grade and
 * cross slope in degrees, step and width in metres, and the minimum terrain
 * confidence. Reads a recorded profile, so it takes `unknown`; null when the
 * profile does not carry those five numbers.
 */
export function appliedLimitsText(profile: unknown): string | null {
  const p = profile as Partial<Record<
    'maxLongitudinalGrade' | 'maxCrossSlope' | 'maxStepHeight' | 'vehicleWidth' | 'minimumTerrainConfidence', unknown
  >> | null;
  if (!p) return null;
  const nums = [p.maxLongitudinalGrade, p.maxCrossSlope, p.maxStepHeight, p.vehicleWidth, p.minimumTerrainConfidence];
  if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const [grade, cross, step, width, confidence] = nums as number[];
  return `grade ${tangentToDegrees(grade)}, cross slope ${tangentToDegrees(cross)}, step ${step} m, `
    + `vehicle width ${width} m, minimum confidence ${confidence}`;
}

/**
 * One row per limit the run record marks `estimated`, then the record's own
 * sentence for each as a warning, so the card and the export say the same thing.
 */
function estimatedConstraintNodes(constraints: unknown, estimates: unknown): HTMLElement[] {
  if (!constraints || typeof constraints !== 'object') return [];
  const rows = Object.entries(constraints as Record<string, unknown>)
    // The obstruction limit has its own row above, which already says estimated.
    .filter(([key, status]) => status === 'estimated' && key !== 'aboveGroundObstruction')
    .map(([key]) => row(TERRAIN_ACCESS_CONSTRAINT_LABEL[key] ?? key, 'estimated'));
  const sentences = estimates && typeof estimates === 'object' ? Object.values(estimates as Record<string, unknown>) : [];
  return [
    ...rows,
    ...sentences.map((text) => el('div', { className: 'olv-story-next olv-lab-caveat', text: String(text) })),
  ];
}

/** The codes the route search itself returns: it ran and found no route.
 * Every other refusal stopped before the search started. */
function isTerrainAccessSearchRefusal(code: string): boolean {
  return code === 'NO_ROUTE' || code === 'START_BLOCKED' || code === 'END_BLOCKED';
}

/** A refusal's headline: "No route found" when the search ran, else "did not run". */
function terrainAccessRefusalHeadline(code: string): string {
  return isTerrainAccessSearchRefusal(code) ? 'No route found' : 'Terrain Access did not run';
}

/** The next step under a no-route card; it names controls the lab shows. */
const TERRAIN_ACCESS_NO_ROUTE_NEXT = 'Move the start or goal, use Inspect a cell to see what blocks it, or edit the profile.';

/** The run's answer as a card: a refusal's named reason, or the route diagnostics.
 * `flat` writes the method as a plain section, for a card that may sit inside Details.
 * `profile` is the profile a refused run was asked to apply, so its limits show
 * beside the reason; a found route shows the limits its record holds.
 * §22: never a safety/passability word appears here. */
export function renderTerrainAccessRunCard(
  outcome: TerrainAccessLabOutcome | null,
  flat = false,
  profile: TerrainAccessProfile | null = null,
): HTMLElement {
  const card = el('aside', { className: 'olv-story-card' });
  if (!outcome) return card;
  if (!outcome.ok) {
    const limits = appliedLimitsText(profile);
    const searched = isTerrainAccessSearchRefusal(outcome.code);
    card.append(
      el('div', { className: 'olv-story-headline olv-lab-refusal', text: terrainAccessRefusalHeadline(outcome.code) }),
      el('div', { className: 'olv-story-next', text: outcome.reason }),
      ...(searched ? [el('div', { className: 'olv-story-next', text: TERRAIN_ACCESS_NO_ROUTE_NEXT })] : []),
      ...(limits ? [row('Limits applied', limits)] : []),
      methodDetails([row('Reason code', outcome.code)], flat),
    );
    return card;
  }
  const d = outcome.diagnostics;
  const recordedProfile = outcome.record.parameters.profile as { readonly name?: unknown } | undefined;
  const origin = profileOriginText(recordedProfile);
  const limits = appliedLimitsText(recordedProfile);
  card.append(
    el('div', { className: 'olv-story-headline olv-lab-caveat', text: TERRAIN_ACCESS_SCREENING }),
    row('Profile', typeof recordedProfile?.name === 'string' ? recordedProfile.name : 'not recorded'),
    ...(origin ? [row('Started from', origin)] : []),
    ...(limits ? [row('Limits applied', limits)] : []),
    row('Route cells', String(d.cellCount)),
    row('Horizontal length', `${d.horizontalLengthM.toFixed(1)} m`),
    row('Ascent / descent', `${d.totalAscentM.toFixed(1)} m / ${d.totalDescentM.toFixed(1)} m`),
    row('Max longitudinal grade', `${tangentToDegrees(d.maxLongitudinalGrade)} (tangent ${d.maxLongitudinalGrade.toFixed(3)})`),
    row('Max cross slope', `${tangentToDegrees(d.maxCrossSlope)} (tangent ${d.maxCrossSlope.toFixed(3)})`),
    row('Max step (limit applies here)', `${d.maxEdgeStepM.toFixed(3)} m`),
    row('Terrain relief within the footprint window', `${d.maxLocalReliefM.toFixed(3)} m`),
    row('Min terrain confidence', Number.isFinite(d.minTerrainConfidence) ? d.minTerrainConfidence.toFixed(0) : 'n/a'),
    row('P95 longitudinal grade', `${tangentToDegrees(d.p95LongitudinalGrade)} (tangent ${d.p95LongitudinalGrade.toFixed(3)})`),
    row('Total cost', `${outcome.cost.toFixed(1)} (distance in metres, weighted by the cost terms)`),
    row('Route cells by evidence', evidenceSplitText(d)),
    row(TERRAIN_ACCESS_CONSTRAINT_LABEL.minimumTerrainConfidence, minimumConfidenceStatusText(
      (outcome.record.result.constraints as Record<string, unknown> | undefined)?.minimumTerrainConfidence,
      d.profileMinimumTerrainConfidence,
    )),
    row('Above-ground obstruction', obstructionStatusText(
      (outcome.record.result.constraints as Record<string, unknown> | undefined)?.aboveGroundObstruction,
      outcome.record.result.unknownObstructionPolicy,
    )),
    row('Slope from a synthesised neighbour', derivativeSupportText(d, outcome.record.result.derivativeSupportPolicy)),
    ...estimatedConstraintNodes(outcome.record.result.constraints, outcome.record.result.constraintEstimates),
    el('div', { className: 'olv-story-next', text: costDriversSentence(d.dominantCostContributors) }),
  );
  const list = el('ul', { className: 'olv-story-v' });
  for (const sentence of outcome.limitations) list.append(el('li', { text: sentence }));
  card.append(
    el('span', { className: 'olv-story-k', text: 'Limitations' }), list,
    methodDetails([row('Method', outcome.record.methods.join(' → '))], flat),
  );
  return card;
}

/**
 * The three figures under the map after a route is found; null before a run
 * or on a refusal. Every other diagnostic stays in the run card.
 */
export function terrainAccessStats(outcome: TerrainAccessLabOutcome | null): HTMLElement | null {
  if (!outcome?.ok) return null;
  const d = outcome.diagnostics;
  return labStatRow('Route figures', [
    { label: 'Length', value: d.horizontalLengthM.toFixed(1), unit: 'm' },
    { label: 'Ascent', value: d.totalAscentM.toFixed(1), unit: 'm' },
    { label: 'Max grade', value: (Math.atan(d.maxLongitudinalGrade) * 180 / Math.PI).toFixed(1), unit: '°' },
  ]);
}

/** The run card's lead caveat, also carried by the status chip. */
export const TERRAIN_ACCESS_SCREENING = 'A geometric traversability screening, not a safety or passability guarantee';

/**
 * The status chip for Terrain Access: a few words, and behind them the
 * readiness checklist and the screening caveat, word for word.
 */
export function terrainAccessChipFacts(input: TerrainAccessLabInput | null, outcome: TerrainAccessLabOutcome | null): ChipFacts {
  const items = terrainAccessReadiness(input);
  const lines = [readinessList(items), el('p', { className: 'olv-story-next olv-lab-caveat', text: TERRAIN_ACCESS_SCREENING })];
  const blocker = firstBlocker(items);
  if (!input) return { tone: 'blocked', summary: 'No ground surface yet', lines };
  if (blocker) return { tone: 'blocked', summary: 'Units not known · Apply profile is off', lines };
  if (outcome && !outcome.ok) return { tone: 'blocked', summary: `${terrainAccessRefusalHeadline(outcome.code)} · reason below`, lines };
  return { tone: 'ready', summary: 'Screening only · not a safety guarantee', lines };
}

/** Plain lines beside a Terrain Access map and route. */
export const TERRAIN_ACCESS_HOW_TO_READ: readonly string[] = [
  'Coloured cells show where the vehicle or walker you described could go, and at what cost.',
  'The route is the lowest-cost path between start and goal on this map.',
  'Each move\'s grade is the steepest of the ground slope along it at either end cell and its own rise over run, so it reads the same both ways.',
  'A step is the part of a move\'s rise the slope on either side does not explain, such as a ledge or a bank; a smooth slope has none.',
  'Grades and steps come from the ground surface alone. Check the site before relying on a route.',
];

/** The readiness list for an input, or for none. The units rule is the runner's own. */
export function terrainAccessReadiness(input: TerrainAccessLabInput | null) {
  const s = input?.scale;
  const v = input?.dtm.verticalUnitToMetres;
  const units = !!s && s.resolved && (!s.isGeographic || Number.isFinite(s.latitudeDeg ?? Number.NaN)) && v != null && v > 0
    && input?.verticalScaleResolved === true;
  return labReadiness('terrain-access', !!input, units);
}

// ── interactive layer ───────────────────────────────────────────────────────

type SelectMode = 'start' | 'goal' | 'inspect';

/** What a click on the map does, one option per mode. */
export const TERRAIN_ACCESS_MODE_OPTIONS: ReadonlyArray<{ value: SelectMode; label: string; tip: string }> = [
  { value: 'start', label: 'Set start', tip: "Click a cell on the map to set the route's starting point." },
  { value: 'goal', label: 'Set goal', tip: "Click a cell on the map to set the route's destination." },
  { value: 'inspect', label: 'Inspect a cell', tip: 'Click a cell to see why it can or cannot be reached.' },
];

function button(text: string, className: string, tip: string): HTMLButtonElement {
  return el('button', { className, text, type: 'button', tip }) as HTMLButtonElement;
}

function makeEditProfileButton(onEdit: () => void): HTMLButtonElement {
  const b = button('Edit the profile', 'olv-ta-retry olv-lt-quiet', 'Go back to the vehicle or walker description.');
  b.addEventListener('click', onEdit);
  return b;
}

function liveRegion(): HTMLElement {
  const node = el('div', { className: 'olv-ta-live olv-visually-hidden' });
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  return node;
}

let fieldHintSeq = 0;

function labeledInput(
  labelText: string,
  hint: string | null,
  numeric = true,
): { wrap: HTMLElement; input: HTMLInputElement } {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'olv-ta-field-input';
  if (numeric) input.setAttribute('inputmode', 'decimal');
  const hintNode = hint ? el('span', { className: 'olv-ta-field-hint', text: hint }) : null;
  if (hintNode) {
    fieldHintSeq += 1;
    hintNode.id = `olv-ta-hint-${fieldHintSeq}`;
    input.setAttribute('aria-describedby', hintNode.id);
  }
  const label = el('label', { className: 'olv-ta-field-label' }, [
    el('span', { text: labelText }),
    input,
    ...(hintNode ? [hintNode] : []),
  ]);
  const wrap = el('div', { className: 'olv-ta-field' }, [label]);
  return { wrap, input };
}

function segmentedControl<T extends string>(
  ariaLabel: string,
  options: ReadonlyArray<{ value: T; label: string; tip: string }>,
  current: () => T,
  onSelect: (value: T) => void,
): { element: HTMLElement; sync: () => void } {
  const group = el('div', { className: 'olv-ta-segmented', ariaLabel });
  group.setAttribute('role', 'group');
  const buttons = options.map((opt) => {
    const b = button(opt.label, 'olv-ta-segmented-btn olv-lt-chip', opt.tip);
    b.dataset.value = opt.value;
    b.addEventListener('click', () => onSelect(opt.value));
    return b;
  });
  group.append(...buttons);
  const sync = (): void => {
    const cur = current();
    for (const b of buttons) b.setAttribute('aria-pressed', b.dataset.value === cur ? 'true' : 'false');
  };
  sync();
  return { element: group, sync };
}

/** The hint under "Minimum terrain confidence": what the 0–100 score measures
 * (`cellConfidence.ts`: ground-return density where measured, distance to data
 * and roughness where interpolated). */
export const TERRAIN_CONFIDENCE_HINT =
  '0–100. Cells below this are blocked or allowed at higher cost, as set under Advanced. '
  + 'The score rates how well ground returns support each cell: return density where measured, '
  + 'distance to data and local roughness where interpolated.';

/** Build the mobility-profile form. Returns the element and a live-read accessor
 * for its current values. It opens blank; an example button fills every field
 * visibly (still editable) and `announce` says so, without applying anything. */
export function buildProfileForm(
  onSubmit: () => void,
  blockedReason: string | null,
  aboveGroundAvailable = false,
  announce: (message: string) => void = () => {},
): {
  element: HTMLElement;
  values: () => TerrainAccessProfileFormValues;
  showProblems: (problems: readonly { field: string; reason: string }[]) => void;
  applyExample: (id: TerrainAccessExampleId) => void;
} {
  const state: { -readonly [K in keyof TerrainAccessProfileFormValues]: TerrainAccessProfileFormValues[K] } = {
    ...EMPTY_TERRAIN_ACCESS_PROFILE_FORM,
  };

  const name = labeledInput('Profile name', 'A label for your records, such as "Site ATV, March"', false);
  const longGrade = labeledInput('Max longitudinal grade', 'degrees, uphill or downhill along the direction of travel');
  const crossSlope = labeledInput('Max cross slope', 'degrees, side to side');
  const stepHeight = labeledInput('Max step height', 'metres');
  const vehicleWidth = labeledInput('Vehicle width', 'metres: 0 for a point footprint');
  const confidence = labeledInput('Minimum terrain confidence', TERRAIN_CONFIDENCE_HINT);

  const ruggednessToggle = document.createElement('input');
  ruggednessToggle.type = 'checkbox';
  const ruggedness = labeledInput('Max ruggedness (VRM)', '0–1');
  ruggedness.input.disabled = true;

  const lengthToggle = document.createElement('input');
  lengthToggle.type = 'checkbox';
  const vehicleLength = labeledInput('Vehicle length', 'metres: recorded, not enforced');
  vehicleLength.input.disabled = true;

  const obstacleToggle = document.createElement('input');
  obstacleToggle.type = 'checkbox';
  obstacleToggle.className = 'olv-ta-obstacle-toggle';
  // Without fresh, aligned above-ground evidence the limit could not be
  // evaluated, so it cannot be turned on: the hint says why.
  obstacleToggle.disabled = !aboveGroundAvailable;
  const obstacleHeight = labeledInput('Obstacle height threshold',
    aboveGroundAvailable ? 'metres, above-ground' : ABOVE_GROUND_UNAVAILABLE);
  obstacleHeight.input.disabled = true;

  const unknownPolicyCtl = segmentedControl<'block' | 'penalize'>(
    UNKNOWN_POLICY_LABEL,
    [
      { value: 'block', label: 'Block low-confidence cells', tip: 'Treat cells below the minimum confidence as impassable.' },
      { value: 'penalize', label: 'Allow, at higher cost', tip: 'Allow cells below the minimum confidence and report their share. Cost follows each cell\'s confidence; the minimum does not change it.' },
    ],
    () => state.unknownPolicy,
    (value) => { state.unknownPolicy = value; unknownPolicyCtl.sync(); },
  );

  const evidenceGapCtl = segmentedControl<'conservative' | 'exploratory'>(
    EVIDENCE_GAP_POLICY_LABEL,
    [
      { value: 'exploratory', label: 'Allow, and report how many', tip: 'Allow cells at the grid edge, beside a void or with no above-ground return, and report their share.' },
      { value: 'conservative', label: 'Block edge and gap cells', tip: 'Treat cells at the grid edge, beside a void or with no above-ground return as impassable.' },
    ],
    () => state.evidenceGapPolicy,
    (value) => { state.evidenceGapPolicy = value; evidenceGapCtl.sync(); },
  );

  const problemsBox = el('div', { className: 'olv-ta-form-problems' });
  const showProblems = (problems: readonly { field: string; reason: string }[]): void => {
    problemsBox.replaceChildren();
    if (problems.length === 0) return;
    const list = el('ul', { className: 'olv-ta-form-problems-list' });
    for (const p of problems) list.append(el('li', { text: describeProfileProblem(p) }));
    problemsBox.append(list);
  };

  /** Show `values` in every input, toggle and policy control, and hold them as the form's state. */
  const fill = (values: TerrainAccessProfileFormValues): void => {
    Object.assign(state, values);
    name.input.value = values.name;
    longGrade.input.value = values.maxLongitudinalGradeDeg;
    crossSlope.input.value = values.maxCrossSlopeDeg;
    stepHeight.input.value = values.maxStepHeightM;
    vehicleWidth.input.value = values.vehicleWidthM;
    confidence.input.value = values.minimumTerrainConfidence;
    ruggednessToggle.checked = values.maxRuggednessEnabled;
    ruggedness.input.value = values.maxRuggedness;
    ruggedness.input.disabled = !values.maxRuggednessEnabled;
    lengthToggle.checked = values.vehicleLengthEnabled;
    vehicleLength.input.value = values.vehicleLengthM;
    vehicleLength.input.disabled = !values.vehicleLengthEnabled;
    obstacleToggle.checked = aboveGroundAvailable && values.obstacleHeightEnabled;
    obstacleHeight.input.value = values.obstacleHeightThresholdM;
    obstacleHeight.input.disabled = !obstacleToggle.checked;
    unknownPolicyCtl.sync();
    evidenceGapCtl.sync();
  };

  // Picking an example fills the fields and nothing else: the reader still applies the profile.
  const applyExample = (id: TerrainAccessExampleId): void => {
    fill(terrainAccessExampleForm(id));
    showProblems([]);
    const label = TERRAIN_ACCESS_EXAMPLES.find((e) => e.id === id)?.label ?? id;
    announce(`${label} example filled in. Check each value, then apply the profile.`);
  };
  const exampleRow = el('div', { className: 'olv-ta-examples-row', ariaLabel: 'Example profiles' },
    TERRAIN_ACCESS_EXAMPLES.map((ex) => {
      const b = button(ex.label, 'olv-ta-example', `Fill the fields with the ${ex.label} example. Check each value before you apply the profile.`);
      b.addEventListener('click', () => applyExample(ex.id));
      return b;
    }));
  exampleRow.setAttribute('role', 'group');
  const examples = el('div', { className: 'olv-ta-examples' }, [
    exampleRow,
    el('p', { className: 'olv-ta-examples-note', text: TERRAIN_ACCESS_EXAMPLES_NOTE }),
  ]);

  // The form's one bright step. Its text is never rewritten, so the mark stays.
  const submitBtn = button('Apply profile', 'olv-ta-form-submit olv-lt-go', 'Build the map for this profile. You choose the start and goal next.');
  leadWithGoMark(submitBtn, 'arrow');
  submitBtn.addEventListener('click', () => {
    state.name = name.input.value;
    state.maxLongitudinalGradeDeg = longGrade.input.value;
    state.maxCrossSlopeDeg = crossSlope.input.value;
    state.maxStepHeightM = stepHeight.input.value;
    state.maxRuggednessEnabled = ruggednessToggle.checked;
    state.maxRuggedness = ruggedness.input.value;
    state.vehicleWidthM = vehicleWidth.input.value;
    state.vehicleLengthEnabled = lengthToggle.checked;
    state.vehicleLengthM = vehicleLength.input.value;
    state.minimumTerrainConfidence = confidence.input.value;
    state.obstacleHeightEnabled = aboveGroundAvailable && obstacleToggle.checked;
    state.obstacleHeightThresholdM = obstacleHeight.input.value;
    onSubmit();
  });

  const toggleRow = (toggle: HTMLInputElement, field: { wrap: HTMLElement; input: HTMLInputElement }, label: string): HTMLElement => {
    toggle.addEventListener('change', () => { field.input.disabled = !toggle.checked; });
    return el('div', { className: 'olv-ta-toggle-row' }, [
      el('label', {}, [toggle, el('span', { text: label })]),
      field.wrap,
    ]);
  };

  // The six required fields first; the optional constraints wait behind one disclosure.
  const advanced = el('details', { className: 'olv-ta-advanced' }, [
    el('summary', { className: 'olv-ta-advanced-summary', text: 'Advanced' }),
    toggleRow(ruggednessToggle, ruggedness, 'Constrain ruggedness'),
    toggleRow(lengthToggle, vehicleLength, 'Record vehicle length'),
    toggleRow(obstacleToggle, obstacleHeight, 'Constrain above-ground obstruction'),
    el('div', { className: 'olv-ta-field' }, [
      el('span', { className: 'olv-ta-field-label', text: UNKNOWN_POLICY_LABEL }),
      unknownPolicyCtl.element,
    ]),
    el('div', { className: 'olv-ta-field' }, [
      el('span', { className: 'olv-ta-field-label', text: EVIDENCE_GAP_POLICY_LABEL }),
      evidenceGapCtl.element,
    ]),
  ]);
  const element = el('form', { className: 'olv-ta-form' }, [
    el('p', { className: 'olv-ta-form-intro', text: 'Enter the limits for your vehicle or walker, or start from an example below. You can change them after you see the map.' }),
    examples,
    name.wrap, longGrade.wrap, crossSlope.wrap, stepHeight.wrap, vehicleWidth.wrap, confidence.wrap,
    advanced,
    problemsBox,
    submitBtn,
  ]);
  if (blockedReason) {
    submitBtn.disabled = true;
    element.append(el('p', { className: 'olv-ta-form-blocked', text: blockedReason }));
  }
  element.addEventListener('submit', (e) => e.preventDefault());

  return {
    element,
    values: () => ({ ...state }),
    showProblems,
    applyExample,
  };
}

/**
 * The 3D traversability-map/route overlay (see `TerrainAccessOverlay.ts`)
 * outlives the modal that built it, mirroring `flowPulseLab.ts`'s
 * `persistentFlowOverlay` exactly and for the same reason: the Lab's modal
 * covers the scene while open, so disposing the overlay unconditionally on
 * close meant a user who turned it on never actually saw it. A single
 * module-level session, kept until the user turns it off or the terrain/CRS
 * it was built from goes stale, is the smallest correct home for it — the
 * one Viewer in this application has exactly one scene.
 */
let persistentTerrainAccessOverlay: {
  readonly overlay: TerrainAccessOverlay;
  /** Re-pointed to the CURRENT mount's staleness check on every open. */
  isStale: (() => boolean) | null;
  overlayOn: boolean;
  /** The DTM grid the drawn map and route were built on, re-pointed on every open. */
  surface: object | null;
  /** True while that surface is held but out of date: nothing is drawn. */
  held: boolean;
  /**
   * The route found on that surface, kept with the overlay rather than the
   * page, so it is drawn again when the result is current again whichever
   * page owns the overlay then. Null when no route is drawn.
   */
  route: TerrainAccessOverlayLineBuffers | null;
  /** The mount that acquired it last; only that mount's dispose may release it. */
  owner: object;
} | null = null;

/** Counts the times the route was ended (see {@link disposePersistentTerrainAccessOverlay}). */
let accessRunsEnded = 0;

/**
 * A route search that started at `ended` may no longer be published or
 * drawn: the route was ended while it ran, or the panel holds another result.
 */
function accessRunEnded(ended: number, surface: object | null): boolean {
  return ended !== accessRunsEnded || labSurfaceStanding(surface) === 'gone';
}

/** True while the persisted overlay's surface is out of date, so a mount draws nothing. */
function accessOverlayHeld(): boolean {
  return persistentTerrainAccessOverlay?.held === true;
}

/**
 * The overlay for this mount: the persisted one, when it exists and its
 * terrain/CRS have not gone stale, else a fresh one. A stale persisted
 * overlay is disposed here rather than left attached to a scene whose frame
 * it no longer describes. Exported for `terrainAccessOverlayInvalidation.test.ts`
 * to exercise the disposal-registry path directly.
 */
export function acquireTerrainAccessOverlay(
  host: TerrainAccessOverlayHost | null,
  isStale: (() => boolean) | null,
  surface: object | null = null,
  owner: object = {},
): TerrainAccessOverlay | null {
  if (!host) return null;
  if (persistentTerrainAccessOverlay && persistentTerrainAccessOverlay.isStale?.() === true) {
    persistentTerrainAccessOverlay.overlay.dispose();
    persistentTerrainAccessOverlay = null;
    overlayRegistry.changed();
  }
  if (!persistentTerrainAccessOverlay) {
    persistentTerrainAccessOverlay = { overlay: new TerrainAccessOverlay(host), isStale, overlayOn: false, surface, held: false, route: null, owner };
  } else {
    // A route found on another surface does not belong to this mount's result.
    if (persistentTerrainAccessOverlay.surface !== surface && persistentTerrainAccessOverlay.route) {
      persistentTerrainAccessOverlay.route = null;
      persistentTerrainAccessOverlay.overlay.clearRoute();
    }
    persistentTerrainAccessOverlay.owner = owner;
    persistentTerrainAccessOverlay.isStale = isStale;
    persistentTerrainAccessOverlay.surface = surface;
    // A lab opens only on a current result; this mount draws its own map and route.
    persistentTerrainAccessOverlay.held = false;
  }
  return persistentTerrainAccessOverlay.overlay;
}

/** The open Lab's redraw when its overlay's surface is current again. */
const accessHeldSyncs = new Set<(held: boolean) => void>();

/**
 * The drawn map and route follow the terrain result they were built on:
 * hidden while that result is out of date or another scan is active, shown
 * again as they were once the result is current, and released once the
 * panel holds another result.
 */
function restateTerrainAccessOverlay(): void {
  const p = persistentTerrainAccessOverlay;
  if (!p) return;
  const standing = labSurfaceStanding(p.surface);
  if (standing === 'gone') {
    releaseTerrainAccessOverlay();
    return;
  }
  const held = standing === 'held';
  if (held === p.held) return;
  p.held = held;
  p.overlay.setMapVisible(p.overlayOn && !held);
  if (held) p.overlay.clearRoute();
  else if (p.route) p.overlay.setRoute(p.route);
  for (const fn of [...accessHeldSyncs]) fn(held);
  overlayRegistry.changed();
}

function releaseTerrainAccessOverlay(): void {
  if (!persistentTerrainAccessOverlay) return;
  persistentTerrainAccessOverlay.overlay.dispose();
  persistentTerrainAccessOverlay = null;
  overlayRegistry.changed();
}

/**
 * Unconditionally dispose the persisted overlay, when one exists, and drop
 * the route from Results. Reached through
 * `registerTerrainAccessOverlayInvalidator`/`invalidateTerrainAccessOverlay`
 * (see `lazyChunks.ts`) from the terrain runner on every change that leaves
 * the held terrain result out of date for good: every scan closing, any
 * coordinate system change, and a class edit on a scan that result read.
 * None of these reopens the Lab to trigger the `isStale()` check
 * `acquireTerrainAccessOverlay` makes on its own.
 * Idempotent: a second call with nothing to dispose is a no-op.
 */
export function disposePersistentTerrainAccessOverlay(): void {
  // The terrain the last route read is gone, so the route is too, and so is one still being found.
  accessRunsEnded += 1;
  publishLabRun('terrain-access', null);
  releaseTerrainAccessOverlay();
}

/** The open Lab's toggle, so a switch made elsewhere updates its pressed state. */
const accessToggleSyncs = new Set<(on: boolean) => void>();

/**
 * The traversability map in the Created layers list. Visibility lives on the
 * persisted overlay (`overlayOn`), the flag the Lab's "Map in 3D" toggle
 * writes. Listed only while a map has been uploaded. The route is not
 * switched here; the Lab always draws it.
 */
overlayRegistry.register({
  id: 'terrain-access-map',
  label: 'Access map',
  isAvailable: () => !accessOverlayHeld() && (persistentTerrainAccessOverlay?.overlay.mapCellCount ?? 0) > 0,
  get: () => persistentTerrainAccessOverlay?.overlayOn ?? false,
  set: (on) => {
    const p = persistentTerrainAccessOverlay;
    if (!p || p.held) return;
    p.overlayOn = on;
    p.overlay.setMapVisible(on);
    for (const fn of [...accessToggleSyncs]) fn(on);
  },
});

// Registered once, at module load (the first time this lazy chunk actually
// loads — opening the Lab, or its export action).
registerTerrainAccessOverlayInvalidator(disposePersistentTerrainAccessOverlay);
onTerrainSurfacesChanged(restateTerrainAccessOverlay);

/**
 * The interactive Terrain Access view: profile form → preview/selection →
 * run → export. Owns one `TerrainAccessResultGrid` for the modal's own
 * lifetime and shares the persisted `TerrainAccessOverlay` (see
 * {@link acquireTerrainAccessOverlay}). `dispose()` releases the overlay's
 * GPU resources only when the user left it OFF — an overlay the user turned
 * on stays drawn on the scan after the modal closes, mirroring
 * `flowPulseLab.ts`'s `mountFlowPulseInteractive` exactly.
 */
export function mountTerrainAccessInteractive(
  input: TerrainAccessLabInput | null,
  onRunTerrain: (() => void) | null = null,
): { element: HTMLElement; dispose: () => void } {
  const root = el('div', { className: 'olv-ta-lab' });
  const live = liveRegion();
  const body = el('div', { className: 'olv-ta-body' });
  const readiness = terrainAccessReadiness(input);
  const head = labHeader('terrain-access', input ? 1 : 0);
  const stepLine = nextStep('');
  // Every caveat folds into one chip at the top; it opens to the full text.
  const chip = statusChip('terrain-access');
  // The stages as a step track lead the page; the numbered list stays in Details.
  root.append(head.track, chip.element, live, body);
  const announce = (msg: string): void => { live.textContent = msg; };

  let profile: TerrainAccessProfile | null = null;
  let preview: TerrainAccessPreview | TerrainAccessRefusal | TerrainAccessStaleRefusal | null = null;
  let outcome: TerrainAccessLabOutcome | null = null;
  let mode: SelectMode = 'start';
  let startCell: GridCell | null = null;
  let goalCell: GridCell | null = null;
  let overlayFrame: TerrainAccessOverlayFrame | null = null;
  let busy = false;
  let exportBusy = false;
  const runner = createFieldSimulationRunner();
  /** The newest job asked for; an older one that answers late is dropped. */
  let runs = 0;
  // What happened to the last job when it did not finish; empty otherwise.
  const runNote = el('p', { className: 'olv-ta-run-note olv-lt-note' });
  runNote.hidden = true;
  const setRunNote = (text: string): void => { runNote.textContent = text; runNote.hidden = text === ''; };
  root.insertBefore(runNote, body);
  /** The run card with its quiet Cancel, and where the job is. */
  const waiting = (label: string, kind: 'preview' | 'route', ticket: number): { nodes: HTMLElement[]; onPhase: (p: FieldSimulationPhase) => void } => {
    const busyLine = el('p', { className: 'olv-flow-busy' });
    const status = el('p', { className: 'olv-ta-run-status olv-lt-fact', text: TERRAIN_ACCESS_RUN_STATUS[kind].sent });
    const cancel = button('Cancel', 'olv-ta-run-cancel olv-lt-quiet', 'Stop this step. Everything shown stays as it was.');
    cancel.addEventListener('click', () => { runner.cancel(); });
    showRunCard(busyLine, label, { cancel });
    return {
      nodes: [busyLine, status],
      onPhase: (phase) => {
        if (ticket !== runs) return;
        status.textContent = TERRAIN_ACCESS_RUN_STATUS[kind][phase];
      },
    };
  };

  const overlayHost = input?.overlayHost ?? null;
  // A page left open while the next one mounts releases only an overlay it still owns.
  const owner = {};
  const overlay = acquireTerrainAccessOverlay(overlayHost, input?.isStale ?? null, input?.dtm ?? null, owner);
  // Reflects whatever the persisted overlay is already showing: reopening
  // the Lab after leaving the map on picks the toggle back up in the "on"
  // state. The route itself is drawn in 3D whether or not the map is.
  let overlayOn = persistentTerrainAccessOverlay?.overlayOn ?? false;

  const grid = new TerrainAccessResultGrid({
    ariaLabel: 'Terrain access traversability grid: arrow keys move, Enter or Space acts on the selected cell',
    onMove: () => {},
    onActivate: (cell) => handleActivate(cell),
    elevationRef: input ? terrainAccessElevationReference(input) : null,
  });

  const inspectorPanel = el('div', { className: 'olv-ta-inspector' });
  const selectionPanel = el('div', { className: 'olv-ta-selection olv-lt-well' });
  const runCard = el('div', { className: 'olv-ta-run-card' });
  // The run card shows under the map while it runs or when it refuses; a
  // found route's full card folds into Details behind its three figures.
  const cardMain = el('div', { className: 'olv-ta-card-slot' });
  const cardDetails = el('div', { className: 'olv-ta-card-slot' });
  const placeRunCard = (busyNow = false): void => {
    (busyNow || !outcome?.ok ? cardMain : cardDetails).append(runCard);
    chip.set(terrainAccessChipFacts(input, outcome));
  };
  const statsHost = el('div', { className: 'olv-ta-stats' });

  const modeCtl = segmentedControl<SelectMode>(
    'What a selected cell does',
    TERRAIN_ACCESS_MODE_OPTIONS,
    () => mode,
    // The step line names the next click, so it follows the mode.
    (value) => { mode = value; modeCtl.sync(); renderSelection(); },
  );

  // The page's one bright step. Its text is never rewritten, so the mark stays.
  const runButton = button('Find route', 'olv-ta-run olv-lt-go', 'Run the least-cost route search between the start and goal cells.');
  leadWithGoMark(runButton, 'play');
  const exportButton = button('Export package (ZIP)', 'olv-ta-export olv-lt-quiet', 'Export the run as a ZIP package: route, grid, and report.');

  function applyOverlayVisibility(): void {
    // An overlay released since this page drew it (a new terrain result) is not drawn on again.
    if (!overlay || persistentTerrainAccessOverlay?.overlay !== overlay || !preview || !preview.ok || !overlayFrame) return;
    if (overlayOn) {
      overlay.setMap(buildTerrainAccessMapBuffers(preview.grid, preview.map, overlayFrame));
      overlay.setMapVisible(!accessOverlayHeld());
    } else {
      overlay.setMapVisible(false);
    }
  }

  const syncToggle = (on: boolean): void => {
    overlayOn = on;
    overlayToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) applyOverlayVisibility();
  };
  accessToggleSyncs.add(syncToggle);
  // Back from out of date: draw this page's map again, when the overlay is still this page's.
  // The route kept with the overlay is drawn again by restateTerrainAccessOverlay.
  const syncHeld = (held: boolean): void => {
    if (held || !overlay || persistentTerrainAccessOverlay?.overlay !== overlay || !preview?.ok || !overlayFrame) return;
    applyOverlayVisibility();
  };
  accessHeldSyncs.add(syncHeld);
  const overlayToggle = button('Map in 3D', 'olv-ta-overlay-toggle olv-lt-chip', 'Show or hide the traversability map overlay on the 3D view. Once found, the route is always drawn.');
  overlayToggle.setAttribute('aria-pressed', overlayOn ? 'true' : 'false');
  overlayToggle.addEventListener('click', () => {
    overlayOn = !overlayOn;
    if (persistentTerrainAccessOverlay) persistentTerrainAccessOverlay.overlayOn = overlayOn;
    overlayToggle.setAttribute('aria-pressed', overlayOn ? 'true' : 'false');
    applyOverlayVisibility();
    overlayRegistry.changed();
    announce(overlayOn ? 'Traversability map overlay on.' : 'Traversability map overlay off.');
  });

  function renderSelection(): void {
    selectionPanel.replaceChildren(
      row('Start', startCell ? `col ${startCell.col}, row ${startCell.row}` : 'not set'),
      row('Goal', goalCell ? `col ${goalCell.col}, row ${goalCell.row}` : 'not set'),
    );
    runButton.disabled = !(startCell && goalCell) || busy;
    exportButton.disabled = !terrainAccessExportReady(outcome, busy, exportBusy);
    if (outcome?.ok) {
      head.setStage(4);
      stepLine.textContent = 'Route found. Check it on site before use. Move the start or goal to compare, or use Export package (ZIP) to share it.';
    } else if (startCell && goalCell) {
      head.setStage(3);
      stepLine.textContent = 'Press Find route.';
    } else {
      head.setStage(2);
      stepLine.textContent = !startCell
        ? 'Click a cell on the map to set the start (or use the arrow keys and Enter), then set the goal.'
        : mode === 'goal'
          ? 'Now click a cell for the goal (or use the arrow keys and Enter).'
          : 'Choose Set goal, then click a cell on the map (or use the arrow keys and Enter).';
    }
  }

  /** The route leaves the 3D view and the overlay's record, so it is not drawn again. */
  function forgetRoute(): void {
    overlay?.clearRoute();
    if (overlay && persistentTerrainAccessOverlay?.overlay === overlay) persistentTerrainAccessOverlay.route = null;
  }

  /** The route leaves the page, the 3D view and Results together, so the three agree. */
  function dropRoute(): void {
    grid.setRouteMask(null);
    forgetRoute();
    statsHost.replaceChildren();
    publishLabRun('terrain-access', null);
  }

  /** Moving an endpoint makes the last route, its figures and its export stale, so they go. */
  function clearResult(): void {
    if (!outcome) return;
    outcome = null;
    dropRoute();
    runCard.replaceChildren(renderTerrainAccessRunCard(null, true));
    placeRunCard();
  }

  function handleActivate(cell: GridCell): void {
    if (!preview || !preview.ok) return;
    // Moving an endpoint ends a search for the old pair.
    if (busy && mode !== 'inspect') runner.cancel();
    if (input?.isStale?.()) {
      announce(TERRAIN_ACCESS_STALE_REASON);
      inspectorPanel.replaceChildren(el('div', { className: 'olv-ta-inspector-text', text: TERRAIN_ACCESS_STALE_REASON }));
      return;
    }
    if (mode === 'start') {
      clearResult();
      startCell = cell;
      grid.setStart(cell);
      // With no goal yet, the next click sets the goal; a goal already set keeps Set start.
      const toGoal = !goalCell;
      if (toGoal) { mode = 'goal'; modeCtl.sync(); }
      renderSelection();
      announce(`Start set to column ${cell.col}, row ${cell.row}.${toGoal ? ' Now set the goal.' : ''}`);
    } else if (mode === 'goal') {
      clearResult();
      goalCell = cell;
      grid.setGoal(cell);
      renderSelection();
      announce(`Goal set to column ${cell.col}, row ${cell.row}.`);
    } else {
      const sentence = whyNotSentence(preview.grid, preview.features, preview.eligibility, profile!, cell);
      inspectorPanel.replaceChildren(el('div', { className: 'olv-ta-inspector-text', text: sentence }));
      announce(sentence);
    }
  }

  /** The export's result, on screen in the step line and to screen readers. */
  const reportExport = (msg: string): void => {
    stepLine.textContent = msg;
    announce(msg);
  };

  async function handleExport(): Promise<void> {
    if (!outcome || !outcome.ok || busy || exportBusy) return;
    const label = exportButton.textContent ?? 'Export package (ZIP)';
    exportBusy = true;
    exportButton.disabled = true;
    showBusyScan(exportButton, 'Building…');
    try {
      const { buildTerrainAccessPackage } = await loadTerrainAccessPackage();
      const digests = (await input?.exportDigests?.()) ?? null;
      const built = buildTerrainAccessExport(
        outcome, input?.isStale?.() ?? false, input?.filename ?? null, input?.layerId ?? null, buildTerrainAccessPackage,
        input ? {
          worldOrigin: input.worldOriginX != null && input.worldOriginY != null
            ? { x: input.worldOriginX, y: input.worldOriginY }
            : null,
          gridPlacement: terrainAccessGridPlacement(input.dtm),
          crsName: input.crsName ?? null,
          wkt: input.wkt ?? null,
          linearUnit: input.linearUnit ?? null,
          sourceInterpretation: input.sourceInterpretation,
          digests,
        } : null,
      );
      if (!built.ok) {
        reportExport(`Export refused. ${built.reason}`);
        return;
      }
      downloadBytes(built.filename, built.bytes, 'application/zip');
      reportExport(`Terrain Access package downloaded as ${built.filename}. Read the README file in it first.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reportExport(`Export failed: ${msg}`);
    } finally {
      exportBusy = false;
      exportButton.disabled = !terrainAccessExportReady(outcome, busy, exportBusy);
      exportButton.textContent = label;
    }
  }
  exportButton.addEventListener('click', () => void handleExport());

  /**
   * A new profile replaces what an earlier page left on this surface, also
   * when it is refused or fails: the route leaves the 3D view, Results and
   * this page, and the earlier map leaves the 3D view.
   */
  function replaceEarlierRun(): void {
    forgetRoute();
    if (overlay && persistentTerrainAccessOverlay?.overlay === overlay) overlay.clearMap();
    if (input && labRun('terrain-access')?.surface === input.dtm) publishLabRun('terrain-access', null);
    root.querySelector('.olv-ta-last-run')?.remove();
    overlayRegistry.changed();
  }

  function renderPreview(): void {
    if (!preview) return;
    replaceEarlierRun();
    if (!preview.ok) {
      head.setStage(1);
      chip.set(terrainAccessChipFacts(input, preview));
      body.replaceChildren(
        renderTerrainAccessRunCard(preview, false, profile),
        makeEditProfileButton(editProfile),
        labDetails([head.element]),
      );
      return;
    }
    // A `const` alias: TypeScript cannot narrow the outer mutable `let preview`
    // inside the closures below (`runButton.onclick`), but it narrows a `const`
    // captured at this point, once, to the `ok: true` branch just checked above.
    const readyPreview = preview;
    const dtm = input!.dtm;
    overlayFrame = terrainAccessOverlayFrame(input?.sceneUpAxis, dtm.originH1, dtm.originH2, dtm.cellSizeM, dtm.verticalUnitToMetres);
    grid.load(readyPreview.grid, readyPreview.map);
    startCell = null;
    goalCell = null;
    // Both endpoints are gone, so the next click sets the start again.
    mode = 'start';
    modeCtl.sync();
    outcome = null;
    grid.setRouteMask(null);
    statsHost.replaceChildren();
    renderSelection();
    applyOverlayVisibility();
    overlayRegistry.changed();
    runButton.disabled = true;
    // A search refused as out of date ends the route from before, as a refusal from the worker does.
    const refuseStale = (): void => {
      outcome = { ok: false, code: 'STALE_INPUT', reason: TERRAIN_ACCESS_STALE_REASON };
      dropRoute();
      runCard.replaceChildren(renderTerrainAccessRunCard(outcome, true));
      placeRunCard();
      renderSelection();
      announce(TERRAIN_ACCESS_STALE_REASON);
    };
    runButton.onclick = async () => {
      if (!startCell || !goalCell || !profile || busy) return;
      if (input?.isStale?.()) {
        refuseStale();
        return;
      }
      const ticket = ++runs;
      const ended = accessRunsEnded;
      busy = true;
      runButton.disabled = true;
      setRunNote('');
      const wait = waiting('Finding a route', 'route', ticket);
      runCard.replaceChildren(...wait.nodes);
      placeRunCard(true);
      head.setRunning(3);
      const startIndex = startCell.row * readyPreview.grid.cols + startCell.col;
      const endIndex = goalCell.row * readyPreview.grid.cols + goalCell.col;
      const usedProfile = profile;
      let result: TerrainAccessLabOutcome | null;
      try {
        result = await runner.terrainAccessRoute(
          terrainAccessRouteJobOf(input!, usedProfile, startIndex, endIndex, readyPreview), readyPreview, wait.onPhase,
        );
      } catch (err) {
        result = terrainAccessFailure(err);
      }
      // The profile was edited or the lab closed: this answer belongs to nothing on the page.
      if (ticket !== runs) return;
      busy = false;
      head.setRunning(null);
      if (result === null) {
        // Cancelled: what was shown before stays.
        const text = outcome ? TERRAIN_ACCESS_ROUTE_CANCELLED : TERRAIN_ACCESS_ROUTE_CANCELLED_NONE;
        setRunNote(text);
        runCard.replaceChildren(renderTerrainAccessRunCard(outcome, true, outcome ? usedProfile : undefined));
        placeRunCard();
        renderSelection();
        announce(text);
        return;
      }
      // The terrain it read changed for good while it ran: it is neither listed nor drawn.
      if (accessRunEnded(ended, input?.dtm ?? null)) {
        refuseStale();
        return;
      }
      outcome = result;
      if (outcome.ok) {
        // The Results shelf lists the latest route by reference.
        publishLabRun('terrain-access', { outcome, layerId: input?.layerId ?? null, filename: input?.filename ?? null, surface: input?.dtm ?? null });
        grid.setRouteMask(maskFromIndices(readyPreview.grid.cols * readyPreview.grid.rows, outcome.path), outcome.path);
        // Kept with the overlay; a route that lands while the result is out of
        // date is drawn once it is current again.
        if (overlay && overlayFrame && persistentTerrainAccessOverlay?.overlay === overlay) {
          const route = buildTerrainAccessRouteBuffers(readyPreview.grid, outcome.path, overlayFrame);
          persistentTerrainAccessOverlay.route = route;
          if (!accessOverlayHeld()) overlay.setRoute(route);
        }
        announce('Terrain Access route found.');
      } else {
        // A refusal replaces the route from before, on the page, in 3D and in Results.
        dropRoute();
        announce(`${terrainAccessRefusalHeadline(outcome.code)}: ${outcome.reason}`);
      }
      runCard.replaceChildren(renderTerrainAccessRunCard(outcome, true, usedProfile));
      placeRunCard();
      statsHost.replaceChildren(...[terrainAccessStats(outcome)].filter((n): n is HTMLElement => n !== null));
      // The Run button's tip sits over the card that just filled in.
      hideTip();
      renderSelection();
    };

    runCard.replaceChildren(renderTerrainAccessRunCard(null, true));
    placeRunCard();
    inspectorPanel.replaceChildren();

    // The applied profile folds to one fact line: its name and the limits the
    // run card states, with the way back to the form beside it.
    const profileFact = el('div', { className: 'olv-ta-profile' }, [
      el('p', { className: 'olv-ta-profile-fact olv-lt-fact', text: [profile?.name, appliedLimitsText(profile)].filter(Boolean).join(' · ') }),
      makeEditProfileButton(editProfile),
    ]);
    // The map leads with its legend, then the three figures, the click hint and
    // the actions; the full run card and the reading notes fold into Details.
    // The screening caveat closes the page in view, word for word.
    body.replaceChildren(
      profileFact,
      grid.element,
      terrainAccessGridLegend(),
      statsHost,
      el('div', { className: 'olv-lab-controls' }, [modeCtl.element, stepLine]),
      selectionPanel,
      inspectorPanel,
      cardMain,
      el('div', { className: 'olv-lab-actions' }, [
        runButton,
        exportButton,
        ...(overlayHost ? [overlayToggle] : []),
      ]),
      noticeLine(el('p', { className: 'olv-ta-screening', text: TERRAIN_ACCESS_SCREENING })),
      labDetails([
        howToRead(TERRAIN_ACCESS_HOW_TO_READ),
        ...(overlayHost ? [] : [el('div', {
          className: 'olv-ta-overlay-unavailable',
          text: 'The 3D traversability overlay is not available in this view; the 2D result grid still carries every interaction.',
        })]),
        head.element,
        cardDetails,
      ]),
    );
  }

  /** Back to the form, which keeps what was typed; the map and any route go. */
  function editProfile(): void {
    // A job in flight was for the profile being left.
    runs += 1;
    runner.cancel();
    busy = false;
    head.setRunning(null);
    setRunNote('');
    clearResult();
    preview = null;
    profile = null;
    // The map belonged to the profile being edited, so it leaves the list too.
    overlay?.clearMap();
    overlayRegistry.changed();
    renderRoot();
  }

  /** Build the map for `next` in the background, then show it; a cancel returns to the form as typed. */
  async function applyProfile(next: TerrainAccessProfile): Promise<void> {
    if (!input) {
      profile = next;
      preview = buildLabPreview(input, next);
      renderPreview();
      return;
    }
    const ticket = ++runs;
    busy = true;
    setRunNote('');
    const wait = waiting('Building the traversability map', 'preview', ticket);
    body.replaceChildren(...wait.nodes);
    head.setRunning(2);
    announce('Building the traversability map…');
    let built: TerrainAccessPreview | TerrainAccessRefusal | TerrainAccessStaleRefusal | null;
    try {
      built = await runner.terrainAccessPreview(terrainAccessPreviewJobOf(input, next), wait.onPhase);
    } catch (err) {
      built = terrainAccessFailure(err);
    }
    if (ticket !== runs) return;
    busy = false;
    head.setRunning(null);
    if (built === null) {
      setRunNote(TERRAIN_ACCESS_PREVIEW_CANCELLED);
      renderRoot();
      announce(TERRAIN_ACCESS_PREVIEW_CANCELLED);
      return;
    }
    profile = next;
    preview = built;
    renderPreview();
  }

  const blocker = firstBlocker(readiness);
  const form = buildProfileForm(() => {
    const values = form.values();
    const parsed = parseTerrainAccessProfileForm(values);
    if (!parsed.ok) {
      form.showProblems(parsed.problems);
      return;
    }
    form.showProblems([]);
    void applyProfile(parsed.profile);
  }, blocker && input ? `Apply profile is off. ${blocker.note}` : null, terrainAccessAboveGroundAvailable(input), announce);

  function renderRoot(): void {
    chip.set(terrainAccessChipFacts(input, outcome));
    // No ground surface: the form waits until there is one to screen.
    if (!input) {
      body.replaceChildren(needsGround(onRunTerrain), labDetails([head.element]));
      return;
    }
    if (!preview) {
      head.setStage(1);
      // The form's own intro says what to enter; a step line here would repeat it.
      body.replaceChildren(form.element, labDetails([head.element, howToRead(TERRAIN_ACCESS_HOW_TO_READ)]));
      return;
    }
    renderPreview();
  }

  renderRoot();

  return {
    element: root,
    // An overlay the user left ON stays attached to the scene — only an
    // overlay left OFF (nothing visible to keep) is torn down here. The
    // "on" case leaves `persistentTerrainAccessOverlay` untouched: the next
    // Lab open reclaims the SAME instance via `acquireTerrainAccessOverlay`
    // rather than constructing a second one that would orphan the first.
    dispose: () => {
      // A job in flight is stopped and its worker freed; its answer is dropped.
      runs += 1;
      runner.dispose();
      grid.dispose();
      chip.dispose();
      accessToggleSyncs.delete(syncToggle);
      accessHeldSyncs.delete(syncHeld);
      // A hidden map that was drawn stays (hidden) so the Created layers list
      // can switch it back on, and a found route stays while Results lists
      // it; an overlay with neither is released.
      if (!overlayOn && persistentTerrainAccessOverlay?.owner === owner && persistentTerrainAccessOverlay.overlay.mapCellCount === 0 && persistentTerrainAccessOverlay.route === null) {
        persistentTerrainAccessOverlay.overlay.dispose();
        persistentTerrainAccessOverlay = null;
        overlayRegistry.changed();
      }
    },
  };
}

/** Show Terrain Access's page while the terrain run it needs builds the ground surface. */
export function openTerrainAccessPreparing(onClose?: () => void): { close(): void } {
  return openLabSurface('terrain-access', 'Terrain Access', el('div', { className: 'olv-ta-lab' }, [preparingGround('terrain-access')]), onClose);
}

/**
 * Run and show Terrain Access on its Analyse page. `onRunTerrain` runs terrain
 * when the ground surface is missing and reopens the lab on its result.
 */
export function openTerrainAccessLab(input: TerrainAccessLabInput | null, opts: { readonly onRunTerrain?: () => void } = {}): ModalHandle {
  let handle: ModalHandle | null = null;
  const interactive = mountTerrainAccessInteractive(input, opts.onRunTerrain ?? null);
  // A shelf Focus reopens the published route on the same layer and surface:
  // its run card leads the lab, read from the kept outcome, with nothing recomputed.
  const prior = takeResultReopen('terrain-access') ? labRun('terrain-access') : null;
  if (prior && input && prior.layerId === input.layerId && prior.surface === input.dtm) {
    interactive.element.prepend(el('section', { className: 'olv-ta-last-run', ariaLabel: 'Latest route' }, [
      renderTerrainAccessRunCard(prior.outcome as TerrainAccessLabOutcome),
    ]));
  }
  handle = openLabSurface('terrain-access', 'Terrain Access', interactive.element, () => interactive.dispose());
  return handle;
}
