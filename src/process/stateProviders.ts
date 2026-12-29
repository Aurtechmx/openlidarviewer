/**
 * stateProviders.ts — one provider per scientific state strip item (CE-STRIP-02).
 *
 * A provider is a pure function of canonical state that returns
 * `{ value, source, validity }` (CE-SCOPE-05): the display value, where it came
 * from, and a state from the existing state grammar (`SciState`). A provider
 * selects and translates; it never computes a scientific value of its own and
 * never mutates its input. Each input is the object the app already owns:
 *
 *   • dataset name      ← the streaming source's name, else the active static
 *                          cloud's (`ScanService.activeCloud()`)
 *   • horizontal CRS    ← the `SpatialContext` and the resolved CRS of the scan
 *                          so named (`streamCrsReads`)
 *   • vertical reference← the same `SpatialContext`
 *   • layer basis       ← `ScanFacts.coverage`, as `deriveScanFacts` settles it
 *                          from `signalsFromLive`; the points loaded so far for
 *                          a stream
 *   • processing         ← the task-activity store (`taskActivity.ts`)
 *   • review and blocked← the Analyse home's `analysisRows` statuses (as
 *                          published to `analysisRowsFeed.ts`) and the results
 *                          index's `stale` entries
 */

import type { SpatialContext } from '../geo/SpatialContext';
import type { CrsSource, ResolvedCrs } from '../geo/CoordinateTypes';
import type { CrsValiditySeverity } from '../geo/CrsValidation';
import { heightLabel } from '../geo/height';
import { UNIT_FACTORS } from '../units/units';
import type { Coverage, ScanFacts } from './ProcessPlan';
import type { AnalysisRow } from './analysisStatus';
import type { ResultEntry } from '../app/results/resultsIndex';
import type { SciState } from '../ui/stateChip';
import type { TaskActivity } from './taskActivity';

/** What every strip provider returns. */
export interface StripFact<V = string> {
  /** The display value, exactly as the owner states it. */
  readonly value: V;
  /** Where the value came from: the owner, and the owner's own source token. */
  readonly source: string;
  /** The value's state in the existing state grammar. */
  readonly validity: SciState;
}

// ── Dataset name ─────────────────────────────────────────────────────────────

export interface DatasetNameInput {
  /** `viewer.streamingCloud?.name`, or null when no streaming source is mounted. */
  readonly streamingName: string | null | undefined;
  /** `ScanService.activeCloud()?.name`, or null when no static cloud is active. */
  readonly activeCloudName: string | null | undefined;
}

/** The active scan's name, or null when no scan is open. */
export function datasetNameProvider(input: DatasetNameInput): StripFact | null {
  if (input.streamingName != null) {
    return { value: input.streamingName, source: 'streaming-source', validity: 'info' };
  }
  if (input.activeCloudName != null) {
    return { value: input.activeCloudName, source: 'active-cloud', validity: 'info' };
  }
  return null;
}

// ── Horizontal CRS and unit ─────────────────────────────────────────────────

/** The metric ladder's UI severity, in the state grammar. */
const SEVERITY_STATE: Readonly<Record<CrsValiditySeverity, SciState>> = {
  ok: 'measured',
  caution: 'review',
  warn: 'review',
  block: 'blocked',
};

export interface HorizontalCrs {
  readonly crsName: string;
  readonly epsg: number | undefined;
  readonly linearUnit: SpatialContext['linearUnit'];
  readonly linearUnitKnown: boolean;
  /** Metres per horizontal unit; names a valid unit that is not metre, foot or US survey foot. */
  readonly linearUnitToMetres?: number;
  /** The horizontal unit is known by its declared factor alone (see `CrsInfo.linearUnitByFactor`). */
  readonly linearUnitByFactor?: boolean;
  /** The catalogue assertion the CRS came from, when it did not come from the file. */
  readonly assertedBy?: string;
}

/**
 * The horizontal CRS and linear unit from the spatial context. `source` is the
 * resolved CRS's own source token (`las-evlr`, `user-override`, ...), or
 * `unresolved` when no CRS has been resolved.
 */
export function horizontalCrsProvider(
  context: SpatialContext,
  resolved: ResolvedCrs | null,
): StripFact<HorizontalCrs> {
  const source: CrsSource | 'unresolved' = resolved?.source ?? 'unresolved';
  return {
    value: {
      crsName: context.crsName,
      epsg: context.epsg,
      linearUnit: context.linearUnit,
      linearUnitKnown: context.linearUnitKnown,
      // A valid unit the token cannot name carries its factor for the label.
      ...(context.linearUnit === 'unknown' && context.linearUnitKnown
        ? { linearUnitToMetres: context.linearUnitToMetres, linearUnitByFactor: true }
        : {}),
      assertedBy: resolved?.source === 'catalog-tile' ? resolved.assertedBy : undefined,
    },
    source,
    validity: SEVERITY_STATE[context.metricSeverity],
  };
}

// ── Vertical reference ──────────────────────────────────────────────────────

export interface VerticalRef {
  /** `Vertical:` and the datum (else `heightLabel` of the reference), or `Vertical: unknown`. */
  readonly label: string;
  readonly reference: SpatialContext['verticalReference'];
  readonly datum: string | undefined;
  readonly epsg: number | undefined;
}

export const VERTICAL_UNKNOWN = 'Vertical: unknown';

/** Name a declared vertical unit by its metres-per-unit factor. */
function declaredUnitName(m: number | undefined): string | undefined {
  if (m === undefined) return undefined;
  if (Math.abs(m - 1) < 1e-12) return 'metres';
  if (Math.abs(m - UNIT_FACTORS.M_PER_FT) < 1e-12) return 'international feet';
  if (Math.abs(m - UNIT_FACTORS.M_PER_US_FT) < 1e-12) return 'US survey feet';
  return undefined;
}

/**
 * The strip label. A recognised datum names itself; an unrecognised one with a
 * declared vertical unit still states that unit, so the strip reports what the
 * file does say instead of "unknown".
 */
function verticalLabel(context: SpatialContext): string {
  if (context.verticalReferenceKnown) return `Vertical: ${context.verticalDatum ?? heightLabel(context.verticalReference)}`;
  const unit = context.verticalScaleKnown ? declaredUnitName(context.verticalUnitToMetres) : undefined;
  if (!unit) return VERTICAL_UNKNOWN;
  const name = (context.verticalDatum ?? '').trim();
  if (name !== '') return `Vertical: ${unit}, datum ${name} not recognised`;
  return `Vertical: ${unit}, datum ${context.verticalEpsg !== undefined ? 'not recognised' : 'not declared'}`;
}

/** The vertical reference from the spatial context. */
export function verticalReferenceProvider(context: SpatialContext): StripFact<VerticalRef> {
  const known = context.verticalReferenceKnown;
  return {
    value: {
      label: verticalLabel(context),
      reference: context.verticalReference,
      datum: context.verticalDatum,
      epsg: context.verticalEpsg,
    },
    source: 'spatial-context',
    validity: known ? 'measured' : 'review',
  };
}

// ── Basis of the active layer ───────────────────────────────────────────────

const COVERAGE_STATE: Readonly<Record<Coverage, SciState>> = {
  full: 'measured',
  'resident-only': 'preview',
  sampled: 'preview',
  partial: 'review',
};

/**
 * The basis (full, resident-only or sampled) of the scan the strip names, or
 * null with no scan. The facts are the active loaded scan's while one is open;
 * a stream named in its place (`streamed`) holds the points loaded so far.
 */
export function layerBasisProvider(facts: ScanFacts | null, streamed = false): StripFact<Coverage> | null {
  if (!facts) return null;
  const coverage = streamed ? 'resident-only' : facts.coverage;
  return { value: coverage, source: 'scan-facts', validity: COVERAGE_STATE[coverage] };
}

// ── Open review and blocked states ──────────────────────────────────────────

export interface ReviewItem {
  readonly id: string;
  readonly state: 'review' | 'blocked';
}

export interface ReviewSummary {
  readonly count: number;
  readonly items: readonly ReviewItem[];
}

/**
 * Count the open review and blocked states: analysis rows whose status is
 * review or blocked, and results the index marks stale. `validity` is the
 * worst state present, or `measured` when nothing is open.
 */
export function reviewStateProvider(
  rows: readonly Pick<AnalysisRow, 'id' | 'status'>[],
  results: readonly Pick<ResultEntry, 'id' | 'status'>[],
): StripFact<ReviewSummary> {
  const items: ReviewItem[] = [];
  for (const r of rows) {
    if (r.status === 'review' || r.status === 'blocked') items.push({ id: `analysis:${r.id}`, state: r.status });
  }
  for (const r of results) {
    if (r.status === 'stale') items.push({ id: `result:${r.id}`, state: 'review' });
  }
  const worst: SciState = items.some((i) => i.state === 'blocked')
    ? 'blocked'
    : items.length > 0 ? 'review' : 'measured';
  return { value: { count: items.length, items }, source: 'analysis-rows+results-index', validity: worst };
}

// ── Processing ──────────────────────────────────────────────────────────────

export type Processing =
  | { readonly state: 'idle' }
  | {
    readonly state: 'running';
    readonly label: string;
    readonly progress: number | null;
    readonly more: number;
    readonly elapsedMs: number;
    readonly remainingMs: number | null;
  };

/**
 * Idle, or the oldest live task with its label and progress as its host
 * states them and the store's timing; `more` counts the other live tasks.
 */
export function processingProvider(tasks: readonly TaskActivity[]): StripFact<Processing> {
  const first = tasks[0];
  if (!first) return { value: { state: 'idle' }, source: 'task-activity', validity: 'info' };
  return {
    value: {
      state: 'running',
      label: first.label,
      progress: first.progress,
      more: tasks.length - 1,
      elapsedMs: first.elapsedMs,
      remainingMs: first.remainingMs,
    },
    source: 'task-activity',
    validity: 'info',
  };
}
