/**
 * heldForm.ts: the work on a scan that leaves the scene, in the form it is held in.
 *
 * Held work (`pendingSessionRestore.ts`) is work whose scan is not open. Each
 * item names the record of its scan and is local to the origin of that scan's
 * file, so it can be placed where it was once the file opens again. The work on
 * the preview of a large LAS or LAZ takes this form when the preview ends
 * (`previewWork.ts`), and the work on a loaded layer when that layer is removed
 * (`layerLeaves.ts`). Every move is a float64 shift, so the survey coordinates
 * stay.
 */
import type { SavedView } from '../io/session';
import { recordBase, shiftAnnotation, shiftMeasurement, shiftSavedView, type HeldSessionWork, type HeldView, type SessionLayerRecord } from '../io/sessionFrame';
import type { WorkOwnership } from '../model/workOwnership';
import type { AnnotationController } from '../render/annotate/AnnotationController';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import type { StoredView } from './appContext';
import { ownerIdsOf } from './measurementOwnership';
import { countedWork, heldSessionWork, type WorkCounts } from './pendingSessionRestore';

type Vec3 = readonly [number, number, number];

/** A scan whose work leaves the scene: its record, and the scene origin that work is local to. */
export interface LeavingScan {
  readonly record: SessionLayerRecord;
  readonly origin: Vec3;
}

/** The work that leaves the scene together. */
export interface LeavingWork {
  readonly measurements: readonly Measurement[];
  readonly annotations: readonly Annotation[];
  readonly views: readonly StoredView[];
}

const between = (from: Vec3, to: Vec3): Vec3 => [from[0] - to[0], from[1] - to[1], from[2] - to[2]];

/** A listed view as a session file keeps it, in the scene coordinates it has. */
export const savedForm = (v: StoredView): SavedView => ({ name: v.name, camera: v.pose, ...(v.state ?? {}), ...(v.importedFrom ? { importedFrom: v.importedFrom } : {}) });

/**
 * `work` in the form it is held in, or null when there is none. Changes nothing.
 *
 * `scans` holds each scan the work is on, by the id the work names it with.
 * Work that names no scan is on the one under `''`. A record is held with no
 * placement, since the work under it is local to the origin of its file.
 */
export function heldForm({ measurements, annotations, views }: LeavingWork, scans: ReadonlyMap<string, LeavingScan>): HeldSessionWork | null {
  if (measurements.length + annotations.length + views.length === 0) return null;
  const layers = new Map<string, SessionLayerRecord>();
  const use = (r: SessionLayerRecord): string => {
    if (!layers.has(r.layerId)) layers.set(r.layerId, { ...r, sourceToProject: [0, 0, 0] });
    return r.layerId;
  };
  const placeOf = (x: Measurement | Annotation) => {
    const ids = [...new Set(ownerIdsOf(x))];
    const on = (ids.length > 0 ? ids : ['']).map((id) => scans.get(id)!);
    // Work on several scans stays when one of them is drawn from another origin, so it is local to the origin of one that closed before.
    const { record, origin } = on.find((s) => s !== scans.get('')) ?? on[0]!;
    const owner: WorkOwnership = { layerId: use(record), frame: 'source-local' };
    return { d: between(origin, record.sourceOrigin), up: record.upAxis === 'y' ? 'y' as const : 'z' as const, owner, named: on.map((s) => use(s.record)) };
  };
  const held = {
    measurements: measurements.map((m): Measurement => {
      const { d, up, owner, named } = placeOf(m);
      const { pickLayers: _picks, ...rest } = m;
      const axis = m.derivedUpAxis ?? up;
      return {
        ...shiftMeasurement(rest, d, axis),
        // The axis its heights run along, so a record joined to work of another up axis is still moved along its own.
        ...(m.profileChart || m.volume ? { derivedUpAxis: axis } : {}),
        owner,
        ...(named.length > 1 ? { pickLayers: named } : {}),
      };
    }),
    annotations: annotations.map((a): Annotation => {
      const { d, owner } = placeOf(a);
      return { ...shiftAnnotation(a, d), owner };
    }),
    views: views.map((v): HeldView => {
      const on = scans.get(v.scan?.layerId ?? '')!;
      const layerId = use(on.record);
      const box = v.state?.clip ? v.clipScans?.[0] : undefined;
      const other = box && scans.get(box.layerId) !== on ? box : undefined;
      const { clip: _clip, ...bare } = savedForm(v);
      const d = between(v.scan ? recordBase(v.scan) : on.origin, on.record.sourceOrigin);
      // A clip box on a layer with no proven identity has no record to be read through.
      const view = shiftSavedView(v.clipScans?.length === 0 ? bare : savedForm(v), d, other ? between(recordBase(other), other.sourceOrigin) : d);
      return { layerId, view: other ? { ...view, clipLayerId: use(other) } : view };
    }),
  };
  const [first] = layers.values();
  return { upAxis: first!.upAxis === 'y' ? 'y' : 'z', projectOrigin: first!.sourceOrigin, layers: [...layers.values()], ...held };
}

/** Keep the bytes of files attached to held annotations, and to those in `out`, when the scene is cleared. */
export function keepAttachments(annotate: Pick<AnnotationController, 'heldAttachments'>, out: readonly Annotation[] = []): void {
  annotate.heldAttachments = () => [...out, ...(heldSessionWork()?.annotations ?? [])].flatMap((a) => a.attachments ?? []);
}

/** Said when a file was still being read into an annotation card that was saved. */
export const FILE_LEFT_OUT = 'A file still being attached was left out.';

/** What is kept of the work that left the scene, and what puts it back. `where` says where it is, as "on “site.las”", on how many `files`. */
export function keptSentence(n: WorkCounts, where: string, files = 1): string {
  const one = n.measurements + n.annotations + n.views === 1, it = one ? 'it' : 'them';
  return `${countedWork(n.measurements, n.annotations, n.views)} ${where} ${one ? 'is' : 'are'} kept. `
    + `Open ${files === 1 ? `the file again to put ${it}` : 'each file again to put its work'} back; you may be asked to confirm that it is the same file. `
    + `Save session writes ${it} to a file, except while a streamed scan is the only one open.`;
}
