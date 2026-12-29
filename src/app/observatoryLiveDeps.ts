/**
 * observatoryLiveDeps.ts — the live app's Observatory runner dependencies,
 * kept out of `main.ts` and free of Observatory runtime imports so the entry
 * chunk does not pull the pipeline in.
 */
import type { ObservatoryCloudInput } from './observatoryFromCloud';
import type { ObservatoryRunnerDeps } from './observatoryRunner';
import type { CrsOriginInput } from '../science/crsOrigin';
import type { Viewer } from '../render/Viewer';
import { drawnFrom } from './sceneFollow';
import { groundMetresPermitted, mercatorGridOfContext, type SpatialContext } from '../geo/SpatialContext';

/** The file name's last path segment: a run record never carries a directory. */
function baseName(name: string | undefined): string | null {
  const base = name?.split(/[\\/]/).pop() ?? '';
  return base === '' ? null : base;
}

/**
 * The live app's runner dependencies: the active scan, its base file name, and
 * the resolved CRS's metres per linear unit (null when the unit is not known,
 * so planning distances stay in source units, OB-INV-10).
 */
export interface ObservatoryLiveScans {
  activeCloud(): (ObservatoryCloudInput & { readonly name?: string }) | null;
  readonly activeId: string | null;
}

/** The open layers and where each is drawn. */
export type ObservatoryScene = Pick<Viewer, 'getCloud' | 'layerProjectOffset'>;

export interface ObservatoryLiveCrs {
  crsRevision(): number;
  context(): SpatialContext;
  /** The resolved CRS, read for export provenance (where the CRS came from). */
  current?(): CrsOriginInput | null;
}

/** Metres per source unit, or null when the unit is unknown or the frame's X and Y are not ground metres. */
export function observatoryMetresPerUnit(crs: ObservatoryLiveCrs): number | null {
  const ctx = crs.context();
  return groundMetresPermitted(ctx) ? ctx.linearUnitToMetres : null;
}

/** Why a frame with a known unit gives no metres, for the run record; undefined when it gives them or its unit is unknown. */
export function observatoryMetresWithheld(crs: ObservatoryLiveCrs): string | undefined {
  const ctx = crs.context();
  const grid = mercatorGridOfContext(ctx);
  if (grid !== null) return `${grid} grid units are not ground metres`;
  return ctx.kind === 'geocentric' ? 'a geocentric frame has no ground plane' : undefined;
}

export function observatoryLiveDeps(
  scans: ObservatoryLiveScans,
  crs: ObservatoryLiveCrs,
  buildTag: string,
  /** The voxel edge chosen in the panel, in source units; omitted, null, zero, negative or non-finite all leave the runner's own default in place. */
  getVoxelEdge?: () => number | null,
  scene?: () => ObservatoryScene,
): ObservatoryRunnerDeps {
  return {
    ...(scene ? { sceneOriginOf: (id: string) => drawnFrom(scene(), id) } : {}),
    getActiveCloud: () => scans.activeCloud(),
    getDatasetId: () => scans.activeId,
    getCrsRevision: () => crs.crsRevision(),
    getCrs: () => crs.current?.() ?? null,
    buildOptions: () => {
      const chosen = getVoxelEdge?.() ?? null;
      const voxelEdge = chosen !== null && Number.isFinite(chosen) && chosen > 0 ? chosen : undefined;
      const metresWithheld = observatoryMetresWithheld(crs);
      return {
        filename: baseName(scans.activeCloud()?.name),
        metresPerUnit: observatoryMetresPerUnit(crs),
        ...(metresWithheld !== undefined ? { metresWithheld } : {}),
        buildTag,
        ...(voxelEdge !== undefined ? { voxelEdge } : {}),
      };
    },
  };
}
