/**
 * heldWorkDoc.ts: held session work as a session document.
 *
 * Work an import could not place (`pendingSessionRestore.ts`) is written as the
 * same document Save session writes: the items and the frame records they are
 * read through, with no scan summary. A held view names its scan and stays local
 * to that scan's file origin. The recovery journal stores that text, and reading
 * it back goes through the session parser like any other session. Kept apart
 * from the parser so the eager shell can write the text without loading it.
 */
import type { HeldSessionWork, HeldView } from '../io/sessionFrame';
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
    views: (work.views ?? []).map(({ layerId, view: { importedFrom: _files, ...view } }) => ({ ...view, layerId })),
    measurements: work.measurements,
    annotations: work.annotations,
    projectFrame: { projectOrigin: [o[0], o[1], o[2]], layers: work.layers },
  });
}

/** The held work a parsed document carries, or null when it carries none. */
export function heldWorkFromSession(session: InspectionSession): HeldSessionWork | null {
  const frame = session.projectFrame;
  if (!frame) return null;
  const known = new Set(frame.layers.map((l) => l.layerId));
  const views = session.views.flatMap(({ layerId, ...view }): HeldView[] => (layerId && known.has(layerId) ? [{ layerId, view }] : []));
  if (session.measurements.length + session.annotations.length + views.length === 0) return null;
  return {
    upAxis: session.upAxis,
    projectOrigin: frame.projectOrigin,
    layers: frame.layers,
    measurements: session.measurements,
    annotations: session.annotations,
    ...(views.length > 0 ? { views } : {}),
  };
}
