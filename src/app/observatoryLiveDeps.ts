/**
 * observatoryLiveDeps.ts — the live app's Observatory runner dependencies,
 * kept out of `main.ts` and free of runtime imports so the entry chunk does
 * not pull the Observatory pipeline in.
 */
import type { ObservatoryCloudInput } from './observatoryFromCloud';
import type { ObservatoryRunnerDeps } from './observatoryRunner';
import type { CrsOriginInput } from '../science/crsOrigin';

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

export interface ObservatoryLiveCrs {
  crsRevision(): number;
  context(): { readonly linearUnitToMetres: number; readonly linearUnitKnown: boolean; readonly horizontalMetricRefused?: boolean };
  /** The resolved CRS, read for export provenance (where the CRS came from). */
  current?(): CrsOriginInput | null;
}

/** Metres per source unit, or null when the unit is unknown or the frame's X and Y are not ground metres. */
export function observatoryMetresPerUnit(crs: ObservatoryLiveCrs): number | null {
  const ctx = crs.context();
  return ctx.linearUnitKnown && !ctx.horizontalMetricRefused ? ctx.linearUnitToMetres : null;
}

export function observatoryLiveDeps(
  scans: ObservatoryLiveScans,
  crs: ObservatoryLiveCrs,
  buildTag: string,
  /** The voxel edge chosen in the panel, in source units; omitted, null, zero, negative or non-finite all leave the runner's own default in place. */
  getVoxelEdge?: () => number | null,
): ObservatoryRunnerDeps {
  return {
    getActiveCloud: () => scans.activeCloud(),
    getDatasetId: () => scans.activeId,
    getCrsRevision: () => crs.crsRevision(),
    getCrs: () => crs.current?.() ?? null,
    buildOptions: () => {
      const chosen = getVoxelEdge?.() ?? null;
      const voxelEdge = chosen !== null && Number.isFinite(chosen) && chosen > 0 ? chosen : undefined;
      return {
        filename: baseName(scans.activeCloud()?.name),
        metresPerUnit: observatoryMetresPerUnit(crs),
        buildTag,
        ...(voxelEdge !== undefined ? { voxelEdge } : {}),
      };
    },
  };
}
