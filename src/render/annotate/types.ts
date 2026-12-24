/**
 * types.ts
 *
 * The annotation data model — the core of the inspection layer.
 *
 * Pure data: no three.js, no DOM, so it is unit-tested in Node alongside the
 * session serializer. `Annotation.localPosition` is in LOCAL (render-space)
 * coordinates — the same space the cloud's positions and `Measurement.points`
 * live in. The model carries NO transient UI state (selection, hover, draft
 * flags); those live in the controller, so a serialised annotation stays clean
 * and forward-compatible.
 */

import type { NavMode } from '../NavController';
import type { WorkOwnership } from '../../model/workOwnership';
import type { SourceRecord } from '../../model/sourceRecord';
import type { IssueDetails } from './issueWorkflow';
import type { AttachmentRef } from '../../model/annotationAttachments';
import type { TerrainFinding } from '../../terrain/inspection/findingRecord';

/** The four annotation categories — each drives a distinct marker style. */
export type AnnotationType = 'note' | 'info' | 'warning' | 'issue';

/** Every annotation type, in display order. */
export const ANNOTATION_TYPES: readonly AnnotationType[] = ['note', 'info', 'warning', 'issue'];

/** The category's name as the card and panel show it. */
export const ANNOTATION_TYPE_LABEL: Record<AnnotationType, string> = {
  note: 'Note',
  info: 'Info',
  warning: 'Warning',
  issue: 'Issue',
};

/** The title a note saved with none gets: its category and marker number, e.g. "Issue 4". */
export function defaultAnnotationTitle(type: AnnotationType, markerNumber: number): string {
  return `${ANNOTATION_TYPE_LABEL[type]} ${markerNumber}`;
}

/** A 3-component coordinate in object form. */
export interface Vec3Object {
  x: number;
  y: number;
  z: number;
}

/** A camera viewpoint rich enough to restore a saved view. */
export interface SavedCameraState {
  position: [number, number, number];
  target: [number, number, number];
  /** Navigation mode in effect when the state was captured. */
  mode?: NavMode;
  /** Vertical field of view in degrees, when it differs from the default. */
  fov?: number;
  /** Projection when the state was captured. Absent means perspective. A legacy
   *  view saved before the true orthographic camera carries no `projection` but
   *  a `fov` near 2 (the old near-ortho lens); it restores as orthographic. */
  projection?: 'perspective' | 'orthographic';
}

/** A point of interest marked on the scan. */
export interface Annotation {
  /** Stable unique identifier. */
  id: string;
  /** User-facing, editable label. */
  title: string;
  /** Optional free-text note. */
  note?: string;
  /** Category — drives the marker styling. */
  type: AnnotationType;
  /** Creation time, epoch milliseconds. */
  createdAt: number;
  /** Last-edit time, epoch milliseconds. */
  updatedAt: number;
  /**
   * Position in LOCAL (render-space) coordinates — the marker anchor.
   *
   * Anchor-persistence guarantee: `localPosition` is a world-space anchor in the
   * scan's render frame, NOT a node-relative offset or a buffer index. When a
   * streaming COPC node is refined (a coarser node is replaced by deeper
   * children covering the same volume), the annotation does not move; its
   * coordinates were captured against the cloud's coordinate system, not
   * against any particular node's mesh.
   */
  localPosition: Vec3Object;
  /**
   * Georeferenced (survey) position — the picked point's `localPosition` folded
   * with the owning cloud's source origin (`cloud.worldXYZ(index)`). Populated
   * at creation from the picked cloud, and recomputed on load from the session's
   * capture origin when a stored value is absent (see `rebaseSessionGeometry`),
   * so a deliverable report can state a real survey coordinate rather than a
   * small render-local one. Absent only when no owning cloud can be resolved.
   */
  worldPosition?: Vec3Object;
  /**
   * The cloud the point was picked on — its display name / source filename.
   *
   * A LABEL, despite the field name: it is written from the cloud's display
   * name (`annotate/pickGeoref.ts`) so a report can say which scan an
   * annotation came from. It is NOT an identity and must never be used to
   * decide ownership. Two scans routinely share a filename, and a renamed
   * layer changes this string. Ownership lives in {@link owner}, which carries
   * the layer's stable id.
   */
  layerId?: string;
  /**
   * Which layer this annotation belongs to, and which frame `localPosition` is
   * already in: the layer's own source-local frame, or the project frame (see
   * `model/workOwnership.ts`). Names the owning layer by its STABLE id, so
   * ownership survives a rename, a duplicate filename, layer reordering,
   * removal of a sibling layer, and a session round trip.
   *
   * Optional: an annotation from a session written before ownership existed
   * carries none, and `io/sessionOwnership.ts` attributes it to the anchor
   * layer with the assignment marked inferred rather than asserted.
   */
  owner?: WorkOwnership;
  /** The source this was recorded on, when reapplied to a file not confirmed to be it. */
  sourceRecord?: SourceRecord;
  /** Human-readable CRS label of the world frame (e.g. `EPSG:25830`), when known. */
  crs?: string;
  /** Camera viewpoint captured at creation, for "jump to annotation". */
  cameraState?: SavedCameraState;
  /** Optional link to a measurement by its id. */
  linkedMeasurementId?: string;
  /**
   * Inspection workflow, when this annotation is an ISSUE: severity, an
   * open/resolved status, and the date the condition was observed. See
   * `annotate/issueWorkflow.ts`, which owns the vocabulary and the helpers.
   *
   * Optional, and its absence is meaningful: an annotation saved before this
   * workflow existed carries no block and stays a plain annotation, including
   * one already categorised `type: 'issue'`. The category drives marker
   * styling; this block is what says the annotation is being tracked. Nothing
   * infers one from the other, so no saved annotation gains a severity or a
   * status it was never given.
   */
  issue?: IssueDetails;
  /**
   * Photos and PDFs attached to this annotation, as references (see
   * `model/annotationAttachments.ts`). The bytes are held for the session and carried
   * in a review package, not in the session file. Absent means none.
   */
  attachments?: AttachmentRef[];
  /**
   * The group of terrain cells this annotation was saved from. Editing the
   * annotation does not change it. Absent on every other annotation.
   */
  terrainFinding?: TerrainFinding;
}

/** Type guard for a valid {@link AnnotationType}. */
export function isAnnotationType(v: unknown): v is AnnotationType {
  return v === 'note' || v === 'info' || v === 'warning' || v === 'issue';
}

/**
 * A unique id — `crypto.randomUUID` when available, else random bytes.
 *
 * `randomUUID` needs a secure context, which a viewer served over plain http on
 * a field laptop does not have. `getRandomValues` works there, so the fallback
 * keeps full entropy instead of leaving two tabs able to mint the same id.
 */
export function freshAnnotationId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint32Array(2);
  c.getRandomValues(bytes);
  return `a_${bytes[0].toString(36).padStart(7, '0')}${bytes[1].toString(36).padStart(7, '0')}`;
}

/** A defensively cloned copy of a coordinate. */
function cloneVec3(v: Vec3Object): Vec3Object {
  return { x: v.x, y: v.y, z: v.z };
}

/** Trim a title, falling back to a default when it is empty. */
function cleanTitle(title: string): string {
  const t = title.trim();
  return t.length > 0 ? t : 'Annotation';
}

/** An empty or whitespace-only note normalises to absent. */
function cleanNote(note: string | undefined): string | undefined {
  if (note === undefined) return undefined;
  return note.trim().length > 0 ? note : undefined;
}

/** The fields a caller supplies to create an annotation; the rest are filled. */
export interface NewAnnotation {
  title: string;
  note?: string;
  type: AnnotationType;
  localPosition: Vec3Object;
  worldPosition?: Vec3Object;
  layerId?: string;
  crs?: string;
  cameraState?: SavedCameraState;
  linkedMeasurementId?: string;
  attachments?: readonly AttachmentRef[];
  terrainFinding?: TerrainFinding;
}

/**
 * Build a complete {@link Annotation} from the caller-supplied fields, filling
 * the id and the created/updated timestamps. `now` is injectable so tests are
 * deterministic.
 */
export function createAnnotation(input: NewAnnotation, now: number = Date.now()): Annotation {
  const a: Annotation = {
    id: freshAnnotationId(),
    title: cleanTitle(input.title),
    type: input.type,
    createdAt: now,
    updatedAt: now,
    localPosition: cloneVec3(input.localPosition),
  };
  const note = cleanNote(input.note);
  if (note !== undefined) a.note = note;
  if (input.worldPosition) a.worldPosition = cloneVec3(input.worldPosition);
  if (input.layerId) a.layerId = input.layerId;
  if (input.crs) a.crs = input.crs;
  if (input.cameraState) a.cameraState = input.cameraState;
  if (input.linkedMeasurementId) a.linkedMeasurementId = input.linkedMeasurementId;
  if (input.attachments && input.attachments.length > 0) a.attachments = input.attachments.map((r) => ({ ...r }));
  if (input.terrainFinding) a.terrainFinding = input.terrainFinding;
  return a;
}

/** An edit to an annotation. Only the provided fields change. */
export interface AnnotationEdit {
  title?: string;
  note?: string;
  type?: AnnotationType;
  /** A measurement id to link, or `null` to clear an existing link. */
  linkedMeasurementId?: string | null;
  /** The full attachment list after the edit; an empty list removes them all. */
  attachments?: readonly AttachmentRef[];
}

/**
 * Apply an edit to an annotation, returning a NEW annotation with a refreshed
 * `updatedAt`. The original is never mutated — which keeps the model
 * immutable, so a future undo/redo stack can simply retain old objects.
 */
export function editAnnotation(
  a: Annotation,
  edit: AnnotationEdit,
  now: number = Date.now(),
): Annotation {
  const next: Annotation = { ...a, updatedAt: now };
  if (edit.title !== undefined) {
    // A blank title is rejected — the existing title is kept rather than reset.
    const trimmed = edit.title.trim();
    if (trimmed.length > 0) next.title = trimmed;
  }
  if (edit.note !== undefined) {
    const note = cleanNote(edit.note);
    if (note !== undefined) next.note = note;
    else delete next.note;
  }
  if (edit.type !== undefined) next.type = edit.type;
  if (edit.linkedMeasurementId !== undefined) {
    if (edit.linkedMeasurementId === null) delete next.linkedMeasurementId;
    else next.linkedMeasurementId = edit.linkedMeasurementId;
  }
  if (edit.attachments !== undefined) {
    if (edit.attachments.length === 0) delete next.attachments;
    else next.attachments = [...edit.attachments];
  }
  return next;
}
