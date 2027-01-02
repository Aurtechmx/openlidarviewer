/**
 * AnnotationController.ts
 *
 * Orchestrates the annotation layer — owns the annotation list, the current
 * selection, and the active-tool state; delegates marker drawing to
 * `AnnotationOverlay`. It is the single source of truth for annotation state;
 * the panel and the overlay are views of it. Mirrors `MeasureController`.
 *
 * Browser-bound (DOM); the pure data model it relies on is `annotate/types.ts`.
 */

import { RELOAD_ADVICE } from '../../io/loadErrors';
import type * as THREE from 'three/webgpu';
import type {
  Annotation,
  AnnotationEdit,
  AnnotationType,
  NewAnnotation,
  SavedCameraState,
  Vec3Object,
} from './types';
import { createAnnotation, defaultAnnotationTitle, editAnnotation } from './types';
import type { IssueDetails, IssueInput, IssueStatus } from './issueWorkflow';
// Aliased because the controller exposes a method of the same name: the import
// is the model's pure transform, the method is the list-owning write around it.
import { attachIssue, setIssueStatus as applyIssueStatus } from './issueWorkflow';
import type { WorkOwnership } from '../../model/workOwnership';
import type { AnnotationGeoref } from './pickGeoref';
import { AnnotationOverlay } from './AnnotationOverlay';
import type { AnnotationEditor } from '../../ui/AnnotationEditor';
import { loadAnnotationEditor, loadAttachmentViewer } from '../../lazyChunks';
import { el } from '../../ui/dom';
import { AttachmentRefusal, AttachmentStore, describeAttachment, type AttachmentRef } from '../../model/annotationAttachments';
import type { AttachmentRowSource } from '../../ui/annotationAttachmentRow';

/** A measurement the annotation editor can offer to link against. */
export interface MeasurementRef {
  id: string;
  name: string;
}

/**
 * Bounded depth of the annotation undo history. A snapshot is one array of
 * (immutable, shared) annotation objects, so even a full stack is cheap.
 */
const UNDO_DEPTH = 50;

/** The card's line for a pin with no survey coordinate: says the frame, claims nothing more. */
const VIEWER_FRAME_ONLY = 'Position kept in viewer coordinates only.';

/** The hint for a click on a drawn, locked scan, which cannot take a note. */
export const ANNOTATE_LOCKED_HINT = 'That scan is locked, so it cannot take a note. Unlock it with the lock button on its row in Data.';

/** A compact, display-ready summary of one annotation, for the panel. */
import type { SourceRecord } from '../../model/sourceRecord';
export interface AnnotationSummary {
  id: string;
  /** 1-based marker index. */
  index: number;
  title: string;
  type: AnnotationType;
  note: string;
  createdAt: number;
  updatedAt: number;
  selected: boolean;
  /** Name of the linked measurement, when one is linked and still exists. */
  linkedMeasurement?: string;
  /**
   * The inspection workflow, for the annotations that carry one. Absent means
   * the annotation is not a tracked issue, which is what the issue helpers in
   * `annotate/issueWorkflow.ts` read — the panel passes these summaries
   * straight to them rather than deciding for itself what counts as an issue.
   */
  issue?: IssueDetails;
  /** The original source of an item reapplied to a file not confirmed to be it. */
  sourceRecord?: SourceRecord;
  /** Local-frame anchor — lets the panel spatially cluster without the model. */
  localPosition: Vec3Object;
}

export class AnnotationController {
  /** The SVG marker overlay element — append to the stage overlay. */
  readonly overlay: SVGSVGElement;

  private readonly _draw = new AnnotationOverlay();
  /**
   * The inline editor card rides its own chunk: it loads when the tool is
   * switched on (and, failing that, on the first open), so the Viewer chunk
   * every scan open pays for does not carry it. Until it resolves,
   * `_editorSlot` stands in for the card in the stage overlay and is swapped
   * for the real element in place, so the mounted DOM ends up the same.
   */
  private _editor: AnnotationEditor | null = null;
  // The annotation the open card is editing; null for a new-annotation draft.
  private _editingId: string | null = null;
  /** The number of the card opened last. */
  private _cardNo = 0;
  /** For the open new-annotation card: the point it was picked on, the view at the click, the scan of the point, and the layer of that scan. */
  private _draft: { local: Vec3Object; cameraState?: SavedCameraState; georef?: AnnotationGeoref; owner?: WorkOwnership } | null = null;
  private _editorLoad: Promise<AnnotationEditor> | null = null;
  private readonly _editorSlot: HTMLElement = el('div', { className: 'olv-hidden' });
  /** Bytes of attached files, by SHA-256, for this document. Cleared on reset, except those {@link heldAttachments} names. */
  readonly attachments = new AttachmentStore();
  /** Attachments of annotations held out of the scene for a scan that is not open. */
  heldAttachments: (() => readonly AttachmentRef[]) | null = null;
  private _disposed = false;
  private readonly _hint: HTMLElement;
  private readonly _hintText: HTMLElement;
  private _annotations: Annotation[] = [];
  private _selectedId: string | null = null;
  private _active = false;
  /** The annotation whose Move pin is waiting for a click on the scan. */
  private _movingId: string | null = null;
  /** Touch screens tap, and have no Space or Esc key to name. */
  private _coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  private _onChange: (() => void) | null = null;
  private readonly _listeners = new Set<() => void>();
  private _onSelect: ((id: string | null) => void) | null = null;
  /** Supplies the measurements an annotation may link to; empty by default. */
  private _measurements: () => MeasurementRef[] = () => [];
  /**
   * Owner provider — injected by the app once identity is wired. Consulted when
   * an annotation is created, so it names which layer it belongs to (by stable
   * id, in that layer's source-local frame). Returns undefined for a
   * single-layer scene (preserving the byte-identical round trip); null until
   * set, so a controller with no app wiring behaves exactly as before.
   */
  private _ownerProvider: (() => WorkOwnership | undefined) | null = null;
  private _layerOf: ((layer: unknown) => string | null) | null = null;
  private _isLoaded: ((layer: unknown) => boolean) | null = null;
  /** Past annotation-list snapshots (most recent last) — drives undo. */
  private _undoStack: Annotation[][] = [];
  /** Snapshots undone but available to redo — cleared by any fresh edit. */
  private _redoStack: Annotation[][] = [];
  /**
   * Wraps a deferred undo/redo run so it can be suppressed the same way
   * `main.ts`'s global undo/redo handler already suppresses a synchronous one
   * (`ui/undoRouter.ts`'s `withSuppressed`) — see `_guardedRestore`. Injected
   * rather than imported directly: `render/annotate` stays free of a `ui/`
   * dependency (the layer-boundary and module-graph lints hold the line on
   * that), so the app wires the real suppressor in; the identity default just
   * means an app that never wires one gets exactly the pre-existing
   * behaviour — a deferred restore still runs, just unsuppressed.
   */
  private _suppress: <T>(fn: () => T) => T = (fn) => fn();

  constructor() {
    this.overlay = this._draw.element;
    this._draw.setOnMarkerClick((id) => this.select(id));
    this._draw.setOnMarkerEdit((id, x, y) => this.beginEdit(id, x, y));
    this._hintText = el('span', { className: 'olv-anno-hint-text' });
    this._hint = el('div', { className: 'olv-anno-hint olv-hidden' }, [
      el('span', { className: 'olv-anno-hint-badge', text: 'Annotate' }),
      this._hintText,
    ]);
  }

  /** Whether annotation mode is currently on. */
  get active(): boolean {
    return this._active;
  }

  /** The selected annotation's id, or null. */
  get selectedId(): string | null {
    return this._selectedId;
  }

  /**
   * Enter or leave annotation mode. Markers stay drawn either way.
   *
   * Leaving the tool abandons a draft in progress, unless it holds real
   * unsaved work — see `_guardedClose`. The mode switch itself (`_active`,
   * the hint) still happens on this same tick regardless; only whether the
   * editor card closes with it is gated.
   */
  setActive(on: boolean): void {
    this._active = on;
    this._hint.classList.toggle('olv-hidden', !on);
    if (on) {
      this._setHint(this._armedHint());
      // Warm the editor chunk now so the first click opens the card at once;
      // a failure here is reported by the open that needs it.
      this.ensureEditor().catch(() => {});
    } else {
      this._guardedClose();
    }
  }

  /** Whether the open card holds unsaved changes that closing the scan would discard. */
  get hasUnsavedEdit(): boolean {
    return this._editor?.hasUnsavedChanges === true;
  }

  /** The number of the open card while {@link hasUnsavedEdit}, else null: each card has its own. */
  get unsavedCard(): number | null {
    return this.hasUnsavedEdit ? this._cardNo : null;
  }

  /** Close the card without asking: what it was for (the scan, the session) is going away. */
  closeEditor(): void {
    this._editor?.close();
    this._editingId = null;
    this._draft = null;
  }

  /** Close the card if it is editing `id` (any annotation when `id` is null). */
  private _closeEditFor(id: string | null): void {
    if (this._editingId !== null && (id === null || this._editingId === id) && this._editor?.isOpen) this.closeEditor();
  }

  /** The instruction hint element — mount into the stage overlay. */
  get hint(): HTMLElement {
    return this._hint;
  }

  /** The inline-editor card element — mount into the stage overlay. */
  get editorElement(): HTMLElement {
    return this._editor?.element ?? this._editorSlot;
  }

  /**
   * Load the editor card chunk, once. A failed load is forgotten so the next
   * open retries it rather than replaying the rejection.
   */
  ensureEditor(): Promise<AnnotationEditor> {
    if (this._editorLoad) return this._editorLoad;
    const load = loadAnnotationEditor().then(({ AnnotationEditor: Editor }) => {
      if (this._editor) return this._editor;
      const editor = new Editor();
      this._editor = editor;
      if (this._disposed) editor.dispose();
      else this._editorSlot.replaceWith(editor.element);
      return editor;
    });
    this._editorLoad = load;
    load.catch(() => {
      if (this._editorLoad === load) this._editorLoad = null;
    });
    return load;
  }

  /**
   * Run `fn` against the editor: on this tick when the chunk is already in,
   * otherwise once it resolves. A failed load leaves the tool usable and says
   * so in the hint, the same visible fallback the other lazy panels give.
   */
  private _withEditor(fn: (editor: AnnotationEditor) => void): void {
    if (this._editor) {
      fn(this._editor);
      return;
    }
    this.ensureEditor().then(
      (editor) => {
        if (!this._disposed) fn(editor);
      },
      (err: unknown) => {
        console.warn('[annotate] editor chunk failed to load', err);
        this._setHint(`The annotation editor could not load. ${RELOAD_ADVICE}`);
      },
    );
  }

  /** Whether the create/edit editor card is currently open. */
  get isEditing(): boolean {
    return this._editor?.isOpen ?? false;
  }

  /**
   * Whether a click on the scan should reach `beginDraft`: with no card open,
   * while Move pin waits for its spot, and while a new note's card is
   * untouched (the click moves that note). An edit card, or a draft with
   * anything typed or picked, keeps the click away so nothing is lost.
   */
  get acceptsScenePick(): boolean {
    if (!this.isEditing) return true;
    if (this._movePending()) return true;
    return this._editingId === null && !this.hasUnsavedEdit;
  }

  /** Move pin was pressed on the card that is still open for that annotation. */
  private _movePending(): boolean {
    return this._movingId !== null && this.isEditing && this._editingId === this._movingId;
  }

  /**
   * Begin creating an annotation at a picked local point: open the inline
   * editor near the click. Saving commits the annotation; cancelling discards
   * the draft entirely, so no empty annotation is ever left behind.
   *
   * `cameraState` is the viewpoint captured at the moment of the click; it is
   * attached to the annotation only if the user keeps the "Save current camera
   * view" checkbox ticked.
   *
   * `georef` carries the world-frame provenance the picker resolved from the hit
   * (survey `worldPosition`, owning `layerId`, and an optional CRS label). It is
   * stored on the annotation so a deliverable report can state a real survey
   * coordinate; when the pick has no owning cloud it is omitted and the
   * annotation keeps only its render-local anchor.
   */
  beginDraft(
    local: Vec3Object,
    screenX: number,
    screenY: number,
    cameraState?: SavedCameraState,
    georef?: AnnotationGeoref,
  ): void {
    if (this._movePending()) {
      this._movePin(this._movingId!, local, cameraState, georef);
      return;
    }
    this._guardReopen(() =>
      this._openDraftEditor(local, screenX, screenY, cameraState, georef),
    );
  }

  private _openDraftEditor(
    local: Vec3Object,
    screenX: number,
    screenY: number,
    cameraState: SavedCameraState | undefined,
    georef: AnnotationGeoref | undefined,
  ): void {
    this._setHint('Fill in the annotation, then Save');
    this._editingId = null;
    this._cardNo++;
    const draft = { local, cameraState, georef, owner: this.pickedOwner(georef) };
    this._draft = draft;
    this._withEditor((editor) => editor.open({
      x: screenX,
      y: screenY,
      positionNote: georef ? null : VIEWER_FRAME_ONLY,
      showCamera: cameraState !== undefined,
      measurements: this._measurements(),
      attachments: this._attachmentSource([]),
      onSave: (fields) => {
        this._draft = null;
        // Read at save time, since `moveDraft` can have changed them.
        const { local, cameraState, georef } = draft;
        if (this._pickedScanClosed(georef)) {
          this._setHint('The scan this point was picked on was closed, so the annotation was not saved');
          return;
        }
        const picked = this.pickedOwner(georef);
        const created = this.add({
          // Untitled: named after its category and the marker number it is about to get.
          title: fields.title.trim() || defaultAnnotationTitle(fields.type, this._annotations.length + 1),
          note: fields.note,
          type: fields.type,
          localPosition: local,
          ...(georef
            ? {
                worldPosition: georef.worldPosition,
                layerId: georef.layerId,
                ...(georef.crs ? { crs: georef.crs } : {}),
              }
            : {}),
          ...(fields.captureCamera && cameraState ? { cameraState } : {}),
          ...(fields.attachments && fields.attachments.length > 0 ? { attachments: fields.attachments } : {}),
          ...(fields.linkedMeasurementId
            ? { linkedMeasurementId: fields.linkedMeasurementId }
            : {}),
        }, picked);
        // An annotation can be born as an issue. `add` has already banked the
        // undo snapshot, so the workflow folds into that one step: undoing the
        // creation undoes the triage with it.
        if (fields.issue) this._applyIssue(created.id, fields.issue);
        this._setHint(this._savedHint(this._annotations.indexOf(created) + 1));
      },
      onCancel: () => {
        this._draft = null;
        this._setHint(this._armedHint());
      },
    }));
  }

  /** Register the source of measurements the editor offers as link targets. */
  setMeasurementSource(source: () => MeasurementRef[]): void {
    this._measurements = source;
  }

  /**
   * Inject the wrapper that keeps a DEFERRED undo/redo (one that had to wait
   * on a dirty-draft discard confirm) suppressed the same way the app's
   * global undo/redo shortcut already suppresses a synchronous one. Pass
   * `ui/undoRouter.ts`'s `withSuppressed`. See `_suppress`'s doc comment for
   * why this is injected rather than imported.
   */
  setEditSuppressor(suppress: <T>(fn: () => T) => T): void {
    this._suppress = suppress;
  }

  /**
   * Inject the owner provider consulted when an annotation is created. The app
   * sets it once identity is wired; passing `null` restores the unowned default.
   */
  setOwnerProvider(provider: (() => WorkOwnership | undefined) | null): void {
    this._ownerProvider = provider;
  }

  /**
   * Resolve a picked cloud to its stable layer id, so a new annotation is owned
   * by the layer it was placed on rather than the active one. Null when the
   * id is not recorded (a single open layer).
   */
  setLayerResolver(resolve: ((layer: unknown) => string | null) | null): void {
    this._layerOf = resolve;
  }

  /** The owner a pick gives: the static layer or the stream it landed on, when that has an id. */
  pickedOwner(on: Pick<AnnotationGeoref, 'pickedCloud' | 'pickedStream'> | undefined): WorkOwnership | undefined {
    const picked = on?.pickedCloud ?? on?.pickedStream;
    const layerId = picked !== undefined ? this._layerOf?.(picked) : null;
    return layerId ? { layerId, frame: on?.pickedStream !== undefined ? 'source-local' : 'project' } : undefined;
  }

  /** The layer id of the note in the card, or of the point a new note was picked on; null when none is recorded. */
  get cardLayer(): string | null {
    return (this._editingId === null ? this._draft?.owner : this.get(this._editingId)?.owner)?.layerId ?? null;
  }

  /** The layer or the stream the point of the open new-note card was picked on; undefined when no such card is open. */
  get draftScan(): unknown {
    return this._draft?.georef?.pickedCloud ?? this._draft?.georef?.pickedStream;
  }

  /**
   * The scan of the open new-note card is replaced by `on`: its copy at another
   * density, or its file opened again. The card stays open, and Save puts the
   * note on `on`. `by` is how far the scan moved in the scene.
   */
  moveDraft(on: Pick<AnnotationGeoref, 'pickedCloud' | 'pickedStream'>, by: readonly [number, number, number]): void {
    const draft = this._draft;
    if (!draft?.georef) return;
    const { local: p, cameraState: c } = draft;
    const moved = (v: readonly [number, number, number]): [number, number, number] => [v[0] + by[0], v[1] + by[1], v[2] + by[2]];
    draft.local = { x: p.x + by[0], y: p.y + by[1], z: p.z + by[2] };
    if (c) draft.cameraState = { ...c, position: moved(c.position), target: moved(c.target) };
    draft.georef = { ...draft.georef, pickedCloud: undefined, pickedStream: undefined, ...on };
    draft.owner = this.pickedOwner(on);
  }

  /**
   * The scan the open card's note sits on is going away. When `isOn` says the
   * card is on that scan, it is saved if anything in it was typed or picked,
   * and closed either way. A new note with text whose scan is closed already
   * cannot be saved: its card stays open, and its Save says why. `isOn` is given
   * the layer id of the note, or of the point a new note was picked on, null
   * when none is recorded. True when a file still being read into the card was
   * left out.
   */
  settleCard(isOn: (layerId: string | null) => boolean): boolean {
    if (!this._editor?.isOpen) return false;
    if (!isOn(this.cardLayer)) return false;
    if (this._editor.hasUnsavedChanges && this._pickedScanClosed(this._draft?.georef)) return false;
    const leftOut = this._editor.hasUnsavedChanges && this._editor.saveOpen();
    this.closeEditor();
    return leftOut;
  }

  /** Forget the undo history when a step in it holds an annotation `matches` names. */
  forgetHistoryOf(matches: (a: Annotation) => boolean): void {
    if ([...this._undoStack, ...this._redoStack].some((list) => list.some(matches))) this.resetHistory();
  }

  /**
   * Report whether a picked cloud or stream is still open. A note whose scan was
   * closed while its editor was open is not saved, so it never lands on another scan.
   */
  setLayerPresence(isLoaded: ((layer: unknown) => boolean) | null): void {
    this._isLoaded = isLoaded;
  }

  /** The layer or the stream this point was picked on is not open. */
  private _pickedScanClosed(georef: AnnotationGeoref | undefined): boolean {
    const picked = georef?.pickedCloud ?? georef?.pickedStream;
    return picked !== undefined && this._isLoaded !== null && !this._isLoaded(picked);
  }

  /** Give every annotation without an owner this one, those an undo or redo brings back included. */
  claimUnowned(layerId: string): void {
    for (const a of [...this._annotations, ...this.heldWork()]) if (!a.owner) a.owner = { layerId, frame: 'project' };
  }

  /** The annotations an undo or a redo step holds. */
  heldWork(): Annotation[] {
    return [...this._undoStack, ...this._redoStack].flat();
  }

  /**
   * Replace each annotation by what `move` returns for it, in the list and in
   * every undo and redo step, so that a step brings a note back where its layer
   * is drawn. This is no edit: the next global Undo stays on the edit made last.
   */
  moveAnnotations(move: (a: Annotation) => Annotation): void {
    const to = new Map<Annotation, Annotation>();
    const all = (list: readonly Annotation[]): Annotation[] => list.map((a) => {
      if (!to.has(a)) to.set(a, move(a));
      return to.get(a)!;
    });
    this._undoStack = this._undoStack.map(all);
    this._redoStack = this._redoStack.map(all);
    const list = all(this._annotations);
    if (list.every((a, i) => a === this._annotations[i])) return;
    // The card of a new note has no note in the list yet, so it stays open.
    if (this._editingId !== null) this.closeEditor();
    this._annotations = list;
    this._selectedId = null;
    this._sync();
    this._suppress(() => this._emit());
  }

  /**
   * Report a click that missed the cloud; no annotation is created. `locked`
   * when the click is on a drawn, locked layer, which the pick skips.
   */
  pickMissed(locked = false): void {
    this._setHint(locked ? ANNOTATE_LOCKED_HINT : `No scan point there. ${this._coarse ? 'Tap' : 'Click'} on the points themselves.`);
  }

  /** The instruction while the tool is armed: what to do, how to move the view, how to leave. */
  private _armedHint(): string {
    return this._coarse
      ? 'Tap a point on the scan to pin a note. Use Move view to move the view.'
      : 'Click a point on the scan to pin a note. Hold Space to move the view. Esc to leave.';
  }

  /** The 1-based marker number an annotation shows. */
  private _markerNumber(id: string): number {
    return this._annotations.findIndex((a) => a.id === id) + 1;
  }

  /**
   * Move a placed pin to a newly picked point, as one undo step. The position,
   * its survey coordinate, its coordinate system and the layer it sits on are
   * all read again from the pick; the title and note stay. The saved camera
   * view stays on the same scan. It is in the frame of the pin's scan, so a pin
   * moved to another scan takes `cameraState`, the view at the click.
   */
  private _movePin(id: string, local: Vec3Object, cameraState: SavedCameraState | undefined, georef: AnnotationGeoref | undefined): void {
    this._movingId = null;
    this._editor?.setMovePending(false);
    const i = this._annotations.findIndex((a) => a.id === id);
    if (i < 0) return;
    if (this._pickedScanClosed(georef)) {
      this._setHint('The scan this point was picked on was closed, so the pin was not moved');
      return;
    }
    this._snapshot();
    const was = this._annotations[i]!;
    const next: Annotation = { ...was, localPosition: { x: local.x, y: local.y, z: local.z }, updatedAt: Date.now() };
    delete next.worldPosition;
    delete next.crs;
    delete next.layerId;
    if (georef) {
      next.worldPosition = { ...georef.worldPosition };
      next.layerId = georef.layerId;
      if (georef.crs) next.crs = georef.crs;
    }
    // Owned like a new note: the layer it was picked on, else the active one,
    // else none, as on a scan that is open alone.
    const owner = this.pickedOwner(georef) ?? this._ownerProvider?.();
    if (owner) next.owner = owner;
    else delete next.owner;
    const [from, to] = was.owner?.layerId && next.owner?.layerId ? [was.owner.layerId, next.owner.layerId] : [was.layerId, next.layerId];
    const elsewhere = !!from && !!to && from !== to;
    if (elsewhere && was.cameraState) {
      if (cameraState) next.cameraState = cameraState;
      else delete next.cameraState;
    }
    this._annotations[i] = next;
    this._sync();
    this._emit();
    this._editor?.setPositionNote(next.worldPosition ? null : VIEWER_FRAME_ONLY);
    this._setHint(!elsewhere ? `Pin #${i + 1} moved. The saved camera view is unchanged.`
      : `Pin #${i + 1} moved to another scan. ${next.cameraState ? 'Its saved camera view is the view at that click.' : 'It has no saved camera view.'}`);
  }

  /** The line after a save, naming the marker number the note got. */
  private _savedHint(n: number): string {
    return this._coarse ? `#${n} saved. Tap another point for another note.` : `#${n} saved. Click another point, or Esc to leave.`;
  }

  /** Open the editor for an existing annotation; saving applies the edit. */
  beginEdit(id: string, screenX: number, screenY: number): void {
    const a = this.get(id);
    if (!a) return;
    this._guardReopen(() => this._openEditEditor(id, screenX, screenY));
  }

  private _openEditEditor(id: string, screenX: number, screenY: number): void {
    const a = this.get(id);
    if (!a) return;
    this._editingId = id;
    this._draft = null;
    this._cardNo++;
    this._movingId = null;
    this._withEditor((editor) => editor.open({
      x: screenX,
      y: screenY,
      heading: 'Edit annotation',
      positionNote: a.worldPosition ? null : VIEWER_FRAME_ONLY,
      moveEnabled: this._active,
      onMove: () => {
        this._movingId = id;
        editor.setMovePending(true);
        this._setHint(`${this._coarse ? 'Tap' : 'Click'} the new spot for pin #${this._markerNumber(id)}. Its title and note stay.`);
      },
      initial: {
        title: a.title,
        note: a.note ?? '',
        type: a.type,
        linkedMeasurementId: a.linkedMeasurementId ?? null,
        issue: a.issue ?? null,
      },
      measurements: this._measurements(),
      attachments: this._attachmentSource(a.attachments ?? []),
      onSave: (fields) => {
        const edit = { title: fields.title, note: fields.note, type: fields.type, linkedMeasurementId: fields.linkedMeasurementId, ...(fields.attachments ? { attachments: fields.attachments } : {}) };
        const now = this.get(id);
        // A Save that changed nothing is no edit: no undo step, no new edit time.
        if (now && sameAnnotation(now, fields.issue ? attachIssue(editAnnotation(now, edit), fields.issue) : editAnnotation(now, edit))) return;
        this.update(id, edit);
        // Folded into the snapshot `update` just banked, so one Save is one
        // undo step whether or not it also changed the triage.
        if (fields.issue) this._applyIssue(id, fields.issue);
      },
      onCancel: () => {
        /* editing cancelled — the annotation is left unchanged */
      },
    }));
  }

  /**
   * Run `open` (a beginDraft/beginEdit body) directly, unless it would
   * silently blow away real work already typed into an open editor.
   *
   * The common case — no editor open, or one open but untouched — resolves
   * synchronously via `AnnotationEditor.reopenIfPossible`, so an ordinary
   * `beginDraft`/`beginEdit` call still opens the card on the same tick it
   * always has. Only a genuinely dirty draft falls through to the async
   * confirm, which is unavoidable there: the app has to wait on the user's
   * choice before deciding whether to discard real work.
   *
   * If a discard confirm raised by an EARLIER guarded call (this one, a
   * `_guardedClose`, or a `_guardedRestore`) is still awaiting an answer,
   * this call is dropped rather than piling a second `.then` onto the same
   * pending promise: `reopenIfPossible` cannot yet say the card is safe, and
   * awaiting the shared promise again would re-run `open()` a second time —
   * for what the user experienced as one keypress or click — once it
   * resolves. A user who genuinely wants that second action can simply
   * repeat it after answering the confirm in front of them.
   */
  private _guardReopen(open: () => void): void {
    if (!this._editor || this._editor.reopenIfPossible()) {
      open();
      return;
    }
    if (this._editor.isConfirmPending) return;
    void this._editor.confirmDiscard('Opening another one').then((discard) => {
      if (discard) open();
    });
  }

  /**
   * Close the editor on leaving the tool, unless doing so would silently
   * discard real, unsaved work. A closed or untouched card closes right
   * away — exactly the prior behaviour. A dirty one is asked about first and,
   * until answered, stays open: it has no backdrop (see AnnotationEditor's
   * own doc comment) and does not block navigation or the rest of the page,
   * so leaving it open with the tool now inactive costs nothing.
   *
   * A confirm already pending from another guarded call is left alone —
   * see `_guardReopen`'s re-entrancy note.
   */
  private _guardedClose(): void {
    if (!this._editor || this._editor.reopenIfPossible()) return;
    if (this._editor.isConfirmPending) return;
    void this._editor.confirmDiscard('Leaving the tool');
  }

  /**
   * Run an undo/redo step unless the open editor is holding unsaved work: a
   * pristine or closed card is no loss, so `run` fires synchronously, exactly
   * as undo/redo always have. A dirty one is asked about first, through the
   * same confirm every reopen path uses, and `run` fires only if the user
   * chooses to discard it — the history stacks are untouched until then, so a
   * declined confirm leaves undo/redo exactly where they were.
   *
   * A confirm already pending from another guarded call is left alone — see
   * `_guardReopen`'s re-entrancy note; a second undo/redo press while one is
   * open must not fire `run` twice once it resolves.
   *
   * `run` itself is wrapped in `_suppress` (the injected `withSuppressed`; see
   * `setEditSuppressor`), not just left inside whatever suppression window
   * the caller (main.ts's global undo/redo handler) already opened. When the
   * card is dirty, `run` only executes later, inside the confirm's
   * resolution — well after that outer `withSuppressed` call has already
   * returned and lifted its suppression. Opening a fresh suppression window
   * here, around the actual `_restore`/`_emit` call, keeps the resulting
   * `onChange` from calling `noteEdit('annotation')` unsuppressed in that
   * deferred case, which would otherwise corrupt which stack the next global
   * Undo/Redo targets. For the synchronous (pristine-card) path this nests
   * harmlessly inside the caller's own `withSuppressed`.
   */
  private _guardedRestore(run: () => void, action: 'Undo' | 'Redo'): void {
    const guarded = (): void => this._suppress(run);
    if (!this._editor || this._editor.reopenIfPossible()) {
      guarded();
      return;
    }
    if (this._editor.isConfirmPending) return;
    void this._editor.confirmDiscard(action).then((discard) => {
      if (discard) guarded();
    });
  }

  /** Register a callback fired whenever the annotation list or selection changes. */
  setOnChange(cb: () => void): void {
    this._onChange = cb;
  }

  /** Told after the {@link setOnChange} callback, for as long as a panel needs it. Returns an unsubscribe. */
  subscribe(fn: () => void): () => void {
    this._listeners.add(fn);
    return () => { this._listeners.delete(fn); };
  }

  /** Register a callback fired whenever the selection changes. */
  setOnSelect(cb: (id: string | null) => void): void {
    this._onSelect = cb;
  }

  /** A snapshot of all annotations, in list order. */
  getAnnotations(): Annotation[] {
    return this._annotations;
  }

  /** Replace every annotation — used when importing a session. */
  loadAnnotations(list: Annotation[]): void {
    this.closeEditor(); // the card was for the document being replaced
    this._selectedId = null;
    this.loadKeepingCard(list);
  }

  /** Replace the list as {@link loadAnnotations} does, and leave the open card and the selection of a note in it as they are. */
  loadKeepingCard(list: Annotation[]): void {
    this._annotations = list.slice();
    if (this._selectedId !== null && !this.get(this._selectedId)) this._selectedId = null;
    // The undo history starts over with the list.
    this._undoStack = [];
    this._redoStack = [];
    this._sync();
    this._emit();
  }

  /** Whether an undo / redo step is currently available. */
  get canUndo(): boolean {
    return this._undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this._redoStack.length > 0;
  }

  /**
   * Step back to the previous annotation state.
   *
   * Deferred, rather than run in place, when the open editor holds real
   * unsaved work — see `_guardedRestore`. A plain undo with nothing open (or
   * an untouched card) still runs on the same tick as before.
   */
  undo(): void {
    this._guardedRestore(() => {
      const prev = this._undoStack.pop();
      if (prev === undefined) return;
      this._redoStack.push(this._annotations.slice());
      this._restore(prev);
    }, 'Undo');
  }

  /** Re-apply a state that was just undone. See `undo`'s guarding note. */
  redo(): void {
    this._guardedRestore(() => {
      const next = this._redoStack.pop();
      if (next === undefined) return;
      this._undoStack.push(this._annotations.slice());
      this._restore(next);
    }, 'Redo');
  }

  /** Compact per-annotation summaries for the Annotations panel. */
  getSummaries(): AnnotationSummary[] {
    // Resolve linked-measurement names once per call, not per annotation.
    const names = new Map(this._measurements().map((m) => [m.id, m.name]));
    return this._annotations.map((a, i) => {
      const summary: AnnotationSummary = {
        id: a.id,
        index: i + 1,
        title: a.title,
        type: a.type,
        note: a.note ?? '',
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        selected: a.id === this._selectedId,
        localPosition: { x: a.localPosition.x, y: a.localPosition.y, z: a.localPosition.z },
      };
      const linked = a.linkedMeasurementId ? names.get(a.linkedMeasurementId) : undefined;
      if (linked !== undefined) summary.linkedMeasurement = linked;
      if (a.issue) summary.issue = a.issue;
      if (a.sourceRecord) summary.sourceRecord = a.sourceRecord;
      return summary;
    });
  }

  /** Look up an annotation by id. */
  get(id: string): Annotation | undefined {
    return this._annotations.find((a) => a.id === id);
  }

  /**
   * Create and commit an annotation; it becomes the selection. `pickedOwner` is
   * the layer the point was picked on, when known; otherwise the owner provider
   * (the active layer) is consulted.
   */
  add(input: NewAnnotation, pickedOwner?: WorkOwnership): Annotation {
    this._snapshot();
    const a = createAnnotation(input);
    // Record which layer this annotation belongs to, by stable id. Undefined
    // for a single-layer scene, so the pre-identity byte shape is preserved
    // exactly (see LayerIdentityService).
    const owner = pickedOwner ?? (this._ownerProvider ? this._ownerProvider() : undefined);
    if (owner) a.owner = owner;
    this._annotations.push(a);
    this._selectedId = a.id;
    this._sync();
    this._emit();
    return a;
  }

  /** Apply an edit to an annotation by id. */
  update(id: string, edit: AnnotationEdit): void {
    const i = this._annotations.findIndex((a) => a.id === id);
    if (i < 0) return;
    this._snapshot();
    this._annotations[i] = editAnnotation(this._annotations[i], edit);
    this._sync();
    this._emit();
  }

  /**
   * Move a tracked issue between open and resolved.
   *
   * Nothing is recorded when there is no workflow step to record: the model
   * returns the SAME object for an annotation that is not an issue and for one
   * already in `status`, so the undo stack does not collect steps that changed
   * nothing and `updatedAt` does not drift on a no-op click.
   */
  setIssueStatus(id: string, status: IssueStatus): void {
    const i = this._annotations.findIndex((a) => a.id === id);
    if (i < 0) return;
    const next = applyIssueStatus(this._annotations[i], status);
    if (next === this._annotations[i]) return;
    this._snapshot();
    this._annotations[i] = next;
    this._sync();
    this._emit();
  }

  /** Delete an annotation by id. */
  remove(id: string): void {
    const next = this._annotations.filter((a) => a.id !== id);
    if (next.length === this._annotations.length) return;
    this._snapshot();
    this._closeEditFor(id); // a Save would have nothing left to apply to
    this._annotations = next;
    if (this._selectedId === id) this._selectedId = null;
    this._sync();
    this._emit();
  }

  /** Remove every annotation. The user's own action, so it can be undone. */
  clear(): void {
    if (this._annotations.length === 0) return;
    this._snapshot();
    this._closeEditFor(null);
    this._annotations = [];
    this._selectedId = null;
    this._sync();
    this._emit();
  }

  /**
   * Remove every annotation and forget the undo history: the scan they sat on
   * closed or was replaced, so an undo on the next scan must not bring them
   * back at positions that mean nothing there.
   */
  reset(): void {
    this.resetHistory();
    this.closeEditor();
    this.attachments.retainOnly(this.heldAttachments?.() ?? []);
    if (this._annotations.length === 0) return;
    this._annotations = [];
    this._selectedId = null;
    this._sync();
    this._emit();
  }

  /** The card's Attachments row: files are checked, kept by SHA-256, and listed by reference. */
  private _attachmentSource(list: readonly AttachmentRef[]): AttachmentRowSource {
    return {
      list,
      add: async (file) => {
        try {
          const ref = await describeAttachment(file, file.name);
          this.attachments.put(ref, file);
          return ref;
        } catch (e) {
          return e instanceof AttachmentRefusal ? e.message : `${file.name} could not be attached.`;
        }
      },
      held: (ref) => this.attachments.has(ref),
      open: async (ref) => {
        const blob = this.attachments.get(ref);
        const firstBytes = this.attachments.head(ref);
        if (!blob || !firstBytes) return null;
        try {
          const [viewer, head] = await Promise.all([loadAttachmentViewer(), firstBytes]);
          viewer.openAttachmentBlob(ref.name, ref.mediaType, blob, head);
          return null;
        } catch (e) {
          return e instanceof AttachmentRefusal ? e.message : `${ref.name} could not be opened.`;
        }
      },
    };
  }

  /** Forget the undo and redo history; the annotations stay. */
  resetHistory(): void {
    this._undoStack = [];
    this._redoStack = [];
  }

  /** Select an annotation (or pass `null` to clear the selection). */
  select(id: string | null): void {
    if (id !== null && !this.get(id)) return;
    if (id === this._selectedId) return;
    this._selectedId = id;
    this._sync();
    this._onSelect?.(id);
    this._emit();
  }

  /** Set the hovered marker — drives the marker hover style. */
  hover(id: string | null): void {
    this._draw.setHovered(id);
  }

  /** Project markers and redraw. Called once per frame by the Viewer. */
  render(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement): void {
    this._draw.render(camera, canvas);
  }

  /** The marker SVG serialised to a string, for the screenshot export: every marker, or those of `ids`. */
  markerSVG(ids?: readonly string[]): string {
    return this._draw.toSVGString(ids);
  }

  /** Free DOM references. */
  dispose(): void {
    this._disposed = true;
    this._editor?.dispose();
    this._editorSlot.remove();
    this._hint.remove();
    this._draw.dispose();
  }

  /**
   * Attach or replace the inspection workflow on an annotation, through the
   * model's `attachIssue` so the category follows the workflow and the anchor,
   * note, camera view and ownership are carried through untouched.
   *
   * Takes no undo snapshot of its own. Both call sites run inside one editor
   * Save that has already banked one (`add` on create, `update` on edit), and a
   * second snapshot would make a single Save take two undos to reverse.
   */
  private _applyIssue(id: string, input: IssueInput): void {
    const i = this._annotations.findIndex((a) => a.id === id);
    if (i < 0) return;
    this._annotations[i] = attachIssue(this._annotations[i], input);
    this._sync();
    this._emit();
  }

  /** Push the current list onto the undo stack; a fresh edit forks history. */
  private _snapshot(): void {
    this._undoStack.push(this._annotations.slice());
    if (this._undoStack.length > UNDO_DEPTH) this._undoStack.shift();
    this._redoStack = [];
  }

  /** Restore an annotation-list snapshot — used by both undo and redo. */
  private _restore(list: Annotation[]): void {
    this._annotations = list;
    // Keep the selection only if its annotation survives in the restored list.
    if (this._selectedId !== null && !this._annotations.some((a) => a.id === this._selectedId)) {
      this._selectedId = null;
    }
    // An in-progress draft is abandoned — its target list has just changed.
    this.closeEditor();
    this._sync();
    this._emit();
  }

  private _sync(): void {
    this._draw.sync(this._annotations, this._selectedId);
  }

  private _setHint(text: string): void {
    this._hintText.textContent = text;
  }

  private _emit(): void {
    this._onChange?.();
    for (const fn of [...this._listeners]) fn();
  }
}

/** The same annotation apart from its edit time, compared key by key whatever the key order. */
function sameAnnotation(a: Annotation, b: Annotation): boolean {
  const stable = (v: unknown): string => JSON.stringify(v, (k, x: unknown) => (k === 'updatedAt' ? undefined : x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));
  return stable(a) === stable(b);
}
