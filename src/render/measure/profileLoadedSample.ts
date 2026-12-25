/**
 * profileLoadedSample.ts: the chart of the loaded points that a read of the
 * file stands in for, kept until that read is let go. By then the tiles behind
 * it may be gone, or another scan may lie under the line, so it is put back
 * rather than sampled again.
 */
import type { ProfileFileRead } from '../../science/profileFileRead';
import type { Measurement } from './types';

/** The fields one sampling writes. */
const SAMPLE_FIELDS = [
  'profileChart', 'profileChartResidentOnly', 'profileProvenance', 'profileWithheld', 'profileMethod', 'profileCoverageNote',
  'profileCorridorWidth', 'profileGroundPercentile',
] as const;

export function clearProfileSample(m: Measurement): void {
  for (const k of SAMPLE_FIELDS) if (k !== 'profileCorridorWidth' && k !== 'profileGroundPercentile') delete m[k];
}

export class LoadedSamples {
  /** By the read that stands in for them, so they go with it. */
  private readonly _kept = new WeakMap<ProfileFileRead, Map<string, Measurement>>();

  /** Keep the sample `m` holds, for its line as it is. */
  keep(read: ProfileFileRead, m: Measurement): void {
    const byId = this._kept.get(read) ?? new Map<string, Measurement>();
    byId.set(m.id, { ...m, points: m.points.map((p) => [p[0], p[1], p[2]]) });
    this._kept.set(read, byId);
  }

  /** Put the sample kept for `m` back; false when there is none for this line and corridor. */
  restore(read: ProfileFileRead, m: Measurement): boolean {
    const was = this._kept.get(read)?.get(m.id);
    if (!was?.profileChart || was.points.length !== m.points.length) return false;
    if (was.points.some((p, i) => p.some((v, k) => v !== m.points[i]![k]))) return false;
    const width = was.profileCorridorWidth, now = m.profileCorridorWidth;
    if (width !== undefined && now !== undefined && Math.abs(width - now) > width * 1e-9) return false;
    clearProfileSample(m);
    for (const k of SAMPLE_FIELDS) if (was[k] !== undefined) (m as unknown as Record<string, unknown>)[k] = was[k];
    return true;
  }
}
