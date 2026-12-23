/**
 * toolActions.ts
 *
 * The tool dock's actions: Measure, Inspect, Annotate, the two derived
 * classification runs, and the lasso volume with its selection basis.
 */
import { scanRequired, type Action } from '../../ui/actionRegistry';
import { AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME } from '../../render/class/classifyCopy';
import type { Viewer } from '../../render/Viewer';
import type { WorkflowController } from '../../ui/WorkflowController';
import { toggleLasso, type LassoVolumeTool } from '../../ui/LassoVolumeTool';
import type { SceneTool } from '../toggleTool';
import type { MeasurementKind } from '../../render/measure/types';
import { keyDisplayFor } from '../../ui/keyBindings';
import { canFocusClip, focusClip, NO_CLIP_TO_FOCUS } from '../clipFocus';
import { actionTitle } from '../../ui/actionDescriptors';

export interface ToolActionDeps {
  getViewer: () => Viewer;
  workflowController: WorkflowController;
  lassoVolumeTool: LassoVolumeTool;
  syncLassoButton: () => void;
  runDeriveClassification: () => Promise<void>;
  runFillUnclassified: () => Promise<void>;
  showLassoToast: (message: string) => void;
  /** Guidance for a tool the user just chose; falls back to `showLassoToast`. */
  showToolHint?: (message: string) => void;
  /**
   * The shared scene-tool command (`runSceneTool`). The dock and the keyboard
   * call the same function, so every entry point toggles, records and reveals
   * the Tools page identically.
   */
  runTool: (tool: SceneTool) => void;
  hasScan?: () => boolean;
  /** Run `set`, which frames the camera on the clip box, on the scan of the box (`LayerService.placeScene`). */
  placeScene?: (set: () => void) => void;
  /** Whether a lasso result is waiting to be saved, and the Save that keeps it. */
  hasPendingLassoSave?: () => boolean;
  saveLassoVolume?: () => void;
  /** Open a tool's page without toggling the tool. */
  openToolPage?: (page: 'measure') => void;
}

/** A palette row per kind of measurement; the titles read as the kind first, so typing it finds it. */
const MEASURE_KINDS: ReadonlyArray<readonly [kind: MeasurementKind, title: string, hint: string, keywords: readonly string[]]> = [
  ['distance', 'Distance measurement', 'Straight line between two points.', ['length', 'distance']],
  ['polyline', 'Polyline measurement', 'Length of a path of several points.', ['path', 'polyline']],
  ['area', 'Area measurement', 'Area of a drawn polygon.', ['polygon', 'area']],
  ['height', 'Height measurement', 'Vertical difference between two points.', ['vertical', 'height']],
  ['angle', 'Angle measurement', 'Angle at a point between two arms.', ['corner', 'angle']],
  ['slope', 'Slope measurement', 'Rise over run between two points.', ['grade', 'slope']],
  ['profile', 'Profile measurement', 'Ground profile along a drawn line.', ['section', 'cross-section', 'profile']],
  ['box', 'Box measurement', 'Size and volume of a box.', ['cuboid', 'box']],
  ['volume', 'Volume measurement', 'Cut and fill inside a drawn polygon.', ['stockpile', 'cut and fill', 'fill', 'volume']],
];

/** Said when a whole-scan class action is offered while only a stream is open. */
const STREAMING_SCAN = 'Needs a fully loaded scan; it does not run on a streaming one.';

export function contributeToolActions(deps: ToolActionDeps): Action[] {
  // A stream has no active static scan, so the classify actions cannot run on it.
  const wholeScanUnavailable = (): string | undefined => {
    const v = deps.getViewer();
    return scanRequired(deps.hasScan) ?? (v.hasStreamingCloud && v.clouds().length === 0 ? STREAMING_SCAN : undefined);
  };
  const actions: Action[] = [];
  actions.push(
    {
      id: 'tool.measure',
      get unavailable() { return scanRequired(deps.hasScan); },
      keys: keyDisplayFor('tool-measure'),
      title: actionTitle('tool.measure'),
      section: 'Tools',
      hint: 'Distance, area, height, volume, profile.',
      keywords: ['distance', 'area', 'volume'],
      run: () => {
        deps.runTool('measure');
      },
    },
    ...MEASURE_KINDS.map(([kind, title, hint, keywords]): Action => ({
      id: `tool.measure.${kind}`,
      get unavailable() { return scanRequired(deps.hasScan); },
      title,
      section: 'Tools',
      hint,
      keywords,
      searchOnly: true,
      run: () => {
        const viewer = deps.getViewer();
        // Measure stays on when it already is; the controller says what a change of kind discards.
        if (viewer.measureMode) deps.openToolPage?.('measure');
        else deps.runTool('measure');
        viewer.measure.setKind(kind);
      },
    })),
    {
      id: 'tool.inspect',
      get unavailable() { return scanRequired(deps.hasScan); },
      keys: keyDisplayFor('tool-inspect'),
      title: actionTitle('tool.inspect'),
      section: 'Tools',
      hint: 'Read attributes of any point under the cursor.',
      keywords: ['point', 'point info', 'attributes'],
      run: () => {
        deps.runTool('inspect');
      },
    },
    {
      id: 'tool.annotate',
      get unavailable() { return scanRequired(deps.hasScan); },
      keys: keyDisplayFor('tool-annotate'),
      title: actionTitle('tool.annotate'),
      section: 'Tools',
      hint: 'Drop notes, info, warnings, or issues on points.',
      keywords: ['note', 'comment', 'mark'],
      run: () => {
        deps.runTool('annotate');
      },
    },
    {
      id: 'tool.clip',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: actionTitle('tool.clip'),
      section: 'Tools',
      hint: 'Show only the points inside a box, or hide them.',
      keywords: ['slab', 'section', 'crop', 'box', 'hide'],
      help: {
        summary: 'Restricts what the viewer draws to an axis-aligned box without changing the source scan. A point-cloud export made while the clip is on carries the clipped points, not the whole cloud.',
      },
      run: () => {
        deps.runTool('clip');
      },
    },
    {
      id: 'tool.clip-focus',
      get unavailable() { return scanRequired(deps.hasScan) ?? (canFocusClip(deps.getViewer()) ? undefined : NO_CLIP_TO_FOCUS); },
      title: 'Focus clipped region',
      section: 'Tools',
      hint: 'Move the view to the part of the scan the clip keeps.',
      keywords: ['clip', 'frame', 'zoom', 'box'],
      run: () => (deps.placeScene ?? ((set) => set()))(() => focusClip(deps.getViewer(), deps.showLassoToast)),
    },
    {
      id: 'tool.classify',
      get unavailable() { return wholeScanUnavailable(); },
      title: AUTO_CLASSIFY_NAME,
      section: 'Tools',
      hint: 'Derived (heuristic, not survey-grade): estimates ground, vegetation and buildings for a scan without classes.',
      keywords: ['classify', 'auto-classify', 'classification', 'ground', 'vegetation', 'building', 'trees', 'roofs', 'bare earth', 'ground filter', 'dtm', 'segment', 'auto'],
      run: () => {
        void deps.runDeriveClassification();
      },
    },
    {
      id: 'tool.fillUnclassified',
      get unavailable() { return wholeScanUnavailable(); },
      title: FILL_UNCLASSIFIED_NAME,
      section: 'Tools',
      hint: "Derived (heuristic, not survey-grade): classifies only the unclassified points and keeps the file's own classes.",
      keywords: ['classify', 'classification', 'fill', 'gaps', 'unclassified', 'producer', 'preserve'],
      run: () => {
        void deps.runFillUnclassified();
      },
    },
    {
      id: 'tool.lasso-volume',
      get unavailable() { return scanRequired(deps.hasScan); },
      title: 'Lasso volume',
      section: 'Tools',
      keys: keyDisplayFor('lasso-toggle'),
      hint: 'Draw a freeform shape to measure a 3D volume.',
      keywords: ['select', 'shape', 'cut', 'fill'],
      run: () => toggleLasso(
        { tool: deps.lassoVolumeTool, viewer: () => deps.getViewer(), syncButton: deps.syncLassoButton, clearPending: () => {} },
        deps.hasScan ?? (() => true),
        deps.showToolHint ?? deps.showLassoToast,
      ),
    },
    {
      id: 'tool.lasso-volume-save',
      get unavailable() { return deps.hasPendingLassoSave?.() ? undefined : 'Draw a lasso first.'; },
      title: 'Save last lasso volume',
      section: 'Tools',
      hint: 'Keep the last lasso result in the Measurements list.',
      keywords: ['save', 'keep', 'result'],
      run: () => deps.saveLassoVolume?.(),
    },
    {
      id: 'tool.lasso-selection-basis',
      title: 'Lasso selection basis',
      section: 'Tools',
      hint: 'Whether a lasso measures every depth along the ray or only the surfaces the camera can see.',
      keywords: ['occlusion', 'hidden', 'behind', 'depth', 'through', 'visible', 'volume'],
      run: () => {
        // Two different measurements of the same drawn shape, so the toast
        // names the one now armed rather than reporting a setting changed.
        const next =
          deps.lassoVolumeTool.selectionBasis === 'occluded-excluded'
            ? 'through-surfaces'
            : 'occluded-excluded';
        deps.lassoVolumeTool.selectionBasis = next;
        deps.syncLassoButton(); // the tool pill names the basis
        deps.showLassoToast(
          next === 'occluded-excluded'
            ? 'Lasso measures visible surfaces only: points hidden behind nearer ones are left out.'
            : 'Lasso measures all depths along the ray: points behind a surface are included.',
        );
      },
    },
  );
  return actions;
}
