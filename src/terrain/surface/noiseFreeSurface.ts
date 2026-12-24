/**
 * noiseFreeSurface.ts
 *
 * What returns classed as ASPRS noise (7, 18) do to the top surface of a
 * terrain result, and the top surface and above-ground height without them.
 *
 * The DSM keeps the highest return of every cell, noise included. The terrain
 * run also builds the same grid without noise when it read any
 * (`surface.obstructionGrid`). This module compares the two and states why it
 * cannot when that grid is missing or no point read has a class that sets
 * noise apart: an unavailable answer carries a reason and is never a count of 0.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import type { SurfacePolicy } from '../export/surfacePolicyRecord';
import type { ClassOrigin } from '../../model/PointCloud';
import { heightAboveGround, type CanopyHeight, type SurfaceGrid, type SurfaceSampleBasis } from './buildDsm';

/** The parts of an analysis result this module reads. A restored result may lack any optional one. */
export interface NoiseSurfaceInput {
  readonly dtm: {
    readonly z: Float32Array;
    readonly coverage: Uint8Array;
    readonly cols: number;
    readonly rows: number;
    readonly cellSizeM: number;
    readonly originH1: number;
    readonly originH2: number;
  };
  /** Null when the run read no aligned classes. */
  readonly unclassifiedFraction?: number | null;
  readonly surface?: {
    readonly dsmGrid?: SurfaceGrid | null;
    readonly obstructionGrid?: SurfaceGrid | null;
    readonly obstructionBasis?: Pick<SurfaceSampleBasis, 'noiseExcluded' | 'highNoiseExcluded' | 'pointsRead' | 'noClassReturns'> | null;
    readonly canopy: CanopyHeight;
  };
}

/** Why the surface without noise is not available. */
export type NoiseSurfaceGap = 'no-classes' | 'partly-classified' | 'not-classified' | 'not-recorded' | 'grid-missing' | 'grid-mismatch';

export const NOISE_SURFACE_GAP_TEXT: Readonly<Record<NoiseSurfaceGap, string>> = {
  'no-classes': 'The points read have no classes, so noise cannot be told apart.',
  'partly-classified': 'Some points read have no class, so noise among them cannot be told apart.',
  'not-classified': 'No point read has a class other than 0 or 1, so noise cannot be told apart.',
  'not-recorded': 'This result does not record whether noise returns were read. Run the analysis again.',
  'grid-missing': 'This result holds no surface without noise. Run the analysis again.',
  'grid-mismatch': 'The surface without noise is not on the terrain grid. Run the analysis again.',
};

interface NoiseUnavailable {
  readonly available: false;
  readonly gap: NoiseSurfaceGap;
  /** Noise returns read, or null when that is not known. */
  readonly noiseReturns: number | null;
}

interface NoiseCounts {
  readonly available: true;
  /** Returns classed as noise the run read. */
  readonly noiseReturns: number;
  /** Of those, the returns of class 18. Null when not recorded. */
  readonly highNoiseReturns: number | null;
  /** Returns read with no class, which may hold noise. Null when not recorded. */
  readonly noClassReturns: number | null;
  /** DSM cells whose top differs without noise, noise-only cells included. */
  readonly cellsChanged: number;
  /** DSM cells that hold only noise returns. */
  readonly noiseOnlyCells: number;
  /** The top surface without noise. */
  readonly dsm: SurfaceGrid;
}

export type NoiseEffect = NoiseCounts | NoiseUnavailable;
/** {@link NoiseEffect} with the above-ground height of the surface without noise. */
export type NoiseFreeSurface = (NoiseCounts & {
  readonly canopy: CanopyHeight;
  /** Cells whose above-ground height differs without noise. A DSM cell with no terrain estimate has none. */
  readonly heightCellsChanged: number;
}) | NoiseUnavailable;

/** Whether a surface grid sits on the terrain grid, cell for cell. */
function onTerrainGrid(g: SurfaceGrid, dtm: NoiseSurfaceInput['dtm']): boolean {
  const n = dtm.cols * dtm.rows;
  return g.cols === dtm.cols && g.rows === dtm.rows && g.cellSizeM === dtm.cellSizeM
    && g.originH1 === dtm.originH1 && g.originH2 === dtm.originH2
    && g.z.length === n && g.coverage.length === n && dtm.z.length === n && dtm.coverage.length === n;
}

/**
 * Why a run that read no noise cannot say there was none, or null when it can.
 * Classes 0 and 1 are unclassified, so a scan of those alone names no noise.
 */
function classGap(unclassifiedFraction: number | null | undefined, basis: { readonly pointsRead?: number | null; readonly noClassReturns?: number }): NoiseSurfaceGap | null {
  if (unclassifiedFraction === null) return 'no-classes';
  const { pointsRead: n, noClassReturns: none } = basis;
  if (unclassifiedFraction === undefined || typeof n !== 'number' || typeof none !== 'number') return 'not-recorded';
  if (none >= n) return 'no-classes';
  return Math.round(unclassifiedFraction * n) + none >= n ? 'not-classified' : null;
}

/** The noise returns a result read and the DSM cells they change, or why that is not known. */
export function noiseEffect(result: NoiseSurfaceInput): NoiseEffect {
  const s = result.surface;
  const read = s?.obstructionBasis?.noiseExcluded;
  const known = typeof read === 'number' && Number.isFinite(read) && read >= 0;
  if (!s || !known) return { available: false, gap: 'not-recorded', noiseReturns: null };
  const unclassed = read === 0 ? classGap(result.unclassifiedFraction, s.obstructionBasis!) : null;
  if (unclassed) return { available: false, gap: unclassed, noiseReturns: null };
  const gap = (g: NoiseSurfaceGap): NoiseUnavailable => ({ available: false, gap: g, noiseReturns: read });
  const all = s.dsmGrid;
  const free = read > 0 ? s.obstructionGrid : all;
  if (!all || !free) return gap('grid-missing');
  if (!onTerrainGrid(all, result.dtm) || !onTerrainGrid(free, result.dtm)) return gap('grid-mismatch');
  let cellsChanged = 0;
  let noiseOnlyCells = 0;
  if (free !== all) {
    for (let i = 0; i < all.z.length; i++) {
      if (all.coverage[i] === 0) continue;
      if (free.coverage[i] === 0) noiseOnlyCells++;
      else if (free.z[i] === all.z[i]) continue;
      cellsChanged++;
    }
  }
  return { available: true, noiseReturns: read, highNoiseReturns: s.obstructionBasis!.highNoiseExcluded ?? null, noClassReturns: s.obstructionBasis!.noClassReturns ?? null, cellsChanged, noiseOnlyCells, dsm: free };
}

/** {@link noiseEffect}, with the above-ground height of the surface without noise. */
export function noiseFreeSurface(result: NoiseSurfaceInput): NoiseFreeSurface {
  const e = noiseEffect(result);
  if (!e.available) return e;
  const all = result.surface!.canopy;
  if (e.cellsChanged === 0) return { ...e, canopy: all, heightCellsChanged: 0 };
  const canopy = heightAboveGround(e.dsm, result.dtm.z, result.dtm.coverage);
  let heightCellsChanged = 0;
  for (let i = 0; i < canopy.heightM.length; i++) {
    const a = all.heightM[i];
    const b = canopy.heightM[i];
    if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) heightCellsChanged++;
  }
  return { ...e, canopy, heightCellsChanged };
}

/**
 * Why the DSM and CHM cannot be written without noise, or null when they can.
 * Every point read needs a class: one with none may be noise.
 */
export function noiseLeaveOutGap(e: NoiseEffect | NoiseFreeSurface): NoiseSurfaceGap | null {
  if (!e.available) return e.gap;
  if (e.noClassReturns === null || e.highNoiseReturns === null) return 'not-recorded';
  return e.noClassReturns > 0 ? 'partly-classified' : null;
}

/** What to say of the classes when they are not the file's own, or ''. */
export const CLASS_ORIGIN_TEXT: Readonly<Record<ClassOrigin, string>> = {
  source: '',
  edited: 'The classes were edited in OpenLiDARViewer.',
  derived: 'The classes were worked out by OpenLiDARViewer, not read from the file.',
  mixed: 'The scans read together have classes of different origins.',
  unknown: 'Where the classes came from is not known.',
};

/** The GeoTIFF items a DSM or CHM written without noise carries. */
export function noiseLeftOutMetadata(e: NoiseCounts): Array<{ readonly name: string; readonly value: string }> {
  return [{ name: 'SURFACE_POLICY', value: 'exclude-noise-7-18' satisfies SurfacePolicy }, {
    name: 'SURFACE_RETURNS',
    value: `returns classed as noise (7, 18) left out: ${e.noiseReturns}; DSM cells changed: ${e.cellsChanged}; NoData cells that held only noise: ${e.noiseOnlyCells}`,
  }];
}

/** README lines on noise in the DSM and CHM. Empty when no noise was read and none was asked to be left out. */
export function noiseReadmeLines(e: NoiseEffect, leftOut: boolean, classOrigin: ClassOrigin | null = null): string[] {
  const pad = ' '.repeat(17);
  const head = '  Noise          ';
  const noClass = e.available && e.noClassReturns ? [`${pad}Returns read with no class, which may hold noise: ${e.noClassReturns}`] : [];
  if (leftOut && e.available) {
    return [
      `${head}returns classed as noise (7, 18) left out of the DSM and CHM: ${e.noiseReturns}`,
      `${pad}Class 7: ${e.noiseReturns - (e.highNoiseReturns ?? 0)}. Class 18: ${e.highNoiseReturns ?? 0}.`,
      `${pad}${classOrigin ? CLASS_ORIGIN_TEXT[classOrigin] || 'The classes are those of the source file.' : CLASS_ORIGIN_TEXT.unknown}`,
      `${pad}DSM cells changed: ${e.cellsChanged}`,
      `${pad}Of those, cells that held only noise and are NoData: ${e.noiseOnlyCells}`,
      `${pad}CHM is the height above ground: buildings count as well as plants.`,
      `${pad}Every other raster here is the same with or without this option.`,
      ...(e.cellsChanged > 0
        ? [`${pad}The registered DSM and CHM studies read every return, so they do`, `${pad}not cover these two.`]
        : [`${pad}The DSM and CHM values equal those of the package with every`, `${pad}return.`]),
      `${pad}The DSM and CHM GeoTIFFs carry the metadata item`,
      `${pad}SURFACE_RETURNS; one without it keeps every return read.`,
      `${pad}surface-policy.json holds these figures for software to read.`,
    ];
  }
  if (!e.noiseReturns) return [];
  return [
    `${head}returns classed as noise (7, 18) read: ${e.noiseReturns}`,
    `${pad}The DSM and CHM do not leave them out.`,
    ...(e.available
      ? [
          `${pad}DSM cells changed by them: ${e.cellsChanged}`,
          ...(e.noiseOnlyCells > 0 ? [`${pad}DSM cells that hold only noise: ${e.noiseOnlyCells}`] : []),
        ]
      : [`${pad}DSM cells changed by them: not known. ${NOISE_SURFACE_GAP_TEXT[e.gap]}`]),
    ...noClass,
  ];
}

/** The DEM package's ZIP name. A package without noise returns in its DSM and CHM has its own. */
export function demZipName(basename: string, policy: SurfacePolicy): string {
  return `${basename}-dem${policy === 'exclude-noise-7-18' ? '-noise-excluded' : ''}.zip`;
}
