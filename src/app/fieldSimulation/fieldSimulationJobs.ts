/**
 * fieldSimulationJobs.ts: Flow Pulse and Terrain Access as jobs, each a plain
 * request in and a plain reply out, so the same call runs in
 * `fieldSimulationWorker.ts` or on the page.
 *
 * The kernels (`runFlowPulse`, `prepareTerrainAccessPreview`,
 * `runTerrainAccess`) are called here as they are. A request carries every
 * input by value; the digests a run record reads are computed from those
 * inputs where the job runs, so a job gives the same record on either side of
 * the message boundary.
 *
 * Pure: no DOM, no three.js, no I/O, no clock.
 */
import {
  runFlowPulseSteps, type FlowPulseParams, type FlowPulseResult, type FlowRefusal,
} from '../../simulation/flowPulse/flowPulseRunner';
import type { HorizontalScale } from '../../simulation/flowPulse/dtmFlowGrid';
import {
  runTerrainAccessSteps, type TerrainAccessParams, type TerrainAccessRefusal, type TerrainAccessResult,
} from '../../simulation/terrainAccess/terrainAccessRunner';
import { prepareTerrainAccessPreviewSteps, type TerrainAccessPreview } from '../../simulation/terrainAccess/terrainAccessPreview';
import {
  TERRAIN_ACCESS_INPUT_DIGEST_SCHEME, terrainAccessPreparationDigest, terrainAccessSimulationInputDigest,
} from '../../simulation/terrainAccess/terrainAccessInputDigest';
import { resolveEvidenceGapPolicy, type TerrainAccessProfile } from '../../simulation/terrainAccess/terrainAccessTypes';
import type { NodeEligibility, TerrainAccessFeatures, TraversabilityMapCell } from '../../simulation/terrainAccess/traversabilityCost';
import { dtmProductDigest } from '../../science/dtmProductDigest';
import type { DtmGrid } from '../../terrain/ground/cellConfidence';
import { runSteps, type Steps } from '../../simulation/simulationSteps';

/** The identity facts only the page knows; the digests are derived where the job runs. */
export interface JobIdentityFacts {
  readonly layerId: string | null;
  readonly filename: string | null;
  readonly build: string;
  readonly id: string;
  readonly generatedAt: string;
}

export interface FlowPulseJob {
  readonly kind: 'flow-pulse';
  readonly dtm: DtmGrid;
  readonly scale: HorizontalScale;
  readonly params: FlowPulseParams;
  readonly identity: JobIdentityFacts & { readonly terrainCoreDigest: string | null };
  readonly verticalUnitLabel: 'm' | 'ft' | 'units';
  readonly verticalToMetres: number | null;
}

export interface TerrainAccessPreviewJob {
  readonly kind: 'terrain-access-preview';
  readonly dtm: DtmGrid;
  readonly scale: HorizontalScale;
  readonly profile: TerrainAccessProfile;
  readonly params: TerrainAccessParams;
}

export interface TerrainAccessRouteJob {
  readonly kind: 'terrain-access-route';
  readonly dtm: DtmGrid;
  readonly scale: HorizontalScale;
  readonly profile: TerrainAccessProfile;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly params: TerrainAccessParams;
  readonly identity: JobIdentityFacts;
  /** `preparationDigest` of the preview the caller holds, or null when it holds none. */
  readonly previewDigest: string | null;
}

export type FieldSimulationJob = FlowPulseJob | TerrainAccessPreviewJob | TerrainAccessRouteJob;

const JOB_KINDS: ReadonlySet<string> = new Set(['flow-pulse', 'terrain-access-preview', 'terrain-access-route']);

/** A whole number from 0 to `max` inclusive, as a plain unsigned number, or null. */
function wholeIndex(v: unknown, max: number): number | null {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > max) return null;
  return v >>> 0;
}

/** Every key of `T`, optional ones included, so a copy that misses one does not compile. */
type AllKeys<T> = { [K in keyof Required<T>]: unknown };

/** A copy of the grid with its size taken from the checked values; every other field as sent. */
function copyDtm(d: DtmGrid, cols: number, rows: number): DtmGrid {
  const copy = {
    z: d.z, confidence: d.confidence, coverage: d.coverage, counts: d.counts,
    interpDistanceCells: d.interpDistanceCells, verticalDispersion: d.verticalDispersion,
    fill: d.fill, selection: d.selection, cols, rows, cellSizeM: d.cellSizeM,
    cellUnitToMetres: d.cellUnitToMetres, cellMetresXY: d.cellMetresXY,
    originH1: d.originH1, originH2: d.originH2, crs: d.crs, localFrameName: d.localFrameName,
    horizontalEpsg: d.horizontalEpsg, verticalDatum: d.verticalDatum, verticalEpsg: d.verticalEpsg,
    verticalUnitToMetres: d.verticalUnitToMetres, coverageMode: d.coverageMode,
    sourcePointCount: d.sourcePointCount, analyzedPointCount: d.analyzedPointCount,
    withheldExcluded: d.withheldExcluded, withheldExcludedCount: d.withheldExcludedCount,
    meanConfidence: d.meanConfidence, warnings: d.warnings,
  } satisfies AllKeys<DtmGrid>;
  // Leave out the optional fields the sender left out, as the original had them.
  for (const k of OPTIONAL_DTM_KEYS) if (!(k in d)) delete (copy as Partial<DtmGrid>)[k];
  return copy as DtmGrid;
}

const OPTIONAL_DTM_KEYS = [
  'verticalDispersion', 'fill', 'selection', 'cellUnitToMetres', 'cellMetresXY', 'localFrameName',
  'horizontalEpsg', 'verticalEpsg', 'verticalUnitToMetres', 'withheldExcluded', 'withheldExcludedCount',
] as const satisfies ReadonlyArray<keyof DtmGrid>;

/**
 * Check a message that reached the worker and rebuild the job from checked
 * values, so nothing from the message is used as an array index unchecked.
 * Returns the reason for a message that is not a job.
 */
export function checkFieldSimulationMessage(
  data: unknown,
): { readonly jobId: number; readonly job: FieldSimulationJob } | { readonly refused: string } {
  if (typeof data !== 'object' || data === null) return { refused: 'The message is not a job.' };
  const { jobId, job } = data as { jobId?: unknown; job?: unknown };
  if (typeof jobId !== 'number' || !Number.isSafeInteger(jobId)) return { refused: 'The message has no job id.' };
  if (typeof job !== 'object' || job === null) return { refused: 'The message carries no job.' };
  const kind = (job as { kind?: unknown }).kind;
  if (typeof kind !== 'string' || !JOB_KINDS.has(kind)) return { refused: 'The job kind is not known.' };
  const dtm = (job as { dtm?: unknown }).dtm as Partial<DtmGrid> | null | undefined;
  if (typeof dtm !== 'object' || dtm === null) return { refused: 'The job carries no terrain grid.' };
  const cols = wholeIndex(dtm.cols, 1 << 20);
  const rows = wholeIndex(dtm.rows, 1 << 20);
  if (cols === null || rows === null || cols === 0 || rows === 0) return { refused: 'The terrain grid size is not a whole number of cells.' };
  const grid = copyDtm(dtm as DtmGrid, cols, rows);
  if (kind === 'flow-pulse') {
    const j = job as FlowPulseJob;
    const out = {
      kind: 'flow-pulse' as const, dtm: grid, scale: j.scale, params: j.params, identity: j.identity,
      verticalUnitLabel: j.verticalUnitLabel, verticalToMetres: j.verticalToMetres,
    } satisfies AllKeys<FlowPulseJob>;
    return { jobId: jobId >>> 0, job: out };
  }
  if (kind === 'terrain-access-preview') {
    const j = job as TerrainAccessPreviewJob;
    const out = { kind: 'terrain-access-preview' as const, dtm: grid, scale: j.scale, profile: j.profile, params: j.params } satisfies AllKeys<TerrainAccessPreviewJob>;
    return { jobId: jobId >>> 0, job: out };
  }
  const j = job as TerrainAccessRouteJob;
  const last = cols * rows - 1;
  const startIndex = wholeIndex(j.startIndex, last);
  const endIndex = wholeIndex(j.endIndex, last);
  if (startIndex === null || endIndex === null) return { refused: 'The route ends are not cells of the terrain grid.' };
  const out = {
    kind: 'terrain-access-route' as const, dtm: grid, scale: j.scale, profile: j.profile, startIndex, endIndex,
    params: j.params, identity: j.identity, previewDigest: j.previewDigest,
  } satisfies AllKeys<TerrainAccessRouteJob>;
  return { jobId: jobId >>> 0, job: out };
}

/** Run one Flow Pulse job. */
export function runFlowPulseJob(job: FlowPulseJob): FlowPulseResult | FlowRefusal {
  return runSteps(flowPulseJobSteps(job));
}

/** {@link runFlowPulseJob} in bounded steps. */
export function flowPulseJobSteps(job: FlowPulseJob): Steps<FlowPulseResult | FlowRefusal> {
  const { dtm, identity } = job;
  return runFlowPulseSteps(dtm, job.scale, job.params, {
    layerId: identity.layerId,
    filename: identity.filename,
    sourceDigest: null,
    // A getter, because the runner reads the digest only when it seals a
    // record. A refused run then never hashes the grid it declined to read.
    get analysisInputDigest() { return dtmProductDigest(dtm); },
    terrainCoreDigest: identity.terrainCoreDigest,
    build: identity.build,
    id: identity.id,
    generatedAt: identity.generatedAt,
    processingManifestHead: null,
  }, job.verticalUnitLabel, job.verticalToMetres);
}

/** Build the Terrain Access map preview. */
export function runTerrainAccessPreviewJob(job: TerrainAccessPreviewJob): TerrainAccessPreview | TerrainAccessRefusal {
  return runSteps(terrainAccessPreviewJobSteps(job));
}

/** {@link runTerrainAccessPreviewJob} in bounded steps. */
export function terrainAccessPreviewJobSteps(job: TerrainAccessPreviewJob): Steps<TerrainAccessPreview | TerrainAccessRefusal> {
  return prepareTerrainAccessPreviewSteps(job.dtm, job.scale, job.profile, job.params);
}

/**
 * Run one route search. `preview` is reused by the kernel only when it was
 * built from this job's own inputs (see `runTerrainAccess`).
 */
export function runTerrainAccessRouteJob(
  job: TerrainAccessRouteJob,
  preview: TerrainAccessPreview | null,
): TerrainAccessResult | TerrainAccessRefusal {
  return runSteps(terrainAccessRouteJobSteps(job, preview));
}

/** {@link runTerrainAccessRouteJob} in bounded steps. */
export function terrainAccessRouteJobSteps(
  job: TerrainAccessRouteJob,
  preview: TerrainAccessPreview | null,
): Steps<TerrainAccessResult | TerrainAccessRefusal> {
  const { dtm, scale, profile, params, identity } = job;
  return runTerrainAccessSteps(dtm, scale, profile, job.startIndex, job.endIndex, params, {
    layerId: identity.layerId,
    filename: identity.filename,
    sourceDigest: null,
    // Read only when a run seals its record, never for a refusal.
    get analysisInputDigest() {
      return terrainAccessSimulationInputDigest({
        dtm, scale, dsm: params.dsm ?? null, roi: params.roi ?? null,
        evidenceGapPolicy: resolveEvidenceGapPolicy(profile),
      });
    },
    analysisInputDigestScheme: TERRAIN_ACCESS_INPUT_DIGEST_SCHEME,
    get surfaceDigest() { return dtmProductDigest(dtm); },
    build: identity.build,
    id: identity.id,
    generatedAt: identity.generatedAt,
    processingManifestHead: null,
  }, preview);
}

// ── What crosses the message boundary ────────────────────────────────────────

/** A list of short strings (or nulls) as a table and one code per entry; 0 is null. */
export interface PackedStrings {
  readonly table: readonly string[];
  readonly codes: Uint16Array;
}

/** A million small objects or strings take the page far longer to receive than the same facts as numbers. */
export function packStrings(values: readonly (string | null)[]): PackedStrings {
  const table: string[] = [];
  const index = new Map<string, number>();
  const codes = new Uint16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) continue;
    let code = index.get(v);
    if (code === undefined) {
      table.push(v);
      code = table.length;
      if (code > 0xffff) throw new RangeError('packStrings: more than 65535 distinct values');
      index.set(v, code);
    }
    codes[i] = code;
  }
  return { table, codes };
}

export function unpackStrings<T extends string>(packed: PackedStrings): (T | null)[] {
  const { table, codes } = packed;
  const out = new Array<T | null>(codes.length);
  for (let i = 0; i < codes.length; i++) out[i] = codes[i] === 0 ? null : table[codes[i] - 1] as T;
  return out;
}

/** What a preparation holds for every cell: the part of a preview a found route repeats. */
export type TerrainAccessPrepared = Pick<TerrainAccessPreview, 'grid' | 'features' | 'eligibility' | 'map' | 'basis'>;

/** A preparation with its three per-cell lists packed. */
interface PackedTerrainAccessPrepared {
  readonly grid: TerrainAccessPreview['grid'];
  readonly basis: TerrainAccessPreview['basis'];
  readonly features: Omit<TerrainAccessFeatures, 'obstruction'>;
  readonly obstruction: PackedStrings;
  readonly blocked: Uint8Array;
  readonly reason: PackedStrings;
  readonly mapState: PackedStrings;
  /** `bestMultiplier` per cell; read only where `mapHasMultiplier` is 1. */
  readonly mapMultiplier: Float64Array;
  readonly mapHasMultiplier: Uint8Array;
}

/** The rest of a preview: small, and sent as it is. */
type TerrainAccessPreviewRest = Omit<TerrainAccessPreview, keyof TerrainAccessPrepared>;

function packTerrainAccessPrepared(source: TerrainAccessPrepared): PackedTerrainAccessPrepared {
  const { map, features, eligibility } = source;
  const { obstruction, ...featureArrays } = features;
  const mapMultiplier = new Float64Array(map.length);
  const mapHasMultiplier = new Uint8Array(map.length);
  const states = new Array<string>(map.length);
  for (let i = 0; i < map.length; i++) {
    states[i] = map[i].state;
    const m = map[i].bestMultiplier;
    if (m !== null) { mapMultiplier[i] = m; mapHasMultiplier[i] = 1; }
  }
  return {
    grid: source.grid, basis: source.basis, features: featureArrays, obstruction: packStrings(obstruction),
    blocked: eligibility.blocked, reason: packStrings(eligibility.reason),
    mapState: packStrings(states), mapMultiplier, mapHasMultiplier,
  };
}

function unpackTerrainAccessPrepared(packed: PackedTerrainAccessPrepared): TerrainAccessPrepared {
  const states = unpackStrings<TraversabilityMapCell['state']>(packed.mapState);
  const map = new Array<TraversabilityMapCell>(states.length);
  for (let i = 0; i < states.length; i++) {
    map[i] = {
      state: states[i] as TraversabilityMapCell['state'],
      bestMultiplier: packed.mapHasMultiplier[i] === 1 ? packed.mapMultiplier[i] : null,
    };
  }
  const features = { ...packed.features, obstruction: unpackStrings(packed.obstruction) } as TerrainAccessFeatures;
  const eligibility = { blocked: packed.blocked, reason: unpackStrings(packed.reason) } as NodeEligibility;
  return { grid: packed.grid, features, eligibility, map, basis: packed.basis };
}

/** The buffers the packing itself made, which a reply may give away while the preparation is kept. */
function packingBuffers(packed: PackedTerrainAccessPrepared): ArrayBuffer[] {
  return buffersOf([packed.obstruction.codes, packed.reason.codes, packed.mapState.codes, packed.mapMultiplier, packed.mapHasMultiplier]);
}

/** A found route without the grid, features, eligibility, map and basis the caller's preview already holds. */
type TerrainAccessRouteOnly = Omit<TerrainAccessResult, 'grid' | 'features' | 'eligibility' | 'map' | 'basis'>;

export type FieldSimulationReply =
  | { readonly kind: 'flow-pulse'; readonly outcome: FlowPulseResult | FlowRefusal }
  | { readonly kind: 'terrain-access-preview'; readonly refusal: TerrainAccessRefusal }
  | {
    readonly kind: 'terrain-access-preview'; readonly refusal: null;
    readonly prepared: PackedTerrainAccessPrepared; readonly rest: TerrainAccessPreviewRest;
  }
  | { readonly kind: 'terrain-access-route'; readonly form: 'refusal'; readonly refusal: TerrainAccessRefusal }
  /** The run's preparation is the caller's preview: only the route crosses. */
  | { readonly kind: 'terrain-access-route'; readonly form: 'route'; readonly route: TerrainAccessRouteOnly }
  /** The caller holds no matching preview: the whole result crosses, its per-cell lists packed. */
  | {
    readonly kind: 'terrain-access-route'; readonly form: 'full';
    readonly route: TerrainAccessRouteOnly; readonly prepared: PackedTerrainAccessPrepared;
  };

/** What a worker keeps between jobs: the last preview it built. */
export interface FieldSimulationJobState {
  preview: TerrainAccessPreview | null;
}

function routeOnly(result: TerrainAccessResult): TerrainAccessRouteOnly {
  const { ok, outcome, path, cost, explored, diagnostics, limitations, record } = result;
  return { ok, outcome, path, cost, explored, diagnostics, limitations, record };
}

/**
 * Run `job` and shape its reply for the message boundary. `transfer` lists
 * buffers the reply alone owns. A preview's buffers are never listed: the
 * state keeps the preview for the route search that follows.
 */
export function handleFieldSimulationJob(
  job: FieldSimulationJob,
  state: FieldSimulationJobState,
): { reply: FieldSimulationReply; transfer: ArrayBuffer[] } {
  if (job.kind === 'flow-pulse') {
    const outcome = runFlowPulseJob(job);
    return { reply: { kind: job.kind, outcome }, transfer: buffersOf(outcome) };
  }
  if (job.kind === 'terrain-access-preview') {
    const preview = runTerrainAccessPreviewJob(job);
    state.preview = preview.ok ? preview : null;
    if (!preview.ok) return { reply: { kind: job.kind, refusal: preview }, transfer: [] };
    const { grid, features, eligibility, map, basis, ...rest } = preview;
    const prepared = packTerrainAccessPrepared({ grid, features, eligibility, map, basis });
    return { reply: { kind: job.kind, refusal: null, prepared, rest }, transfer: packingBuffers(prepared) };
  }
  const held = state.preview && job.previewDigest !== null && state.preview.preparationDigest === job.previewDigest
    ? state.preview : null;
  const result = runTerrainAccessRouteJob(job, held);
  if (!result.ok) return { reply: { kind: job.kind, form: 'refusal', refusal: result }, transfer: [] };
  const reused = held !== null && result.grid === held.grid;
  // A preparation the kernel built afresh equals the caller's preview when
  // both come from the same inputs, which the digest states.
  const matchesCaller = reused || (job.previewDigest !== null
    && terrainAccessPreparationDigest(job.dtm, job.scale, job.profile, job.params) === job.previewDigest);
  if (matchesCaller) return { reply: { kind: job.kind, form: 'route', route: routeOnly(result) }, transfer: [] };
  // Nothing else holds a preparation the kernel built for this job alone.
  const prepared = packTerrainAccessPrepared(result);
  return { reply: { kind: job.kind, form: 'full', route: routeOnly(result), prepared }, transfer: buffersOf(prepared) };
}

/** Rebuild a preview on the caller's side. */
export function terrainAccessPreviewOf(
  reply: Extract<FieldSimulationReply, { kind: 'terrain-access-preview' }>,
): TerrainAccessPreview | TerrainAccessRefusal {
  if (reply.refusal) return reply.refusal;
  const { grid, features, eligibility, map, basis } = unpackTerrainAccessPrepared(reply.prepared);
  const { rest } = reply;
  // The kernel's own key order.
  return {
    ok: true, grid, features, eligibility, map, basis,
    gridWarnings: rest.gridWarnings, weights: rest.weights,
    preparationDigest: rest.preparationDigest, limitations: rest.limitations,
  };
}

/** Rebuild a route result on the caller's side from a reply and the preview the caller holds. */
export function terrainAccessResultOf(
  reply: Extract<FieldSimulationReply, { kind: 'terrain-access-route' }>,
  preview: TerrainAccessPreview | null,
): TerrainAccessResult | TerrainAccessRefusal {
  if (reply.form === 'refusal') return reply.refusal;
  let source: TerrainAccessPrepared;
  if (reply.form === 'full') source = unpackTerrainAccessPrepared(reply.prepared);
  else if (preview) source = preview;
  else throw new Error('The route came back without its map.');
  const { route } = reply;
  // The kernel's own key order.
  return {
    ok: true,
    grid: source.grid,
    features: source.features,
    eligibility: source.eligibility,
    outcome: route.outcome,
    path: route.path,
    cost: route.cost,
    explored: route.explored,
    diagnostics: route.diagnostics,
    map: source.map,
    basis: source.basis,
    limitations: route.limitations,
    record: route.record,
  };
}

/** Every distinct ArrayBuffer reachable from `value` through plain objects and arrays. */
function buffersOf(value: unknown): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>();
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== 'object') return;
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer) found.add(v.buffer);
      return;
    }
    if (v instanceof ArrayBuffer) { found.add(v); return; }
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      // A list of numbers or strings holds no buffer.
      if (v.length > 0 && (v[0] === null || typeof v[0] !== 'object')) return;
      for (const item of v) walk(item);
      return;
    }
    for (const item of Object.values(v)) walk(item);
  };
  walk(value);
  return [...found];
}
