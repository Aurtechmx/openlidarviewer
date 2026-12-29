/**
 * sessionMatchedScan.ts: the open scan a session is matched against.
 *
 * It is the scan the session's summary names. The streamed scan is tried
 * first, else the active layer. When that one is another scan, the session
 * goes on the open layer that is its own, whichever layer is active. When its
 * file is open more than once, that is the active copy, else the first opened.
 */
import type { DeclaredSpatialFacts, ScanFacts, ScanMatch, SessionScanSummary } from '../io/session';
import type { CrsInfo } from '../io/crs';
import { knownSourceSha256 } from '../io/sourceFiles';
import { sameScanFile } from '../io/sourceFingerprint';
import type { PointCloud } from '../model/PointCloud';
import type { Viewer } from '../render/Viewer';
import { declaredSpatialFromStatic, declaredSpatialFromStreaming, scanFactsFromStatic, scanFactsFromStreaming } from './sessionScanFacts';

/** An open scan, as a session import reads it. */
export interface OpenScan {
  /** The layer, or null for the streamed scan. */
  readonly cloud: PointCloud | null;
  readonly viewerId: string | null;
  /** Its stable layer id; null for the streamed scan and for a layer with no proven identity. */
  readonly layerId: string | null;
  /** Whether it is the scan tried first: the streamed scan while one is open, else the active layer. */
  readonly primary: boolean;
  readonly facts: ScanFacts;
  readonly declared: DeclaredSpatialFacts;
  readonly crs: CrsInfo | undefined;
}

export interface MatchedScan {
  readonly scan: OpenScan;
  readonly match: ScanMatch;
  /** Why the open scan of the session's file name is not used, when one is open. */
  readonly named: 'other-file' | 'copies' | 'inactive' | null;
  /** The name that scan is open under, and how many open scans have the session's file name. */
  readonly openName?: string;
  readonly namesakes: number;
}

/**
 * A match raised to a strong one when the open scan is the same file read at
 * another density: its name, point count and sampled content are the saved
 * ones. With the saved EPSG code too (`sameScanFile`) its extents and its
 * origin can differ by any amount, since a sample can lack the lowest point an
 * origin is taken from, and the import moves the work by the difference.
 * Without it the extents have to agree loosely and the origin has to be the
 * saved one. `drawnFrom` is the origin the open scan is drawn from, which the
 * facts of a streamed scan do not state.
 */
export function sameFileMatch(match: ScanMatch, summary: SessionScanSummary | undefined, facts: ScanFacts, origin: readonly [number, number, number] | null | undefined, drawnFrom: readonly number[] | undefined = facts.origin): ScanMatch {
  if (!summary || !origin || !drawnFrom) return match;
  const near = match.verdict === 'partial' && !!summary.contentFingerprint && summary.contentFingerprint === facts.contentFingerprint
    && summary.fileName === facts.fileName && summary.sourcePoints === facts.sourcePoints && origin.every((c, i) => c === drawnFrom[i]);
  return near || sameScanFile(summary, facts) ? { ...match, verdict: 'strong' } : match;
}

export interface OpenScanDeps {
  getActiveScanId(): string | null;
  getActiveCloud(): PointCloud | null;
  layerStableId?(viewerId: string): string | null;
  layerOrigin?(layerId: string): readonly [number, number, number] | null;
}

/** Whether the scans are copies of one file: one sampled content, and no two whole-file SHA-256 that differ. */
const oneFile = (scans: readonly MatchedScan[]): boolean => {
  const [first] = scans.map((o) => o.scan.facts.contentFingerprint);
  const digests = scans.flatMap((o) => knownSourceSha256(o.scan.cloud)?.toLowerCase() ?? []);
  return !!first && scans.every((o) => o.scan.facts.contentFingerprint === first) && new Set(digests).size < 2;
};

/**
 * The open scan `judge` matches the session to, or null with none open.
 * `fileName` is the name its summary gives.
 */
export function matchedScanOf(
  viewer: Pick<Viewer, 'streamingCloud' | 'clouds' | 'getCloud'>,
  deps: OpenScanDeps,
  judge: (facts: ScanFacts) => ScanMatch,
  fileName: string | undefined,
  /** The open layer the session's own record of that scan maps to, null when its records map only other scans, absent when they map none. */
  summaryLayer?: string | null,
): MatchedScan | null {
  const stream = viewer.streamingCloud;
  const activeId = deps.getActiveScanId();
  const layer = (viewerId: string | null, cloud: PointCloud): OpenScan => ({
    cloud, viewerId, layerId: viewerId === null ? null : deps.layerStableId?.(viewerId) ?? null, primary: !stream && viewerId === activeId,
    facts: scanFactsFromStatic(cloud), declared: declaredSpatialFromStatic(cloud), crs: cloud.metadata?.crs ?? undefined,
  });
  const activeCloud = deps.getActiveCloud();
  const active = activeCloud ? layer(activeId, activeCloud) : null;
  const layers = viewer.clouds().flatMap((id) => {
    if (id === activeId) return active ? [active] : [];
    const cloud = viewer.getCloud(id);
    return cloud ? [layer(id, cloud)] : [];
  });
  const primary: OpenScan | null = stream
    ? { cloud: null, viewerId: null, layerId: null, primary: true, facts: scanFactsFromStreaming(stream), declared: declaredSpatialFromStreaming(stream), crs: stream.crs() ?? undefined }
    : active;
  if (!primary) return null;
  const used = (scan: OpenScan, match = judge(scan.facts)): MatchedScan => ({ scan, match, named: null, namesakes: 0 });
  const own = typeof summaryLayer !== 'string' ? undefined : layers.find((l) => l.layerId === summaryLayer);
  // A record maps on the file's content, name, count and frame, at any density.
  if (own) return used(own, { ...judge(own.facts), verdict: 'strong' });
  const first = used(primary);
  if (first.match.verdict === 'strong' || summaryLayer !== undefined) return first;
  const others = layers.filter((l) => l !== primary).map((l) => used(l));
  const isActive = (o: MatchedScan): boolean => o.scan.viewerId === activeId;
  const strong = others.filter((o) => o.match.verdict === 'strong');
  const best = strong.find(isActive)
    ?? (strong.length === 1 || oneFile(strong) ? strong.find((o) => o.scan.layerId !== null && !!deps.layerOrigin?.(o.scan.layerId)) : undefined);
  if (best) return best;
  if (first.match.verdict !== 'conflict') return first;
  const maybe = others.find((o) => isActive(o) && o.match.verdict === 'partial');
  if (maybe) return maybe;
  const want = fileName?.toLowerCase();
  const namesakes = [first, ...others].filter((o) => want !== undefined && o.scan.facts.fileName?.toLowerCase() === want);
  const inactive = strong[0] ?? namesakes.find((o) => o.match.verdict !== 'conflict');
  const named = strong.length > 1 ? 'copies' : inactive ? 'inactive' : namesakes.length > 0 ? 'other-file' : null;
  return { ...first, named, openName: inactive?.scan.facts.fileName, namesakes: namesakes.length };
}
