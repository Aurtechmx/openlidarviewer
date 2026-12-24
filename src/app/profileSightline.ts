/**
 * profileSightline.ts: the line-of-sight tool of the Profile Workbench. Reads
 * the profile's line, the terrain result of its scan and the frame, says why
 * no result can be given, and otherwise traces the line on a worker. A result
 * is taken down when anything it was made from changes.
 *
 * Reached only from its control in the workbench.
 */
import type { ProfileTerrainRef } from './profileSheetExtras';
import { areaWords } from '../terrain/export/analysedBasis';
import type { WorkbenchSectionScene } from './profileWorkbenchSection';
import type { DtmGrid } from '../terrain/ground/cellConfidence';
import type { SurfaceGrid } from '../terrain/surface/buildDsm';
import type { Sightline, SightSurface } from '../render/measure/profileSightlineDisplay';
import { spatialContextFrom, elevationWorkflowRefusal, horizontalGroundRefusal, verticalMetresPerUnit } from '../geo/SpatialContext';
import { annotationToMapXY } from '../render/measure/annotationMapProjection';
import { NOISE_SURFACE_GAP_TEXT, noiseEffect } from '../terrain/surface/noiseFreeSurface';
import {
  baseElevation, SUPPORT_INTERPOLATED, SUPPORT_MASKED, SUPPORT_MEASURED, SUPPORT_MISSING,
  type VisibilityRequest, type VisibilitySurface, type VisibilityTrace,
} from '../terrain/profileVisibility';

export { traceVisibilityInWorker } from './profileSightlineWorkerClient';
export { watchComparison } from './groundComparisonWatch';
export { mountSightlineForm } from '../ui/profileSightlineForm';

export interface SightlineChoices {
  readonly observerOffsetM: number;
  readonly targetOffsetM: number;
  readonly observerSurface: SightSurface;
  readonly targetSurface: SightSurface;
  readonly obstruction: SightSurface;
}

/** The control's answer when no result can be given. */
export interface SightlineRefusal { readonly refusal: string }

type SightlineScene = Pick<WorkbenchSectionScene, 'profile' | 'terrain' | 'crs' | 'heightDatum'>;

const REFUSALS = {
  line: 'This profile has no two endpoints.',
  terrain: 'Run terrain analysis on the scan this profile was drawn on first. The line of sight reads its grid.',
  crs: 'The scan has no confirmed projected coordinate system in a known unit, so the line of sight cannot be read in metres.',
  height: 'The height unit of this scan is not known, so the line of sight cannot be read in metres.',
  same: 'The two ends of this profile are at the same place in plan.',
  outside: 'An end of this profile lies outside the terrain grid.',
  offset: 'Heights must be numbers of 0 m or more.',
} as const;

/** Everything a result depends on, read from the live scene. */
interface SightlineInputs {
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  readonly terrain: ProfileTerrainRef;
  readonly horizontalToMetres: number;
  readonly verticalToMetres: number;
  readonly verticalAssumed: boolean;
  readonly datum: number | null;
}

function readInputs(scene: SightlineScene, id: string): SightlineInputs | SightlineRefusal {
  const line = scene.profile(id);
  if (!line) return { refusal: REFUSALS.line };
  const crs = scene.crs?.();
  const ctx = crs ? spatialContextFrom(crs) : null;
  const why = ctx ? horizontalGroundRefusal(ctx) ?? elevationWorkflowRefusal(ctx) : null;
  if (why) return { refusal: why };
  if (ctx?.kind !== 'projected' || !ctx.metricClaimsPermitted) return { refusal: REFUSALS.crs };
  const vertical = verticalMetresPerUnit(ctx, 'horizontal-when-known');
  if (vertical === undefined) return { refusal: REFUSALS.height };
  const terrain = scene.terrain?.(id);
  if (!terrain) return { refusal: REFUSALS.terrain };
  const xy = (p: readonly number[]): [number, number] => {
    const m = annotationToMapXY({ x: p[0]!, y: p[1]!, z: p[2]! }, terrain.sceneUpAxis ?? 'z');
    return [m.x, m.y];
  };
  const start = xy(line.a);
  const end = xy(line.b);
  if (!(Math.hypot(end[0] - start[0], end[1] - start[1]) * ctx.linearUnitToMetres > 0.000001)) return { refusal: REFUSALS.same };
  const g = terrain.result.dtm;
  const inside = ([x, y]: readonly [number, number]): boolean =>
    x >= g.originH1 && y >= g.originH2 && x <= g.originH1 + g.cols * g.cellSizeM && y <= g.originH2 + g.rows * g.cellSizeM;
  if (!inside(start) || !inside(end)) return { refusal: REFUSALS.outside };
  return {
    start, end, terrain,
    horizontalToMetres: ctx.linearUnitToMetres,
    verticalToMetres: vertical,
    verticalAssumed: !ctx.verticalScaleKnown,
    datum: scene.heightDatum ? scene.heightDatum() : 0,
  };
}

/** Why no line of sight can be read along this profile, or null. */
export function sightlineRefusal(scene: SightlineScene, id: string): string | null {
  const inputs = readInputs(scene, id);
  return 'refusal' in inputs ? inputs.refusal : null;
}

/** What changed since `from` was read, or null while everything holds. */
function changedSince(from: SightlineInputs, scene: SightlineScene, id: string): string | null {
  const now = readInputs(scene, id);
  if ('refusal' in now) return now.refusal;
  const same = (p: readonly number[], q: readonly number[]): boolean => p[0] === q[0] && p[1] === q[1];
  if (!same(from.start, now.start) || !same(from.end, now.end)) return 'The line changed.';
  if (from.terrain.result !== now.terrain.result) return 'The terrain grid changed.';
  if (from.horizontalToMetres !== now.horizontalToMetres || from.verticalToMetres !== now.verticalToMetres || from.datum !== now.datum) return 'The coordinate system or height reference changed.';
  return null;
}

/** One surface on the terrain grid, with what it was built from and what it may lack. */
interface ChosenSurface {
  readonly z: Float32Array;
  readonly supportAt: (i: number) => number;
  readonly notes: readonly string[];
  readonly limit: string | null;
}

const returns = (n: number): string => `${n.toLocaleString('en-US')} return${n === 1 ? '' : 's'}`;

/** Why part of the scan's returns is missing from every surface of a result, or null. */
function readLimit(t: ProfileTerrainRef): string | null {
  const basis = t.basis;
  if (basis?.clip) return 'the terrain was analysed under a clip box, which leaves returns out';
  if (basis?.area?.heightRange) return 'the terrain was analysed inside a box with a height limit, which leaves returns out';
  if (basis?.area && !basis.area.complete) return areaWords('part of the drawn area could not be read from the file', basis.area.imported !== undefined);
  if (basis?.coverage === 'partial') return 'the file is truncated, so returns are missing';
  if (basis?.coverage === 'resident-only' || t.result.dtm.coverageMode === 'resident-only') return 'the terrain was analysed while part of the stream was not loaded';
  return null;
}

/**
 * True when the scan's points were read as a sample. A drawn area states its
 * coverage as 'sampled' because it is part of the scan, with every point
 * inside it read; one read in part is a limit of its own.
 */
function readAsSample(t: ProfileTerrainRef): boolean {
  return t.result.dtm.coverageMode === 'sampled' || (t.basis?.coverage === 'sampled' && !t.basis.area);
}

/** Whether the terrain grid holds a cell's height from points of its own, by filling, or not at all. */
function supportOf(g: DtmGrid, i: number): number {
  if (g.coverage[i] === 0) return SUPPORT_MISSING;
  return g.counts[i]! > 0 && g.coverage[i] === 2 ? SUPPORT_MEASURED : SUPPORT_INTERPOLATED;
}

function bareEarth(t: ProfileTerrainRef): ChosenSurface {
  const g: DtmGrid = t.result.dtm;
  return {
    z: g.z,
    supportAt: (i) => supportOf(g, i),
    notes: readAsSample(t) ? ['bare earth comes from a sample of the points'] : [],
    limit: readLimit(t),
  };
}

/**
 * The top surface: the highest return of each cell without returns classed as
 * noise. Where the classes cannot tell noise apart, every return is kept and
 * the note says so.
 */
function topSurface(t: ProfileTerrainRef): ChosenSurface | SightlineRefusal {
  const result = t.result;
  const effect = noiseEffect(result);
  let grid: SurfaceGrid | null | undefined;
  let note: string;
  if (effect.available) {
    grid = effect.dsm;
    const none = effect.noClassReturns ? `. ${returns(effect.noClassReturns)} read with no class may be noise` : '';
    const noise = effect.noiseReturns > 0 ? `${returns(effect.noiseReturns)} classed as noise (7, 18) left out` : 'no return read is classed as noise (7, 18)';
    note = `top surface: ${noise}${none}`;
  } else {
    if (effect.gap !== 'no-classes' && effect.gap !== 'not-classified') return { refusal: `The top surface cannot be used. ${NOISE_SURFACE_GAP_TEXT[effect.gap]}` };
    grid = result.surface?.dsmGrid;
    const { dtm } = result;
    if (grid?.cols !== dtm.cols || grid.rows !== dtm.rows || grid.cellSizeM !== dtm.cellSizeM || grid.originH1 !== dtm.originH1 || grid.originH2 !== dtm.originH2) {
      return { refusal: 'The top surface cannot be used. This result holds none on the terrain grid. Run the analysis again.' };
    }
    note = `top surface: every return is kept. ${NOISE_SURFACE_GAP_TEXT[effect.gap]}`;
  }
  const top = grid;
  const sampled = result.surface?.obstructionBasis?.sampled === true || readAsSample(t);
  return {
    z: top.z,
    supportAt: (i) => (top.coverage[i] === 0 ? SUPPORT_MISSING : SUPPORT_MEASURED),
    notes: [note],
    limit: readLimit(t) ?? (sampled ? 'the top surface was built from a sample of the points, so a higher return may be missing' : null),
  };
}

/** The part of the grid round the line, copied so it can be handed to the worker. */
function windowOf(i: SightlineInputs, s: ChosenSurface): VisibilitySurface {
  const g = i.terrain.result.dtm;
  const range = (p: number, q: number, origin: number, n: number): [number, number] => [
    Math.max(0, Math.floor((Math.min(p, q) - origin) / g.cellSizeM) - 1),
    Math.min(n - 1, Math.floor((Math.max(p, q) - origin) / g.cellSizeM) + 1),
  ];
  const [c0, c1] = range(i.start[0], i.end[0], g.originH1, g.cols);
  const [r0, r1] = range(i.start[1], i.end[1], g.originH2, g.rows);
  const cols = c1 - c0 + 1;
  const rows = r1 - r0 + 1;
  const heights = new Float32Array(cols * rows);
  const support = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const from = (r + r0) * g.cols + c + c0;
      heights[r * cols + c] = s.z[from]!;
      support[r * cols + c] = g.selection && g.selection[from] !== 1 ? SUPPORT_MASKED : s.supportAt(from);
    }
  }
  return {
    cols, rows, cellSize: g.cellSizeM, originX: g.originH1 + c0 * g.cellSizeM, originY: g.originH2 + r0 * g.cellSizeM,
    horizontalToMetres: i.horizontalToMetres, verticalToMetres: i.verticalToMetres, heights, support,
  };
}

export interface SightlineRun {
  readonly sightline: Sightline;
  /** What changed since the result was made, or null while it holds. */
  readonly stale: () => string | null;
}

/** Trace the profile's line. Null when cancelled or when an input changed while it ran. */
export async function readSightline(
  scene: SightlineScene,
  id: string,
  choices: SightlineChoices,
  signal: AbortSignal,
  trace: (request: VisibilityRequest, signal: AbortSignal) => Promise<VisibilityTrace | null>,
): Promise<SightlineRun | SightlineRefusal | null> {
  const inputs = readInputs(scene, id);
  if ('refusal' in inputs) return inputs;
  if (![choices.observerOffsetM, choices.targetOffsetM].every((v) => Number.isFinite(v) && v >= 0)) return { refusal: REFUSALS.offset };
  const surfaces = new Map<SightSurface, ChosenSurface>();
  for (const name of new Set([choices.obstruction, choices.observerSurface, choices.targetSurface])) {
    const s = name === 'top' ? topSurface(inputs.terrain) : bareEarth(inputs.terrain);
    if ('refusal' in s) return s;
    surfaces.set(name, s);
  }
  const windows = new Map([...surfaces].map(([name, s]) => [name, windowOf(inputs, s)]));
  const end = (p: readonly [number, number], surface: SightSurface, offsetM: number) => ({ x: p[0], y: p[1], baseM: baseElevation(windows.get(surface)!, p[0], p[1]), offsetM });
  const start = end(inputs.start, choices.observerSurface, choices.observerOffsetM);
  const target = end(inputs.end, choices.targetSurface, choices.targetOffsetM);
  const obstruction = surfaces.get(choices.obstruction)!;
  const ends = [choices.observerSurface, choices.targetSurface];
  const result = await trace({
    surface: windows.get(choices.obstruction)!, start, end: target, surfaceLimited: obstruction.limit !== null,
    // A return left out can only raise the highest return of a cell; a ground height can move either way.
    baseMayBeLow: ends.includes('top') && surfaces.get('top')!.limit !== null,
  }, signal);
  if (!result || signal.aborted) return null;
  const stale = (): string | null => changedSince(inputs, scene, id);
  const changed = stale();
  if (changed) return { refusal: `No result: the inputs changed while the line was read. ${changed}` };
  return {
    stale,
    sightline: {
      trace: result,
      horizontalToMetres: inputs.horizontalToMetres,
      verticalToMetres: inputs.verticalToMetres,
      datum: inputs.datum ?? 0,
      onDatum: inputs.datum !== null,
      observer: { surface: choices.observerSurface, baseM: start.baseM, offsetM: start.offsetM },
      target: { surface: choices.targetSurface, baseM: target.baseM, offsetM: target.offsetM },
      obstruction: choices.obstruction,
      cellM: inputs.terrain.result.dtm.cellSizeM * inputs.horizontalToMetres,
      limit: obstruction.limit,
      endLimits: [...new Set(ends.map((name) => surfaces.get(name)!.limit))].filter((l): l is string => l !== null && l !== obstruction.limit),
      notes: [
        ...[...surfaces.values()].flatMap((s) => s.notes),
        ...(inputs.verticalAssumed ? ['the scan names no height unit, so heights are read in the horizontal unit'] : []),
      ],
    },
  };
}
