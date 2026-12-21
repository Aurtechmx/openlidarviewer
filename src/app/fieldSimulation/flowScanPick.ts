/**
 * flowScanPick.ts
 *
 * Picking a Flow Pulse cell by clicking the live scan. The same click rules
 * the reference plane's picks follow (`workplaneController.ts`): a press and
 * release within a few pixels is a click, a longer move is an orbit drag and
 * is ignored, and a measure, inspect or annotate tool that is taking clicks
 * owns the canvas, so picking stops rather than competing with it.
 *
 * This module only turns a click into a scene point through the viewer's
 * ordinary point pick. The Lab maps that point to a cell
 * (`sceneToFlowCell` in `render/flowOverlayGeometry.ts`) and hands the cell
 * to the same trace and catchment guards a click on its own map goes
 * through, so a stale result, an off-grid point and a cell with no elevation
 * are refused the same way.
 *
 * READ ONLY. Nothing here writes to the scan, the viewer or the run.
 */

import type { FlowScenePoint } from '../../render/flowOverlayGeometry';

/** The viewer surface a pick reads. `Viewer` satisfies it structurally. */
export interface FlowScanPickViewer {
  /** The scan point under a screen position, in scene coordinates, or null. */
  pickPoint(ndcX: number, ndcY: number): FlowScenePoint | null;
  /** A picking tool (measure, inspect, annotate) owns canvas clicks while true. */
  readonly toolActive?: boolean;
}

/** The canvas the picks are read from. */
export interface FlowScanPickCanvas {
  readonly clientWidth: number;
  readonly clientHeight: number;
  addEventListener(type: 'pointerdown' | 'pointerup', listener: (e: PointerEvent) => void): void;
  removeEventListener(type: 'pointerdown' | 'pointerup', listener: (e: PointerEvent) => void): void;
}

/** What the Lab needs to pick on the scan: the viewer and its canvas. */
export interface FlowScanPickTarget {
  readonly viewer: FlowScanPickViewer;
  readonly canvas: FlowScanPickCanvas;
}

export interface FlowScanPickHandlers {
  /** A click landed on a scan point. */
  onPoint(point: FlowScenePoint): void;
  /** A click found no scan point under the cursor. */
  onMiss(message: string): void;
  /** Picking ended without the Lab asking. */
  onStop(message: string): void;
}

export interface FlowScanPick {
  readonly active: boolean;
  /** Start listening for clicks. Returns why it could not start, or null. */
  begin(): string | null;
  /** Stop listening. Idempotent. */
  cancel(): void;
}

/** Pointer travel, in CSS pixels, below which a press and release is a click. */
const CLICK_SLOP_PX = 5;

export const SCAN_PICK_TOOL_BUSY = 'Another tool is taking clicks on the scan. Leave it (Esc), then pick.';
export const SCAN_PICK_STOPPED = 'Picking stopped: another tool is taking clicks on the scan.';
export const SCAN_PICK_MISS = 'No scan point under the cursor. Click on the points.';

export function createFlowScanPick(target: FlowScanPickTarget, handlers: FlowScanPickHandlers): FlowScanPick {
  let active = false;
  let press: { x: number; y: number } | null = null;

  const onDown = (e: PointerEvent): void => {
    if (e.button === 0) press = { x: e.offsetX, y: e.offsetY };
  };
  const onUp = (e: PointerEvent): void => {
    const start = press;
    press = null;
    if (!active || e.button !== 0 || !start) return;
    if (Math.hypot(e.offsetX - start.x, e.offsetY - start.y) > CLICK_SLOP_PX) return; // an orbit drag
    if (target.viewer.toolActive) {
      stop();
      handlers.onStop(SCAN_PICK_STOPPED);
      return;
    }
    const w = target.canvas.clientWidth;
    const h = target.canvas.clientHeight;
    if (!w || !h) return;
    const hit = target.viewer.pickPoint((e.offsetX / w) * 2 - 1, -(e.offsetY / h) * 2 + 1);
    if (!hit) {
      handlers.onMiss(SCAN_PICK_MISS);
      return;
    }
    handlers.onPoint({ x: hit.x, y: hit.y, z: hit.z });
  };

  const stop = (): void => {
    if (!active) return;
    active = false;
    press = null;
    target.canvas.removeEventListener('pointerdown', onDown);
    target.canvas.removeEventListener('pointerup', onUp);
  };

  return {
    get active() { return active; },
    begin() {
      if (target.viewer.toolActive) return SCAN_PICK_TOOL_BUSY;
      if (active) return null;
      active = true;
      target.canvas.addEventListener('pointerdown', onDown);
      target.canvas.addEventListener('pointerup', onUp);
      return null;
    },
    cancel: stop,
  };
}
