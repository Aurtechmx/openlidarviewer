/**
 * terrainExportDigests.ts: source-file digest and CRS origin for a terrain
 * export of `result`: the file the analysis sampled, or no single digest when
 * it combined several inputs. A newer export cancels a hash still running for
 * an older one; the export button keeps its busy text meanwhile.
 */
import { analysisCredits, analysisSourceDigest } from './exportDigests';
import { sourceDigestReady } from '../io/sourceFiles';
import { analysisInputsOf, recordAnalysisInputs } from '../io/streamedClouds';
import { exportDigests, type ExportDigests } from '../science/exportDigestRecord';
import type { CrsOriginInput } from '../science/crsOrigin';

/** The Analyse panel callbacks this reads. */
export interface TerrainDigestHost {
  getActiveScanId?: () => string | null;
  getFeatureCloud?: (scanId: string) => object | null;
  getMapContext?: () => { readonly crs?: CrsOriginInput | null } | undefined;
}

/** Resolves the record on export, for the Field Simulation packages. */
export type TerrainExportDigests = () => Promise<ExportDigests>;

let running: AbortController | null = null;

export async function terrainExportDigests(host: TerrainDigestHost, result: object): Promise<ExportDigests> {
  running?.abort();
  const abort = (running = new AbortController());
  const id = host.getActiveScanId?.() ?? null;
  const cloud = id ? host.getFeatureCloud?.(id) ?? null : null;
  const credits = analysisCredits(result, cloud);
  // Read before the hash is awaited: another scan or CRS can be active after it.
  const crs = host.getMapContext?.()?.crs ?? null;
  return exportDigests(await analysisSourceDigest(result, cloud, abort.signal), crs, undefined, credits);
}

/** Give `copy`, made from the terrain result `from`, the inputs recorded on `from`, so its exports name the same source files. */
export function withSourcesOf<T extends object>(from: object, copy: T): T {
  recordAnalysisInputs(copy, analysisInputsOf(from));
  return copy;
}

/** True when an export of the active scan would not wait for its source checksum. */
export function terrainSourceDigestReady(host: TerrainDigestHost): boolean {
  const id = host.getActiveScanId?.() ?? null;
  return sourceDigestReady(id ? host.getFeatureCloud?.(id) ?? null : null);
}
