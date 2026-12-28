/**
 * heavyReplace.ts — what an out-of-core LAS/LAZ open does to the scene it
 * opens over, and to the work on it.
 *
 * The out-of-core open attaches a stream. A viewer holds one stream, so the
 * open REPLACES a stream already on screen, exactly as a COPC open does, and
 * asks the same Save / Replace / Cancel question first. Unlike a COPC open it
 * does not clear the static layers: over static layers (or an empty viewer) it
 * is additive, so nothing is asked and nothing is cleared, but for the work of
 * a session imported with no scan open: edits made to it are asked about.
 *
 * The question is asked before any work starts, so Cancel costs no build
 * and the loader's own preview is never mistaken for a second replacement. It
 * is asked again before the attach only when that session's work was edited
 * while the index was built ({@link askEditsSince}). The
 * answer is applied only after the new source commits ({@link settleHeavyReplace}).
 * A cancel or a failure before the commit leaves the previous stream and every
 * piece of work as it was.
 */
import { LoadCancelledError } from '../io/loadFile';
import type { DiscardableWork } from './closeScanGuard';
import type { ReplaceOutcome } from './discardGuard';
import { clearedLasso, clearedShape, holdListedViews } from './layerLeaves';
import { RETIRED_SCAN_OWNER, ownerIdsOf, type OwnedItem } from './measurementOwnership';
import { cardSince, clearedCard, guardReplacedWork, preparedWorkMessage, settleReplacedWork, type OpenStreamingDeps, type ReplaceDecision } from './openStreaming';
import type { HeavyLasBridgeDeps } from './heavyLasTypes';
import { heldFileCount } from './attachedFiles';
import type { AttachmentRef, AttachmentStore } from '../model/annotationAttachments';
import { isPreviewRecord } from '../io/previewRecord';
import { askForSessionRestore, coverSessionEdits, noteUncoveredSessionEdits, pendingSessionEdits, pendingSessionWaits, uncoveredSessionEdits } from './pendingSessionRestore';

/** The decision taken before the open, applied after its commit. */
export interface HeavyReplacePlan {
  /** A committed stream was on screen, so the open replaces it. */
  readonly replacingStream: boolean;
  /** The guard's answer; `none` when nothing was asked. */
  readonly outcome: ReplaceOutcome;
  /** What the question saw, so a Replace removes only the work it named. Null when nothing was asked. */
  readonly decision: ReplaceDecision | null;
  /** Stable ids of the static layers open at the start; they stay open. */
  readonly staticOwners: readonly string[];
  /** How many static layers were open at the start. */
  readonly staticCount: number;
}

/**
 * Whether the work naming `ids` goes with a stream beside static layers: it is
 * on that stream, or on a scan that was replaced before. Beside a static layer
 * every pick names its scan, so work that names no scan is not on the stream,
 * and neither is that of a static layer that was removed.
 */
function onStream(ids: readonly string[], staticOwners: readonly string[]): boolean {
  return ids.some((id) => isPreviewRecord(id) || id === RETIRED_SCAN_OWNER) && !ids.some((id) => staticOwners.includes(id));
}

/** The stores a replace reads and prunes. */
export interface ReplaceWorkStores {
  measure: {
    getMeasurements(): readonly (OwnedItem & { id: string })[]; removeMeasurement(id: string): unknown; claimUnowned(owner: string): void;
    heldWork?(): readonly OwnedItem[]; forgetShapes?(gone: (layerIds: readonly string[]) => boolean): boolean;
  };
  annotate: {
    readonly attachments?: Pick<AttachmentStore, 'has'>; readonly cardLayer?: string | null; readonly unsavedCard?: number | null;
    getAnnotations(): readonly (OwnedItem & { id: string; readonly attachments?: readonly AttachmentRef[] })[]; remove(id: string): void; claimUnowned(owner: string): void; resetHistory(): void;
    heldWork?(): readonly OwnedItem[];
  };
}

/** The stable ids of the open static layers that stay open through a replace. */
export function staticOwnersOf(statics: readonly string[], stableLayerId: (id: string) => string | null): string[] {
  return statics.map((id) => stableLayerId(id)).filter((id): id is string => id !== null);
}

/**
 * Narrow the replace question to the stream's work when static layers stay
 * open: every other measurement and annotation stays, and so do the saved
 * views, the class edits and a card open on a static layer.
 */
export function staticWorkScope(viewer: ReplaceWorkStores, staticOwners: readonly string[]): (work: DiscardableWork) => DiscardableWork {
  const { measure, annotate } = viewer;
  const notes = () => annotate.getAnnotations().filter((a) => onStream(ownerIdsOf(a), staticOwners));
  const shapes = () => measure.getMeasurements().filter((m) => onStream(ownerIdsOf(m), staticOwners));
  return (work) => ({
    ...work,
    measurements: shapes().length,
    annotations: notes().length,
    views: 0,
    ...(work.classEdits ? { classEdits: false, classEditLayers: [] } : {}),
    ...(work.draft ? { draft: onStream(annotate.cardLayer ? [annotate.cardLayer] : [], staticOwners) } : {}),
    ...(work.attachedFiles && annotate.attachments ? { attachedFiles: heldFileCount(notes(), annotate.attachments) } : {}),
    ...(work.withoutScan ? { withoutScan: [...shapes(), ...notes()].filter((x) => ownerIdsOf(x).includes(RETIRED_SCAN_OWNER)).length } : {}),
    // A copy open as a static layer stays open.
    ...(work.memoryCopy ? { memoryCopy: null } : {}),
  });
}

/**
 * A file took the place of a stream that had static layers beside it when the
 * question was asked. `open` holds the stable id of each of those layers that
 * is still open, null for one with no identity.
 *
 * A confirmed Replace removes the work the question named, with the annotation
 * undo history it sat in. The card of an annotation that goes closes with it, and
 * what is returned says so when it was filled in since the question. Work placed
 * on the stream while the file was being prepared was not in the question: it is
 * kept, marked as taken on a scan that is not open. Work that names no scan is
 * not the stream's: it is recorded as the one static layer's, stays as it is with
 * several, and was taken on the stream only when none is left. The shape being
 * drawn is cleared when it has a point on the stream, and the lasso result that
 * waits for Save when streamed points went into it.
 *
 * With no static layer left the whole scene is replaced: its clip box and point
 * filters go, and the saved views, which the question did not name, are held.
 *
 * Returns what to tell the user of this, or null.
 */
export function settleStreamBeside(
  viewer: ReplaceWorkStores,
  decision: ReplaceDecision,
  open: readonly (string | null)[],
  scene: Pick<OpenStreamingDeps, 'bookmarks' | 'refreshViewsUI' | 'retireSceneState' | 'dropLasso'>,
): string | null {
  const { measure, annotate } = viewer;
  const { seen, beside = [] } = decision, card = cardSince(annotate, seen);
  const replaced = (x: OwnedItem): boolean => {
    const ids = ownerIdsOf(x);
    return onStream(ids, beside) || (ids.length === 0 && open.length === 0);
  };
  // Copies: removing an item changes the list the store returns.
  const taken = measure.getMeasurements().filter(replaced), notes = annotate.getAnnotations().filter(replaced);
  if (decision.outcome === 'replace') {
    for (const m of taken) if (!seen || seen.measurements.has(m.id)) measure.removeMeasurement(m.id);
    for (const a of notes) if (!seen || seen.annotations.has(a.id)) annotate.remove(a.id);
    annotate.resetHistory();
  }
  const laterM = seen ? taken.filter((m) => !seen.measurements.has(m.id)).length : 0;
  const laterA = seen ? notes.filter((a) => !seen.annotations.has(a.id)).length : 0;
  // A pick on the stream names it and can have no owner. The claim below is for work on the layer alone.
  for (const x of [...taken, ...notes, ...(measure.heldWork?.() ?? []), ...(annotate.heldWork?.() ?? [])]) {
    if (!x.owner && replaced(x)) x.owner = { layerId: RETIRED_SCAN_OWNER, frame: 'project' };
  }
  const sole = open.length === 1 ? open[0] : null;
  if (sole) { measure.claimUnowned(sole); annotate.claimUnowned(sole); }
  const said = [
    ...(laterM + laterA > 0 ? [preparedWorkMessage(laterM, laterA, decision.name)] : []),
    ...(measure.forgetShapes?.((ids) => (ids.length > 0 ? ids.some((id) => !open.includes(id)) : open.length === 0)) ? [clearedShape()] : []),
    ...(scene.dropLasso?.() ? [clearedLasso()] : []),
    ...clearedCard(annotate, card),
  ];
  if (open.length === 0) {
    const views = holdListedViews(scene);
    if (views) said.push(views);
    scene.retireSceneState?.();
  }
  return said.length > 0 ? said.join(' ') : null;
}

/**
 * Decide before any work starts. Resolves null on Cancel: the caller then
 * returns `cancelled` with nothing changed.
 */
export async function askHeavyReplace(deps: HeavyLasBridgeDeps, name: string): Promise<HeavyReplacePlan | null> {
  await deps.viewerReady;
  const viewer = deps.getViewer();
  const statics = viewer.clouds();
  const staticOwners = staticOwnersOf(statics, (id) => deps.stableLayerId?.(id) ?? null);
  const replacingStream = viewer.hasStreamingCloud === true;
  if (!replacingStream) {
    // The stream clears the work of a session imported with no scan open. Its file keeps that work, but not the edits made since.
    const edits = pendingSessionEdits();
    const cover = coverSessionEdits();
    if (edits && (await deps.streaming.replaceGuard?.({ kind: 'scan', name, scope: (w) => ({ ...w, ...edits }), noSave: true, editsOnly: true })) === 'cancel') return null;
    cover();
  }
  if (!replacingStream) return { replacingStream, outcome: 'none', decision: null, staticOwners, staticCount: statics.length };
  const scope = statics.length === 0 ? undefined : staticWorkScope(viewer, staticOwners);
  try {
    const decision = await guardReplacedWork(
      {
        replaceGuard: deps.streaming.replaceGuard && ((req) => deps.streaming.replaceGuard!({ ...req, ...(scope ? { scope } : {}) })),
        getViewer: deps.streaming.getViewer,
        bookmarks: deps.streaming.bookmarks,
      },
      name,
    );
    return { replacingStream, outcome: decision.outcome, decision: statics.length > 0 ? { ...decision, beside: staticOwners } : decision, staticOwners, staticCount: statics.length };
  } catch (err) {
    if (err instanceof LoadCancelledError) return null;
    throw err;
  }
}

/**
 * Just before the finished source attaches: ask about edits made to the work of
 * a waiting session since {@link askHeavyReplace}. Work placed on the preview is
 * not that session's. Cancel throws, and the open ends with the work kept. An
 * import that runs is waited for: it can have a question open, and can take the
 * place of that session.
 */
export async function askEditsSince(deps: HeavyLasBridgeDeps, name: string, signal: AbortSignal): Promise<void> {
  const guard = deps.streaming.replaceGuard;
  if (!guard || !pendingSessionWaits()) return;
  // A card left open on its work is saved first, as when a preview ends.
  deps.getViewer().annotate.settleCard?.((id) => id === null || !isPreviewRecord(id));
  if (!uncoveredSessionEdits()) return;
  await askForSessionRestore(undefined, async () => {
    if (signal.aborted) throw new LoadCancelledError();
    const edits = uncoveredSessionEdits();
    if (!edits) return;
    const cover = coverSessionEdits();
    if ((await guard({ kind: 'scan', name, scope: (w) => ({ ...w, ...edits }), noSave: true, editsOnly: true })) === 'cancel') throw new LoadCancelledError();
    cover();
  });
}

/**
 * After the new source committed. Replacing a stream: a confirmed Replace
 * clears the work the question named; anything else keeps it, stamped as the
 * retired scan's so a saved session never writes it under the new file. The
 * views saved on that stream go with it when it was the whole scene. Over
 * static layers: their work and saved views stay; work taken while one static
 * layer was the whole scene is recorded as that layer's.
 *
 * Returns what to tell the user about a stream replaced beside static layers,
 * or null.
 */
export function settleHeavyReplace(deps: HeavyLasBridgeDeps, plan: HeavyReplacePlan): string | null {
  const viewer = deps.getViewer();
  // A static layer can have been removed since the question.
  const open = viewer.clouds().map((id) => deps.stableLayerId?.(id) ?? null);
  if (!plan.replacingStream) {
    noteUncoveredSessionEdits();
    const sole = plan.staticCount === 1 && open.length === 1 ? plan.staticOwners[0] : undefined;
    if (sole) {
      viewer.measure.claimUnowned(sole);
      viewer.annotate.claimUnowned(sole);
    }
    return null;
  }
  if (!plan.decision?.beside) {
    settleReplacedWork(deps.streaming, plan.decision ?? { outcome: plan.outcome, name: '', seen: null, replacesScene: true });
    return null;
  }
  return settleStreamBeside(viewer, plan.decision, open, deps.streaming);
}
