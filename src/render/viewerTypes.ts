/**
 * viewerTypes.ts
 *
 * The data shapes the Viewer's public methods take and return: the lasso
 * volume result, the listener sets the app subscribes with, the active tool
 * mode and the handle of a built point mesh. `Viewer.ts` re-exports each one,
 * so importers keep resolving them from the Viewer module.
 */

import type { InstancedBufferAttribute, Mesh, PointsNodeMaterial } from 'three/webgpu';
import type { NavMode } from './NavController';
import type { PointInfo } from './pointInfo';
import type { StockpileBandInputs } from './measure/stockpileBandInputs';
import type { LassoSelectionBasisReport } from './measure/lassoVolumeCompute';
import type { VolumeBudgetDecision } from './measure/volumeBudget';
import type { VolumeResult } from './measure/polygonVolumeSample';

/** Return shape from {@link Viewer.computeLassoVolume}. */
export interface LassoVolumeReturn {
  /** Cut / fill / footprint computed against the selected 3D points. */
  readonly result: VolumeResult;
  /**
   * Everything the ` · Stockpile: V ± σ (±%)` band needs, WITHOUT computing it.
   * Producing it here kept the whole estimator in the eager Viewer chunk to
   * serve a line that cannot appear until someone draws a lasso; the caller
   * loads it when it has a band to show (see `loadStockpilePresenter`).
   */
  /** The estimator behind {@link result}, named here so `main.ts` need not import the registry. */
  readonly volumeMethod: string;
  /** Whether the clip box or a class filter held candidates back. */ readonly selectionRestrictedByVisibility: boolean;

  readonly stockpileInputs: StockpileBandInputs;
  /** Number of cloud points that fell inside the lasso. */
  readonly selectedCount: number;
  /** Which selection basis the figures were measured on, and what it cost. */
  readonly selectionBasis: LassoSelectionBasisReport;
  /** The lasso path the user drew (echoed back for the report card). */
  readonly lasso: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  /**
   * Per-static-cloud selected indices, suitable for passing into
   * {@link Viewer.setSelectionHighlight}. Streaming clouds are not
   * highlight-addressable per index — their meshes get their own
   * follow-up surface in a later cut.
   */
  readonly selectionByCloudId: ReadonlyMap<string, ReadonlyArray<number>>;
  /**
   * Adaptive-degradation verdict for this workload. `downsample: false`
   * means the walk was exhaustive; `true` means every `stride`-th
   * point was tested so the inspector can surface a "sampled" caveat.
   */
  readonly budget: VolumeBudgetDecision;
  /**
   * 3D convex-hull footprint polygon, vertices lifted to the
   * reference plane. Used by the "Save to session" path to persist
   * the lasso volume as a regular Volume measurement. Empty when the
   * selection collapsed to a degenerate hull.
   */
  readonly polygon3D: ReadonlyArray<[number, number, number]>;
  /** Reference Z used by the cut/fill integration. */
  readonly referenceZ: number; /** Drawn lasso, or the selection outline when the drawn shape crosses itself. */ readonly footprintBasis?: 'drawn-lasso' | 'convex-hull';
}

/** UI-facing navigation events the app can subscribe to. */
export interface NavListeners {
  onModeChange?: (mode: NavMode, byKey?: boolean) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onToggleHelp?: () => void; keysBlocked?: () => boolean; // true while an open dialog owns the keyboard
  /** The R key framed all; the camera is already moving. */
  onReset?: () => void;
}

/** UI-facing measurement events the app can subscribe to. */
export interface MeasureListeners {
  onModeChange?: (active: boolean) => void;
}

/** UI-facing point-inspection events the app can subscribe to. */
export interface InspectListeners {
  onModeChange?: (active: boolean) => void;
}

/** UI-facing annotation events the app can subscribe to. */
export interface AnnotateListeners {
  onModeChange?: (active: boolean) => void;
}

/** UI-facing live-probe events the app can subscribe to. */
export interface ProbeListeners {
  onModeChange?: (active: boolean) => void;
  onHoverInfo?: (info: PointInfo | null) => void;
}

/**
 * The picking tool that currently owns canvas clicks, if any. Only one is
 * ever active. `probe` is a passive hover-probe that keeps navigation live;
 * `slice` is reserved for a future section tool.
 */
export type ToolMode =
  | 'none'
  | 'measure'
  | 'inspect'
  | 'annotate'
  | 'probe'
  | 'slice'
  | 'lasso';

/** A built (but not yet mounted) instanced-quad point mesh and its handles. */
export interface PointMeshHandle {
  mesh: Mesh;
  material: PointsNodeMaterial;
  colorAttr: InstancedBufferAttribute;
  /**
   * The per-point ASPRS classification attribute (`aClass`), one value per
   * instance, or `null` when the source cloud carried no classification
   * channel. The class-visibility mask multiplies the resolved point size
   * by `mask[aClass]`, so a mesh without this attribute is never affected
   * by class filtering (it stays fully visible).
   */
  classAttr: InstancedBufferAttribute | null;
}
