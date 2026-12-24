/**
 * topSurface.ts
 *
 * The measured top surface (DSM) independent of the bare-earth terrain: the
 * rasters the DEM package writes and what its README says of them.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import type { SurfaceGrid } from './buildDsm';

/** The grid a DEM package writes as its DSM, and whether it was measured. */
export interface PackageDsm {
  readonly z: ArrayLike<number>;
  readonly coverage: Uint8Array;
  /** 'reconstructed' = DTM plus canopy height, from a result saved without its top surface. */
  readonly source: 'measured' | 'reconstructed';
}

/**
 * The stored top surface with its own coverage, or, for a result saved without
 * one, DTM plus canopy height wherever both exist.
 */
export function packageDsm(
  dsm: Pick<SurfaceGrid, 'z' | 'coverage'> | null | undefined,
  dtmZ: ArrayLike<number>,
  dtmCoverage: ArrayLike<number>,
  canopyHeight: ArrayLike<number>,
): PackageDsm {
  const n = dtmZ.length;
  if (dsm && dsm.z.length === n && dsm.coverage.length === n) {
    const coverage = new Uint8Array(n);
    for (let i = 0; i < n; i++) coverage[i] = dsm.coverage[i] !== 0 && Number.isFinite(dsm.z[i]) ? 1 : 0;
    return { z: dsm.z, coverage, source: 'measured' };
  }
  const z = new Float32Array(n);
  const coverage = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (dtmCoverage[i] === 0 || !Number.isFinite(dtmZ[i]) || !Number.isFinite(canopyHeight[i])) continue;
    z[i] = dtmZ[i] + canopyHeight[i];
    coverage[i] = 1;
  }
  return { z, coverage, source: 'reconstructed' };
}

/** 1 where the canopy height is defined. */
export function canopyMask(canopyHeight: ArrayLike<number>): Uint8Array {
  return Uint8Array.from(canopyHeight, (h) => (Number.isFinite(h) ? 1 : 0));
}

/** How many covered cells hold a top below the terrain estimate: the CHM writes 0 there. */
export function topsBelowTerrain(dsm: PackageDsm, dtmZ: ArrayLike<number>, dtmCoverage: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < dtmZ.length; i++) if (dsm.coverage[i] === 1 && dtmCoverage[i] !== 0 && dsm.z[i] < dtmZ[i]) n++;
  return n;
}

/** README lines on what the DSM and CHM hold. */
export function dsmReadmeLines(s: { readonly source: PackageDsm['source']; readonly belowTerrain: number; readonly withoutTerrain: number; readonly noiseLeftOut?: boolean }): string[] {
  return s.source === 'measured'
    ? [
        s.noiseLeftOut
          ? `  DSM            highest return not classed as noise (7, 18) in each cell, with its own NoData cells`
          : `  DSM            highest return read in each cell, with its own NoData cells`,
        ...(s.withoutTerrain > 0 ? [`                 DSM cells with no terrain estimate and no CHM: ${s.withoutTerrain}`] : []),
        ...(s.belowTerrain > 0 ? [`                 DSM cells below the terrain estimate, where CHM is 0: ${s.belowTerrain}`] : []),
      ]
    : [
        `  DSM            reconstructed as DTM + CHM: this result was saved without its`,
        `                 measured top surface. Tops with no terrain estimate are absent.`,
      ];
}
