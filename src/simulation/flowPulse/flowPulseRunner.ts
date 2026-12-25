/**
 * flowPulseRunner.ts — one flow run, from a terrain product to a sealed record.
 *
 * The panel should not orchestrate this. Routing, conditioning, accumulation,
 * the input basis and the run record each have their own module, and a UI that
 * called them in sequence would own the order they run in, the refusals, and
 * the wording of the limitations. It would also be the only place those
 * decisions were tested, which is to say the place they were not.
 *
 * So this is the seam: a DTM and a set of parameters in, one of two things
 * out. Either a result with a sealed record, or a refusal that says which
 * precondition failed. There is no third shape and no partially-filled result,
 * because a caller that has to inspect a result to find out whether it is real
 * will eventually forget to.
 *
 * ── REFUSALS ARE TYPED, NOT THROWN ──────────────────────────────────────────
 * A missing DTM and an oversized grid are ordinary answers to "can this run",
 * not exceptions. Throwing would put them in the same channel as a genuine
 * defect, and the UI would render "something went wrong" for a condition it
 * should explain precisely.
 *
 * ── WHAT IS WITHHELD RATHER THAN REFUSED ────────────────────────────────────
 * An unresolved horizontal scale does not stop a run. Flow direction follows
 * from the ratio of the two axis lengths, which survives not knowing what a
 * unit is worth in metres; contributing area in square metres does not. So the
 * run proceeds, reports cell counts, and withholds the area. Refusing outright
 * would deny a reader a usable answer; reporting square metres anyway would
 * give them a fabricated one.
 *
 * A geographic frame with no latitude is the exception, and it is refused.
 * There the east–west length of a cell is the north–south length times cos φ,
 * so without φ the ratio between the axes is itself unknown, and D8 compares
 * diagonal and cardinal drops through exactly that ratio. The direction would
 * be as invented as the area.
 *
 * Pure: no DOM, no three.js, no I/O, no clock of its own.
 */

import { d8FlowSteps, traceDownstream, type D8Result } from './d8Flow';
import {
  catchmentOf,
  contributingAreaM2,
  flowAccumulationSteps,
  type AccumulationResult,
} from './flowAccumulation';
import {
  filledCells,
  priorityFloodSteps,
  type FillEpsilon,
  type NoDataReading,
  type PriorityFloodResult,
} from './priorityFlood';
import { flowFieldDigestSteps } from './flowFieldDigest';
import { depressionInventorySteps, type DepressionInventoryResult } from './depressionInventory';
import { terrainDtmToFlowGrid, type HorizontalScale, type InterpolatedPolicy } from './dtmFlowGrid';
import { basisLimitations, mayReportMetricArea } from '../simulationInputBasis';
import { sealRunRecord, type FieldSimulationRunRecord } from '../simulationRunRecord';
import type { FlowGrid } from './flowTypes';
import type { SimulationCoverage, SimulationInputBasis } from '../simulationInputBasis';
import type { DtmGrid } from '../../terrain/ground/cellConfidence';
import { UNIT_FACTORS } from '../../units/units';
import { runSteps, type Steps } from '../simulationSteps';

/** Whether depressions are left as they are, or filled into a second surface. */
export type FlowConditioning = 'raw' | 'priority-flood';

/** The only routing model this release ships. Verified, so it is the only one offered. */
export type FlowRoutingMethod = 'd8';

/** Why a run could not happen. */
export type FlowRefusalCode =
  /** No terrain product was supplied. */
  | 'NO_DTM'
  /** The grid holds no cell a model may read. */
  | 'NO_VALID_CELL'
  /** The grid exceeds the declared cell budget. */
  | 'TOO_LARGE'
  /** A geographic frame with no latitude, so the cell's shape is unknown. */
  | 'UNITS_UNRESOLVED';

/** A run that did not happen, and the precondition that stopped it. */
export interface FlowRefusal {
  readonly ok: false;
  readonly code: FlowRefusalCode;
  /** One sentence for a reader, naming what would make the run possible. */
  readonly reason: string;
}

/** What a completed run measured. */
export interface FlowPulseResult {
  readonly ok: true;
  readonly grid: FlowGrid;
  readonly routed: D8Result;
  readonly accumulation: AccumulationResult;
  /** Null when the horizontal scale is unresolved. */
  readonly contributingAreaM2: Float64Array | null;
  /** Present only when conditioning ran. */
  readonly conditioned: PriorityFloodResult | null;
  /** Cells the conditioning filled (original height below the spill level), or null in raw mode. */
  readonly filled: Uint8Array | null;
  /** Sinks and filled depressions, catalogued individually. See §10.10. */
  readonly depressions: DepressionInventoryResult;
  readonly basis: SimulationInputBasis;
  readonly limitations: readonly string[];
  readonly record: FieldSimulationRunRecord;
  readonly summary: FlowSummary;
}

/** The figures a panel shows without reading an array. */
export interface FlowSummary {
  readonly cells: number;
  readonly readableCells: number;
  /** D8 sinks on the raw terrain, whichever surface the run routed over. */
  readonly sinkCount: number;
  /** Flats left unresolved on the routed surface. */
  readonly flatCount: number;
  readonly outletCount: number;
  /** Largest upstream cell count on the grid. */
  readonly maxUpstreamCells: number;
  /** Largest contributing area, or null when metres are withheld. */
  readonly maxContributingAreaM2: number | null;
  /** Cells the conditioning raised, or null in raw mode. */
  readonly cellsRaised: number | null;
  /** Deepest fill (spill level minus original height, epsilon excluded), or null in raw mode. */
  readonly maxFillDepth: number | null;
  /**
   * Fill rises the conditioned surface could not represent, or null in raw
   * mode. Non-zero means part of the surface is still flat after conditioning.
   */
  readonly epsilonAbsorbed: number | null;
  /**
   * Cells NoData enclosed, which conditioning could not reach and left as
   * they are, or null in raw mode.
   */
  readonly cellsUnreachable: number | null;
}

/** What a run was asked to do. */
export interface FlowPulseParams {
  readonly conditioning: FlowConditioning;
  readonly routing: FlowRoutingMethod;
  /** How a cell whose height was interpolated is treated. */
  readonly interpolated: InterpolatedPolicy;
  /**
   * Rise above the cell a filled cell was reached from when conditioning: one
   * Float64 step on the Float64 conditioned surface, or a fixed rise in the
   * vertical unit.
   */
  readonly fillEpsilon: FillEpsilon;
  /**
   * How conditioning reads a NoData cell. Routing always treats one as a
   * wall; `outlet` makes conditioning treat a gap as a drainage exit.
   */
  readonly fillNoData: NoDataReading;
  /** Refuse a grid larger than this. */
  readonly maxCells: number;
  /** The caller's declaration about Withheld points behind the DTM. */
  readonly withheldExcluded: boolean | null;
  /** The caller's declaration of how much of the source the DTM read; absent leaves the grid's own. */
  readonly inputCoverage?: SimulationCoverage;
}

/**
 * Defaults a panel can offer, all of them declared rather than hidden.
 * Conditioning defaults to Priority-Flood: on a LiDAR surface raw D8 stops in
 * every small hollow, so the first view a reader sees is the connected
 * drainage. Raw stays one choice away and every record names which was used.
 */
export const FLOW_PULSE_DEFAULTS: FlowPulseParams = Object.freeze({
  conditioning: 'priority-flood',
  routing: 'd8',
  interpolated: 'route',
  fillEpsilon: 'float64-step',
  fillNoData: 'wall',
  maxCells: 4_000_000,
  withheldExcluded: null,
});

/** The registered methods a run uses, in the order it uses them. */
export function methodsFor(params: FlowPulseParams): readonly string[] {
  const out: string[] = [];
  if (params.conditioning === 'priority-flood') {
    out.push(params.fillNoData === 'outlet'
      ? 'olv.simulation.terrain-flow.priority-flood.gap-outlet'
      : 'olv.simulation.terrain-flow.priority-flood');
  }
  out.push(
    'olv.simulation.terrain-flow.d8',
    'olv.simulation.terrain-flow.accumulation',
    'olv.simulation.terrain-flow.depression-inventory',
  );
  return out;
}

/** Identity of the run's inputs, supplied by the caller rather than invented. */
export interface FlowRunIdentity {
  readonly layerId: string | null;
  readonly filename: string | null;
  readonly sourceDigest: string | null;
  /** Digest of the exact terrain product read, or the steps that take it. They run only when a record is sealed, never for a refusal. */
  readonly analysisInputDigest: string | (() => Steps<string>);
  /**
   * Digest of the terrain-core METHOD that built the DTM (algorithm and
   * version), see {@link SimulationSource.terrainCoreDigest}. Optional and
   * defaults to null: a caller that has not resolved one (e.g. it holds only
   * the DTM product, not the descriptor that built it) still produces a
   * valid, honestly-incomplete record rather than being forced to invent one.
   */
  readonly terrainCoreDigest?: string | null;
  readonly build: string;
  readonly id: string;
  readonly generatedAt: string;
  readonly processingManifestHead: string | null;
}

/**
 * Run one flow simulation over `dtm`.
 *
 * The order is fixed and is the processing manifest: condition, route,
 * accumulate. Conditioning produces a second surface and routing reads that
 * one; the canonical DTM is never modified, so a raw run and a conditioned run
 * over the same terrain are two answers about one unchanged input.
 *
 * Runs in bounded steps (`simulationSteps.ts`); {@link runFlowPulse} runs
 * them all at once.
 */
export function* runFlowPulseSteps(
  dtm: DtmGrid | null,
  scale: HorizontalScale,
  params: FlowPulseParams,
  identity: FlowRunIdentity,
  /**
   * The resolved vertical unit for the fill-depth figures conditioning
   * reports in {@link modelLimitations}. Defaults to `'units'` — fail
   * closed to "in source units" rather than assume metres — so an existing
   * caller that has not resolved one still gets an honest sentence.
   */
  verticalUnitLabel: 'm' | 'ft' | 'units' = 'units',
  /**
   * Metres per vertical unit, for the depression storage figure. Defaults
   * from the label: 1 for metres, the international foot for feet, and null
   * (storage withheld) for unresolved units.
   */
  verticalToMetres: number | null = verticalUnitLabel === 'm' ? 1 : verticalUnitLabel === 'ft' ? UNIT_FACTORS.M_PER_FT : null,
): Steps<FlowPulseResult | FlowRefusal> {
  if (!dtm) {
    return {
      ok: false, code: 'NO_DTM',
      reason: 'No terrain surface is available. Run terrain analysis on a loaded scan first.',
    };
  }

  if (scale.isGeographic && !Number.isFinite(scale.latitudeDeg ?? Number.NaN)) {
    return {
      ok: false, code: 'UNITS_UNRESOLVED',
      reason: 'The terrain is in geographic degrees and its latitude is unknown, so the '
        + 'east–west length of a cell cannot be derived. Assign a CRS that resolves the latitude.',
    };
  }

  const cells = dtm.cols * dtm.rows;
  if (cells > params.maxCells) {
    return {
      ok: false, code: 'TOO_LARGE',
      reason: `The terrain grid holds ${cells} cells, above the ${params.maxCells} this run allows. `
        + 'Analyse a smaller extent or a coarser cell size.',
    };
  }

  const { grid, basis } = terrainDtmToFlowGrid(dtm, scale, {
    interpolated: params.interpolated,
    withheldExcluded: params.withheldExcluded,
    ...(params.inputCoverage ? { coverage: params.inputCoverage } : {}),
  });

  if (basis.readableCells === 0) {
    return {
      ok: false, code: 'NO_VALID_CELL',
      reason: params.interpolated === 'block'
        ? 'No cell carries a measured elevation. Allow interpolated cells, or analyse terrain with more ground returns.'
        : 'No cell in the terrain grid carries an elevation.',
    };
  }

  // Conditioning first: routing reads whichever surface the caller declared.
  // The conditioned surface is Float64 and D8 routes on it as it is; only the
  // field digest writes it at Float32, the DTM's own precision.
  const conditioned = params.conditioning === 'priority-flood'
    ? (yield* priorityFloodSteps(grid, { epsilon: params.fillEpsilon, noData: params.fillNoData }))
    : null;
  const routingGrid: FlowGrid = conditioned ? { ...grid, z: conditioned.z } : grid;
  const filled = conditioned ? filledCells(grid, conditioned) : null;

  const routed = yield* d8FlowSteps(routingGrid);
  const accumulation = yield* flowAccumulationSteps(routingGrid, routed);
  const areaResolved = mayReportMetricArea(basis);
  const area = contributingAreaM2(accumulation, routingGrid, areaResolved);
  // Always over the UNCONDITIONED grid: see depressionInventory.ts on why the
  // sink count and depression catalogue describe the raw terrain regardless
  // of which surface this run routed over.
  const depressions = yield* depressionInventorySteps(grid, conditioned, filled, areaResolved, verticalUnitLabel === 'units' ? null : verticalToMetres);

  let maxUpstream = 0;
  for (const upstream of accumulation.upstreamCells) {
    if (upstream > maxUpstream) maxUpstream = upstream;
  }

  const summary: FlowSummary = {
    cells,
    readableCells: basis.readableCells,
    // Sinks on the raw terrain whatever surface the run routed over, as the
    // inventory counts them (docs/terrain-flow-pulse.md): on a conditioned run
    // the routed count only says that conditioning worked.
    sinkCount: depressions.sinkCount,
    flatCount: routed.flatCount,
    outletCount: routed.outletCount,
    maxUpstreamCells: maxUpstream,
    maxContributingAreaM2: area ? maxUpstream * grid.cellMetresX * grid.cellMetresY : null,
    cellsRaised: conditioned ? conditioned.cellsRaised : null,
    maxFillDepth: conditioned ? conditioned.maxFillDepth : null,
    epsilonAbsorbed: conditioned ? conditioned.epsilonAbsorbed : null,
    cellsUnreachable: conditioned ? conditioned.cellsUnreachable : null,
  };

  const limitations = [...basisLimitations(basis), ...modelLimitations(params, summary, verticalUnitLabel)];
  const fieldDigest = yield* flowFieldDigestSteps(routingGrid, routed, accumulation, conditioned);
  const analysisInputDigest = typeof identity.analysisInputDigest === 'function'
    ? yield* identity.analysisInputDigest() : identity.analysisInputDigest;
  yield;

  const record = sealRunRecord({
    schemaVersion: 1,
    id: identity.id,
    generatedAt: identity.generatedAt,
    build: identity.build,
    kind: 'terrain-flow',
    source: {
      layerId: identity.layerId,
      filename: identity.filename,
      sourceDigest: identity.sourceDigest,
      analysisInputDigest,
      terrainCoreDigest: identity.terrainCoreDigest ?? null,
      basis,
    },
    model: { id: 'olv.simulation.terrain-flow.d8', version: 1 },
    methods: methodsFor(params),
    parameters: {
      conditioning: params.conditioning,
      routing: params.routing,
      interpolated: params.interpolated,
      fillEpsilon: params.conditioning === 'priority-flood' ? params.fillEpsilon : null,
      fillNoData: params.conditioning === 'priority-flood' ? params.fillNoData : null,
      maxCells: params.maxCells,
    },
    // The summary is the figures a reader compares between two runs; fieldDigest
    // is what tells them two summaries that happen to agree describe the same
    // field. Equal sink, flat and outlet counts and an equal maxUpstreamCells do
    // not mean equal receivers, so a digest over the summary alone cannot rule
    // out a grid that routed differently. fieldDigest hashes the routed arrays
    // themselves, byte for byte, and only agrees when they do.
    result: {
      ...summary,
      fieldDigest,
      // The §10.10 minimum output not already covered by `summary`: how many
      // distinct depressions were found, and the size/depth/outlet of the
      // largest one. The full per-depression list travels on the result
      // object returned below, not in the sealed record — it can be large on
      // a broken-up terrain, and every figure in it is a pure function of the
      // arrays `fieldDigest` already covers.
      depressionCount: depressions.depressions.length,
      largestDepressionCells: depressions.largestCells,
      largestDepressionAreaM2: depressions.largestAreaM2,
      largestDepressionMaxFillDepth: depressions.largestMaxFillDepth,
      largestDepressionOutletElevation: depressions.largestOutletElevation,
    },
    limitations,
    processingManifestHead: identity.processingManifestHead,
  });

  return {
    ok: true, grid: routingGrid, routed, accumulation, contributingAreaM2: area,
    conditioned, filled, depressions, basis, limitations, record, summary,
  };
}

/** {@link runFlowPulseSteps} run to the end at once. */
export function runFlowPulse(...args: Parameters<typeof runFlowPulseSteps>): FlowPulseResult | FlowRefusal {
  return runSteps(runFlowPulseSteps(...args));
}

/**
 * What the model itself obliges the result to disclose.
 *
 * Separate from the basis limitations, which are about the input. These are
 * about the method: what D8 cannot represent, and what conditioning changed.
 */
export function modelLimitations(
  params: FlowPulseParams,
  summary: FlowSummary,
  /** See {@link runFlowPulse}'s parameter of the same name. Fails closed to `'units'`. */
  verticalUnitLabel: 'm' | 'ft' | 'units' = 'units',
): readonly string[] {
  const unitSuffix = verticalUnitLabel === 'units' ? ' (in source units)' : ` ${verticalUnitLabel}`;
  const out: string[] = [
    'A topographic routing graph over the declared surface. It is not rainfall, '
    + 'runoff, infiltration or flood modelling, and accumulation counts cells '
    + 'rather than water.',
  ];

  if (params.conditioning === 'raw') {
    if (summary.sinkCount > 0) {
      out.push(
        `${summary.sinkCount} cell(s) have no lower neighbour and keep their flow. `
        + 'Raw routing leaves real depressions in place rather than filling them.',
      );
    }
    if (summary.flatCount > 0) {
      out.push(
        `${summary.flatCount} cell(s) sit level with a neighbour and are reported `
        + 'unresolved. Raw routing does not choose a direction across a flat.',
      );
    }
  } else {
    out.push(
      `Routed over a conditioned drainage surface, not the terrain: `
      + `${summary.cellsRaised ?? 0} cell(s) in depressions were filled, the deepest by `
      + `${(summary.maxFillDepth ?? 0).toFixed(3)}${unitSuffix}. The canonical DTM is unchanged.`,
    );
    if ((summary.epsilonAbsorbed ?? 0) > 0) {
      out.push(
        `${summary.epsilonAbsorbed} filled cell(s) could not be raised above their `
        + 'spill level at this precision, so part of the surface is still flat.',
      );
    }
    if (params.fillNoData === 'outlet') {
      out.push(
        'Conditioning read every NoData gap as a drainage exit, as for open water, '
        + 'so a depression beside a gap drains into it rather than filling. Where '
        + 'a gap is a survey hole this invents an exit. Routing still sends no flow '
        + 'into NoData, so a cell on a gap\'s rim with no lower neighbour keeps its flow: '
        + 'it is reported as a sink, or as a flat where a neighbour is level with it.',
      );
    }
    if ((summary.cellsUnreachable ?? 0) > 0) {
      out.push(
        `${summary.cellsUnreachable} cell(s) are enclosed by NoData with no route `
        + 'to the grid edge through cells with an elevation. Conditioning left them '
        + 'as they are, so any depression among them is still a sink.',
      );
    }
  }

  return out;
}

/** The downstream path from one cell, for a click-to-pulse. */
export function pulseFrom(result: FlowPulseResult, cell: number): Int32Array {
  return traceDownstream(result.routed, cell);
}

/** Everything draining to one cell, for a catchment query. */
export function catchmentFrom(result: FlowPulseResult, outlet: number): Uint8Array {
  return catchmentOf(result.grid, result.routed, outlet);
}

export { CELL_FLAT, CELL_OUTLET, CELL_SINK } from './flowTypes';
