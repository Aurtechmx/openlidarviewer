/**
 * sessionFileRead.ts: the record of a corridor read from its file, as a session
 * keeps it. History only: the returns themselves are never saved.
 */
import type { ProfileFileRead } from '../science/profileFileRead';

/** A record as a session file holds it, or undefined when a field is missing or impossible. */
export function parseFileRead(raw: unknown): ProfileFileRead | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const n = (k: string): number => (Number.isSafeInteger(r[k]) && (r[k] as number) >= 0 ? (r[k] as number) : Number.NaN);
  const out = { nodes: n('nodes'), tested: n('tested'), inCorridor: n('inCorridor'), withheld: n('withheld') };
  if (Object.values(out).some(Number.isNaN) || out.withheld > out.inCorridor || out.inCorridor > out.tested) return undefined;
  if (typeof r.readAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(r.readAt) || Number.isNaN(Date.parse(r.readAt))) return undefined;
  if (typeof r.sourceName !== 'string') return undefined;
  return { readAt: r.readAt, sourceName: r.sourceName.slice(0, 300), ...out };
}
