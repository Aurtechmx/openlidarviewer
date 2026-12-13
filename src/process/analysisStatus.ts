/**
 * analysisStatus.ts
 *
 * One status per analysis for the Analyse home and its task pages, read from
 * the verdicts Process Studio already renders. Nothing here decides a
 * capability: a product row takes the same single authority the Process Studio
 * panel shows (the tool preflight where it answers, else `ProcessService`),
 * and a row with no product of its own reads an independent QA check or the
 * "produced" set the terrain run writes. Pure and DOM-free, so the home can be
 * tested without loading any analysis subsystem. Only the home reads it, so
 * it rides the lazy workspace chunk; the product rule it shares with the
 * Process Studio panel is `productVerdict.ts`.
 */

import type { ProductId, Readiness, ScanFacts } from './ProcessPlan';
import { runQaChecks, type QaCheck } from '../qa/qaChecks';
import type { PreflightActionId, ToolId } from './toolPreflight';
// TYPE-ONLY: the preflight model rides a lazy chunk.
import type { PreflightView } from '../app/toolPreflightRuntime';
import { productVerdict, contoursNotDrawn, type ProductVerdict } from './productVerdict';
import { NEEDS_STATIONS } from './labGuideCopy';

export { productVerdict, type ProductVerdict };

/** The analyses the Analyse home lists, in order. */
export type AnalysisId = 'terrain' | 'flow-pulse' | 'terrain-access' | 'observatory' | 'objects' | 'features' | 'range';

/** A fix a row offers: open a task page, or run a Process Studio remediation. */
export type AnalysisRemedy =
  | { readonly kind: 'page'; readonly page: 'terrain'; readonly label: string }
  | { readonly kind: 'preflight'; readonly action: PreflightActionId; readonly tool: ToolId; readonly label: string };

/**
 * A row's badge: a verdict, or `present` for an entry no verdict stands
 * behind (the scanner grid), which states a fact rather than a readiness.
 */
export type AnalysisStatus = Readiness | 'present';

/** What the last terrain run says about itself (its surface tier and verdict line). */
export interface TerrainRunUsability {
  readonly tier: 'Good' | 'Preview' | 'Limited' | 'Blocked';
  readonly verdict: string;
}

export interface AnalysisRow {
  readonly id: AnalysisId;
  readonly label: string;
  readonly status: AnalysisStatus;
  /** One sentence: why the row reads as it does. */
  readonly reason: string;
  /** Offered on a BLOCKED row when something the app can do lifts it. */
  readonly remedy: AnalysisRemedy | null;
  /**
   * On a blocked row: the prerequisite named by the first remedy the app can
   * apply (or a loaded scan when none is open), shown in place of the Blocked
   * badge. Other gaps may remain. The verdict stays blocked; only its label
   * changes.
   */
  readonly needs?: string;
}

export interface AnalysisStatusInput {
  readonly facts: ScanFacts | null;
  readonly view: PreflightView | undefined;
  /** Products the last terrain run generated (Process Studio's produced set). */
  readonly produced: ReadonlySet<ProductId>;
  /** Entries that exist only for some scans: a scanner grid, classified features. */
  readonly hasRange: boolean;
  readonly hasFeatures: boolean;
  /** The last run's own usability, or null before a run. */
  readonly terrainRun?: TerrainRunUsability | null;
  /**
   * Why the last terrain run on this scan drew no contour lines, as its
   * launcher and Products rows say it. Absent when lines were drawn or no run
   * on this scan is held.
   */
  readonly noContourReason?: string | null;
  /**
   * Why the last terrain run on this scan is out of date (classes, CRS or clip
   * changed), as its stale notice says it. Its DTM, contours and the labs
   * that read its DTM then read Review with this reason, never Ready; a
   * Blocked verdict keeps its own reason. Absent when the run is current or
   * none on this scan is held.
   */
  readonly staleReason?: string | null;
  /**
   * Why a terrain run would read nothing: scans are open but none is both
   * shown and unlocked (`noShownScanReason` in terrainAnalysisRunner.ts). Before a
   * run, the Terrain row and the rows that run terrain first are Blocked with
   * it, so the verdict says what the run's refusal says. Absent or null when a
   * shown, unlocked scan is open.
   */
  readonly noShownScanReason?: string | null;
  /**
   * Whether the active scan declares scanner setups (station positions).
   * False blocks the Observatory row; absent means not known and changes nothing.
   */
  readonly hasStations?: boolean;
  /** True when the app can carry out a preflight remediation. */
  readonly canRemediate?: (action: PreflightActionId, tool: ToolId) => boolean;
  /**
   * The verdicts the last terrain run was built on, from what that run
   * analysed (every scan it read, and the ground it executed). Once the run
   * has produced a product, its row reads this in place of the active scan's
   * verdict, so the row says what the exports say. Absent before a run.
   */
  readonly runCapabilities?: {
    readonly dtm?: RunCapability;
    readonly contours?: RunCapability;
    /**
     * True when the run no longer matches the scan (classes, CRS or clip
     * changed). Its verdicts are then a ceiling on the live verdict: the row
     * can drop with the scan but never rise above the run. A run on another
     * scan passes no capabilities at all.
     */
    readonly stale?: boolean;
  };
}

/** One capability verdict of a terrain run. */
export interface RunCapability {
  readonly readiness: Readiness;
  readonly reason?: string;
}

/**
 * The run's own verdict for a product it produced, keeping the preflight entry
 * for its remedies. A stale run's verdict only caps the live one: a product the
 * run rated Review does not read Ready until a new run lands.
 */
function withRun(v: ProductVerdict, run: RunCapability | undefined, stale = false): ProductVerdict {
  if (!run) return v;
  if (stale && RANK[run.readiness] <= RANK[v.status]) return v;
  return { status: run.readiness, reason: run.reason, preflight: v.preflight };
}

const LABEL: Readonly<Record<AnalysisId, string>> = {
  terrain: 'Terrain',
  'flow-pulse': 'Flow Pulse',
  'terrain-access': 'Terrain Access',
  observatory: 'Observatory',
  objects: 'Objects & Space',
  features: 'Feature candidates',
  range: 'Range frames',
};

const NEEDS_SCAN = 'Needs a loaded scan';
const NEEDS_TERRAIN = 'Needs terrain';
/** A lab row with no DTM yet: its entry runs terrain before the lab. */
export const TERRAIN_FIRST = 'Runs terrain first';

/** What a preflight fix supplies, as the prerequisite a blocked row needs. */
const NEEDS_FOR: Partial<Record<PreflightActionId, string>> = {
  'set-coordinate-system': 'Needs a projected CRS',
  'load-second-scan': 'Needs a second scan',
  'align-scans': 'Needs aligned scans',
  'classify-scan': 'Needs classification',
  'await-full-coverage': 'Needs full coverage',
};

function needsOf(remedy: AnalysisRemedy | null): string | undefined {
  if (!remedy) return undefined;
  return remedy.kind === 'page' ? NEEDS_TERRAIN : NEEDS_FOR[remedy.action];
}

export const PREPARE_TERRAIN: AnalysisRemedy = { kind: 'page', page: 'terrain', label: 'Prepare terrain' };

const RUN_STATUS: Readonly<Record<TerrainRunUsability['tier'], Readiness>> = {
  Good: 'ready', Preview: 'review', Limited: 'review', Blocked: 'blocked',
};
const RANK: Readonly<Record<Readiness, number>> = { ready: 0, review: 1, blocked: 2 };

/**
 * Presentation rule for a terrain status: the more restrictive of Process
 * Studio's readiness and the run's own usability. The two decisions stay
 * separate; this only picks which one the badge shows. When the run is at
 * least as restrictive and not usable, its verdict line is the reason, so a
 * page never reads Ready beside a run that says it is not usable.
 */
export function capByRun(
  base: { status: Readiness; reason: string | undefined },
  run: TerrainRunUsability | null | undefined,
): { status: Readiness; reason: string | undefined; byRun: boolean } {
  if (!run) return { ...base, byRun: false };
  const rs = RUN_STATUS[run.tier];
  if (rs !== 'ready' && RANK[rs] >= RANK[base.status]) return { status: rs, reason: run.verdict, byRun: true };
  return { ...base, byRun: false };
}

const QA_STATUS: Readonly<Record<QaCheck['status'], Readiness>> = { pass: 'ready', review: 'review', block: 'blocked' };

function qa(facts: ScanFacts, id: string): QaCheck | undefined {
  return runQaChecks(facts).find((c) => c.id === id);
}

function preflightRemedy(v: ProductVerdict, can: AnalysisStatusInput['canRemediate']): AnalysisRemedy | null {
  const pre = v.preflight;
  const r = pre?.remediations.find((x) => can?.(x.action, pre.tool) === true);
  return pre && r ? { kind: 'preflight', action: r.action, tool: pre.tool, label: r.label } : null;
}

/** The contours status shown on the Terrain page link and the Contours page. */
export function contoursStatus(input: AnalysisStatusInput): Omit<AnalysisRow, 'id' | 'label'> {
  if (!input.facts) return { status: 'blocked', reason: 'Load a scan first.', remedy: null, needs: NEEDS_SCAN };
  // A run that made the DTM but drew no lines is a terrain run: running it
  // again changes nothing, so the row gives the run's reason and no step back.
  const notDrawn = contoursNotDrawn(input.produced, input.noContourReason);
  if (notDrawn) return { ...notDrawn, remedy: null };
  if (!input.produced.has('contours')) {
    return { status: 'blocked', reason: 'Contours come from a terrain run. Run terrain analysis first.', remedy: PREPARE_TERRAIN, needs: NEEDS_TERRAIN };
  }
  const v = withRun(productVerdict(input.facts, input.view, 'contours'), input.runCapabilities?.contours, input.runCapabilities?.stale === true);
  const c = capByRun({ status: v.status, reason: v.reason ?? 'Contours from the latest terrain run.' }, input.terrainRun);
  // An out-of-date run's exports are refused, so its contours wait for a new run.
  if (input.staleReason && c.status !== 'blocked') return { status: 'review', reason: input.staleReason, remedy: null };
  return { status: c.status, reason: c.reason ?? 'Contours from the latest terrain run.', remedy: null };
}

/** One row per analysis the Analyse home lists for the loaded scan. */
export function analysisRows(input: AnalysisStatusInput): AnalysisRow[] {
  const ids: AnalysisId[] = ['terrain', 'flow-pulse', 'terrain-access', 'observatory', 'objects'];
  if (input.hasFeatures) ids.push('features');
  if (input.hasRange) ids.push('range');
  const { facts } = input;
  if (!facts) {
    return ids.map((id) => ({ id, label: LABEL[id], status: 'blocked', reason: 'Load a scan first.', remedy: null, needs: NEEDS_SCAN }));
  }
  const hasDtm = input.produced.has('dtm');
  const dtm = withRun(productVerdict(facts, input.view, 'dtm'), hasDtm ? input.runCapabilities?.dtm : undefined, input.runCapabilities?.stale === true);
  const row = (id: AnalysisId, status: AnalysisStatus, reason: string | undefined, remedy: AnalysisRemedy | null = null, needs?: string): AnalysisRow => {
    const r: AnalysisRow = {
      id, label: LABEL[id], status,
      reason: reason ?? (status === 'ready' ? 'Nothing blocks this analysis for the loaded scan.' : 'Process Studio gives no reason for this verdict.'),
      remedy: status === 'blocked' ? remedy : null,
    };
    const n = status === 'blocked' ? needs ?? needsOf(r.remedy) : undefined;
    return n ? { ...r, needs: n } : r;
  };
  return ids.map((id) => {
    switch (id) {
      case 'terrain': {
        const base = { status: dtm.status, reason: hasDtm && dtm.status === 'ready' ? 'The latest run produced a DTM.' : dtm.reason };
        // No shown, unlocked scan: the run refuses, so nothing reads as ready.
        if (!hasDtm && input.noShownScanReason && dtm.status !== 'blocked') return row(id, 'blocked', input.noShownScanReason);
        const t = capByRun(base, hasDtm ? input.terrainRun : null);
        // An out-of-date run's DTM is not done: it waits for a new run.
        if (hasDtm && input.staleReason && t.status !== 'blocked') return row(id, 'review', input.staleReason);
        return row(id, t.status, t.reason, t.byRun ? null : preflightRemedy(dtm, input.canRemediate));
      }
      case 'flow-pulse':
      case 'terrain-access': {
        // Both labs read the DTM of the latest terrain run. Their own entry
        // runs terrain first, so only a blocker on that run stops them.
        if (!hasDtm) {
          if (dtm.status === 'blocked') return row(id, 'blocked', dtm.reason, preflightRemedy(dtm, input.canRemediate));
          if (input.noShownScanReason) return row(id, 'blocked', input.noShownScanReason);
          return { id, label: LABEL[id], status: 'blocked', reason: 'No terrain run yet. Running the lab runs terrain first.', remedy: null, needs: TERRAIN_FIRST };
        }
        // A DTM-dependent row is never better than the Terrain run it reads.
        // Running terrain again changes nothing, so a capped row offers no
        // way back to Terrain; only a fix the app can apply is offered.
        const c = capByRun({ status: dtm.status, reason: dtm.status === 'ready' ? 'Reads the DTM from the latest terrain run.' : dtm.reason }, input.terrainRun);
        // An out-of-date run's DTM is not current: the lab waits for a new run.
        if (input.staleReason && c.status !== 'blocked') return row(id, 'review', `Terrain run: ${input.staleReason}`);
        if (c.byRun) return row(id, c.status, `Terrain run: ${c.reason}`, preflightRemedy(dtm, input.canRemediate));
        return row(id, c.status, c.reason);
      }
      case 'observatory': {
        // The run reads the resident static cloud and does nothing without one.
        // A scan with no declared stations is ineligible, never Ready.
        if (facts.kind !== 'streaming' && input.hasStations === false) return row(id, 'blocked', NEEDS_STATIONS, null, 'Needs scanner stations');
        const c = qa(facts, 'COVERAGE');
        if (facts.kind === 'streaming') return row(id, 'blocked', c?.reason, null, 'Needs a local scan');
        return row(id, QA_STATUS[c?.status ?? 'review'], c?.reason);
      }
      case 'objects': {
        // Sizes are only metric with a known unit; the panel still measures in scan units.
        const c = qa(facts, 'SPATIAL_REFERENCE');
        return row(id, c?.status === 'pass' ? 'ready' : 'review', c?.reason);
      }
      case 'features': {
        const v = productVerdict(facts, input.view, 'building-footprints');
        return row(id, v.status, v.reason, preflightRemedy(v, input.canRemediate));
      }
      case 'range':
        // No Process Studio verdict stands behind this entry, so it states the fact only.
        return row(id, 'present', 'The active layer carries a scanner grid. No readiness check applies.');
    }
  });
}
