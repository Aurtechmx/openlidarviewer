/**
 * clipFlow.ts: the Box → clip flow and the result card, over narrow ports.
 *
 *   - "Draw clipping box" (Clip page) arms the EXISTING Box measurement tool
 *     and stays on the Clip page, which shows the tool's corner hint; it adds
 *     no tool state. The box it draws is a footprint: the clip takes the
 *     scan's full height (so does a box drawn looking straight down).
 *   - "Isolate this box" and the Measurements row's "Use as clipping region"
 *     are the same function, {@link useBoxAsClip}, so the validation, the
 *     refusal messages and the independent-copy behaviour cannot drift apart.
 *     Once a box drawn from the Clip page has become the clip, the Measure
 *     tool is switched off, so the next clicks on the scene do not start
 *     another box.
 *   - After a measurement completes, one compact result card shows the latest
 *     result (value, caveats, Copy / Open details / clip) beside the viewport.
 *     It is dismissed by the next tool activation and by closing the scan.
 *
 * The active-clipping chip lives here too, driven by the Clip panel's own
 * subscription. Everything the shell must supply is an accessor, so the flow
 * is testable in Node and adds one factory call to `main.ts`.
 */

import { RELOAD_COST } from '../io/loadErrors';
import { streamRecordOf } from '../io/previewRecord';
import { useBoxAsClip, type BoxToClipDeps } from './boxToClip';
import { buildResultModel } from './measureResultModel';
import { MeasureResultCard } from '../ui/MeasureResultCard';
import { el } from '../ui/dom';
import { matchesMobileLayout } from '../ui/isMobileDevice';
import { seatClear, seatFit, watchSeat } from '../ui/hudSeat';
import { copyToClipboard } from '../ui/clipboard';
import type { MeasurementSummary } from '../render/measure/MeasureController';
import type { MeasureSceneContext } from '../render/measure/measureConfidence';
import type { CrsService } from '../geo/CrsService';
import { buildMeasureConfidenceContext } from './measureConfidenceContext';
import type { Viewer } from '../render/Viewer';
import type { MeasurePanel } from '../ui/MeasurePanel';
import type { ClipMode } from '../render/clip/clipBox';

/** The clip panel as the flow sees it. */
interface ClipFlowPanel {
  /** The Box tool's corner hint on the Clip page while a clipping box is drawn; null hides it. */
  setDrawHint?(text: string | null): void;
  /** Whether a clip is on, and which side it keeps: its hidden points cannot take a corner. */
  readonly enabled?: boolean;
  readonly mode?: ClipMode;
}

/** The Box hint, with what an active clip does to the corner picks. */
function drawHintWithClip(text: string, panel: ClipFlowPanel): string {
  if (!panel.enabled) return text;
  const note = panel.mode === 'keep-outside'
    ? 'The clip hides points inside its box, so a corner cannot land there. Turn the clip off to draw across it.'
    : 'The clip hides points outside its box, so a corner cannot land there. Turn the clip off to draw a larger box.';
  return `${text.replace(/[.\s]+$/, '')}. ${note}`;
}

/** Shown on the Clip page while the result card of a box drawn to clip is open. */
const ISOLATE_STEP = 'Box drawn. Press Isolate this box on its result card to clip to it.';

export interface ClipFlowDeps {
  readonly clipPanel: ClipFlowPanel;
  /** The stage overlay the lane is appended to. */
  readonly overlay: { append(...nodes: Node[]): void };
  readonly box: BoxToClipDeps;
  /** Completed measurements' summaries (the Measurements list's own text). */
  readonly summaries: () => readonly MeasurementSummary[];
  /** The scene facts the Measurements panel grades each row against. */
  readonly scene: () => MeasureSceneContext;
  readonly measureOn: () => boolean;
  /** Turn the Measure tool on (recorded, as every entry point does) without leaving the Clip page. */
  readonly armMeasureTool: () => void;
  /** Turn the Measure tool off (recorded) when it is on. */
  readonly stopMeasureTool: () => void;
  readonly setBoxKind: () => void;
  /** Reveal and focus a measurement's row in the Measure page. */
  readonly openDetails: (id: string) => void;
  /** Delete a measurement as its row's × does, with the same Undo offer. */
  readonly deleteMeasurement: (id: string) => void;
  /** Open a profile in the Profile Workbench, the way its row's own button does. */
  readonly openWorkbench?: (id: string) => void;
  /** Whether the Profile Workbench can open now; it cannot in the phone layout. */
  readonly canOpenWorkbench?: () => boolean;
  /** Defaults to the app's clipboard helper. */
  readonly copy?: (text: string) => Promise<boolean>;
  /** True while the camera looks straight down: a box completed then is a footprint. */
  readonly lookingDown?: () => boolean;
  /** Make the Box tool's hint say the box drawn to clip spans the scan's full height. */
  readonly setFootprintHint?: (on: boolean) => void;
  /** Follow the Box tool's hint text; returns the unsubscribe. */
  readonly watchHint?: (fn: (text: string) => void) => () => void;
  /** On a phone, lower the sheet so the scene takes the corner taps. */
  readonly revealScene?: () => void;
}

export interface ClipFlow {
  readonly lane: HTMLElement;
  readonly card: MeasureResultCard;
  /** Clip page entry point: arm the Box tool and remember why. */
  drawClippingBox(): void;
  /** The one conversion both "Isolate this box" and the row action run. */
  isolate(id: string): boolean;
  /** Call after every measurement change. */
  onMeasurementsChanged(): void;
  /** A different tool was activated: the result no longer applies. */
  dismissCard(): void;
  /** The route moved on or off the Clip page; leaving it ends a clipping box still being drawn. */
  setPageOpen(open: boolean): void;
  /** The scan closed. */
  reset(): void;
  dispose(): void;
}

/**
 * What the lane stays below: the measurement toolbar, the progress toast, the
 * project card and the recommended-view chip, wherever they share its column
 * at the top of the stage.
 */
const LANE_CLEAR_OF = ['.olv-measure-bar:not(.olv-hidden)', '.olv-toast:not(.olv-hidden)', '.olv-project-card.olv-visible', '.olv-rvc:not(.olv-hidden)'];
/** What the lane must end above: the active-tool pill, the navigation row and the dock at the bottom. */
const LANE_FLOORS = ['.olv-ati:not(.olv-hidden)', '.olv-navbar', '.olv-dock'];

export function createClipFlow(deps: ClipFlowDeps): ClipFlow {
  /** Set by Draw clipping box; names the card's clip action "Isolate this box". */
  let drawIntent = false;
  let lastCount = 0;
  let lastId: string | null = null;
  /** Boxes that are footprints: drawn to clip, or completed looking straight down. */
  const footprints = new Set<string>();
  let unwatchHint: (() => void) | null = null;
  /** The last box drawn to clip, and the Box tool's current hint. */
  let drawnId: string | null = null;
  let boxHint = '';

  /** The Box hint on the Clip page, after the isolate step while the drawn box's card is open. */
  const paintHint = (): void => {
    if (!drawIntent) return;
    const hint = drawHintWithClip(boxHint, deps.clipPanel);
    deps.clipPanel.setDrawHint?.(drawnId !== null && card.shownId === drawnId ? `${ISOLATE_STEP} ${hint}` : hint);
  };

  /** Draw clipping box is over (a box became the clip, or the tool moved on). */
  const endDraw = (): void => {
    if (!drawIntent && !unwatchHint) return;
    drawIntent = false;
    drawnId = null;
    unwatchHint?.();
    unwatchHint = null;
    deps.setFootprintHint?.(false);
    deps.clipPanel.setDrawHint?.(null);
  };

  const isolate = (id: string): boolean => {
    // Drawn from the Clip page: the Box tool was armed only to draw this box.
    const fromDraw = drawIntent;
    const ok = useBoxAsClip(deps.box, id, { fullHeight: footprints.has(id) });
    if (ok) {
      endDraw();
      card.hide();
      // The box is now the clip; further clicks on the scene must not start
      // Box 2. A box measured on purpose leaves the user's Measure tool as it was.
      if (fromDraw && deps.measureOn()) deps.stopMeasureTool();
    }
    return ok;
  };
  const clipLabel = (): string => (drawIntent ? 'Isolate this box' : 'Use as clipping region');

  const card = new MeasureResultCard({
    onCopy: (m) => {
      if (m.copyText === null) return;
      void (deps.copy ?? copyToClipboard)(m.copyText).then((ok) => deps.box.toast(ok ? 'Result copied.' : 'Could not copy the result.'));
    },
    onOpenDetails: (id) => deps.openDetails(id),
    onUseAsClip: (id) => { isolate(id); },
    onDismiss: () => dismissCard(),
    // The card described a measurement that is gone; the list's Undo toast takes over.
    onDelete: (id) => { card.hide(); deps.deleteMeasurement(id); },
    ...(deps.openWorkbench ? { onOpenWorkbench: deps.openWorkbench } : {}),
    canOpenWorkbench: deps.canOpenWorkbench,
  });
  const lane = el('div', { className: 'olv-flow-lane' }, [card.element]);
  deps.overlay.append(lane);

  // The lane drops below whatever shares its column at the top of the stage:
  // the measurement toolbar, a progress toast, the project card. Each changes
  // size and comes and goes, so they are watched rather than assumed.
  const unwatch = watchSeat(lane, [...LANE_CLEAR_OF, ...LANE_FLOORS], () => {
    seatClear(lane, LANE_CLEAR_OF, 'down');
    seatFit(lane, LANE_FLOORS);
  });

  function dismissCard(): void {
    endDraw();
    card.hide();
  }

  /** The card's measurement left the list, or the list is empty. A clipping box being drawn goes on: Undo takes a corner back to place it again. */
  const clearCard = (): void => {
    drawnId = null;
    card.hide();
  };

  const latest = (): MeasurementSummary | null => {
    const all = deps.summaries();
    return all.length ? all[all.length - 1] : null;
  };

  return {
    lane, card,
    drawClippingBox() {
      // The Clip page stays: the tool is armed in place, never toggled off.
      if (!deps.measureOn()) deps.armMeasureTool();
      deps.setBoxKind();
      // After the tool switch, which dismisses any previous result.
      drawIntent = true;
      deps.setFootprintHint?.(true);
      unwatchHint?.();
      unwatchHint = deps.watchHint?.((text) => { boxHint = text; paintHint(); }) ?? null;
      deps.revealScene?.();
    },
    isolate,
    onMeasurementsChanged() {
      // Esc or another tool ended the Box tool while a clipping box was being drawn.
      if (drawIntent && !deps.measureOn()) endDraw();
      const all = deps.summaries();
      const grewByOne = all.length === lastCount + 1;
      lastCount = all.length;
      const s = latest();
      if (!s) { lastId = null; footprints.clear(); clearCard(); paintHint(); return; }
      if (grewByOne && s.id !== lastId) {
        lastId = s.id;
        if (s.kind === 'box' && (drawIntent || deps.lookingDown?.() === true)) footprints.add(s.id);
        // A box that follows Draw clipping box is the one being isolated;
        // any other result leaves that intent for the box still to come.
        if (s.kind === 'box' && drawIntent) drawnId = s.id;
        card.show(buildResultModel(s, deps.scene()), s.kind === 'box' ? clipLabel() : 'Use as clipping region', s.kind === 'box' && drawIntent);
        paintHint();
        return;
      }
      lastId = s.id;
      // Edited or renamed in place: keep the card on the same figure as the list.
      if (card.shownId === s.id) card.show(buildResultModel(s, deps.scene()), s.kind === 'box' ? clipLabel() : 'Use as clipping region', s.kind === 'box' && drawIntent);
      else if (card.shownId !== null && !all.some((x) => x.id === card.shownId)) clearCard();
      paintHint();
    },
    dismissCard,
    setPageOpen(open) {
      // A box drawn after this is a measurement, with its own height and volume.
      if (!open) endDraw();
    },
    reset() {
      lastCount = 0;
      lastId = null;
      footprints.clear();
      dismissCard();
    },
    dispose() {
      endDraw();
      unwatch();
      card.hide();
      lane.remove();
    },
  };
}

/** What `main.ts` hands over: the shell's late-bound services, as thunks. */
export interface ClipFlowShell {
  readonly clipPanel: ClipFlowPanel & { setOnDrawBox(fn: () => void): void; adoptBounds: BoxToClipDeps['adoptClip'] };
  readonly overlay: ClipFlowDeps['overlay'];
  readonly viewer: () => Viewer;
  /** False until the first scan resolves the (deferred) Viewer. */
  readonly ready: () => boolean;
  readonly activeLayerId: () => string | null;
  /** The active scan's viewer id: a footprint clip reaches its full height even while it is hidden. */
  readonly activeId?: () => string | null;
  readonly openPage: (page: 'clip' | 'measure', options?: { readonly reveal?: boolean }) => void;
  readonly measurePanel: () => Pick<MeasurePanel, 'focusRow' | 'deleteRow' | 'openInWorkbench'> | null;
  /** The measurement mount's own delete, which does not wait for the panel chunk. */
  readonly deleteMeasurement: (id: string) => boolean;
  /** Flip Measure and record it, as the shell's scene-tool command does, without opening its page. */
  readonly toggleMeasure: () => void;
  readonly toast: (message: string) => void;
  /** The CRS service the panel's scene facts are read from. */
  readonly crs: Pick<CrsService, 'current' | 'context' | 'crsRevision'>;
  /** On a phone, lower the sheet so the scene takes the corner taps. */
  readonly revealScene?: () => void;
  /** Run `set` with the clip box it sets, or the camera it frames on the clip box, on their scans (`LayerService.placeScene`). */
  readonly placeScene?: (set: () => void, layerIds?: readonly string[]) => void;
}

/** Build the flow from the shell and give the Clip page its entry point. */
export function createClipFlowFromShell(sh: ClipFlowShell): ClipFlow {
  const v = (): Viewer => sh.viewer();
  const flow = createClipFlow({
    clipPanel: sh.clipPanel,
    overlay: sh.overlay,
    box: {
      measurements: () => v().measure.getMeasurements(),
      activeLayerId: sh.activeLayerId,
      streamLayerId: () => streamRecordOf(v().streamingCloud)?.layerId ?? null,
      layerCount: () => v().clouds().length,
      verticalExtent: () => v().clipVerticalExtent(sh.activeId?.()),
      adoptClip: (c) => sh.clipPanel.adoptBounds(c),
      openClipPage: () => sh.openPage('clip'),
      frameClip: () => { v().frameClip(); },
      placeOn: sh.placeScene,
      toast: sh.toast,
    },
    summaries: () => (sh.ready() ? v().measure.getSummaries() : []),
    scene: () => buildMeasureConfidenceContext(v(), sh.crs.current(), sh.crs.context()),
    measureOn: () => sh.ready() && v().measureMode,
    armMeasureTool: () => { if (!v().measureMode) sh.toggleMeasure(); },
    stopMeasureTool: () => { if (v().measureMode) sh.toggleMeasure(); },
    setBoxKind: () => v().measure.setKind('box'),
    // The page is asked for to be read, so a phone sheet opens rather than drops.
    openDetails: (id) => { sh.openPage('measure', { reveal: true }); const p = sh.measurePanel(); if (p) p.focusRow(id); else sh.toast(`The Measurements list is not available. If it does not appear, reload the page; ${RELOAD_COST}`); },
    deleteMeasurement: (id) => sh.deleteMeasurement(id),
    // The Measure page comes up first, as it does from the Results shelf, so the dock opens beside its row.
    openWorkbench: (id) => {
      sh.openPage('measure');
      const p = sh.measurePanel();
      if (!p) sh.toast(`The Measurements list is not available. If it does not appear, reload the page; ${RELOAD_COST}`);
      else if (!p.openInWorkbench(id)) sh.toast('This profile cannot open in the Profile Workbench: it has no chart. Its row on the Measure page says why.');
    },
    canOpenWorkbench: () => typeof window === 'undefined' || !matchesMobileLayout(window.innerWidth, window.innerHeight, typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches),
    lookingDown: () => sh.ready() && looksDown(v().getCameraPose(), v().measure.worldUp),
    setFootprintHint: (on) => { if (sh.ready()) v().measure.boxFootprint = on; },
    watchHint: (fn) => (sh.ready() ? watchHintText(v().measureElements.hint, fn) : () => {}),
    revealScene: sh.revealScene,
  });
  sh.clipPanel.setOnDrawBox(() => flow.drawClippingBox());
  return flow;
}

/**
 * Follow the Box tool's hint line (the measure bar's polite status text) and
 * hand each new text to `fn`, now and on every change. Returns the stop.
 */
export function watchHintText(bar: HTMLElement, fn: (text: string) => void): () => void {
  const read = (): string => (bar.querySelector('.olv-measure-hint-text')?.textContent ?? '').trim();
  let last = read();
  fn(last);
  if (typeof MutationObserver !== 'function') return () => {};
  const mo = new MutationObserver(() => {
    const text = read();
    if (text !== last) { last = text; fn(text); }
  });
  mo.observe(bar, { childList: true, characterData: true, subtree: true });
  return () => mo.disconnect();
}

/** A box completed with the camera this close to straight down is a footprint (plan view and near it). */
const PLAN_VIEW_DEGREES = 15;

/** Whether a camera at `pose` looks within {@link PLAN_VIEW_DEGREES} of straight down the scene's `up`. */
export function looksDown(
  pose: { readonly position: readonly number[]; readonly target: readonly number[] },
  up: readonly number[],
): boolean {
  const d = [0, 1, 2].map((i) => (pose.target[i] ?? 0) - (pose.position[i] ?? 0));
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 0)) return false;
  const along = (d[0] * (up[0] ?? 0) + d[1] * (up[1] ?? 0) + d[2] * (up[2] ?? 0)) / len;
  return along < -Math.cos((PLAN_VIEW_DEGREES * Math.PI) / 180);
}
