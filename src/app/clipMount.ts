/**
 * clipMount.ts: the Clip page as the shell builds it.
 *
 * One call from `main.ts` makes the Clip panel and the Box → clip flow and
 * wires them to the viewer:
 *   - apply, and the box drawn in the scene (`Viewer.setClipOutline`);
 *   - the kept-point count over every visible scan, with the active scan's own
 *     figure (what a point-cloud export writes) and, for a display sample, the
 *     file's declared point count;
 *   - Fit to scan over the union of the visible scans;
 *   - the frame's axis units for the numeric fields;
 *   - a recount whenever the points under the clip change: a layer added,
 *     removed, shown, hidden or placed, another layer made active, or the
 *     active layer reloaded at another density. These are read from the
 *     viewer after each drawn frame (every such change but the active scan
 *     redraws), so no load, layer or placement path has to remember to call
 *     in; a change of active scan is read when it happens;
 *   - the Empty view card in the same lane, for when the clip and the
 *     filters leave nothing drawn (`emptyViewMount.ts`);
 *   - face handles on the box while the Clip page is open (`clipHandles.ts`):
 *     a drag moves one face, the fields follow live, Undo resize takes the
 *     whole drag back and Esc cancels it.
 *
 * Everything is reached through accessors, so the deferred Viewer is read at
 * call time and nothing here runs before a scan exists.
 */

import { ClipPanel, type ClipKeptCount } from '../ui/ClipPanel';
import { createClipFlowFromShell, type ClipFlow, type ClipFlowShell } from './clipFlow';
import { canFocusClip, focusClip } from './clipFocus';
import { createLevelClip, type LevelClip } from './levelClip';
import { sumClipCounts } from '../render/clip/clipBox';
import { fitMergedBounds } from '../render/clip/fitBoundsInProject';
import { toggleTool } from './toggleTool';
import { allScansHidden, mountEmptyView, type EmptyViewDeps } from './emptyViewMount';
import { heightRowLabel, worldCoordLabels } from '../render/pointInfo';
import { ClipHandles } from '../render/clip/clipHandles';
import type { WorkflowController } from '../ui/WorkflowController';
import type { Viewer } from '../render/Viewer';
import type { WorkspaceRouter } from './workspace/workspaceRouter';

export interface ClipMountDeps extends Omit<ClipFlowShell, 'clipPanel' | 'viewer' | 'toggleMeasure'> {
  /** The deferred Viewer; null (or a placeholder) until it has loaded. */
  readonly viewer: () => Viewer | null;
  /** The active scan's viewer id, read at call time. */
  readonly activeId: () => string | null;
  /** The workflow recorder every tool toggle reports to. */
  readonly workflow: Pick<WorkflowController, 'capture'>;
  /** The class and range filters the Empty view card names and resets. */
  readonly emptyView: EmptyViewDeps;
  /** The stage overlay the face handles float in (the canvas's size); without it there are no handles. */
  readonly handleHost?: HTMLElement;
  /** Told when another scan becomes active, so its count is taken without waiting for a drawn frame. */
  readonly onActiveChange?: (fn: () => void) => () => void;
  /** The scene origin the clip bounds are offset from (placement-aware), for the Advanced origin line. */
  readonly sceneOrigin?: () => readonly [number, number, number];
}

export interface ClipMount {
  readonly clipPanel: ClipPanel;
  readonly clipFlow: ClipFlow;
  /** The Space panel's level buttons. */
  readonly levelClip: LevelClip;
}

/** What the clip's count and frame line depend on, as a key that is cheap to read every frame. */
export function clipDataKey(v: Pick<Viewer, 'clouds' | 'isCloudVisible' | 'getCloud' | 'layerProjectOffset' | 'streamingCloud'>, activeId: string | null): string {
  return `${v.streamingCloud?.name ?? ''}#${activeId ?? ''}#${v.clouds().map((id) => `${id}:${v.isCloudVisible(id) ? 1 : 0}:${v.getCloud(id)?.pointCount ?? 0}:${v.layerProjectOffset(id)?.join(',') ?? ''}`).join('|')}`;
}

/** The Clip page's count for the active scan, over the visible scans. Null when there is no static scan to count. */
export function clipCountFor(v: Viewer | null, activeId: string | null): ClipKeptCount | null {
  if (!v || !activeId) return null;
  const sum = sumClipCounts(v.clipKeptCounts(activeId), activeId);
  if (!sum) return null;
  const cloud = v.getCloud(activeId);
  const declared = cloud ? cloud.sourceDeclaredPointCount ?? cloud.declaredPointCount : undefined;
  return {
    ...sum,
    sourceTotal: declared !== undefined && Number.isFinite(declared) && declared > sum.total ? declared : null,
    name: cloud?.name ?? null,
    scansHidden: allScansHidden(v),
    activeHidden: !v.isCloudVisible(activeId),
  };
}

/**
 * Call `changed` when the data under the clip moves: read after each drawn
 * frame, and when another scan becomes active, which need not draw a frame
 * (the strip and the Export scope would keep the last scan's figures until
 * one is drawn). `onFrame` runs on every drawn frame. Returns a stop function.
 */
export function watchClipData(
  v: Pick<Viewer, 'clouds' | 'isCloudVisible' | 'getCloud' | 'layerProjectOffset' | 'streamingCloud' | 'onDrawnFrame'>,
  activeId: () => string | null,
  onActiveChange: ((fn: () => void) => () => void) | undefined,
  changed: () => void,
  onFrame: () => void = () => {},
): () => void {
  let key = clipDataKey(v, activeId());
  const recount = (): void => {
    const next = clipDataKey(v, activeId());
    if (next === key) return;
    key = next;
    changed();
  };
  const offFrame = v.onDrawnFrame(() => { onFrame(); recount(); });
  const offActive = onActiveChange?.(recount);
  return () => { offFrame(); offActive?.(); };
}

/**
 * A scan opened with no clip held: a Clip page still open from the last scan
 * (the page is remembered across scans and reloads) goes back to the Tools
 * home, so the new scan does not open with its box drawn.
 */
export function leaveClipPage(router: Pick<WorkspaceRouter, 'route' | 'navigate'> | null | undefined): void {
  const r = router?.route();
  if (r?.mode === 'work' && r.page === 'clip') router?.navigate({ mode: 'work', page: null });
}

/**
 * Show the Clip panel over an open scan. The box is fitted to the visible
 * scans, unless a clip is held or the user set a box and turned it off.
 * Returns whether it was fitted.
 */
export function showClipPanel(viewer: Pick<Viewer, 'getClip'>, panel: Pick<ClipPanel, 'setVisible' | 'turnedOff' | 'fitToScan'>): boolean {
  panel.setVisible(true);
  // Fitting applies the panel's own state, so it would also turn off a clip a session restored before the scan was shown.
  if (viewer.getClip() || panel.turnedOff) return false;
  panel.fitToScan();
  return true;
}

export function mountClip(d: ClipMountDeps): ClipMount {
  // The placeholder before the Viewer loads is a null cast, so read it as nullable.
  const live = (): Viewer | null => d.viewer() ?? null;
  // Before the panel: its constructor applies, so `watch` may run from inside it.
  const emptyView = mountEmptyView({ ...d.emptyView, clip: { get enabled() { return clipPanel.enabled; }, clear: () => clipPanel.clear() } });
  let watching: (() => void) | null = null;
  // Before the panel: its constructor draws (hides) the outline, which reaches the handles.
  const handles = d.handleHost ? new ClipHandles({
    host: d.handleHost,
    camera: () => live()?.activeCamera ?? null,
    // A picking tool (Draw clipping box arms Measure) owns the pointer: the handles step aside.
    enabled: () => live()?.toolActive !== true,
    onDrag: (box) => clipPanel.previewBounds(box),
    onEnd: (before, after) => { if (after) clipPanel.offerUndoResize(before); else clipPanel.cancelPreview(before); },
  }) : null;
  /** Once the viewer is up, recount when the data under the clip changes. */
  const watch = (v: Viewer): void => {
    if (watching) return;
    emptyView.watch(v);
    watching = watchClipData(v, d.activeId, d.onActiveChange, () => clipPanel.invalidateCount(), () => handles?.update());
  };
  const clipPanel = new ClipPanel({
    // The constructor's setVisible(false) → onApply(null) fires before the
    // deferred Viewer exists, and clearing a clip on none is a no-op.
    onApply: (clip) => {
      const v = live();
      if (!v) return;
      watch(v);
      v.setClip(clip);
    },
    onOutline: (box, active, pageOpen) => { live()?.setClipOutline(box, active); handles?.setBox(pageOpen ? box : null); },
    fitBounds: () => fitMergedBounds(live()?.mergedVisibleBounds(true) ?? null),
    onFocus: () => (d.placeScene ?? ((set) => set()))(() => focusClip(live(), d.toast)),
    canFocus: () => canFocusClip(live()),
    keptCount: () => clipCountFor(live(), d.activeId()),
    // The units the Inspect card gives the same local X, Y, Z (none asserted when unknown).
    units: () => {
      const l = worldCoordLabels(d.crs.current() ?? undefined);
      return [l.xUnit.trim(), l.yUnit.trim(), l.zUnit.trim()];
    },
    // Units and origin are the active scan's, which is named while another open scan is drawn from its own origin.
    frameOf: () => {
      const v = live(), id = d.activeId();
      if (!v || !id || v.clouds().length + (v.streamingCloud ? 1 : 0) < 2 || v.lassoReads(id).oneFrame) return null;
      return v.getCloud(id)?.name ?? null;
    },
    // The same axis names and datum-aware height label as the Inspect card's World group.
    origin: () => {
      if (!d.sceneOrigin || !d.activeId()) return null;
      const crs = d.crs.current() ?? undefined;
      return { value: d.sceneOrigin(), labels: { ...worldCoordLabels(crs), z: heightRowLabel(crs) } };
    },
  });
  // A clip that a session sets is counted again too when the data under it changes.
  clipPanel.subscribe(() => { const v = live(); if (v) watch(v); });
  const levelClip = createLevelClip({
    clip: clipPanel,
    bounds: () => fitMergedBounds(live()?.mergedVisibleBounds(true) ?? null),
    scanKey: () => `${d.activeId() ?? ''}#${live()?.streamingCloud?.id ?? ''}@${d.crs.crsRevision()}`,
  });
  let flow: ClipFlow | null = null;
  const clipFlow = createClipFlowFromShell({
    ...d,
    clipPanel,
    viewer: () => live() as Viewer,
    // The recorded flip every entry point makes, minus opening the Measure
    // page: Draw clipping box stays on the Clip page. A tool switch ends the
    // result card, as the scene-tool command does.
    toggleMeasure: () => {
      const v = live();
      if (!v) return;
      flow?.dismissCard();
      toggleTool(v, d.workflow, 'measure');
    },
  });
  flow = clipFlow;
  clipFlow.lane.append(emptyView.notice.element);
  return { clipPanel, clipFlow, levelClip };
}
