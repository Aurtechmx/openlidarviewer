/**
 * heldWorkDoc.ts: held session work as a session document.
 *
 * Work an import could not place (`pendingSessionRestore.ts`) is written as the
 * same document Save session writes: the items and the frame records they are
 * read through, with no views and no scan summary. The recovery journal stores
 * that text, and reading it back goes through the session parser like any
 * other session. Kept apart from the parser so the eager shell can write the
 * text without loading it.
 */
import type { HeldSessionWork } from '../io/sessionFrame';
import type { InspectionSession } from '../io/session';

/** The session document that carries exactly this held work. */
export function heldWorkToJson(work: HeldSessionWork): string {
  const o = work.projectOrigin;
  return JSON.stringify({
    app: 'OpenLiDARViewer',
    kind: 'measurement-session',
    version: 8,
    upAxis: work.upAxis,
    origin: [o[0], o[1], o[2]],
    unitSystem: 'metric',
    views: [],
    measurements: work.measurements,
    annotations: work.annotations,
    projectFrame: { projectOrigin: [o[0], o[1], o[2]], layers: work.layers },
  });
}

/** The held work a parsed document carries, or null when it carries none. */
export function heldWorkFromSession(session: InspectionSession): HeldSessionWork | null {
  const frame = session.projectFrame;
  if (!frame || session.measurements.length + session.annotations.length === 0) return null;
  return {
    upAxis: session.upAxis,
    projectOrigin: frame.projectOrigin,
    layers: frame.layers,
    measurements: session.measurements,
    annotations: session.annotations,
  };
}
