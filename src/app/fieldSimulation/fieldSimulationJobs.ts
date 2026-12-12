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
  runFlowPulse, type FlowPulseParams, type FlowPulseResult, type FlowRefusal,
} from '../../simulation/flowPulse/flowPulseRunner';
import type { HorizontalScale } from '../../simulation/flowPulse/dtmFlowGrid';
import {
  runTerrainAccess, type TerrainAccessParams, type TerrainAccessRefusal, type TerrainAccessResult,
} from '../../simulation/terrainAccess/terrainAccessRunner';
import { prepareTerrainAccessPreview, type TerrainAccessPreview } from '../../simulation/terrainAccess/terrainAccessPreview';
import {
  TERRAIN_ACCESS_INPUT_DIGEST_SCHEME, terrainAccessPreparationDigest, terrainAccessSimulationInputDigest,
} from '../../simulation/terrainAccess/terrainAccessInputDigest';
import { resolveEvidenceGapPolicy, type TerrainAccessProfile } from '../../simulation/terrainAccess/terrainAccessTypes';
import type { NodeEligibility, TerrainAccessFeatures, TraversabilityMapCell } from '../../simulation/terrainAccess/traversabilityCost';
import { dtmProductDigest } from '../../science/dtmProductDigest';
import type { DtmGrid } from '../../terrain/ground/cellConfidence';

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

/** Run one Flow Pulse job. */
export function runFlowPulseJob(job: FlowPulseJob): FlowPulseResult | FlowRefusal {
  const { dtm, identity } = job;
  return runFlowPulse(dtm, job.scale, job.params, {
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
  return prepareTerrainAccessPreview(job.dtm, job.scale, job.profile, job.params);
}

/**
 * Run one route search. `preview` is reused by the kernel only when it was
 * built from this job's own inputs (see `runTerrainAccess`).
 */
export function runTerrainAccessRouteJob(
  job: TerrainAccessRouteJob,
  preview: TerrainAccessPreview | null,
): TerrainAccessResult | TerrainAccessRefusal {
  const { dtm, scale, profile, params, identity } = job;
  return runTerrainAccess(dtm, scale, profile, job.startIndex, job.endIndex, params, {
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
