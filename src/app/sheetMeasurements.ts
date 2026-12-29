/**
 * sheetMeasurements.ts: the measurements and annotations a map sheet may draw,
 * read from the controllers with the panel's own figures and support grade.
 *
 * Only work on the analysed scan is offered, by the ownership rule every
 * scan-specific output shares (`measurementOwnership`): the layers its points
 * were picked on, else its recorded owner. The layer that was active while it
 * was drawn does not decide. A measurement across two scans, one naming a scan
 * that is closed or that two open layers claim, and unowned work while several
 * scans are open are left off. When the run left the active scan out, the work
 * on the scans it read is offered as well ({@link resultWorkViews}).
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import type { HeldRunSources } from './classLegendRefresh';
import { annotationsOwnedByActive, ownershipOf, ownershipViewOf, type OwnershipView } from './measurementOwnership';
import { inSceneFrame, measurementInSceneFrame } from './kmlActions';
import type { SheetMeasurement } from '../export/sheetKit/sheetMeasurement';

/** Where the analysed scan is placed, for work stored in its own file frame; the sheet is drawn in the scene frame. */
const placementOf = (viewer: Viewer, view: OwnershipView): readonly [number, number, number] | null =>
  (view.activeViewerId ? viewer.layerProjectOffset?.(view.activeViewerId) ?? null : null);

/**
 * The views of the scans whose work goes with a terrain result: the scan it is
 * bound to and, when its run left that one out, the scans it read. A run that
 * read no loaded scan read the stream.
 */
export function resultWorkViews(
  viewer: Parameters<typeof ownershipViewOf>[0], stableIdFor: (viewerId: string) => string | null, { scanId, sources }: HeldRunSources,
): OwnershipView[] {
  const stream = (viewer.streamingCloud as { readonly id?: string } | null | undefined)?.id;
  const read = sources?.length === 0 && stream ? [stream] : sources ?? [];
  return (scanId !== null && read.includes(scanId) ? [scanId] : [scanId, ...read]).map((id) => ownershipViewOf(viewer, stableIdFor, id));
}

/** The annotations on the scan `view` describes, in panel order. */
export function sheetAnnotations(viewer: Viewer, view: OwnershipView): readonly Annotation[] {
  const d = placementOf(viewer, view);
  return annotationsOwnedByActive(viewer.annotate.getAnnotations(), view).own.map((a) => inSceneFrame(a, d));
}

/** Kinds drawn as a closed ring. */
const RINGS = new Set(['area', 'volume', 'lasso']);

/** The measurements on the scan `view` describes, or the one with the ID `only`. */
export function sheetMeasurements(viewer: Viewer, view: OwnershipView, only?: string): SheetMeasurement[] {
  const byId = new Map(viewer.measure.getSummaries().map((s) => [s.id, s]));
  const out: SheetMeasurement[] = [];
  const d = placementOf(viewer, view);
  for (const m of viewer.measure.getMeasurements()) {
    if (only !== undefined && m.id !== only) continue;
    if (ownershipOf(m, view).kind !== 'own') continue;
    const s = byId.get(m.id);
    if (!s || m.points.length === 0) continue;
    const notes: string[] = [];
    if (m.kind === 'volume' && s.unread) notes.push(s.unread);
    if (s.volumeBaseLevel) notes.push(s.volumeBaseLevel);
    if (s.volumeEqualAreaBase) notes.push(s.volumeEqualAreaBase);
    if (s.volumeResidentOnly) notes.push('Sampled from the streamed points loaded so far; may change as more load.');
    if (s.unitUnverified) notes.push('Unit unverified: the scan has no resolved linear unit.');
    out.push({
      name: s.name,
      kind: m.kind,
      value: s.value,
      grade: s.trust?.grade ?? null,
      support: s.trust?.caption ?? null,
      points: measurementInSceneFrame(m, d).points.map((p) => [p[0], p[1], p[2]] as const),
      closed: RINGS.has(m.kind) && (m.kind !== 'area' || m.closed === true),
      notes,
    });
  }
  return out;
}
