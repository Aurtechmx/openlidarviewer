/**
 * checkpointReview.ts: the checkpoints of one comparison, listed in a side
 * panel and marked on the scan.
 *
 * One review is open at a time and belongs to one frozen comparison. It ends,
 * with its markers and its panel, when the terrain it was made on is not the
 * one on screen, when the comparison is dropped, or when it is closed. The
 * terrain panel tells of a new result, the terrain runner of a scan, class or
 * coordinate system change, and every drawn frame and every press checks the
 * comparison again, so a review cannot draw over another terrain.
 *
 * The review reads the comparison and changes nothing in it. What is listed,
 * selected or marked is not in the results files, the saved session or a
 * review package, whose picture is taken without the markers.
 */
import { registerCheckpointReviewInvalidator } from '../lazyChunks';
import type { Viewer } from '../render/Viewer';
import { CheckpointOverlay } from '../render/CheckpointOverlay';
import { buildCheckpointMarkers, multiplyMatrices, pickCheckpoints, projectPoint, type CheckpointMarkerBuffers, type CheckpointMarkerFrame, type CheckpointPickView } from '../render/checkpointMarkerGeometry';
import type { SceneOverlayHost } from '../render/sceneLineOverlay';
import type { CheckpointRowName } from '../validation/checkpointReview';
import type { CheckpointComparison } from '../validation/checkpointTerrain';
import { createCheckpointReviewPanel, type CheckpointReviewPanel } from '../ui/checkpointReviewPanel';
import { returnFocus } from '../ui/focusReturn';
import { marksHeldBack, ownSceneMarks } from './packagePictureHold';
import { overlayRegistry } from './overlayRegistry';
import { showSidePanel } from './sidePanelRoom';

/** What the review reads of the viewer. Absent members turn off what needs them. */
export type CheckpointScanViewer = Partial<Pick<Viewer, 'toolActive' | 'toolMode' | 'navMode' | 'applyCameraPose' | 'cameraGoal' | 'onDrawnFrame'>> & {
  readonly activeCamera?: {
    readonly projectionMatrix: { readonly elements: ArrayLike<number> };
    readonly matrixWorldInverse: { readonly elements: ArrayLike<number> };
  };
};

export interface CheckpointScanCanvas {
  readonly clientWidth: number;
  readonly clientHeight: number;
  addEventListener(type: 'pointerdown' | 'pointerup', listener: (e: PointerEvent) => void): void;
  removeEventListener(type: 'pointerdown' | 'pointerup', listener: (e: PointerEvent) => void): void;
}

export interface CheckpointReviewInput {
  readonly comparison: CheckpointComparison;
  readonly frame: CheckpointMarkerFrame;
  readonly unit: string;
  readonly about: string;
  /** What a row of the checkpoint file is called; a line when not given. */
  readonly rowName?: CheckpointRowName;
  /** Why the surveyed positions cannot be placed on the scan, or null when they can. */
  readonly unplaced: string | null;
  readonly host: SceneOverlayHost | null;
  readonly scan: { readonly viewer: CheckpointScanViewer; readonly canvas: CheckpointScanCanvas } | null;
  readonly isStale: () => boolean;
  readonly onResultChange?: (fn: () => void) => () => void;
  readonly toast: (message: string) => void;
  /** Open the comparison's settings again. `from` takes the focus back when they close. */
  readonly reopen: (from: HTMLElement | null) => void;
}

export const REVIEW_ENDED = 'The terrain on screen changed, so the checkpoint review was closed. Run terrain analysis and compare again.';
const NO_MARKER_IN_VIEW = 'No marker is in view.';

/** Pointer travel, in CSS pixels, below which a press and release is a click. */
const CLICK_SLOP_PX = 5;
const PICK_PX = 12;
const TOUCH_PICK_PX = 24;

interface Review {
  readonly comparison: CheckpointComparison;
  readonly isStale: () => boolean;
  readonly reopen: () => void;
  readonly panel: CheckpointReviewPanel;
  readonly end: () => void;
}

let live: Review | null = null;
/** Counts comparisons reviewed, so the rows of two of them never share a key. */
let opened = 0;

/** Close the open review and remove its markers, saying why when there is a reason to give. */
export function endCheckpointReview(): void {
  const r = live;
  live = null;
  r?.end();
}

/** Return to the settings of the open review. False when none is open on the terrain on screen. */
export function reopenCheckpointSettings(): boolean {
  if (live?.isStale()) endCheckpointReview();
  live?.reopen();
  return live !== null;
}

/**
 * Show the review of a comparison, or the one already open on it with its
 * list, filters and selection. Returns what gives it the focus.
 */
export function showCheckpointReview(d: CheckpointReviewInput): () => void {
  if (live?.comparison !== d.comparison) open(d);
  const mine = live;
  return () => { if (live === mine) mine?.panel.focusRow(); };
}

function open(d: CheckpointReviewInput): void {
  endCheckpointReview();
  const { samples } = d.comparison;
  const opener = document.activeElement as HTMLElement | null;
  const unplaced = d.unplaced ?? (d.host ? null : 'Markers are not drawn: the scan view is not available.');
  const overlay = unplaced === null ? new CheckpointOverlay(d.host!) : null;
  const viewer = d.scan?.viewer;
  const canvas = d.scan?.canvas;
  const undo: Array<() => void> = [];
  let drawn: CheckpointMarkerBuffers | null = null;
  let shown = true;
  const draw = (): void => { overlay?.setVisible(shown && !marksHeldBack()); };

  /** Whether this review still describes the terrain on screen; it ends when it does not. */
  const current = (): boolean => {
    if (live !== review) return false;
    if (!d.isStale()) return true;
    endCheckpointReview();
    d.toast(REVIEW_ENDED);
    return false;
  };
  const view = (): CheckpointPickView | null => {
    const c = viewer?.activeCamera;
    if (!c || !canvas?.clientWidth || !canvas.clientHeight) return null;
    return { matrix: multiplyMatrices(c.projectionMatrix.elements, c.matrixWorldInverse.elements), width: canvas.clientWidth, height: canvas.clientHeight };
  };
  const scenePoint = (row: number): [number, number, number] => {
    const { x, y, z } = samples[row]!.row;
    const o = d.frame.worldOrigin;
    return [x - o.x, y - o.y, z - o.z];
  };
  const centre = (row: number): void => {
    if (!current() || !viewer?.cameraGoal || !viewer.applyCameraPose) return;
    const at = scenePoint(row);
    const { position, target } = viewer.cameraGoal();
    // Walk and Fly turn to the marker from where the camera stands: their target is one unit ahead of it, not a place on the scan.
    const turn = viewer.navMode === 'walk' || viewer.navMode === 'fly';
    const from: [number, number, number] = turn ? position : [position[0] + at[0] - target[0], position[1] + at[1] - target[1], position[2] + at[2] - target[2]];
    if (Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]) > 1e-6) viewer.applyCameraPose({ position: from, target: at });
    d.host?.requestFrame();
  };
  const pick = (x: number, y: number, radius: number): number[] => {
    const v = view();
    return v && drawn && shown ? pickCheckpoints(drawn, v, x, y, radius) : [];
  };

  const panel = createCheckpointReviewPanel({
    comparison: d.comparison,
    unit: d.unit,
    originZ: d.frame.worldOrigin.z,
    about: d.about,
    ...(d.rowName ? { rowName: d.rowName } : {}),
    unplaced,
    focusPrefix: `checkpoint-${++opened}`,
    onRows: (rows) => {
      if (!overlay) return;
      drawn = buildCheckpointMarkers(samples, rows, d.frame);
      overlay.set(drawn);
    },
    onSelect: (row, from) => {
      if (!overlay || !current()) return;
      const b = row === null ? null : buildCheckpointMarkers(samples, [row], d.frame);
      overlay.select(b);
      if (row !== null && from === 'list' && b!.checkpoints > 0) centre(row);
    },
    onCentre: centre,
    onNearest: () => {
      const v = current() ? view() : null;
      if (!v) return;
      // The view turns about its target, which the opening fit can draw off the middle of the canvas.
      const target = viewer?.cameraGoal?.().target;
      const [x, y] = (target && projectPoint(v, ...target)) || [v.width / 2, v.height / 2];
      const rows = pick(x, y, Infinity);
      if (rows.length > 0) panel.picked(rows, true);
      else panel.say(NO_MARKER_IN_VIEW);
    },
    onMarkers: (on) => { entry.set(on); overlayRegistry.changed(); },
    onBack: (from) => { if (current()) d.reopen(from); },
    onClose: () => {
      endCheckpointReview();
      returnFocus(opener);
    },
  });

  const entry = {
    id: 'checkpoints',
    label: 'Checkpoint markers',
    saved: false as const,
    isAvailable: () => live === review,
    get: () => shown,
    set: (on: boolean) => {
      shown = on;
      draw();
      panel.setMarkersShown(on);
    },
  };

  const review: Review = {
    comparison: d.comparison,
    isStale: d.isStale,
    reopen: () => d.reopen(null),
    panel,
    end: () => {
      for (const fn of undo) fn();
      overlay?.dispose();
      const hadFocus = panel.element.contains(document.activeElement);
      panel.dispose();
      if (hadFocus) returnFocus(opener);
    },
  };
  live = review;
  registerCheckpointReviewInvalidator(() => {
    if (!live) return;
    endCheckpointReview();
    d.toast(REVIEW_ENDED);
  });
  undo.push(() => registerCheckpointReviewInvalidator(null));
  const leave = d.onResultChange?.(() => { current(); });
  if (leave) undo.push(leave);

  showSidePanel(panel.element);
  if (!overlay) return;
  entry.set(true);
  undo.push(overlayRegistry.register(entry), ownSceneMarks({ note: 'The checkpoint markers on the scan are left out of the picture.', shown: () => shown, redraw: draw }));

  const left = viewer?.onDrawnFrame?.(() => { current(); });
  if (left) undo.push(left);
  if (!canvas) return;
  let press: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent): void => { press = e.button === 0 ? { x: e.offsetX, y: e.offsetY } : null; };
  const onUp = (e: PointerEvent): void => {
    const start = press;
    press = null;
    if (!start || e.button !== 0 || Math.hypot(e.offsetX - start.x, e.offsetY - start.y) > CLICK_SLOP_PX) return;
    // A tool that reads clicks on the scan keeps them.
    if (viewer?.toolActive || viewer?.toolMode === 'probe' || !current()) return;
    const rows = pick(e.offsetX, e.offsetY, e.pointerType === 'touch' ? TOUCH_PICK_PX : PICK_PX);
    if (rows.length > 0) panel.picked(rows, false);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  undo.push(() => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
  });
}
