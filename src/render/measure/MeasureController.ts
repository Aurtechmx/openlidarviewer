/**
 * MeasureController.ts
 *
 * The measurement toolkit's orchestrator. It owns the placed measurements,
 * the in-progress draft, the active measurement kind, the live-preview
 * cursor, the kind-picker toolbar, and the instruction hint; it delegates
 * all SVG drawing to `MeasureOverlay`.
 *
 * The straight-line distance tool is preserved exactly as the `distance`
 * kind so its long-standing behaviour does not regress. Browser-bound
 * (DOM): not imported in Node tests. The measurement maths it relies on is
 * the pure, unit-tested `geometry.ts` / `format.ts`.
 */

import { areaRingVerdictCached, type AreaRingVerdict } from './areaValidity';
import { listenToDragPointer } from './dragPointer';
import type * as THREE from 'three/webgpu';
import { el, politeStatus } from '../../ui/dom';
import { installNativeTitleStrip, setStrippableTitle } from './nativeTitleStrip';
import {
  KIND_ICON,
  ICON_UNDO,
  ICON_UNITS,
  ICON_DONE,
  ICON_FINISH,
  ICON_CLEAR,
} from './measureIcons';
import type { Vec3 } from '../navMath';
import type {
  Measurement,
  MeasurementKind,
  ProfileChartSample,
  UnitSystem,
  VolumeRecord,
} from './types';
import { checkedVolumeRecord, unitCheckedVolumeRecord, volumeUnitFactorsOf, crossFrameRefusalText, volumeFootprintPlanVerdict, GEOGRAPHIC_NOT_AVAILABLE, MIN_POINTS, UP_AXIS_CONFLICT, VERTICAL_NOT_AVAILABLE, VERTICAL_SCALE_NOT_AVAILABLE, frameRefusalText, heightsRefuseKind, isFull, NO_MAP_AREA_HEIGHTS_APART, ownerNotOpen, pickedUnitFrame, upAxisRefusesKind, type MeasureUnitFrame } from './types';
import type { WorkOwnership } from '../../model/workOwnership';
import type { ProfileFileRead } from '../../science/profileFileRead';
import type { ProfileProvenance, ProfileProvenanceInput, ProfileUnitContext } from './profileProvenance';
import { stampProfileSample, profileUnitContextOf } from './profileSampleStamp';
import { clearProfileSample, LoadedSamples } from './profileLoadedSample';
import { addShapePoint, claimShapePoints, reopenedShape, scansByPoint, setPointScans, shapeAsItIs, shapeBeforeSave, takeShapePoint, type OpenShape } from './openShape';
import { boxCornerScans, nameScans, SavedPointScans, type PointScans } from './pointScans';
import type { WithheldReadCounts } from '../../science/withheldCounts';
import {
  distance,
  bearingDegrees,
  polylineLength,
  polygonAreaPlanar,
  polygonAreaHorizontal,
  verticalDelta,
  slopeBetween,
  angleAtVertex,
  profileMetrics,
  boxFromCorners,
  boxMetrics,
  boxCorners,
  BOX_EDGES,
  elevationDatumOffset,
  toMetricFrame, unresolvedHeadlineFor, unresolvedKeysFor, type AxisSteps,
} from './geometry';
import { flatBox } from './geometry';
import { resizeBoxByCorner, BOX_CORNER_INDICES, type BoxCornerIndex } from './boxEdit';
import { areaBreakdown, lineBreakdown } from './measureBreakdown';
import type { AreaBreakdown, LineBreakdown } from './measureBreakdown';
import type { SnapResult, Segments } from './snap';
import { ProjectSnapIndex, eligibleSnapLayers, measurementSnapEdges, snapWorldRadius, type ProjectSnapResult, type ReadyLayer, type SnapLayerEntry } from './projectSnap';
import { gradeMeasurement, type MeasurementTrust } from './measurementTrust';
import { unitFactsOf, type MeasureUnitFacts } from './measureConfidence';
import {
  formatLengthRender,
  formatLengthsInSharedUnit,
  formatAreaRender,
  formatAngle,
  formatArmAngle,
  ANGLE_UNDEFINED_READOUT,
  formatFramedBearing,
  type BearingFrame,
  formatGrade,
  formatProfileHeadline, formatProfileHeadlineNote,
  formatBoxHeadline, splitBoxClipNote,
  formatVolume,
  formatElevation,
  isUsSurveyFoot,
  type FootKind,
  formatUnitUnverified,
  UNIT_UNVERIFIED_MEASURE_NOTICE,
  GEOGRAPHIC_CRS_MEASURE_NOTICE,
  volumeBaseLevelClause,
  volumeEqualAreaBaseText,
  volumeCaveatClauses,
  volumeFiguresWithheld,
  volumeWithheldClause,
} from './format';
// B2 (v0.4.5) — one unit seam: the chart series is converted render-units →
// metres in `getSummaries` by the same module the panel/CSV/PDF read, so
// labels and raw numerals can never drift apart.
import { scaleProfileSamples } from './profileSummary';
import { stationsAlongLine, type ProfileStation } from './profileStations';
import { buildProfileFrame } from './profileGeometry';
// B7/B8 (v0.4.5) — pure clamp + unit conversion for the resample path, read
// from the sampler module so panel inputs, clamp and tests share one rule.
// The encode/decode pair is the persistence seam: the user's last-applied
// sampler parameters survive a reload and shape the next profile drawn.
import {
  PROFILE_SAMPLER_DEFAULTS_KEY,
  decodeSamplerParams,
  encodeSamplerParams,
  profileSampleParams,
} from './profileSampler';
// Guarded localStorage access — the same seam every UI preference uses;
// storage failures degrade to "the preference doesn't persist", never throw.
import { storageGet, storageSet } from '../../ui/safeStorage';
import { autoReferenceZ } from './volume';
import { MeasureOverlay, supportWord } from './MeasureOverlay';
import { TOUCH_SLOP_PX, closeRadiusPx, snapRadiusPx } from '../touchTapGate';
import type { VerticalReference } from '../../geo/height';
import type { TrueNorthGap } from '../../export/sheetKit/trueNorth';
import type {
  OverlayModel,
  OverlayVertex,
  OverlayEdge,
  OverlayPolygon,
  OverlayLabel,
} from './MeasureOverlay';

/** A press that travels further than this before release is a drag, not a click (CSS px). */
const CLICK_SLOP_PX = 4;
/** The open-ended kinds: they take any number of vertices and close on the first one. */
const firstVertexKind = (k: MeasurementKind): boolean => k === 'area' || k === 'volume' || k === 'polyline' || k === 'profile';

/**
 * Why a profile has no chart, or a volume no cut and fill. `frames`: the scans it was drawn on are the reason.
 * `apart`: the reason was noted while those scans were drawn from different origins, so its points do not lie
 * together once the scans share a frame.
 */
interface UnreadNote { readonly text: string; readonly frames?: true; readonly apart?: true }

/** Whether two box corners sit at one height along `up`, so the box has no volume. */
/** A deleted measurement and where it sat, for an Undo. */
export interface RemovedMeasurement {
  readonly measurement: Measurement;
  readonly index: number;
  readonly chartWithheld?: UnreadNote; // why it has no chart or no cut and fill, for an Undo to bring back
}

/** Touch devices say "Tap" rather than "Click" in the instruction hint. */
const COARSE_POINTER =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;
const VERB = COARSE_POINTER ? 'Tap' : 'Click';
/** A click that found no point to measure but landed on a drawn, locked scan. */
export const MEASURE_LOCKED_HINT = 'That scan is locked, so it cannot be measured. Unlock it with the lock button on its row in Data.';
/** A measurement pick that found only Withheld points under the cursor. */
export const MEASURE_WITHHELD_HINT = `The points there are Withheld, so they cannot be measured. ${VERB} a point that is not Withheld.`;
const VERB_LOWER = VERB.toLowerCase();
/** The same three coordinates. */
const sameVec = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
/** Clicking within this radius of a closable draft's first vertex finishes it (CSS px). */
const CLOSE_RADIUS_PX = closeRadiusPx(COARSE_POINTER);

/**
 * The finish step of an open polygon-type draft. A mouse is told to click and
 * press Enter; touch is told to tap and use the Finish button, as a phone has no
 * Enter key. `volume-refused` is a volume whose figures this frame withholds.
 */
export function finishStepText(kind: 'polyline' | 'area' | 'volume' | 'volume-refused', placed: number, coarse = COARSE_POINTER): string {
  if (kind === 'polyline') {
    if (placed < 3) return coarse ? 'Tap more, or tap Finish' : 'Click more, or press Enter to finish';
    return coarse ? 'Tap more, tap the first vertex to close the loop, or tap Finish' : 'Click more, click the first vertex to close the loop, or press Enter to finish';
  }
  if (kind === 'area') return coarse ? 'Tap more, then tap the first vertex or Finish to close' : 'Click more, click the first vertex or press Enter to close';
  if (kind === 'volume') return coarse ? 'tap the first vertex or Finish to compute cut/fill' : 'click the first vertex or press Enter to compute cut/fill';
  return coarse ? 'Tap the first vertex or Finish' : 'Click the first vertex or press Enter to finish';
}

/** What a snap landed on, in the words the hint and the hover preview both use (never implying a return that isn't one). */
function snapTargetName(kind: SnapResult['kind']): string {
  if (kind === 'point') return 'nearest point (measured return)';
  if (kind === 'endpoint') return 'measurement vertex';
  if (kind === 'midpoint') return 'segment midpoint';
  return 'segment intersection';
}

/** Finish was asked for too early. Touch counts the points still missing rather than naming Esc. */
export function tooFewPointsText(min: number, placed: number, coarse = COARSE_POINTER): string {
  return `Needs at least ${min} points: ${placed} placed. ${coarse ? `Tap ${min - placed} more.` : 'Click more, or press Esc to cancel.'}`;
}

const UNDO_TITLE = 'Remove the last point you placed (or press Backspace, or Ctrl/Cmd+Z).';
/** The Undo button while nothing is drafted: it is disabled, and the tooltip says why. */
const UNDO_DISABLED_TITLE = 'Undo last point (Backspace or Ctrl/Cmd+Z). Nothing to undo: the shape is finished.';
/** The Undo button while nothing is drafted but the last save, vertex move or cleared draft can be taken back. */
const UNDO_STEP_TITLE = 'Undo the last save, vertex move or cleared draft (or press Backspace, or Ctrl/Cmd+Z).';
/** The hint when Undo is asked for with nothing drafted. */
export const NOTHING_TO_UNDO_HINT =
  'Nothing to undo here. To remove a finished measurement, use Delete on its result card, or × or Clear profile in the Measurements list.';

/** Inline crosshair glyph for the snap toggle (kept local to avoid touching the icon set). */
const SNAP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" ' +
  'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="12" cy="12" r="6"/><path d="M12 2v3"/><path d="M12 19v3"/>' +
  '<path d="M2 12h3"/><path d="M19 12h3"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>';

/** Display name per kind, for default measurement names and the picker. */
const KIND_LABEL: Record<MeasurementKind, string> = {
  distance: 'Distance',
  polyline: 'Polyline',
  area: 'Area',
  height: 'Height',
  angle: 'Angle',
  slope: 'Slope',
  profile: 'Profile',
  box: 'Box',
  volume: 'Volume',
};

/** Hover hints — what each tool measures + how to exit back to navigation. */
const KIND_TITLE: Record<MeasurementKind, string> = {
  distance:
    'Distance: straight line between two picked points.\n' +
    '• Click two points on the cloud.\n' +
    '• Click the kind again or press Esc to exit back to navigation.',
  polyline:
    'Polyline: total length of a multi-point path.\n' +
    '• Click points one by one.\n' +
    '• Finish: click the first vertex, double-click, press Enter, or use the Finish polygon button.\n' +
    '• With 3 or more points, clicking the first vertex also closes the loop.\n' +
    '• Backspace removes the last vertex.\n' +
    '• Click the kind again to exit without saving the open shape. Esc clears the shape, and a second Esc exits.',
  area:
    'Area: polygon area, both plane (vector/Newell) and horizontal.\n' +
    '• Click 3+ points to outline the shape.\n' +
    '• Close: click the first vertex, double-click, press Enter, or use the Finish polygon button.\n' +
    '• Backspace removes the last vertex.\n' +
    '• Click the kind again to exit without saving the open shape. Esc clears the shape, and a second Esc exits.',
  height:
    'Height: vertical difference between two points.\n' +
    '• Click two points; the vertical separation is the height.\n' +
    '• Click the kind again or press Esc to exit.',
  angle:
    'Angle: the angle at a vertex between two arms.\n' +
    '• Click three points: arm 1 → vertex → arm 2.\n' +
    '• Click the kind again or press Esc to exit.',
  slope:
    'Slope: rise, run, grade and inclination between two points.\n' +
    '• Click two points; the slope of the line is computed.\n' +
    '• Click the kind again or press Esc to exit.',
  profile:
    'Profile: a cross-section line with 3D length, horizontal distance, vertical drop and grade.\n' +
    '• Click two points to define the profile line.\n' +
    '• Drag an endpoint to move the line.\n' +
    '• The chart samples points within a corridor either side of the line; set its width in Measurements.\n' +
    '• Click the kind again or press Esc to exit.',
  box:
    'Box: an axis-aligned slice with width × depth × height and volume, ready for clipping.\n' +
    '• Click two opposite corners of a diagonal.\n' +
    '• Click the kind again or press Esc to exit.',
  volume:
    'Volume: a polygon footprint and a reference height give cut, fill and net in cubic metres.\n' +
    '• Click 3+ points to outline a footprint.\n' +
    '• Close: click the first vertex, double-click, press Enter, or use the Finish polygon button.\n' +
    '• Backspace removes the last vertex.\n' +
    '• Or use the Lasso button to draw a freeform shape instead.\n' +
    '• Click the kind again to exit without saving the open shape. Esc clears the shape, and a second Esc exits.',
};

/** Short one-liners shown by the custom hover tooltip. */
const KIND_TIP: Record<MeasurementKind, string> = {
  distance: 'Distance · straight line',
  polyline: 'Polyline · path length',
  area: 'Area · polygon',
  height: 'Height · vertical Δ',
  angle: 'Angle · at vertex',
  slope: 'Slope · rise ∕ run',
  profile: 'Profile · cross-section',
  box: 'Box · slice volume',
  volume: 'Volume · cut & fill',
};

/** Kind order for the picker buttons. */
const KIND_ORDER: MeasurementKind[] = [
  'distance',
  'polyline',
  'area',
  'height',
  'angle',
  'slope',
  'profile',
  'box',
  'volume',
];

/** Hooks the controller calls back into. */
export interface MeasureCallbacks {
  /** The user dismissed the tool (the "Done" button). */
  onExit: () => void;
}

/**
 * The profile sampler's structured return shape. `samples` is the
 * height-vs-distance polyline in RENDER (source) units; `residentOnly` flags
 * a streaming-resident-only walk. `corridorWidth` (render units) and
 * `groundPercentile` are the sampler parameters that actually shaped the
 * estimate — stamped onto the measurement so the PDF/CSV provenance prints
 * real values (v0.4.5, B4). Both optional for older sampler wirings.
 */
export interface ProfileSamplerResult {
  samples: ProfileChartSample[];
  residentOnly: boolean;
  corridorWidth?: number;
  groundPercentile?: number;
  /** Points walked, Withheld left out, points read. Absent on older wirings. */
  withheld?: WithheldReadCounts;
  /** Method tag the series was sampled under. */
  method?: string;
  /** Truncation note when a static source read was truncated. */
  coverageNote?: string;
  provenanceInput?: Omit<ProfileProvenanceInput, 'capturedAt'>; // sources read + accepted counts, for the provenance record
}

/**
 * User overrides forwarded to the profile sampler (B7/B8, v0.4.5). All fields
 * are in RENDER (source) units / raw values — the controller converts the
 * panel's metre input before building this. Null/absent fields mean "use the
 * standing default" (auto 5 %-of-length corridor, p25, 64 bins).
 */
export interface ProfileSamplerOptions {
  corridorWidth?: number | null;
  groundPercentile?: number | null;
  sampleCount?: number | null;
  /** Read the loaded points although the corridor is held from the file. */
  loadedOnly?: boolean;
  /** The stable ids of the layers the profile was drawn on; empty when it names none. */
  on?: readonly string[];
}

/**
 * The MeasurePanel's resample request (B7/B8, v0.4.5). Corridor half-width is
 * in METRES (the display/CSV unit) — the controller converts it back to
 * render units through the same B2 factor the summaries apply forward, so a
 * foot-CRS scan resamples the corridor the user actually asked for. Null
 * fields reset that parameter to its default.
 */
export interface ProfileResampleParams {
  corridorWidthM?: number | null;
  groundPercentile?: number | null;
  sampleCount?: number | null;
}

/** A compact, display-ready summary of one measurement, for the panel. */
/** A picked point and the cloud it was picked on, when it came from one. */
export interface PickedPoint {
  readonly point: Vec3;
  readonly layer?: unknown;
  /** The picked point is marked Withheld. */
  readonly withheld?: boolean;
}

/** True north from grid at a point of a projected EPSG code, or why it is not given (`trueNorthAt`). */
type TrueNorthResolver = (epsg: number, x: number, y: number, wkt?: string | null, unitConflict?: string | null) => number | TrueNorthGap | null;

/** Where a pick places a point: the picked point and, when a snap found a target from it, that target. */
interface PickPlacement {
  readonly point: Vec3;
  readonly layer?: unknown;
  readonly snap: SnapResult | null;
}

/** How a measurement pick chooses among the points under the cursor. */
export interface MeasurePickOptions {
  /** Take the nearest point under the cursor that is not Withheld (asked only after the plain pick hit a Withheld one). */
  readonly skipWithheld?: boolean;
}

/** The cloud-point picker a host injects with {@link MeasureController.setPicker}. */
export type MeasurePicker = (ndcX: number, ndcY: number, options?: MeasurePickOptions) => PickedPoint | null;

export interface MeasurementSummary {
  id: string;
  kind: MeasurementKind;
  name: string;
  value: string;
  /** The original source of an item reapplied to a file not confirmed to be it. */
  sourceRecord?: Measurement['sourceRecord'];
  /** True when the horizontal unit is unknown, so no value may be read as metres. */
  unitUnverified?: boolean;
  /** True when the scan this was measured on is not open (`ownerNotOpen`): the facts of the open scene are not its own. */
  scanNotOpen?: boolean;
  /** The unit facts of the scan(s) this was picked on, for the notes beside it. Absent when it names none: the active scan's apply. */
  unitFacts?: MeasureUnitFacts;
  /**
   * The per-measurement honesty grade (red/yellow/green + reasons + refusal
   * flag). The Measurements panel renders it as a trust dot, a "why?" detail,
   * and — when not presentable — de-emphasises the number. Absent when no cloud
   * was loaded to grade against.
   */
  trust?: MeasurementTrust;
  /**
   * Profile only — height-vs-distance samples, used by the Measurements
   * panel to render a chart strip beneath the headline row. Optional; a
   * profile measurement loaded from a pre-chart session file omits this
   * field and the panel simply skips the chart.
   */
  profileChart?: ProfileChartSample[];
  profilePickedRiseM?: number; // profile only: picked end minus picked start height, metres (the readout's Δh)
  profileNote?: string; // profile only: the line under the headline, what it is read between and its horizontal length
  /**
   * Profile only — when true, the chart was sampled from streaming
   * resident nodes only. The panel surfaces a coverage caption so the
   * analyst understands the line may refine as more nodes stream in.
   */
  profileChartResidentOnly?: boolean;
  profileChartWithheld?: string; // why there is no chart, when known at draw time
  /**
   * Profile only — false when the scene could not assert a vertical datum
   * (clouds recentred on conflicting origins), so `profileChart` heights are
   * LOCAL render heights rather than source elevations. Every consumer that
   * PRINTS an absolute height must name it accordingly; deltas are unaffected.
   * Absent on a summary built before the gate, which reads as "known" — the
   * pre-gate behaviour.
   */
  profileDatumKnown?: boolean;
  /**
   * Profile only — the corridor half-width the sampler actually used, in
   * METRES (already through the B2 unit factor). Feeds the PDF's provenance
   * rows/header so the sheet stops printing "auto (5 % of length)" when the
   * true value is known. Optional: pre-v0.4.5 measurements never stored it.
   */
  profileCorridorWidthM?: number;
  /** Profile only — the sampler's corridor percentile (dimensionless). */
  profileGroundPercentile?: number;
  /**
   * Profile only — the measurement's provenance record, forwarded unchanged.
   *
   * Counts and stable layer ids, so it does not grow with the cloud and needs
   * no unit conversion at this seam. The PDF prints it because the reader of
   * an exported file cannot see the app state that produced the estimate.
   * Absent on a measurement recorded before the record existed.
   */
  profileProvenance?: ProfileProvenance;
  profileFileRead?: ProfileFileRead; // an earlier read of the file; the chart is of the loaded points
  /**
   * Profile only — points walked, Withheld points left out, and points the
   * percentile read. Absent on a profile sampled before the exclusion
   * existed, which read every point.
   */
  profileWithheld?: WithheldReadCounts;
  /** Profile only — the method tag; absent on a profile sampled under v1. */
  profileMethod?: string;
  /** Profile only: the truncation note when a source file was truncated. */
  profileCoverageNote?: string;
  /**
   * Profile only — the cumulative chainages (in METRES, through the same B2
   * factor the chart/table read) of the intermediate station dots drawn on the
   * scene, in dot order. The panel uses these to couple a hovered chart tick or
   * station-table row to the matching scene dot by nearest chainage: index `i`
   * here is the same `i` the panel passes to `setHoveredStation`. Empty/absent
   * for a degenerate or non-profile measurement.
   */
  profileStationChainages?: number[];
  /**
   * Volume only — when true, the cut/fill record was sampled from
   * streaming resident nodes only. The panel surfaces a coverage caption
   * beneath the volume headline so the analyst understands the cubic
   * metres figure may refine as more nodes stream in.
   */
  /**
   * Distance only — the run, rise, slant and grade the SAME two picks already
   * fix. Surfaced so reading them no longer means placing a second measurement
   * of another kind over the same points. Absent for other kinds and for a
   * half-placed distance.
   */
  lineMetrics?: LineBreakdown;
  /**
   * Area only — planimetric area, best-fit plane area, perimeter and vertex
   * count for the closed ring. `planarM2` is the ring's own plane, NOT a draped
   * terrain surface; a consumer that labels it "surface area" overclaims.
   */
  areaMetrics?: AreaBreakdown;
  /**
   * In place of `lineMetrics` and `areaMetrics` when the points are on scans
   * whose heights share no frame: the length or the area on the map plane alone.
   */
  mapMetrics?: { readonly runM: number } | { readonly areaM2: number; readonly vertexCount: number };
  volumeResidentOnly?: boolean;
  unread?: string; // why a volume has no cut and fill or a profile no chart, when the scans it was drawn on are the reason
  /**
   * Volume only — the base level cut and fill are measured against, as the
   * row's clause naming its rule: "Base level 412.35 m (median of the
   * outline's vertex heights)" for a polygon, "(lowest ground, ±0.24 m)" for
   * a lasso, marked local when the scene has no datum. The panel row, the
   * copied text and the PDF row all carry it.
   */
  volumeBaseLevel?: string;
  /** Lasso volume only: the equal-area base, when uneven point density moves the base materially. Printed after `volumeBaseLevel`. */
  volumeEqualAreaBase?: string;
  /** Profile only: the foot the scan's heights are in, so imperial elevations read in it. */
  profileFoot?: FootKind;
  /** The foot imperial distances, areas and volumes read in; absent is the international foot. */
  lengthFoot?: FootKind;
}

/** Snap targeting mode: off, to real returns only, or to measurement geometry. */
export type SnapMode = 'off' | 'point' | 'geometry';

export class MeasureController {
  /** The SVG overlay element — append to the stage overlay. */
  readonly overlay: SVGSVGElement;
  /** The measurement toolbar shown while measuring — append to the overlay. */
  readonly hint: HTMLElement;

  private readonly _cb: MeasureCallbacks;
  private readonly _draw = new MeasureOverlay();
  private readonly _hintEl: HTMLElement;
  /** Phone-only copy of the instruction; shown beside the tool rail. */
  private readonly _phoneHintEl: HTMLElement;
  private readonly _clearBtn: HTMLButtonElement;
  private readonly _undoBtn: HTMLButtonElement;
  private readonly _unitsBtn: HTMLButtonElement;
  /** Finish-polygon button — shown only while a polygon draft is open. */
  private readonly _finishBtn: HTMLButtonElement | null = null;
  private readonly _kindButtons = new Map<MeasurementKind, HTMLButtonElement>();
  /**
   * The kind picker row container — exposed so the host can inject
   * complementary tool buttons (e.g. Lasso volume) next to the
   * built-in measurement kinds without forking the controller.
   * Populated in the constructor.
   */
  private readonly _kindRow: HTMLElement | null = null;
  private _onChange: (() => void) | null = null;
  /** Called when the unit system changes — used to persist the preference. */
  private _onUnitChange: (() => void) | null = null;
  /** Called when the active measurement kind changes (e.g. user picks Profile). */
  private _onKindChange: ((kind: MeasurementKind) => void) | null = null;

  /** Re-picks a cloud point at the given NDC — injected by the Viewer. */
  private _picker: MeasurePicker | null = null;
  private _lockedAt: ((ndcX: number, ndcY: number) => boolean) | null = null;
  /** The last hover pick's placement, so the preview and a click on the same point agree. */
  private _hoverPick: PickPlacement | null = null;
  /** Stable layer id of a picked cloud, or null for a single-layer scene. */
  private _layerOf: ((layer: unknown) => string | null) | null = null;
  /** Like `_layerOf`, but it also gives an id while one scan is open, and the id of that scan when no cloud is given. */
  private _scanOf: ((layer?: unknown) => string | null) | null = null;
  /**
   * Profile sampler — injected by the Viewer once a cloud is attached.
   * The controller calls this when a Profile measurement commits, and
   * the returned series is stamped onto the measurement record as
   * `profileChart`. `null` means "no cloud loaded" or "sampling failed";
   * the panel falls back to the scalar metrics row in that case.
   */
  /**
   * Profile sampler return shape. `samples` is the height-vs-distance
   * polyline; `residentOnly` is true when the cloud is streaming and the
   * walk only touched resident-node positions. The Measurements panel
   * surfaces the resident-only flag as a coverage caption so the analyst
   * knows the profile may refine as more nodes stream in.
   *
   * For backwards compatibility the sampler may also return a plain
   * sample array; the controller wraps it as `{samples, residentOnly: false}`.
   */
  private _profileSampler:
    | ((
        a: Vec3,
        b: Vec3,
        opts?: ProfileSamplerOptions,
      ) => ProfileChartSample[] | ProfileSamplerResult | null)
    | null = null;
  /**
   * Volume sampler — injected by the Viewer once a cloud is attached.
   * Called when a Volume measurement commits.
   *
   * Returns either:
   *   - a plain `VolumeRecord` (back-compat), or
   *   - `{ record, residentOnly }` so the panel can surface a
   *     "Resident-node analysis only — value may refine as streaming loads"
   *     caption when the cloud is still streaming.
   *
   * `null` means "no cloud loaded" or "sampling failed"; the panel shows
   * a "—" cut/fill.
   */
  private _volumeSampler:
    | ((
        polygon: ReadonlyArray<Vec3>,
        referenceZ: number,
        up?: Vec3,
        on?: readonly string[],
      ) => VolumeRecord | { record: VolumeRecord; residentOnly: boolean } | null)
    | null = null;
  /**
   * Owner provider — injected by the app once identity is wired. Consulted when
   * a measurement is created, so the record names which layer it belongs to (by
   * stable id, in that layer's source-local frame). Returns undefined for a
   * single-layer scene, where the session's one origin already anchors the work
   * and stamping an owner would break the byte-identical round trip; null until
   * set, so a controller with no app wiring behaves exactly as before.
   */
  private _ownerProvider: (() => WorkOwnership | undefined) | null = null;
  /** The handle being dragged: a measurement id and vertex index. */
  // `x`/`y` are where the press began; `moved` turns true past the drag slop,
  // and only then does the press edit the vertex, once a point is under the
  // pointer (`placed`). A press released inside the slop is a click on the
  // vertex, which places a point there.
  /** `before` is the dragged measurement as it is without the drag, with the scans of its points, for a cancelled drag and for Undo (`_withoutDrag` keeps it so). */
  private _drag: { id: string; vi: number; x: number; y: number; moved: boolean; placed?: boolean; before: OpenShape; withheld: UnreadNote | undefined } | null = null;
  /**
   * The one step Undo takes back once nothing is drafted: the measurement just
   * saved (as the shape to go on with), the last vertex move (the record as it
   * was), or the draft the first Esc cleared. Any other edit, a delete or
   * leaving the tool clears it.
   */
  private _undoSlot: { readonly id: string; readonly saved?: OpenShape; readonly before?: Measurement; readonly withheld?: UnreadNote; readonly dropped?: OpenShape } | null = null;
  /** The id of a saved measurement reopened by Undo: saving it again keeps its name. */
  private _reopenedId: string | null = null;
  /** Detaches the drag's window listeners (see `listenToDragPointer`). */
  private _detachDrag: (() => void) | null = null;
  /** Set while the tool is paused for navigation (hold Space): handles take no presses. */
  private _navPaused = false;
  /** Where the last canvas press began, so a click that ended a drag places nothing. */
  private _press: { x: number; y: number; slop: number } | null = null;
  private _tapSlop = CLICK_SLOP_PX; // the last press's slop (wider on touch), so a double-tap's second tap repeats no point
  /** The deleted measurements an Undo may put back. A whole-list replace empties it, so none goes into another list. */
  private _removed = new Set<Measurement>();
  /** Overlay rect captured at drag start — fixed for the drag, so it isn't
   *  re-read (a forced reflow) on every pointermove. */
  private _dragRect: DOMRect | null = null;
  private _dragNdcX = 0;
  private _dragNdcY = 0;
  private _dragDirty = false;

  /** Completed measurements. */
  private _measurements: Measurement[] = [];
  /** The measurement currently being placed, if any. */
  private _draft: OpenShape | null = null;
  /** The scans the points of the saved ones are on. */
  private readonly _savedScans = new SavedPointScans();
  /**
   * The one profile-station dot currently highlighted, as a pure
   * `{ measurement id, dot index }` pair — never a DOM reference. Set by the
   * panel when a profile-chart tick or station-table row is hovered, cleared on
   * mouse-leave / panel re-render / panel close. A stale pair (a deleted
   * measurement, or an index past the current dot count) simply matches nothing
   * in `_appendMeasurement`, so it can never light the wrong dot.
   */
  private _activeStation: { id: string; index: number } | null = null;
  /** The active measurement kind new drafts are created as. */
  private _kind: MeasurementKind = 'distance';
  /** A kind was chosen, or a point placed, since Measure opened: a click on the active kind then exits. */
  private _kindChosen = false;
  /** The live-preview point under the cursor, or null when off the cloud. */
  private _cursor: Vec3 | null = null;
  /** The raw hover point and the snap a click there would take, so the preview and the placed point agree. */
  private _cursorRaw: Vec3 | null = null;
  private _cursorSnap: SnapResult | null = null;
  private _active = false;
  private _worldUp: Vec3 = [0, 0, 1];
  /**
   * The up-axis component of the scene's render origin — what a render-local
   * height must regain to become a source elevation (see
   * `elevationDatumOffset`). Applied at the `getSummaries` display boundary
   * only: measurement geometry stays local so the session importer's rebase
   * keeps working.
   *
   * `null` is the scene REFUSING a datum: clouds recentred on conflicting
   * origins share no frame, so no absolute elevation is defensible and the
   * profile surfaces fall back to naming their heights local. 0 until a cloud
   * arrives, which is also the honest answer for a scan at the world origin.
   */
  private _originUp: number | null = 0;
  /** The scene's render origin as `setContext` last gave it (undefined: never), so a layer's own up can reduce it. */
  private _origin: Vec3 | null | undefined = undefined;
  /**
   * While `_inFrameOf` holds work with no shared, resolved up axis (layers with
   * different up axes, or a layer whose axis is unresolved): what an
   * axis-dependent figure prints instead. Null otherwise.
   */
  private _upRefusalText: string | null = null;
  private _crossFrameRefusal = false;
  /** While `_inFrameOf` holds work on scans whose heights share no frame: what a figure that reads a height prints. Lengths and areas then read on the map plane. */
  private _heightRefusal: string | null = null;
  /** While `_inFrameOf` holds work whose scan is not open (`ownerNotOpen`): the scene gives it no origin. */
  private _scanNotOpen = false;
  private _units: UnitSystem = 'metric';
  /**
   * Render-units → metres factor from the scan's CRS (B2, v0.4.5). Render
   * space keeps SOURCE units — a foot-CRS LAS stores feet — so every readout
   * the controller emits passes through this factor exactly once: lengths
   * ×f, areas ×f², volumes ×f³, and the profile chart series at the
   * `getSummaries` boundary. 1 for metric / local / unknown CRSs (the
   * pre-B2 behaviour).
   */
  private _unitToMetres = 1;
  /**
   * Render-units → metres factor for the UP axis, from a COMPOUND CRS whose
   * vertical (height) unit differs from its horizontal linear unit — e.g. UTM
   * metres with a NAVD88 height in US survey feet. `null` means "no separate
   * vertical unit was supplied", so the up axis rides the horizontal
   * `_unitToMetres` exactly as before (the pre-fix behaviour, bit-identical).
   * When set and different, pure-vertical readouts (heights, box height,
   * cut/fill thickness) scale by THIS factor while the mixed 3D quantities
   * refuse — see {@link _verticalUnitMismatch}.
   */
  private _verticalUnitToMetres: number | null = null;
  /**
   * The file declares a valid vertical unit. Read only on a geographic frame,
   * where the horizontal factor is not a linear unit and a height without a
   * declared vertical unit therefore has none.
   */
  private _verticalUnitKnown = false;
  /**
   * The file declares a vertical unit that cannot be read (an angular unit, a
   * zero, negative or non-finite factor). Every figure that reads Z is then
   * refused with {@link VERTICAL_SCALE_NOT_AVAILABLE}; the up axis draws with
   * the horizontal factor but no height is ever converted by it.
   */
  private _verticalUnitInvalid = false;
  /** The active scan's vertical reference, resolved from its datum; recorded on a profile. */
  private _verticalReference: VerticalReference = 'unknown';
  // ── Snap (A1) ──────────────────────────────────────────────────────────────
  // Snapping a placed vertex to the nearest real return (honest default) or to
  // existing measurement geometry. `_snapIndex` is built from the resident
  // cloud on load; `_lastSnap` drives the disclosure in the hint. The camera +
  // canvas are cached each frame so the place handler can size the snap radius.
  private static readonly SNAP_RADIUS_PX = snapRadiusPx(COARSE_POINTER);
  private _snapMode: SnapMode = 'off';
  private readonly _snap = new ProjectSnapIndex((task) => { setTimeout(task, 0); });
  /** The snap layers whose points support work on the given layers, set with them by {@link setSnapLayers}. */
  private _supporting: ((on: readonly string[]) => ReadonlySet<string> | null) | null = null;
  /** The open layers by viewer id, which a snap names its layer by. */
  private _snapLayers: () => Iterable<readonly [string, SnapLayerEntry]> = () => [];
  private _lastSnap: SnapResult | null = null;
  // Whether the active scan has a known CRS with real-world units. Separate from
  // `_unitToMetres` (which is 1 for a metric CRS AND a CRS-less cloud).
  private _crsKnown = false;
  /**
   * True when the active scan's CRS is GEOGRAPHIC (degrees). Degrees are not
   * a linear unit — X/Y in degrees with Z in metres means no scalar
   * `unitToMetres` can make lengths/areas/grades honest — so the stack keeps
   * measuring in raw render units (factor 1) but SAYS SO everywhere: the
   * hint bar carries {@link GEOGRAPHIC_CRS_MEASURE_NOTICE}, the panel shows
   * its persistent caveat, and every affected measurement's trust grade is
   * the red refusal (see {@link gradeMeasurement}).
   */
  private _geographicCrs = false;
  private _verticalRefused = false;
  /**
   * True when the active scan's CRS is PROJECTED with an EPSG code, so +Y is
   * grid north. A local engineering CRS can declare metres (`_crsKnown`) and
   * still have no north at all; the distance bearing reads "grid" only here.
   */
  private _projectedCrs = false;
  /** The projected CRS's EPSG code, or null; the distance bearing states true north from it. */
  private _projectedEpsg: number | null = null;
  /** The projected CRS's WKT, or null; true north is read from it when OLV holds no definition for the code. */
  private _projectedWkt: string | null = null;
  /** How the unit the file states contradicts that code, or null; true north is then not given. */
  private _projectedUnitConflict: string | null = null;
  /**
   * True north from grid at a CRS point of a projected EPSG code (with the
   * CRS's WKT when there is one), degrees east positive, or why none is given
   * (`trueNorthAt`); null: none stated.
   */
  private _trueNorthAt: TrueNorthResolver | null = null;
  /**
   * The CRS offset of a measurement's points, from the layers they were picked
   * on: null when those layers place it differently, undefined when it records
   * no layer (the scene origin is used).
   */
  private _worldBaseOf: ((m: Measurement) => Vec3 | null | undefined) | null = null;
  /**
   * The unit frame of the layer with this stable id, or null to use the active
   * scan's (the fields above). Null resolver: every measurement uses them.
   */
  private _unitResolver: ((layerId: string) => MeasureUnitFrame | null) | null = null;
  private _positionSteps: ((m: Measurement) => AxisSteps | null) | null = null; // per-layer position step (setPositionStepResolver); null: none withheld
  /** True while the fields above hold one measurement's own frame (see {@link _inFrameOf}). */
  private _inOwnFrame = false;
  private _lastCamera: THREE.PerspectiveCamera | null = null;
  private _lastCanvas: HTMLCanvasElement | null = null;
  private readonly _snapBtn: HTMLButtonElement | null = null;
  private readonly _counters: Record<MeasurementKind, number> = {
    distance: 0,
    polyline: 0,
    area: 0,
    height: 0,
    angle: 0,
    slope: 0,
    profile: 0,
    box: 0,
    volume: 0,
  };

  constructor(callbacks: MeasureCallbacks) {
    this._cb = callbacks;
    this.overlay = this._draw.element;

    // ── Kind picker — one button per measurement kind ─────────────────────
    const kindRow = el('div', { className: 'olv-mkinds' });
    for (const k of KIND_ORDER) {
      const btn = el('button', {
        className: 'olv-mkind olv-mkind-icon',
        unsafeHtml: KIND_ICON[k] + `<span class="olv-mkind-name">${KIND_LABEL[k]}</span>`,
        title: KIND_TITLE[k],
        tip: KIND_TIP[k],
        ariaLabel: KIND_LABEL[k],
      });
      btn.addEventListener('click', () => {
        btn.blur();
        // Clicking the SAME kind that's already active exits the
        // measure mode entirely, as the Done button's tooltip says. The user gets back to free navigation with one
        // click on a button they already know how to find.
        // The first click after Measure opens chooses the kind, even when it is the one Measure opened with.
        if (this._kind === k && this._kindChosen) {
          this._cb.onExit();
        } else {
          this.setKind(k);
        }
      });
      this._kindButtons.set(k, btn);
      kindRow.append(btn);
    }
    // Stash the row for the host to append complementary buttons.
    this._kindRow = kindRow;

    // ── Instruction text + action buttons ─────────────────────────────────
    this._hintEl = politeStatus(el('span', { className: 'olv-measure-hint-text' }));
    this._phoneHintEl = politeStatus(el('div', { className: 'olv-measure-phone-hint olv-hidden' }));

    const undoBtn = el('button', {
      className: 'olv-measure-undo olv-micon-btn',
      unsafeHtml: ICON_UNDO + '<span class="olv-mlabel">Undo</span>',
      title: UNDO_DISABLED_TITLE,
      tip: 'Undo last point · ⌫ or Ctrl/⌘ Z',
      ariaLabel: 'Undo last point (Backspace, or Ctrl+Z)',
    });
    undoBtn.disabled = true;
    undoBtn.addEventListener('click', () => {
      undoBtn.blur();
      this.undoLastPoint();
    });
    this._undoBtn = undoBtn;
    // Finish polygon — shown only while a polygon-kind draft is open
    // (area / volume / polyline / profile). The button is the touch
    // equivalent of double-click / Enter and the explicit
    // discoverability surface — desktop users with no tooltip
    // reading habit still see how to close the shape.
    this._finishBtn = el('button', {
      className: 'olv-measure-finish olv-micon-btn olv-hidden',
      unsafeHtml: ICON_FINISH + '<span class="olv-mlabel">Finish</span>',
      title:
        'Close the in-progress polygon and compute the result.\n' +
        '• Same as clicking the first vertex, double-clicking the cloud or pressing Enter.',
      tip: 'Finish polygon · ↵',
      ariaLabel: 'Finish polygon',
    });
    this._finishBtn.addEventListener('click', () => {
      this._finishBtn?.blur();
      this.finishCurrent();
    });
    this._clearBtn = el('button', {
      className: 'olv-measure-clear olv-micon-btn olv-hidden',
      unsafeHtml: ICON_CLEAR + '<span class="olv-mlabel">Clear</span>',
      title: 'Delete every measurement on the scan. Undo is offered for 8 seconds.',
      tip: 'Clear all measurements',
      ariaLabel: 'Clear all measurements',
    });
    this._clearBtn.addEventListener('click', () => {
      this._clearBtn.blur();
      this.clear();
    });
    this._unitsBtn = el('button', {
      className: 'olv-units-toggle olv-micon-btn',
      unsafeHtml: ICON_UNITS + '<span class="olv-mlabel">Metric</span>',
      title: 'Switch all readouts between metric and imperial units',
      tip: 'Units · metric ⇄ imperial',
      ariaLabel: 'Units: Metric',
    });
    this._unitsBtn.addEventListener('click', () => {
      this._unitsBtn.blur();
      this.setUnitSystem(this._units === 'metric' ? 'imperial' : 'metric');
      this._onUnitChange?.();
      if (this._unitUnverified()) this.onNotice?.(`${this._units === 'metric' ? 'Metric' : 'Imperial'} saved. This scan's units are unverified, so its figures stay in source units until you set a CRS or a local unit in the Inspector.`);
    });
    // Snap toggle — cycles Off → Point → Geometry. "Point" snaps a placed
    // vertex to the nearest real return; "Geometry" also snaps to existing
    // measurement vertices / midpoints / intersections. The hint discloses what
    // each placement snapped to, so a snap never implies a return that isn't one.
    const snapBtn = el('button', {
      className: 'olv-measure-snap olv-micon-btn',
      unsafeHtml: SNAP_ICON + '<span class="olv-mlabel">Snap: Off</span>',
      title:
        'Snap placed points to the nearest scan return (Point) or also to ' +
        'existing measurement geometry (Geometry).',
      tip: 'Snap · off ⇄ point ⇄ geometry',
      ariaLabel: 'Snap: off',
    }) as HTMLButtonElement;
    snapBtn.addEventListener('click', () => {
      snapBtn.blur();
      this._cycleSnapMode();
    });
    this._snapBtn = snapBtn;
    const doneBtn = el('button', {
      className: 'olv-measure-done olv-micon-btn',
      unsafeHtml: ICON_DONE + '<span class="olv-mlabel">Done</span>',
      title:
        'Done: save the open measurement and return to navigation.\n' +
        '• Clicking the active kind again leaves without saving it. Esc clears it, and a second Esc leaves.',
      tip: 'Done · save and exit to navigation',
      ariaLabel: 'Done measuring',
    });
    doneBtn.addEventListener('click', () => {
      doneBtn.blur();
      this.finishCurrent();
      this._cb.onExit();
    });

    this.hint = el('div', { className: 'olv-measure-bar olv-hidden' }, [
      kindRow,
      el('div', { className: 'olv-measure-hint-row' }, [
        el('span', { className: 'olv-measure-badge', text: 'Measure' }),
        this._hintEl,
      ]),
      el('div', { className: 'olv-measure-actions' }, [
        undoBtn,
        this._finishBtn,
        this._clearBtn,
        snapBtn,
        this._unitsBtn,
        doneBtn,
      ]),
    ]);

    installNativeTitleStrip(this.hint);

    this._renderKindButtons();

    // Handle dragging: a pointerdown on a vertex handle starts an edit drag.
    this._draw.element.addEventListener('pointerdown', (e) => this._handlePointerDown(e));
    // The second click of a double-click lands on the handle its first click placed, which the canvas never hears.
    this._draw.element.addEventListener('dblclick', (e) => { if (this._active && !this._navPaused && this._draft && (e.target as SVGElement | null)?.dataset?.mid) { e.preventDefault(); this.finishCurrent(); } });
  }

  /** Whether measurement mode is currently on. */
  get active(): boolean { return this._active; }

  /** Whether a measurement is open for editing (at least one point placed). */
  get drafting(): boolean { return this._draft !== null; }
  /** The shape being drawn. A caller that puts work of another scan in the list hands it to {@link loadMeasurements}. */
  get openShape(): OpenShape | null { return this._draft; }
  /** Points placed in the open draft (0 with none), for the active-tool pill. */
  get draftPointCount(): number { return this._draft?.points.length ?? 0; }
  /** The scans the open draft has points on, by layer id: empty with no draft, or when it names none. */
  get draftLayers(): readonly string[] { return this._draft ? this._pickIds(this._draft) : []; }

  /** Set while a clipping box is drawn: the clip keeps its footprint at the scan's full height (clipFlow.ts). */
  boxFootprint = false;

  /** The active measurement kind. */
  get kind(): MeasurementKind {
    return this._kind;
  }

  /** The active unit system. */
  get unitSystem(): UnitSystem {
    return this._units;
  }

  /** The render-units → metres factor currently applied (1 = metres/local). */
  get unitToMetres(): number {
    return this._unitToMetres;
  }

  /**
   * The VERTICAL render-units → metres factor (up-axis height unit). Equals
   * {@link unitToMetres} on a single-unit CRS; differs only for a compound CRS
   * (e.g. metre eastings over foot heights). Exporters scale vertical
   * quantities by this so a `.geojson`/`.csv`/`.kml` matches the panel headline.
   */
  get verticalUnitToMetres(): number {
    return this._verticalUnitToMetres ?? this._unitToMetres;
  }

  /** The world up vector measurements were placed against (for export derivations). */
  get worldUp(): Vec3 {
    return this._worldUp;
  }

  /**
   * Whether the scene asserted a shared datum — false when `setContext`
   * received a null origin (clouds recentred on conflicting origins share no
   * frame). Read by the host to feed the Measurements panel's per-value
   * context line (`MeasurePanel.setConfidenceContext`).
   */
  get datumResolved(): boolean {
    return this._originUp !== null;
  }

  /** The scene's datum along up (`elevationDatumOffset` of its render origin), or null when the clouds share none. */
  get elevationDatum(): number | null { return this._originUp; }
  /** The scene's render origin, or null when the clouds share none: a render position plus this is its source coordinate. */
  get sceneOrigin(): Vec3 | null { return this._origin ?? null; }

  /**
   * Inject the scan CRS's linear-unit → metres factor — the SAME seam the
   * terrain/space paths read (`crsService.current().linearUnitToMetres`).
   * Applying it here, at the controller boundary, keeps headline labels,
   * overlay labels, the chart series, the summary block, the CSV and the
   * PDF in lockstep; a format-only seam would convert the labels while the
   * chart's raw numerals (ticks, stationing, CSV columns) stayed behind.
   * Invalid factors (NaN, 0, negative) fall back to 1 — mislabelled-as-
   * metres is the known pre-B2 behaviour; scaling by garbage is worse.
   */
  setUnitToMetres(factor: number): void {
    const f = Number.isFinite(factor) && factor > 0 ? factor : 1;
    if (f === this._unitToMetres) return;
    this._unitToMetres = f;
    // A late horizontal resolve can change whether the vertical factor now
    // mismatches, so re-grade alongside the label refresh.
    for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
    // Stored geometry is untouched (render units stay the source of truth);
    // re-emit so every label and the panel re-derive through the new factor.
    this._updateHint();
    this._emitChange();
  }

  /**
   * Inject the scan CRS's VERTICAL (up-axis) linear-unit → metres factor — the
   * companion to {@link setUnitToMetres} for a COMPOUND CRS. On the common
   * single-unit CRS this equals the horizontal factor and every readout is
   * bit-identical to the pre-compound behaviour; when it differs, heights and
   * other pure-vertical readouts scale by this factor and the mixed 3D
   * quantities refuse (see {@link _gradeMeasurement}). An invalid factor (NaN,
   * 0, negative) is a declared vertical unit that cannot be read: the up axis
   * draws with the horizontal factor, and every figure that reads Z is refused
   * rather than converted by that factor.
   */
  setVerticalUnitToMetres(factor: number): void {
    const valid = Number.isFinite(factor) && factor > 0;
    const next = valid ? factor : null;
    if (next === this._verticalUnitToMetres && valid !== this._verticalUnitInvalid) return;
    this._verticalUnitToMetres = next;
    this._verticalUnitInvalid = !valid;
    for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
    this._updateHint();
    this._emitChange();
  }

  /**
   * Inject the active scan's vertical reference, resolved from its datum
   * (`verticalReferenceFromDatum`). A profile records it; no readout reads it.
   */
  setVerticalReference(reference: VerticalReference): void {
    this._verticalReference = reference;
  }

  /**
   * Restamp each profile record's vertical reference with the one now in force
   * for its frame. The CRS-change feed calls this, so a datum set, changed or
   * cleared after the cut reaches the headings; loading a session does not, so
   * a reopened record keeps what it recorded. A record on a layer that no
   * longer resolves is left as it is.
   */
  restampVerticalReferences(): void {
    for (const m of this._measurements) {
      const record = m.profileProvenance;
      if (!record || this._isScanClosed(m) || (this._pickIds(m).length > 0 && !this._ownUnitFrame(m))) continue;
      const now = this._inFrameOf(m, () => this._verticalReference);
      if (record.units.verticalReference !== now) {
        m.profileProvenance = { ...record, units: { ...record.units, verticalReference: now } };
      }
    }
  }

  /** True when the file declares a vertical unit that cannot be read (see the field doc). */
  get verticalUnitInvalid(): boolean {
    return this._verticalUnitInvalid;
  }

  /** Flag whether the file declares a valid vertical unit (see the field doc). */
  setVerticalUnitKnown(known: boolean): void {
    if (known === this._verticalUnitKnown) return;
    this._verticalUnitKnown = known;
    for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
    this._emitChange();
  }

  /** The effective up-axis factor — the vertical override, else the horizontal. */
  private _effVertical(): number {
    return this._verticalUnitToMetres ?? this._unitToMetres;
  }

  /**
   * The points in an ISOTROPIC frame: the up component rescaled so it shares
   * the horizontal render unit. This is the export's metre frame
   * (`toMetricFrame`, as `measurementMetrics` uses) divided by the horizontal
   * factor, so a figure computed here and formatted through `_fmtLen` /
   * `_fmtArea` equals the exported one. The identity (same array) whenever
   * the two units agree, which is every single-unit CRS. Without a common
   * height frame the up component is dropped: the points on the map plane.
   */
  private _iso(pts: readonly Vec3[]): Vec3[] {
    if (this._heightRefusal !== null) return pts.map((p) => toMetricFrame(p, this._worldUp, 1, 0));
    if (!this._verticalUnitMismatch()) return pts as Vec3[];
    const k = this._effVertical() / this._unitToMetres;
    return pts.map((p) => toMetricFrame(p, this._worldUp, 1, k));
  }

  /**
   * True when a separate vertical unit was supplied AND it differs from the
   * horizontal one — the compound-CRS case where a 3D length / tilted area /
   * grade mixes two linear units. Pure-vertical readouts stay honest via
   * {@link _effVertical}; the mixed kinds refuse.
   */
  private _verticalUnitMismatch(): boolean {
    const v = this._verticalUnitToMetres;
    return v != null && Math.abs(v - this._unitToMetres) > 1e-12;
  }

  /**
   * Whether the active scan has a known CRS with real-world units. Drives the
   * trust grade's "scale verified" signal — distinct from `unitToMetres`, which
   * is 1 for BOTH a metric CRS and a CRS-less cloud, so the factor alone can't
   * tell a georeferenced metre survey from an ungeoreferenced one.
   */
  /**
   * True when the scan's linear scale is KNOWN (a resolved CRS unit), so a
   * measurement's `_m` value genuinely means metres. False for a local /
   * unknown-unit cloud, where `unitToMetres` is an inert 1 — the export path
   * reads this to caveat its metre labels (pass-6 M1).
   */
  get crsKnown(): boolean {
    return this._crsKnown;
  }

  setCrsKnown(known: boolean): void {
    if (known === this._crsKnown) return;
    this._crsKnown = known;
    // Re-grade existing measurements: the CRS-known signal feeds the trust
    // grade, so a measurement placed before the CRS resolved must not keep a
    // stale "no CRS — scale unverified" caption once it becomes known (or
    // gain one if a known CRS is later cleared). Mirrors the drag-end re-grade.
    for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
    this._updateHint();
    this._emitChange();
  }

  /** Flag the active scan's CRS as projected with an EPSG code (see the field doc). */
  setProjectedCrs(projected: boolean, epsg: number | null = null, wkt: string | null = null, unitConflict: string | null = null): void {
    const code = projected ? epsg : null;
    const text = code !== null ? wkt : null;
    const conflict = code !== null ? unitConflict : null;
    if (projected === this._projectedCrs && code === this._projectedEpsg && text === this._projectedWkt && conflict === this._projectedUnitConflict) return;
    this._projectedCrs = projected;
    this._projectedEpsg = code;
    this._projectedWkt = text;
    this._projectedUnitConflict = conflict;
    this._emitChange();
  }

  /** Set how true north is worked out for a grid bearing; null states none. */
  setTrueNorthResolver(fn: TrueNorthResolver | null): void {
    if (fn === this._trueNorthAt) return;
    this._trueNorthAt = fn;
    this._emitChange();
  }

  /** Set how a measurement's points are placed in CRS coordinates, from its layers; null uses the scene origin. */
  setWorldBaseResolver(fn: ((m: Measurement) => Vec3 | null | undefined) | null): void {
    if (fn === this._worldBaseOf) return;
    this._worldBaseOf = fn;
    this._emitChange();
  }

  /** True when the active scan's CRS is geographic (degrees) — see the field doc. */
  get geographicCrs(): boolean {
    return this._geographicCrs;
  }

  /**
   * True when the active frame has no valid local vertical (geocentric, or a
   * depth-positive-down reference): heights, grades, profiles and volumes are
   * refused. `SpatialContext.verticalMetricRefused`, set with the horizontal
   * flag by {@link setGeographicCrs}.
   */
  get verticalRefused(): boolean {
    return this._verticalRefused;
  }

  /**
   * Flag the active scan's CRS as geographic (degrees). Fed from the same
   * CrsService subscription that injects `unitToMetres` / `crsKnown`.
   * Measurements keep working in raw render units, but every hint re-render
   * appends the honest geographic caveat and every affected measurement is
   * re-graded to the red refusal while this is set — mislabelling degrees as
   * metres is the failure mode this prevents. Symmetric on clear (a user
   * override to a projected CRS restores the ordinary grades).
   */
  setGeographicCrs(isGeographic: boolean, verticalRefused = false): void {
    if (isGeographic === this._geographicCrs && verticalRefused === this._verticalRefused) return;
    this._geographicCrs = isGeographic;
    this._verticalRefused = verticalRefused;
    for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
    this._updateHint();
    this._emitChange();
  }

  /**
   * Resolve a layer's unit frame by its stable id. With it set, a measurement
   * that names the layer(s) it was taken on (`pickLayers`, else its owner)
   * reads out in that layer's units and frame verdicts, whichever scan is
   * active; one spanning layers whose frames differ reads as unverified
   * (the unresolved unit frame). A null answer, or work naming no layer,
   * keeps the active scan's factors.
   */
  setPositionStepResolver(resolve: ((m: Measurement) => AxisSteps | null) | null): void { this._positionSteps = resolve; this._emitChange(); }
  setUnitResolver(resolve: ((layerId: string) => MeasureUnitFrame | null) | null): void {
    this._unitResolver = resolve;
    this.refreshUnitFrames();
  }

  /** Re-read every measurement's unit frame: re-grade and re-emit. Without `hint` the line on screen stays, such as what an Undo did. */
  refreshUnitFrames(hint = true): void {
    this._withoutDrag(() => {
      this._rederiveMovedUp();
      this._withholdUnitChangedVolumes();
      for (const m of this._gradedWork()) m.trust = this._gradeMeasurement(m);
    });
    if (hint) this._updateHint();
    this._emitChange();
  }

  /** The active scan's unit frame (the controller-wide fields). */
  private _activeUnitFrame(): MeasureUnitFrame {
    return {
      unitToMetres: this._unitToMetres,
      verticalUnitToMetres: this._verticalUnitToMetres,
      verticalUnitKnown: this._verticalUnitKnown,
      verticalUnitInvalid: this._verticalUnitInvalid,
      crsKnown: this._crsKnown,
      geographic: this._geographicCrs,
      verticalRefused: this._verticalRefused,
      projected: this._projectedCrs,
      ...(this._projectedEpsg !== null ? { projectedEpsg: this._projectedEpsg } : {}),
      ...(this._projectedEpsg !== null && this._projectedWkt !== null ? { projectedWkt: this._projectedWkt } : {}),
      ...(this._projectedUnitConflict !== null ? { projectedUnitConflict: this._projectedUnitConflict } : {}),
      verticalReference: this._verticalReference,
      up: this._worldUp,
    };
  }

  /** The layer(s) `m` was taken on: its picked layers, else its owner. */
  private _pickIds(m: Measurement): readonly string[] {
    return m.pickLayers && m.pickLayers.length > 0 ? m.pickLayers : m.owner?.layerId ? [m.owner.layerId] : [];
  }

  /** The frame of each layer `m` was taken on, or null to use the active scan's. */
  private _ownFrames(m: Measurement): MeasureUnitFrame[] | null {
    const resolve = this._unitResolver;
    if (!resolve) return null;
    const frames = this._pickIds(m).map((id) => resolve(id));
    if (frames.every((f) => f === null)) return null;
    const active = this._activeUnitFrame();
    return frames.map((f) => f ?? active);
  }

  /** The one frame `m` is read in, combined from {@link _ownFrames}, or null to use the active scan's. */
  private _ownUnitFrame(m: Measurement): MeasureUnitFrame | null {
    const own = this._ownFrames(m);
    return own && pickedUnitFrame(own, new Set(this._pickIds(m)).size > 1, this._worldUp);
  }

  /** The unit facts of the scans `m` was picked on. A row that reads no height does not report a borrowed vertical unit. */
  private _unitFacts(m: Measurement): Pick<MeasurementSummary, 'unitFacts'> {
    const own = this._ownFrames(m);
    if (!own) return {};
    const facts = unitFactsOf(own);
    return { unitFacts: this._crossFrameRefusal || this._heightRefusal !== null ? { ...facts, verticalUnitBorrowed: false } : facts };
  }

  /** Whether the open scans hold no points and no frame of `m` (`ownerNotOpen`). */
  private _isScanClosed(m: Measurement): boolean {
    return ownerNotOpen(this._ownUnitFrame(m));
  }

  /**
   * The up vector `m`'s figures are read along: its layer's own up, else the
   * scene's (also when `m` is omitted). Exports use it so a file agrees with the panel.
   */
  upFor(m?: Measurement): Vec3 {
    return (m && !this._inOwnFrame ? this._ownUnitFrame(m)?.up : null) ?? this._worldUp;
  }

  /**
   * The unit frame `m`'s readouts are converted with (the active scan's when
   * `m` is omitted). Chain totals read it so a sum agrees with the panel rows.
   */
  unitFrameOf(m?: Measurement): MeasureUnitFrame {
    return (m && !this._inOwnFrame ? this._ownUnitFrame(m) : null) ?? this._activeUnitFrame();
  }

  /**
   * Run `fn` with the unit fields holding `m`'s own frame, restored after.
   * Every readout path (formatters, grade, frame refusals, profile scaling)
   * reads those fields, so one swap covers them all. Synchronous only.
   */
  private _inFrameOf<T>(m: Measurement, fn: () => T): T {
    const own = this._inOwnFrame ? null : this._ownUnitFrame(m);
    if (!own) return fn();
    const saved = this._activeUnitFrame();
    const savedOriginUp = this._originUp;
    const set = (f: MeasureUnitFrame): void => {
      // Up and the datum it reduces the origin along travel with the frame.
      this._worldUp = f.up ?? saved.up!;
      this._crossFrameRefusal = f.crossFrameRefusal === true;
      this._heightRefusal = f.heightRefusal ?? null;
      this._upRefusalText = f.upConflict === true ? UP_AXIS_CONFLICT : f.upRefusal ?? null;
      this._scanNotOpen = ownerNotOpen(f);
      this._originUp = this._scanNotOpen ? null : f === saved || !this._origin ? savedOriginUp : elevationDatumOffset(this._origin, this._worldUp);
      this._unitToMetres = f.unitToMetres;
      this._verticalUnitToMetres = f.verticalUnitToMetres;
      this._verticalUnitKnown = f.verticalUnitKnown;
      this._verticalUnitInvalid = f.verticalUnitInvalid;
      this._crsKnown = f.crsKnown;
      this._geographicCrs = f.geographic;
      this._verticalRefused = f.verticalRefused;
      this._projectedCrs = f.projected;
      this._projectedEpsg = f.projected ? f.projectedEpsg ?? null : null;
      this._projectedWkt = this._projectedEpsg !== null ? f.projectedWkt ?? null : null;
      this._projectedUnitConflict = this._projectedEpsg !== null ? f.projectedUnitConflict ?? null : null;
      this._verticalReference = f.verticalReference ?? 'unknown';
    };
    set(own);
    this._inOwnFrame = true;
    try {
      return fn();
    } finally {
      set(saved);
      this._inOwnFrame = false;
    }
  }

  /** A snapshot of all completed measurements. */
  getMeasurements(): Measurement[] {
    return this._measurements;
  }

  /**
   * Replace all measurements, as when a session opens. This clears the shape being
   * drawn, what an Undo brings back and the reasons for withheld charts. With `open`
   * (the shape being drawn, or null), work of another scan joins the list: `open`
   * stays the shape being drawn, and the rest is kept.
   */
  loadMeasurements(measurements: Measurement[], open?: OpenShape | null): void {
    if (open === undefined) { this._removed.clear(); this._undoSlot = null; this._dropNotes(measurements); }
    const held = this._drag ? this._byId(this._drag.id) : undefined;
    this._measurements = measurements;
    // Default names count on from the loaded ones ("Lasso volume N" shares the Volume count).
    for (const m of measurements) {
      const hit = /^(.*) (\d+)$/.exec(m.name ?? '');
      if (hit && (hit[1] === KIND_LABEL[m.kind] || (m.kind === 'volume' && hit[1] === 'Lasso volume'))) this._counters[m.kind] = Math.max(this._counters[m.kind], Number(hit[2]));
    }
    this._draft = open ?? null;
    // A vertex stays held while the measurement it is on is the same record.
    if (!held || this._byId(held.id) !== held) this._endDrag();
    this._updateHint();
    this._emitChange();
  }

  /** Drop the reasons for withheld charts. Work that comes without a figure because of the frames of its scans keeps that reason. */
  private _dropNotes(measurements: readonly Measurement[]): void {
    const bare = new Set(measurements.filter((m) => !(m.volume ?? m.profileChart)).map((m) => m.id));
    for (const [id, note] of this._chartWithheld) if (!note.frames || !bare.has(id)) this._chartWithheld.delete(id);
  }

  /** Compact per-measurement summaries for the Measurements panel. */
  getSummaries(): MeasurementSummary[] {
    // B2 — the ONE place the profile series crosses from render space into the
    // numbers a reader is owed: local heights regain the scan's datum, then
    // everything crosses from render units into metres. Every consumer past
    // this line (chart axes, summary <dl>, station table, CSV, PDF) speaks
    // source elevations in metres, so neither step can be applied twice or
    // forgotten by one of them. Re-derived per call: a late CRS resolve or
    // user override re-emits change and the next refresh re-scales.
    // Each row in the frame of the layer it was taken on (see `_inFrameOf`).
    return this._measurements.map((m) => this._inFrameOf(m, () => this._summaryOf(m)));
  }

  private _summaryOf(m: Measurement): MeasurementSummary {
    if (this._crossFrameRefusal) {
      return { id: m.id, kind: m.kind, name: m.name, value: crossFrameRefusalText(m.kind, this._upRefusalText), ...(this._scanNotOpen ? { scanNotOpen: true } : {}), ...this._unitFacts(m) };
    }
    const f = this._unitToMetres;
    // The row, its breakdown and the overlay obey one refusal: a frame whose axes are not ground
    // distances prints the reason, and a figure withheld on the position step leaves no breakdown.
    const refusal = this._refusalOf(m);
    // A chart or a volume stored with such work was read as if the heights were in one frame, so it is not shown either.
    if (refusal !== null && refusal === this._heightRefusal) return { id: m.id, kind: m.kind, name: m.name, value: refusal, ...this._unitFacts(m) };
    const metricsOk = refusal === null && this._upRefusalText === null && this._unresolved(m).length === 0;
    // When the headline is a refusal, it already gives the reason from the frames, so that reason is not repeated.
    const note = this._chartWithheld.get(m.id), unread = note?.frames && refusal !== null ? undefined : note?.text;
    const spaceOk = metricsOk && this._heightRefusal === null; // figures that read a height
    return {
      id: m.id,
      kind: m.kind,
      name: m.name,
      value: refusal ?? this._headlineText(m),
      ...(this._unitUnverified() || (m.kind === 'height' && this._heightUnverified()) ? { unitUnverified: true } : {}),
      ...(this._scanNotOpen ? { scanNotOpen: true } : {}),
      ...this._unitFacts(m),
      // An unreadable vertical unit has no metres for the chart's elevations.
      profileChart: m.profileChart && !this._verticalUnitInvalid && this._unresolved(m).length === 0
        ? scaleProfileSamples(m.profileChart, f, this._originUp, this._effVertical())
        : undefined,
      profileDatumKnown: this._originUp !== null,
      ...(m.kind === 'profile' ? { profileFoot: this._foot() } : {}),
      ...(this._lengthFoot() === 'us' ? { lengthFoot: 'us' as const } : {}),
      profileChartResidentOnly: m.profileChartResidentOnly,
      profileChartWithheld: m.kind === 'profile' && !m.profileChart ? unread : undefined,
      profileCorridorWidthM:
        m.profileCorridorWidth != null ? m.profileCorridorWidth * f : undefined,
      profileGroundPercentile: m.profileGroundPercentile,
      profileProvenance: m.profileProvenance,
      profileWithheld: m.profileWithheld,
      profileMethod: m.profileMethod,
      ...(m.profileCoverageNote ? { profileCoverageNote: m.profileCoverageNote } : {}),
      ...(m.profileFileRead ? { profileFileRead: m.profileFileRead } : {}),
      // Station-dot chainages in metres (× the same B2 factor as the samples),
      // in dot order, so the panel can couple a hovered tick/row to the scene
      // dot at the matching index. Only meaningful for profiles.
      profileStationChainages:
        m.kind === 'profile'
          ? this._profileStations(m).map((s) => s.chainage * f)
          : undefined,
      // The values the pick already fixed, through the SAME factor split the
      // headline uses: horizontal quantities by `f`, the rise by the up-axis
      // factor. No geometry is recomputed here.
      lineMetrics:
        m.kind === 'distance' && m.points.length >= 2 && spaceOk
          ? lineBreakdown(m.points[0], m.points[1], this._worldUp, f, this._effVertical())
          : undefined,
      areaMetrics:
        m.kind === 'area' && m.points.length >= 3 && areaRingVerdictCached(m.points).ok && spaceOk
          ? areaBreakdown(m.points, this._worldUp, f, this._effVertical())
          : undefined,
      ...(metricsOk && !spaceOk ? this._mapMetrics(m) : {}),
      ...(m.kind === 'profile' && m.points.length >= 2 && metricsOk && !this._unitUnverified() ? { profilePickedRiseM: ((q) => profileMetrics(q[0], q[1], this._worldUp).verticalDrop * f)(this._iso([m.points[0], m.points[1]])) } : {}),
      ...(m.kind === 'profile' && m.points.length >= 2 && metricsOk ? { profileNote: this._profileNote(m) } : {}),
      volumeResidentOnly: m.volumeResidentOnly,
      ...(note?.frames && unread && !(m.volume ?? m.profileChart) ? { unread } : {}),
      volumeBaseLevel: this._volumeBaseLevel(m), volumeEqualAreaBase: this._volumeBaseLevel(m, true),
      trust: m.trust, sourceRecord: m.sourceRecord,
    };
  }

  /** The figure under a distance or an area whose points share no height frame: its run, or its area, on the map plane. */
  private _mapMetrics(m: Measurement): Pick<MeasurementSummary, 'mapMetrics'> {
    const q = this._iso(m.points), f = this._unitToMetres;
    if (m.kind === 'distance' && q.length >= 2) return { mapMetrics: { runM: distance(q[0], q[1]) * f } };
    if (m.kind === 'area' && q.length >= 3 && this._ringVerdict(m.points).ok) return { mapMetrics: { areaM2: polygonAreaHorizontal(q, this._worldUp) * f * f, vertexCount: q.length } };
    return {};
  }

  /** The line under a profile headline, from the same isotropic points and factor as the headline. */
  private _profileNote(m: Measurement): string {
    const [a, b] = this._iso([m.points[0], m.points[1]]);
    const pm = profileMetrics(a, b, this._worldUp);
    const f = this._unitToMetres;
    return formatProfileHeadlineNote(pm.length3d * f, pm.verticalDrop * f, pm.lengthHorizontal * f, this._units, this._unitUnverified() ? formatUnitUnverified : undefined, this._foot());
  }

  /** The volume's base level as an elevation, through the datum offset the profile rows use; local without a datum, absent when its scan is not open. With `equalArea`, the equal-area base when the record states one. */
  private _volumeBaseLevel(m: Measurement, equalArea = false): string | undefined {
    const v = m.volume;
    if (m.kind !== 'volume' || !v || !Number.isFinite(v.referenceZ) || this._verticalRefused || this._verticalUnitInvalid || this._scanNotOpen) return undefined;
    const level = (v.referenceZ + (this._originUp ?? 0)) * this._effVertical();
    const fmt = (n: number): string => (this._unitUnverified() || this._heightUnverified() ? formatUnitUnverified(n) : formatElevation(n, this._units, this._foot()));
    if (equalArea) {
      // Withheld figures carry no equal-area base, so it is read from the checked record the headline prints.
      const offset = checkedVolumeRecord(v, m.points, this._worldUp).equalAreaBaseOffset;
      return offset === undefined ? undefined : volumeEqualAreaBaseText(fmt(level + offset * this._effVertical()), this._originUp !== null);
    }
    // A lasso record (result schema, base spread, or a grid verdict other than withheld, which polygon records get too) sits on the lowest ground.
    const lasso = v.resultSchema !== undefined || Number.isFinite(v.baseUncertainty) || (v.gridAuthority !== undefined && v.gridAuthority !== 'withheld');
    const spread = Number.isFinite(v.baseUncertainty) ? fmt(v.baseUncertainty! * this._effVertical()) : null;
    return volumeBaseLevelClause(fmt(level), this._originUp !== null, lasso ? { spread } : undefined);
  }

  /**
   * Highlight a single profile-station dot on the scene, or clear the
   * highlight. `index` indexes the intermediate station dots of measurement
   * `id`, in the same order as `MeasurementSummary.profileStationChainages` —
   * the panel resolves a hovered chart tick / table row to that index and calls
   * this. Passing a null id or index (or an out-of-range index) clears the
   * highlight; a stale pair simply matches no dot next frame.
   *
   * Returns `true` only when the active dot actually changed, so the host can
   * skip a redraw request on a redundant hover event. The controller does not
   * own the render loop — the caller pairs a `true` result with its own
   * `requestFrame()`; the next rendered frame reprojects the overlay and the
   * `is-active` class appears or clears.
   */
  setHoveredStation(id: string | null, index: number | null): boolean {
    const next =
      id != null && index != null && Number.isInteger(index) && index >= 0
        ? { id, index }
        : null;
    const cur = this._activeStation;
    const same =
      (cur === null && next === null) ||
      (cur !== null && next !== null && cur.id === next.id && cur.index === next.index);
    if (same) return false;
    this._activeStation = next;
    return true;
  }

  /** Register a callback fired whenever the completed-measurement list changes. */
  setOnChange(cb: () => void): void {
    this._onChange = cb;
  }

  /** Register a callback fired whenever the active measurement kind changes. */
  setOnKindChange(cb: (kind: MeasurementKind) => void): void {
    this._onKindChange = cb;
  }

  /**
   * Append a complementary tool button to the kind picker row.
   * Used by the host to mount sibling tools (e.g. Lasso volume) so
   * they sit visually next to the built-in measurement kinds — the
   * user reads the row as "things I can pick to measure with."
   *
   * When `anchorKind` is provided, the button is inserted DIRECTLY
   * AFTER the matching kind button so the eye reads it as a
   * sub-action of that kind (Gestalt proximity). Without an anchor
   * the button is appended to the end of the row.
   *
   * Returns the created button so the host can flip its active class
   * on/off via standard DOM manipulation.
   */
  addAuxKindButton(
    label: string,
    title: string,
    onClick: () => void,
    anchorKind?: MeasurementKind,
    icon?: string,
    tip?: string,
  ): HTMLButtonElement {
    // The label is built via textContent (escaped); only the trusted static
    // icon SVG is injected as raw markup, so a label can never inject HTML.
    const btn = el('button', {
      className: 'olv-mkind olv-mkind-icon olv-mkind-aux',
      title,
      tip: tip ?? label,
      ariaLabel: label,
    });
    if (icon) btn.append(el('span', { className: 'olv-mkind-glyph', unsafeHtml: icon }));
    btn.append(el('span', { className: 'olv-mkind-name', text: label }));
    btn.addEventListener('click', () => {
      btn.blur();
      onClick();
    });
    if (this._kindRow) {
      const anchorBtn = anchorKind
        ? this._kindButtons.get(anchorKind) ?? null
        : null;
      if (anchorBtn?.parentElement === this._kindRow) {
        anchorBtn.after(btn);
      } else {
        this._kindRow.append(btn);
      }
    }
    return btn;
  }

  /** Register a callback fired when the reader switches the unit system with the units button. */
  setOnUnitChange(cb: () => void): void {
    this._onUnitChange = cb;
  }

  /**
   * Inject the cloud-point picker used for clicks, the hover preview and
   * vertex-handle drags. Its plain pick says whether the point it found is
   * Withheld; asked with `skipWithheld`, it finds the nearest point under the
   * cursor that is not. With `lockedAt`, a click that picks nothing asks
   * whether a drawn, locked layer is under the cursor, so the hint names the
   * lock, not empty space.
   */
  setPicker(pick: MeasurePicker, lockedAt?: (ndcX: number, ndcY: number) => boolean): void {
    this._picker = pick;
    this._lockedAt = lockedAt ?? null;
  }

  /**
   * Where a pick at these device coords places a point. A snap target found
   * from the plain pick wins (snap targets are never Withheld). Otherwise the
   * plain pick stands unless it is Withheld; then the nearest point under the
   * cursor that is not Withheld is taken, and 'withheld' means there is none.
   * Null: nothing under the cursor. `snapping` false: no snap is tried (a
   * handle drag).
   */
  private _pickPlacement(ndcX: number, ndcY: number, snapping: boolean): PickPlacement | 'withheld' | null {
    const raw = this._picker?.(ndcX, ndcY) ?? null;
    if (!raw) return null;
    const snap = snapping ? this._resolveSnap(raw.point) : null;
    if (snap || !raw.withheld) return { point: raw.point, layer: raw.layer, snap };
    const readable = this._picker?.(ndcX, ndcY, { skipWithheld: true }) ?? null;
    return readable ? { point: readable.point, layer: readable.layer, snap: null } : 'withheld';
  }

  /**
   * The point a hover at these device coords previews from: the plain pick,
   * or the nearest point that is not Withheld when the plain pick is Withheld
   * and no snap target is found. {@link setCursor} on the returned point shows
   * what a click there places.
   */
  pickAt(ndcX: number, ndcY: number): PickedPoint | null {
    const placed = this._pickPlacement(ndcX, ndcY, this._active && !this._drag);
    this._hoverPick = placed !== null && placed !== 'withheld' ? placed : null;
    return this._hoverPick ? { point: this._hoverPick.point, layer: this._hoverPick.layer } : null;
  }

  /**
   * Inject the profile-sampler used when a Profile measurement commits.
   * The Viewer wires this once a cloud is attached and clears it on close.
   * Passing `null` disables the chart layer; the scalar metrics still render.
   */
  setProfileSampler(
    sampler:
      | ((
          a: Vec3,
          b: Vec3,
          opts?: ProfileSamplerOptions,
        ) => ProfileChartSample[] | ProfileSamplerResult | null)
      | null,
  ): void {
    this._profileSampler = sampler;
  }

  /**
   * Re-sample one profile measurement with user-set sampler parameters
   * (B7/B8, v0.4.5): corridor half-width (metres), corridor percentile and
   * sample count. Null/absent fields reset to the defaults (auto corridor,
   * p25, 64 bins). Inputs are clamped to the shared bounds, never rejected.
   * Returns true when the measurement was re-sampled and a change emitted;
   * false when the id is unknown / not a profile / no sampler is wired / its
   * scan is not open. The panel leaves the row untouched in that case.
   */
  resampleProfile(id: string, params: ProfileResampleParams): boolean {
    if (!this._withoutDrag(() => this._resampleWith(id, params))) return false;
    // Store the applied parameters (metre-space, before the clamp, which runs at
    // every use) as the preference for new profiles (`_sampleProfile` reads them).
    // A Reset stores the all-null record, which means the defaults.
    storageSet(PROFILE_SAMPLER_DEFAULTS_KEY, encodeSamplerParams(params));
    this._forgetMoveUndo();
    this._emitChange();
    return true;
  }

  private _resampleWith(id: string, params: ProfileResampleParams): boolean {
    if (!this._profileSampler) return false;
    const m = this._measurements.find((x) => x.id === id);
    if (m?.kind !== 'profile' || m.points.length < 2 || this._isScanClosed(m)) return false;
    // Clamp in METRES (the user's input space), then convert to render units
    // through the same B2 factor the summary boundary applies forward — the
    // exact inverse, so what the user typed is what the sampler walks. The
    // normalisation is pure + tested in profileSampler.ts.
    const opts = profileSampleParams(params, m.points[0], m.points[1], this.upFor(m), this.unitFrameOf(m));
    const sampler = this._profileSampler, was = this.profileCorridorOf(m) ?? 0;
    try {
      const result = this._inFrameOf(m, () => sampler(m.points[0], m.points[1], { ...opts, on: this._pickIds(m) }));
      if (!result) return false;
      stampProfileSample(m, result, this._inFrameOf(m, () => this._profileUnits()));
      if (Math.abs((m.profileCorridorWidth ?? was) - was) > was * 1e-9) delete m.profileFileRead; // read for another width
      this._noteDerivedUp(m);
      this._refreshLoaded(m);
      return true;
    } catch {
      // Sampler errors must not poison the existing measurement — the row
      // keeps its previous chart and the panel stays consistent.
      return false;
    }
  }

  /**
   * Re-sample every profile measurement with the parameters it was last
   * sampled with. The host calls this when streaming residency changes, so a
   * resident-only profile is re-drawn over the full stream once it is in. It
   * writes no stored preference, unlike `resampleProfile`.
   */
  resampleProfilesInPlace(): void {
    let changed = false;
    this._withoutDrag(() => {
      for (const m of this._measurements) {
        changed = this._resampleInPlace(m) || changed;
        this._refreshLoaded(m);
      }
    });
    if (changed) { this._forgetMoveUndo(); this._emitChange(); }
  }

  profileCorridorOf(m: Measurement): number | null { return m.profileCorridorWidth ?? profileSampleParams(null, m.points[0], m.points[1], this.upFor(m), this.unitFrameOf(m)).corridorWidth; } // the recorded width, or the automatic corridor of a profile with none
  /** Re-sample one profile with the parameters it was last sampled with; true when it was. One whose scan is not open keeps its chart. */
  private _resampleInPlace(m: Measurement, loadedOnly = false): boolean {
    const sampler = this._profileSampler;
    if (!sampler || m.kind !== 'profile' || m.points.length < 2 || this._isScanClosed(m)) return false;
    // A chart withheld for a moved axis is re-cut with the default sample count.
    if (!m.profileChart && m.derivedWithheld === undefined) return false;
    try {
      const result = this._inFrameOf(m, () => sampler(m.points[0], m.points[1], {
        corridorWidth: this.profileCorridorOf(m), groundPercentile: m.profileGroundPercentile ?? null,
        sampleCount: m.profileChart?.length ?? null, loadedOnly, on: this._pickIds(m),
      }));
      if (!result) return false;
      stampProfileSample(m, result, this._inFrameOf(m, () => this._profileUnits()));
      this._noteDerivedUp(m);
      return true;
    } catch {
      // A failed re-sample keeps the previous chart, as in `resampleProfile`.
      return false;
    }
  }

  /** The read of the file the profile seam holds, if any. The viewer wires it. */
  heldFileRead: (() => ProfileFileRead | null) | null = null;
  private readonly _loadedSamples = new LoadedSamples();

  /** Sample the loaded points again for a profile drawn from the file, to be put back when that read goes. */
  private _refreshLoaded(m: Measurement): void {
    const read = m.profileProvenance?.fileRead;
    if (!read) return;
    const loaded = { ...m };
    if (this._resampleInPlace(loaded, true)) this._loadedSamples.keep(read, loaded);
  }

  /** Give `m` the chart of the loaded points in place of the one read from the file. False when there is none. */
  private _toLoaded(m: Measurement, read: ProfileFileRead): boolean {
    return this._loadedSamples.restore(read, m) || this._resampleInPlace(m, true);
  }

  /** The list as a session keeps it: a measurement whose vertex is held is as it was before the drag. */
  settledMeasurements(): Measurement[] {
    const drag = this._drag;
    return drag ? this._measurements.map((m) => (m.id === drag.id ? drag.before : m)) : this._measurements;
  }

  /** The points of `m`, or where they were before a vertex drag that is still open. */
  settledPoints(m: Measurement): readonly Vec3[] { return this._drag?.id === m.id ? this._drag.before.points : m.points; }

  /** Draw profile `id` from the read `read`, which the seam holds. False, with the profile as it was, when it cannot be. */
  readProfileAgain(id: string, read: ProfileFileRead): boolean {
    const m = this._measurements.find((x) => x.id === id);
    if (!m || !this._withoutDrag(() => this._drawFromRead(m, read))) return false;
    this._forgetMoveUndo();
    this._emitChange();
    return true;
  }

  private _drawFromRead(m: Measurement, read: ProfileFileRead): boolean {
    const next = { ...m };
    if (!this._resampleInPlace(next) || next.profileProvenance?.fileRead !== read) return false;
    this._loadedSamples.keep(read, m);
    Object.assign(m, next);
    delete m.profileFileRead;
    m.trust = this._gradeMeasurement(m);
    this._chartWithheld.delete(m.id);
    return true;
  }

  /** Bring every profile drawn from a read that is not held any more back to the loaded points. */
  settleFileReads(): void {
    if (this._returnToLoaded()) this._emitChange();
  }

  private _returnToLoaded(): boolean {
    const stale = this._measurements.filter((m) => m.profileProvenance?.fileRead);
    if (stale.length === 0) return false;
    const held = this.heldFileRead?.() ?? null;
    const gone = stale.filter((m) => m.profileProvenance!.fileRead !== held);
    if (gone.length === 0) return false;
    this._withoutDrag(() => {
      for (const m of gone) {
        const read = m.profileProvenance!.fileRead!;
        if (!this._toLoaded(m, read)) {
          clearProfileSample(m);
          this._chartWithheld.set(m.id, { text: 'Profile chart withheld: no loaded points can be read along this line.' });
        }
        m.profileFileRead = read;
        m.trust = this._gradeMeasurement(m);
      }
    });
    return true;
  }

  /** `m` as a file keeps it: the loaded points in place of a corridor read from the file, with that read as history. */
  loadedProfile(m: Measurement): Measurement {
    const read = m.profileProvenance?.fileRead;
    if (!read) return m;
    const out: Measurement = { ...m };
    if (!this._toLoaded(out, read)) clearProfileSample(out);
    out.profileFileRead = read;
    out.trust = this._gradeMeasurement(out);
    return out;
  }

  /** Record the up axis `m`'s profile chart or volume was just cut along. */
  private _noteDerivedUp(m: Measurement): void {
    const axis = axisOfUp(this.upFor(m));
    if (axis && (m.profileChart || m.volume)) {
      m.derivedUpAxis = axis;
      delete m.derivedWithheld;
    }
  }

  /**
   * Re-cut every profile chart and volume record that was cut along an up axis
   * its layer no longer resolves to: a session saved under another frame and
   * reopened, or a CRS assigned, replaced or cleared after the measurement was
   * taken. Stored points never move. A result that cannot be re-cut here (no
   * sampler, no points under it) is withheld with the reason rather than kept
   * along the old axis, and is retried on the next frame change. A volume
   * record saved under other unit factors than its layer's is withheld with
   * the reason. Returns how many were re-cut and how many are withheld along
   * a changed axis.
   */
  recutDerived(): { readonly recut: number; readonly withheld: number } {
    const r = this._withoutDrag(() => {
      const recut = this._rederiveMovedUp();
      this._withholdUnitChangedVolumes();
      for (const m of this._measurements) m.trust = this._gradeMeasurement(m);
      return recut;
    });
    this._forgetMoveUndo();
    this._emitChange();
    return r;
  }

  /** Read `m`, which an Undo put back, in the frame its scan has now: that frame can have changed while `m` was out of the list. */
  private _readAgain(m: Measurement): void {
    const { volume, profileChart, derivedWithheld } = m;
    this._rederiveMovedUp([m]);
    this._withholdUnitChangedVolumes([m]);
    // Without new figures the grade stays, also when the scan is hidden and cannot be asked for one.
    if (m.volume !== volume || m.profileChart !== profileChart || m.derivedWithheld !== derivedWithheld) m.trust = this._gradeMeasurement(m);
  }

  private _rederiveMovedUp(work: readonly Measurement[] = this._measurements): { recut: number; withheld: number } {
    let recut = 0;
    let withheld = 0;
    // What is withheld is cut again once every scan is in its place; the refresh after that comes here too.
    const unplaced = this.scanUnplaced?.() === true;
    for (const m of work) {
      if ((m.kind !== 'profile' && m.kind !== 'volume') || this._isScanClosed(m)) continue;
      if (!unplaced) this._askUnread(m);
      const now = axisOfUp(this.upFor(m));
      const was = m.derivedUpAxis;
      if (now === null || (m.derivedWithheld === undefined ? was === undefined || was === now : unplaced)) continue;
      if (m.kind === 'profile' ? this._resampleInPlace(m) : this._resampleVolume(m)) {
        recut++;
        continue;
      }
      withheld++;
      if (m.derivedWithheld !== undefined) continue;
      const what = m.kind === 'profile' ? 'Profile chart' : 'Cut and fill';
      m.derivedWithheld =
        `${what} withheld: it was cut along ${was!.toUpperCase()}, and this layer's up axis is now ${now.toUpperCase()}. ` +
        `It could not be re-cut here; ${m.kind === 'profile' ? 'resample the profile' : 'redraw the volume'} once the layer's points are loaded.`;
      if (m.kind === 'profile') m.profileChart = undefined;
      else {
        m.volume = undefined;
        m.volumeResidentOnly = undefined;
      }
    }
    return { recut, withheld };
  }

  /**
   * Check whether the scans `m` is on are the reason it has no figure, when no
   * other reason is known. When they were the reason and allow the figure again, it
   * is computed, if its points still lie on them as they were picked. Work that
   * names no scan keeps the reason noted when it was drawn.
   */
  private _askUnread(m: Measurement): void {
    const note = this._chartWithheld.get(m.id);
    if (m.volume || m.profileChart || m.derivedWithheld !== undefined || (note && !note.frames) || this._pickIds(m).length === 0) return;
    this._noteUnread(m);
    if (!note || this._chartWithheld.has(m.id)) return;
    this._sampleProfile(m);
    this._sampleVolume(m);
    this._noteDerivedUp(m);
  }

  /**
   * Withhold the figures of every volume record saved under unit factors that
   * differ from its layer's (`unitCheckedVolumeRecord`). A record with no
   * stored factors, on picks with no single frame, or on a layer whose unit is
   * unknown, is left as it is.
   */
  private _withholdUnitChangedVolumes(work: readonly Measurement[] = this._measurements): void {
    for (const m of work) {
      if (m.kind !== 'volume' || !m.volume) continue;
      const units = volumeUnitFactorsOf(this.unitFrameOf(m));
      if (units) m.volume = unitCheckedVolumeRecord(m.volume, units);
    }
  }

  /** Re-sample one volume along its own up; true when a record was written. */
  private _resampleVolume(m: Measurement): boolean {
    const before = { volume: m.volume, residentOnly: m.volumeResidentOnly };
    m.volume = undefined;
    m.volumeResidentOnly = undefined;
    this._sampleVolume(m);
    if (m.volume) {
      this._noteDerivedUp(m);
      return true;
    }
    m.volume = before.volume;
    m.volumeResidentOnly = before.residentOnly;
    return false;
  }

  /**
   * Inject the volume-sampler used when a Volume measurement commits.
   * The Viewer wires this once a cloud is attached and clears it on
   * close. Passing `null` leaves the volume record unpopulated and the
   * panel shows "—" for cut/fill.
   */
  setVolumeSampler(
    sampler:
      | ((
          polygon: ReadonlyArray<Vec3>,
          referenceZ: number,
          up?: Vec3,
          on?: readonly string[],
        ) =>
          | VolumeRecord
          | { record: VolumeRecord; residentOnly: boolean }
          | null)
      | null,
  ): void {
    this._volumeSampler = sampler;
  }

  /**
   * Inject the owner provider consulted when a measurement is created. The app
   * sets it once identity is wired; passing `null` restores the unowned default.
   */
  setOwnerProvider(provider: (() => WorkOwnership | undefined) | null): void {
    this._ownerProvider = provider;
  }

  /** The list, and the work an Undo puts back into it, so that work has the same grade as if it were in the list. */
  private _gradedWork(): Measurement[] {
    const dragged = this._drag?.id === this._draft?.id ? null : this._drag?.before;
    return [...this._measurements, ...this._removed, ...[this._undoSlot?.before, dragged].filter((m) => !!m)];
  }

  /** The work that is not in the list: the shape being drawn, the deleted measurements, what the kept Undo step brings back, and a measurement whose vertex is being dragged, as it was before the drag. */
  heldWork(): Measurement[] {
    return [...new Set([...this._openShapes(), ...this._removed, ...[this._undoSlot?.before, this._drag?.before].filter((m) => !!m)])];
  }

  /** The shape being drawn, that shape as it was before a drag of its vertex, and the shape the kept Undo step opens again. */
  private _openShapes(): OpenShape[] {
    const dragged = this._drag?.id === this._draft?.id ? this._drag?.before : null;
    return [this._draft, dragged, this._undoSlot?.saved, this._undoSlot?.dropped].filter((m) => !!m);
  }

  /**
   * Layers are drawn from another origin. `list` holds the measurements at
   * their new places, or is null when none moved. The shape being drawn stays
   * open: `place` returns it as it is when its scans stay, returns it at its new
   * place when they moved, or returns null to clear it. `place` is also called,
   * with `undo` true, for the shape that an Undo of a save opens again. Other work
   * an Undo brings back is dropped when `moved` names it, since it is held at the
   * old place; the rest can still be brought back. When a preview is taken down,
   * its work leaves the list in the same way, with `moved` naming it.
   */
  layersMoved(list: Measurement[] | null, moved: (m: Measurement) => boolean, place: (open: OpenShape, undo: boolean) => OpenShape | null = (open) => open): void {
    const kept = [...this._removed].filter((m) => !moved(m));
    const slot = this._undoSlot;
    const saved = slot?.saved && place(slot.saved, true);
    const open = this._draft;
    let next = open && place(open, false);
    // A vertex being dragged is put back first, so every point is where it was picked.
    if (open && next !== open && this._drag?.id === open.id) { this.cancelDrag(); next = place(open, false); }
    // The point under the pointer was read at the old place; the next pointer move reads it again.
    this._hoverPick = null;
    this.setCursor(null);
    // The reason for a withheld chart was found before the move.
    if (list) { this._dropNotes(list); this.loadMeasurements(list, next); }
    else if (next !== open) { this._draft = next; this._updateHint(); }
    this._removed = new Set(kept);
    this._undoSlot = saved === null || [slot?.before, slot?.dropped].some((m) => m && moved(m)) ? null : slot && { ...slot, saved };
    this._updateFinishBtnVisibility();
  }

  /**
   * Give every measurement without an owner, an open draft and the work an Undo
   * brings back this owner.
   * Called when a second layer joins: work placed while one layer was open
   * was taken on that layer, in the frame it still anchors.
   */
  claimUnowned(layerId: string): void {
    const owner: WorkOwnership = { layerId, frame: 'project' };
    // Every point placed while one layer was open was picked on that layer.
    // Work that names another layer as its owner stays that layer's.
    for (const m of [...this._measurements, ...this.heldWork()]) {
      if (!m.owner) m.owner = owner;
      if (!m.pickLayers && m.owner.layerId === layerId) m.pickLayers = [layerId];
    }
    for (const m of this._openShapes()) claimShapePoints(m, layerId);
  }

  /** Name `layerId` on an open draft that names no scan. The next point can be on another scan, and then the draft names both. */
  claimDraft(layerId: string): void {
    const d = this._draft;
    if (d && this._pickIds(d).length === 0) claimShapePoints(d, layerId);
  }

  /**
   * A scan left the scene. The open draft is dropped when `gone` holds for the
   * scans it has points on, and so is the Undo step that would open such a
   * shape again. True when an open draft was dropped.
   */
  forgetShapes(gone: (layerIds: readonly string[]) => boolean): boolean {
    const slot = this._undoSlot;
    const again = slot?.dropped ?? slot?.saved;
    const stale = again !== undefined && gone(this._pickIds(again));
    if (stale) this._undoSlot = null;
    const draft = this._draft, open = draft !== null && gone(this._pickIds(draft));
    if (open) {
      this._draft = null;
      if (this._drag?.id === draft.id) this._endDrag(); // a vertex of other work stays with the pointer
    }
    if (stale || open) this._updateHint();
    return open;
  }

  /** Replace the list as {@link loadMeasurements} does, and keep the open draft. */
  loadKeepingDraft(measurements: Measurement[]): void {
    this.loadMeasurements(measurements, this._draft);
  }

  /**
   * Static layer `layerId` closed. The work on it has no grade, and its rows
   * are painted again: they read as work whose scan is not open, also when the
   * scene's datum stays the same.
   */
  layerClosed(layerId: string): void {
    const on = this._gradedWork().filter((m) => this._pickIds(m).includes(layerId));
    for (const m of on) m.trust = this._gradeMeasurement(m);
    if (on.length > 0) this._emitChange();
  }

  /** The owner to stamp on a freshly created measurement, when one is provided. */
  private _newOwner(): WorkOwnership | undefined {
    return this._ownerProvider ? this._ownerProvider() : undefined;
  }

  /** Whether a vertex handle is currently being dragged. */
  get dragging(): boolean {
    return this._drag !== null;
  }

  /** Delete a measurement by id; the result restores it through {@link restoreMeasurement}. */
  removeMeasurement(id: string): RemovedMeasurement | null {
    if (this._drag?.id === id) this.cancelDrag(); // an Undo brings it back as it was before the drag
    const index = this._measurements.findIndex((m) => m.id === id);
    if (index < 0) return null;
    const [measurement] = this._measurements.splice(index, 1); const chartWithheld = this._chartWithheld.get(id); this._chartWithheld.delete(id); this._undoSlot = null;
    this._removed.add(measurement);
    this._updateHint();
    this._emitChange();
    return { measurement, index, chartWithheld };
  }

  /**
   * Put a deleted measurement back at its old place in the list, with its id,
   * name and owner. False when the list was replaced or cleared since, when a
   * layer it is on is drawn from another origin since, or when it is back already.
   */
  restoreMeasurement(r: RemovedMeasurement): boolean {
    if (!this._removed.delete(r.measurement)) return false;
    this._measurements.splice(Math.min(r.index, this._measurements.length), 0, r.measurement); if (r.chartWithheld) this._chartWithheld.set(r.measurement.id, r.chartWithheld); this._undoSlot = null;
    this._readAgain(r.measurement);
    this._updateHint();
    this._emitChange();
    return true;
  }

  /** Record where a canvas press began; `touch` widens the slop to the tap slop. */
  notePress(x: number, y: number, touch: boolean): void {
    this._press = { x, y, slop: (this._tapSlop = touch ? TOUCH_SLOP_PX : CLICK_SLOP_PX) };
  }

  /** Whether a click at (x, y) ends a press that stayed within the slop, not an orbit drag. */
  pressIsTap(x: number, y: number): boolean {
    const p = this._press;
    return !p || Math.hypot(x - p.x, y - p.y) <= p.slop;
  }

  /**
   * A canvas click while measuring, in canvas pixels. A click that ended a
   * drag (an orbit) places nothing. A click on the first vertex of a closable
   * draft finishes it; any other click places the point under the cursor.
   */
  clickAt(x: number, y: number): void {
    const press = this._press;
    this._press = null;
    if (press && Math.hypot(x - press.x, y - press.y) > press.slop) return;
    const canvas = this._lastCanvas;
    if (!canvas || canvas.clientWidth === 0 || canvas.clientHeight === 0) return;
    if (this._closesAt(x, y)) return;
    const nx = (x / canvas.clientWidth) * 2 - 1, ny = -(y / canvas.clientHeight) * 2 + 1;
    const placed = this._pickPlacement(nx, ny, this._active);
    if (placed === 'withheld') { if (this._active) this._setHintText(MEASURE_WITHHELD_HINT); return; }
    if (!placed && this._active && this._lockedAt?.(nx, ny)) return this._setHintText(MEASURE_LOCKED_HINT);
    this._addPoint(placed?.point ?? null, placed?.layer, true, placed?.snap ?? null);
  }

  /** Finish the draft when (x, y) lands on its first vertex. */
  private _closesAt(x: number, y: number): boolean {
    const first = this.firstVertexForClose();
    const cam = this._lastCamera;
    const canvas = this._lastCanvas;
    if (!first || !cam || !canvas) return false;
    const s = this._draw.project(first, cam, canvas.clientWidth, canvas.clientHeight);
    if (Math.hypot(x - s.x, y - s.y) > CLOSE_RADIUS_PX) return false;
    // A polyline closed on its start keeps the closing side as its last segment.
    if (this._draft?.kind === 'polyline' && this._draft.points.length >= 3) addShapePoint(this._draft, first, scansByPoint(this._draft)[0]!);
    this.finishCurrent();
    return true;
  }

  /** True when `p` is the draft's last point, or, for a click, lands within the click slop of it on screen. */
  private _repeatsLast(p: Vec3, clicked = true): boolean {
    const last = this._draft?.points[this._draft.points.length - 1];
    const cam = this._lastCamera, cv = this._lastCanvas;
    if (!last || (last[0] === p[0] && last[1] === p[1] && last[2] === p[2])) return !!last;
    if (!clicked) return false;
    const [a, b] = cam && cv ? [last, p].map((q) => this._draw.project(q, cam, cv.clientWidth, cv.clientHeight)) : [];
    return !!a && Math.hypot(a.x - b.x, a.y - b.y) <= this._tapSlop;
  }

  /** A click on an existing vertex handle: place a point exactly on that vertex. */
  private _placeOnVertex(id: string, vi: number, clientX: number, clientY: number): void {
    const m = this._measurements.find((x) => x.id === id);
    let p: Vec3 | undefined;
    if (m?.kind === 'box' && m.points.length >= 2) p = boxCorners(boxFromCorners(m.points[0], m.points[1]), this.upFor(m))[vi];
    else p = m?.points[vi];
    if (!p) return;
    const r = this._lastCanvas?.getBoundingClientRect();
    if (!this._active || (r && this._closesAt(clientX - r.left, clientY - r.top)) || this._repeatsLast(p)) return;
    this._draft ??= this._newDraft();
    this._undoSlot = null;
    this._lastSnap = { kind: 'endpoint', position: [p[0], p[1], p[2]], distance: 0 };
    addShapePoint(this._draft, p, this._scansOfWork(m ? [m] : []));
    if (isFull(this._draft)) this._commitDraft();
    this._updateHint();
  }

  /**
   * Persist a lasso-driven volume result as a regular Volume
   * measurement in the session. Used by the lasso volume tool after
   * the user clicks "Save" on the result toast.
   *
   * The footprint polygon is the 3D convex hull of the selected XY
   * points lifted to the reference plane — what the lasso math
   * actually integrated over. Saving the polygon lets the
   * measurements panel render the lasso result identically to a
   * hand-drawn Volume measurement (same vertex handles, same drag,
   * same PDF report row).
   *
   * Returns the id of the created measurement so the host can echo
   * it in the toast or in workflow recorder events.
   */
  addLassoVolumeMeasurement(input: {
    /** The 3D convex-hull polygon, lifted to the reference plane. */
    readonly polygon: ReadonlyArray<Vec3>;
    /** The volume record from `volumeFromLasso`. */
    readonly volume: VolumeRecord;
    /** True if the cloud is streaming (resident-only). */
    readonly residentOnly?: boolean;
    /** The streamed source a resident-only figure was made from; recorded as a pick on it. */
    readonly stream?: unknown;
    /** The loaded scan the figure was made from; the volume is recorded on it, whichever scan is active. */
    readonly layer?: unknown;
    /** The up axis the figure was cut along. Default: the scene's. */
    readonly up?: Vec3 | undefined;
    /** Display name override. Default: "Lasso volume N". */
    readonly name?: string;
  }): string | null {
    if (input.polygon.length < 3) return null;
    const n = ++this._counters.volume;
    const id = freshId();
    const m: Measurement = {
      id,
      kind: 'volume',
      name: input.name ?? `Lasso volume ${n}`,
      points: input.polygon.map((p) => [p[0], p[1], p[2]] as Vec3),
      closed: true,
      volume: input.volume,
    };
    const loaded = input.residentOnly ? undefined : input.layer ?? undefined;
    if (input.residentOnly) { m.volumeResidentOnly = true; this._notePick(m, input.stream ?? undefined); }
    else this._notePick(m, loaded);
    // Same source-local ownership a hand-drawn volume gets (see `_commitDraft`),
    // on the loaded scan it was made from. One with no id leaves it unowned.
    const owner = this._newOwner(), on = m.pickLayers?.[0];
    if (owner && !loaded) m.owner = owner;
    else if (owner && on) m.owner = { ...owner, layerId: on };
    // A lasso figure is cut along the scene's up axis, whichever layer it is on.
    const axis = axisOfUp(input.up ?? this._worldUp);
    if (axis) m.derivedUpAxis = axis;
    this._measurements.push(m);
    this._updateHint();
    this._emitChange();
    return id;
  }

  /**
   * Why a lasso volume over `points` states no figure at its scan's position step, in the words its saved row uses, or null.
   * `layer` is the scan the figure was made from, loaded or streamed, recorded as a pick as the saved row records it.
   */
  lassoUnresolved(points: ReadonlyArray<Vec3>, volume: VolumeRecord, layer?: unknown): string | null {
    const owner = this._newOwner();
    const m: Measurement = { id: '', kind: 'volume', name: '', points: [...points], volume, ...(owner ? { owner } : {}) };
    this._notePick(m, layer ?? undefined);
    return this._unresolvedHeadline(m);
  }

  /** Rename a measurement. The overlay shows no names, so no redraw is needed. */
  renameMeasurement(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const m = this._measurements.find((x) => x.id === id);
    if (!m) return;
    m.name = trimmed;
    this._forgetMoveUndo();
  }

  /** A later edit drops the kept vertex move, so Undo cannot restore the record from before it. */
  private _forgetMoveUndo(): void {
    if (this._undoSlot?.before) { this._undoSlot = null; this._updateFinishBtnVisibility(); }
  }

  private _noticeTimer: ReturnType<typeof setTimeout> | undefined;

  /** Enter or leave measurement mode. Completed measurements stay drawn. */
  setActive(on: boolean): void {
    // Leaving the mode abandons the draft; the bar says so (a refused Area ring says
    // why), and it stays visible briefly after the mode ends.
    let refusal: string | null = null;
    if (!on && this._draft?.kind === 'area' && this._draft.points.length >= MIN_POINTS.area) {
      const v = this._draftRingVerdict(this._draft);
      if (!v.ok) refusal = `Area polygon not saved. ${v.text}`;
    }
    const n = this._draft?.points.length ?? 0;
    if (!on && !refusal && this._draft && n > 0) refusal = `${KIND_LABEL[this._draft.kind]} draft with ${n} point${n === 1 ? '' : 's'} discarded.`;
    if (this._noticeTimer !== undefined) clearTimeout(this._noticeTimer);
    this._noticeTimer = undefined;
    if (on && !this._active) this._kindChosen = false;
    this._active = on;
    this._snap.setWarming(on);
    this._draft = null; this._undoSlot = null;
    this._cursor = null;
    if (!on) this.cancelDrag(); // a drag the tool change interrupted goes back, as Esc would
    this.hint.classList.toggle('olv-hidden', !on);
    this._syncPhoneHint();
    this._updateHint();
    if (refusal) {
      this._setHintText(refusal);
      this.hint.classList.remove('olv-hidden');
      this._syncPhoneHint();
      this._noticeTimer = setTimeout(() => {
        this._noticeTimer = undefined;
        if (!this._active) {
          this.hint.classList.add('olv-hidden');
          this._syncPhoneHint();
        }
      }, 6000);
    }
  }

  /** Choose which kind of measurement the next placement creates. */
  setKind(kind: MeasurementKind): void {
    this._kindChosen = true;
    if (kind === this._kind) return;
    // A draft that Finish would save is saved, so a tap on the wrong kind keeps
    // the work; one that cannot be finished is discarded, and the bar says which.
    const d = this._draft && this._draft.points.length > 0 ? this._draft : null;
    this._undoSlot = null;
    const pts = `${d?.points.length} point${d?.points.length === 1 ? '' : 's'}`;
    let note = d ? `${KIND_LABEL[d.kind]} draft (${pts}) discarded.` : '';
    if (d && firstVertexKind(d.kind) && d.points.length >= MIN_POINTS[d.kind]) {
      const v = d.kind === 'area' ? this._draftRingVerdict(d) : null;
      if (v && !v.ok) note = `Area polygon not saved. ${v.text}`;
      else {
        if (v) d.closed = true;
        this._commitDraft();
        if (this._draft !== d) note = `${d.name} saved (${pts}).`;
      }
    }
    this._kind = kind;
    this._draft = null;
    this._renderKindButtons();
    this._updateHint();
    if (note) this._setHintText(`${note} ${this._hintEl.textContent ?? ''}`);
    this._onKindChange?.(kind);
  }

  /**
   * Provide the scan's up-axis and the scene's render origin. The origin is
   * what turns a stored local height back into the elevation the source file
   * describes; only its up-axis component matters, so it is reduced once here
   * rather than kept as a vector nothing else reads. A `null` origin is the
   * caller reporting that the loaded clouds share no frame, and the refusal
   * travels to the display surfaces as `profileDatumKnown: false`.
   */
  setContext(ctx: { worldUp: Vec3; origin: Vec3 | null }): void {
    const nextUp = ctx.origin ? elevationDatumOffset(ctx.origin, ctx.worldUp) : null;
    this._origin = ctx.origin;
    // Guarded like every other presentational setter here: the viewer re-asks
    // for the datum on every change to the cloud set, and most of those leave
    // the frame alone — an unconditional emit would repaint the panel for a
    // colour change. Only the up axis and the datum itself are compared,
    // because only they can alter what a stored height MEANS; a cloud that
    // shifts east has not moved anyone's elevations.
    const changed =
      nextUp !== this._originUp ||
      ctx.worldUp[0] !== this._worldUp[0] ||
      ctx.worldUp[1] !== this._worldUp[1] ||
      ctx.worldUp[2] !== this._worldUp[2];
    this._worldUp = ctx.worldUp;
    this._originUp = nextUp;
    if (!changed) return;
    // Datum-known → refused renames the profile's columns and raises a caveat;
    // refused → known takes them away. That is the same class of change as a
    // late CRS resolve, and the panel repaints on THIS callback alone — without
    // it the gate reaches the screen only when some unrelated event happens to
    // repaint first, which is no guarantee at all.
    this._emitChange();
  }

  /** Switch the unit system; every label re-formats on the next frame. */
  setUnitSystem(units: UnitSystem): void {
    this._units = units;
    const unitLabel = units === 'metric' ? 'Metric' : 'Imperial';
    // The button holds an icon + a label span — update only the label so the
    // glyph survives (textContent would wipe the SVG).
    const labelSpan = this._unitsBtn.querySelector('.olv-mlabel');
    if (labelSpan) labelSpan.textContent = unitLabel;
    else this._unitsBtn.textContent = unitLabel;
    this._unitsBtn.setAttribute('aria-label', `Units: ${unitLabel}`);
    this._updateHint();
    this._emitChange();
  }

  /** Place a vertex at a picked point. `null` means a click that missed. */
  /**
   * Resolve a picked cloud to its stable layer id. The id is recorded on the
   * measurement so its export places each point through the layer it was
   * picked on, not the active one. `resolve` gives none while one scan is open;
   * `scanOf` gives it in every scene, and that of the one open scan when no
   * cloud is given. The shape being drawn keeps it for each point.
   */
  setLayerResolver(resolve: ((layer: unknown) => string | null) | null, scanOf: ((layer?: unknown) => string | null) | null = null): void {
    this._layerOf = resolve;
    this._scanOf = scanOf;
  }

  /** Name the scan `layer` as the one all points of `m` are on. None is named while one scan is open. */
  private _notePick(m: Measurement, layer: unknown): void {
    const { ids, named } = this._scansOfPick(layer);
    if (named) m.pickLayers = [...ids];
  }

  /** The scans each point of `m` is on, saved or being drawn. */
  private _scansByPoint(m: Measurement): PointScans[] {
    return m === this._draft ? scansByPoint(m) : this._savedScans.of(m);
  }

  /** Record the scans of each point of `m`, and update the scans `m` names. */
  private _setPointScans(m: Measurement, scans: PointScans[]): void {
    if (m === this._draft) { setPointScans(m, scans); return; }
    nameScans(m, scans);
    this._savedScans.keep(m, scans);
  }

  /** The scan a point picked on `layer` is on. */
  private _scansOfPick(layer?: unknown): PointScans {
    const named = layer !== undefined ? this._layerOf?.(layer) : null;
    const id = named ?? this._scanOf?.(layer);
    return { ids: id ? [id] : [], named: !!named };
  }

  /** The scans of a point taken from the measurements `from`. A measurement that names no scan is on the one that is open. */
  private _scansOfWork(from: readonly Measurement[]): PointScans {
    const ids = from.map((m) => this._pickIds(m));
    return { ids: [...new Set(ids.flatMap((own) => (own.length > 0 ? own : this._scansOfPick().ids)))], named: ids.some((own) => own.length > 0) };
  }

  /** Committed measurements with a vertex or segment through `p`. */
  private _measurementsAt(p: Vec3): Measurement[] {
    const near = (a: Vec3, b: Vec3): boolean => {
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
      const d = Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1], a[2] + ab[2] * t - p[2]);
      return d <= 1e-6 * Math.max(1, Math.hypot(p[0], p[1], p[2]));
    };
    return this._measurements.filter((m) => {
      const pts = m.points;
      if (pts.length === 1) return near(pts[0], pts[0]);
      for (let i = 1; i < pts.length; i++) if (near(pts[i - 1], pts[i])) return true;
      return m.closed === true && pts.length > 2 && near(pts[pts.length - 1], pts[0]);
    });
  }

  /** Place a point given in scene coordinates. Only an exact repeat of the last point is refused. */
  addPoint(point: Vec3 | null, layer?: unknown): void {
    this._addPoint(point, layer, false);
  }

  private _addPoint(point: Vec3 | null, layer: unknown, clicked: boolean, given?: SnapResult | null): void {
    if (!this._active) return;
    if (!point) {
      this._setHintText(`No scan point there. ${VERB} on the points themselves.`);
      return;
    }
    this._draft ??= this._newDraft();
    // Snap the placed vertex to a real return or to existing measurement
    // geometry before committing it. `_lastSnap` records what it landed on so
    // the hint can disclose it (a snap never implies a return that isn't one).
    // The snap the hover preview showed for this very point, else a fresh lookup.
    // A click passes the snap its pick resolved.
    const r = this._cursorRaw;
    const snap = given !== undefined ? given : r && sameVec(r, point) ? this._cursorSnap : this._resolveSnap(point);
    const placed = snap ? snap.position : point;
    if (this._repeatsLast(placed, clicked)) return this._setHintText(`Point already placed there. ${VERB} a different spot`); // the second click of a double-click
    this._lastSnap = snap;
    this._undoSlot = null;
    this._kindChosen = true;
    // A snap onto measurement geometry takes its point from the measurements
    // under it, so it records their scans rather than the cloud clicked.
    const sources = snap && snap.kind !== 'point' ? this._measurementsAt(placed) : [];
    addShapePoint(this._draft, placed, sources.length > 0 ? this._scansOfWork(sources) : this._scansOfPick(this._cloudAt(snap, point, layer)));
    if (isFull(this._draft)) this._commitDraft();
    this._updateHint();
  }

  /** The cloud a click at `point` places its point on: the one clicked, or the one whose return the snap moved it to. */
  private _cloudAt(snap: SnapResult | null, point: Vec3, clicked: unknown): unknown {
    if (snap?.kind !== 'point' || sameVec(snap.position, point)) return clicked;
    const { layerId } = snap as Partial<ProjectSnapResult>;
    for (const [id, entry] of this._snapLayers()) if (id === layerId) return entry.cloud;
    return clicked;
  }

  /**
   * Where the snap layers come from: every visible, unlocked static layer with
   * its placement offset (none for a streaming scan, which has no resident
   * array, so snapping stays off). Pulled lazily after {@link invalidateSnap}.
   * `supporting` names, of the ids in `entries`, the layers whose points support
   * work picked on the given stable ids; null, or without it, all of them.
   */
  setSnapLayers(
    entries: () => Iterable<readonly [string, SnapLayerEntry]>,
    streaming: () => boolean,
    supporting: ((on: readonly string[]) => ReadonlySet<string> | null) | null = null,
  ): void {
    this._supporting = supporting;
    this._snapLayers = entries;
    this._snap.setProvider(() => eligibleSnapLayers(entries(), streaming()));
  }

  /** The eligible layer set, a layer's visibility or lock, or a placement changed. */
  invalidateSnap(): void {
    this._snap.invalidate();
  }

  /** The active snap mode. */
  get snapMode(): SnapMode {
    return this._snapMode;
  }

  /** Set the snap mode and re-label the toggle. */
  setSnapMode(mode: SnapMode): void {
    this._snapMode = mode;
    if (mode === 'off') this._lastSnap = null;
    this._syncSnapBtn();
    this._updateHint();
  }

  private _cycleSnapMode(): void {
    let next: SnapMode;
    if (this._snapMode === 'off') next = 'point';
    else if (this._snapMode === 'point') next = 'geometry';
    else next = 'off';
    this.setSnapMode(next);
  }

  private _syncSnapBtn(): void {
    if (!this._snapBtn) return;
    let label: string;
    if (this._snapMode === 'off') label = 'Snap: Off';
    else if (!this._snap.offered) label = 'Snap: n/a'; // a streaming scan has no resident points to snap to
    else if (this._snapMode === 'point') label = 'Snap: Point';
    else label = 'Snap: Geom';
    const span = this._snapBtn.querySelector('.olv-mlabel');
    if (span) span.textContent = label;
    else this._snapBtn.textContent = label;
    this._snapBtn.setAttribute('aria-label', label.toLowerCase());
    this._snapBtn.classList.toggle('is-active', this._snapMode !== 'off');
  }

  /**
   * Resolve where a raw picked point should actually land. Returns null (free
   * placement) when snapping is off, no cloud index is available, or nothing is
   * within the screen-space radius. Point mode snaps to the nearest real return;
   * geometry mode also considers measurement vertices / midpoints / crossings.
   */
  private _resolveSnap(query: Vec3): SnapResult | null {
    if (this._snapMode === 'off' || !this._snap.available) return null;
    const cam = this._lastCamera;
    const canvas = this._lastCanvas;
    if (!cam || !canvas) return null;
    // The fixed screen-space snap radius as a world distance at the query point (either projection).
    const maxDistance = snapWorldRadius(query, cam, canvas.clientHeight || canvas.height || 1, MeasureController.SNAP_RADIUS_PX);
    if (!(maxDistance > 0)) return null;
    if (this._snapMode === 'point') {
      return this._snap.nearest(query, maxDistance);
    }
    return this._snap.best(this._snapSegments(), query, maxDistance, this._worldUp);
  }

  /** The drawn edges of existing measurements (committed + in-progress draft) for geometry snaps. */
  private _snapSegments(): Segments {
    const segs: Vec3[][] = this._measurements.flatMap((m) => measurementSnapEdges(m, this.upFor(m)));
    if (this._draft && this._draft.points.length > 0) segs.push(this._draft.points);
    return segs;
  }

  /** A disclosure of the last snap, prefixed onto the hint (never implies a return that isn't one). */
  private _snapHintPrefix(): string {
    if (this._snapMode !== 'off' && !this._snap.offered) return 'Snap not available: it needs a fully loaded static scan · ';
    if (this._snapMode === 'off' || !this._lastSnap) return '';
    return `Snapped to ${snapTargetName(this._lastSnap.kind)} · `;
  }

  /**
   * Update the live-preview cursor point (`null` = pointer off the cloud).
   * With snapping on, the cursor moves to what a click here would snap to,
   * and the overlay rings and names it before the point is placed.
   */
  setCursor(point: Vec3 | null): void {
    // While dragging a handle, the placement preview is suppressed.
    const raw = this._drag ? null : point;
    this._cursorRaw = raw;
    // The hover pick's own placement when this is its point, so a fallback past a Withheld point is not snapped again.
    const held = this._hoverPick;
    this._cursorSnap = raw && this._active ? (held && sameVec(held.point, raw) ? held.snap : this._resolveSnap(raw)) : null;
    this._cursor = this._cursorSnap ? this._cursorSnap.position : raw;
  }

  /** Finish an in-progress polyline / area, committing it when it is valid. */
  finishCurrent(): void {
    if (!this._draft) return;
    if (this._draft.points.length < MIN_POINTS[this._draft.kind]) { this._setHintText(tooFewPointsText(MIN_POINTS[this._draft.kind], this._draft.points.length)); return; }
    if (this._draft.kind === 'area') {
      // A ring that establishes no area is not committed; the draft stays
      // open so a vertex can be moved or removed.
      const v = this._draftRingVerdict(this._draft);
      if (!v.ok) {
        this._setHintText(`${v.text} Undo a vertex or adjust it, then finish.`);
        return;
      }
      this._draft.closed = true;
    }
    this._commitDraft();
    this._updateHint();
  }

  /**
   * The world-space first vertex of the in-progress polygon draft, or
   * null if there is no closable polygon draft yet. Used by the host
   * (Viewer) to test whether the next click is close enough to the
   * first vertex to snap-close — the canonical "click first point to
   * finish" affordance for area / volume / polyline / profile.
   *
   * Returns null for k-point kinds (distance / height / angle / slope /
   * box) — those don't close on a first-vertex click.
   */
  firstVertexForClose(): Vec3 | null {
    const d = this._draft;
    if (!d) return null;
    if (!firstVertexKind(d.kind)) return null;
    if (d.points.length < MIN_POINTS[d.kind]) return null;
    const p = d.points[0];
    return [p[0], p[1], p[2]];
  }

  /**
   * Remove the most recently placed vertex of the in-progress measurement. With
   * none, take back the one step in {@link _undoSlot}; with nothing there, say so.
   */
  undoLastPoint(): void {
    if (this._draft) {
      takeShapePoint(this._draft);
      if (this._draft.points.length === 0) this._draft = null;
      this._updateHint();
      return;
    }
    const slot = this._undoSlot;
    this._undoSlot = null;
    const m = slot ? this._measurements.find((x) => x.id === slot.id) : undefined;
    let note = NOTHING_TO_UNDO_HINT;
    if (slot?.dropped) {
      this._reopen(slot.dropped);
      note = `Draft back. ${this._hintEl.textContent ?? ''}`;
    } else if (m && slot?.before) {
      // The record as it was before the move, its derived figures and grade included.
      for (const k of Object.keys(m)) if (!(k in slot.before)) delete (m as unknown as Record<string, unknown>)[k];
      Object.assign(m, slot.before);
      this._savedScans.keep(m, this._savedScans.of(slot.before));
      if (slot.withheld) this._chartWithheld.set(m.id, slot.withheld); else this._chartWithheld.delete(m.id);
      this._readAgain(m);
      this._emitChange();
      this._updateHint();
      note = `Vertex move undone. ${this._hintEl.textContent ?? ''}`;
    } else if (m && slot?.saved) {
      this._measurements = this._measurements.filter((x) => x !== m);
      this._chartWithheld.delete(m.id);
      this._reopenedId = m.id;
      const open = reopenedShape(slot.saved, m);
      if (this._drag?.id === m.id) this._drag.before = shapeAsItIs(open); // a vertex still held is one of the shape that opens
      this._reopen(open);
      this._emitChange();
      note = `${m.name} reopened. ${this._hintEl.textContent ?? ''}`;
    }
    this._setHintText(note.trim());
    this._updateFinishBtnVisibility();
  }

  /** Make `d` the open draft, switching to its kind when another is chosen. */
  private _reopen(d: OpenShape): void {
    this._draft = d;
    if (d.kind !== this._kind) {
      this._kind = d.kind;
      this._renderKindButtons();
      this._onKindChange?.(d.kind);
    }
    this._updateHint();
  }

  /**
   * The first Esc with a draft open: clear the draft, keep the tool, and keep
   * the draft for Undo. False when there is no draft, so Esc leaves the tool.
   */
  dropDraft(): boolean {
    const d = this._draft;
    if (!this._active || !d || d.points.length === 0 || this._drag) return false;
    this._draft = null;
    this._undoSlot = { id: d.id, dropped: d };
    this._updateHint();
    this._setHintText(COARSE_POINTER ? 'Draft cleared. Undo brings it back, or tap Cancel to leave Measure.' : 'Draft cleared. Press Backspace to bring it back, or Esc again to leave Measure.');
    return true;
  }

  /** Why a profile or a volume drawn on the layers `on` reads no points, when those layers are the reason; `apart` as in {@link UnreadNote}. Set by the viewer. */
  profileChartRefusal: ((on: readonly string[], apart?: boolean) => string | null) | null = null;
  volumeRefusal: ((on: readonly string[], apart?: boolean) => string | null) | null = null;
  /** Whether a scan that was added beside others is not in its place yet. Set by the viewer. */
  scanUnplaced: (() => boolean) | null = null;
  private readonly _chartWithheld = new Map<string, UnreadNote>();
  /** Note why `m` has no chart or no cut and fill: its scans when they are the reason, else `other`. */
  private _noteUnread(m: Measurement, other?: string): void {
    const on = this._pickIds(m), was = this._chartWithheld.get(m.id);
    const why = (m.kind === 'volume' ? this.volumeRefusal : this.profileChartRefusal)?.(on, was?.apart);
    const apart = was?.apart || this._worldBaseOf?.(m) === null;
    if (why) this._chartWithheld.set(m.id, { text: why, frames: true, ...(apart ? { apart: true } : {}) });
    else if (other) this._chartWithheld.set(m.id, { text: other });
    else this._chartWithheld.delete(m.id);
  }
  onNotice: ((text: string) => void) | null = null; // set by the panel mount
  /** Called after Clear with every removed measurement, for an Undo. Set by the panel mount. */
  onClearAll: ((removed: RemovedMeasurement[]) => void) | null = null;

  /** The Clear button: remove every measurement at once; {@link onClearAll} receives them for an Undo. */
  clear(): void {
    this.cancelDrag();
    const removed = this._measurements; const withheld = new Map(this._chartWithheld);
    this.reset();
    this._removed = new Set(removed);
    if (removed.length > 0) this.onClearAll?.(removed.map((measurement, index) => ({ measurement, index, chartWithheld: withheld.get(measurement.id) })));
  }

  /**
   * Remove every measurement with its scan, on a close or a replace. No Undo
   * brings back these or the ones deleted before: their scan is not open.
   */
  reset(): void {
    this._chartWithheld.clear(); this._removed.clear();
    this._measurements = [];
    this._draft = null; this._undoSlot = null;
    this._updateHint();
    this._emitChange();
  }

  /** Project all measurements and redraw. Called once per frame by the Viewer. */
  render(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement): void {
    // Cache the live camera + canvas so the place handler can size the snap
    // radius (a screen-space pixel radius → world distance at the hit's depth).
    this._lastCamera = camera;
    this._lastCanvas = canvas;
    this._applyDrag();
    this._draw.render(this._buildModel(), camera, canvas);
  }

  /** The current frame's geometry as a standalone SVG — used by the screenshot export. */
  overlaySVG(): string {
    return this._draw.toSVGString();
  }

  /** Free DOM references. */
  dispose(): void {
    if (this._noticeTimer !== undefined) clearTimeout(this._noticeTimer);
    this.cancelDrag();
    this._draw.dispose();
    this.hint.remove();
    this._phoneHintEl.remove();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private _newDraft(): OpenShape {
    return {
      id: freshId(),
      kind: this._kind,
      name: `${KIND_LABEL[this._kind]} ${this._counters[this._kind] + 1}`, // the number is taken at commit
      points: [],
      closed: false,
    };
  }

  private _commitDraft(): void {
    if (!this._draft) return;
    const m = this._draft;
    if (this._drag?.id === m.id) this.cancelDrag(); // a vertex mid-drag goes back before the shape is saved
    // An angle with a zero-length arm has no defined value; like a refused Area
    // ring it is not committed. The coincident point is dropped so the draft
    // stays open for a different third point.
    if (m.kind === 'angle' && !Number.isFinite(angleAtVertex(...(m.points as [Vec3, Vec3, Vec3])))) {
      takeShapePoint(m);
      this._setHintText(`Angle not saved. ${ANGLE_UNDEFINED_READOUT}: a point coincides with the vertex. Pick a different point.`);
      return;
    }
    // Two points in one place measure nothing; keep the draft open for a second point.
    const [p0, p1] = m.points;
    if (m.points.length === 2 && p0[0] === p1[0] && p0[1] === p1[1] && p0[2] === p1[2]) {
      takeShapePoint(m);
      this._setHintText(`${KIND_LABEL[m.kind]} not saved: both points are in one place. Pick a different second point.`);
      return;
    }
    // Record which layer this measurement belongs to, by stable id, in that
    // layer's source-local frame. Undefined for a single-layer scene, so the
    // pre-identity byte shape is preserved exactly (see LayerIdentityService).
    // Set first: the samplers and the grade read the layers the work is on.
    const owner = this._newOwner();
    if (owner && !m.owner) m.owner = owner;
    this._sampleProfile(m);
    this._sampleVolume(m);
    // The up these derived results were cut along; a later change of the
    // layer's resolved frame (a CRS assigned, replaced or cleared) re-cuts.
    this._noteDerivedUp(m);
    m.trust = this._gradeMeasurement(m);
    if (m.kind === 'box' && this.boxFootprint) m.clipRegion = true;
    if (this._reopenedId !== m.id) m.name = `${KIND_LABEL[m.kind]} ${++this._counters[m.kind]}`; // a reopened one keeps its name
    this._reopenedId = null;
    this._undoSlot = { id: m.id, saved: shapeBeforeSave(m) };
    this._savedScans.keep(m, scansByPoint(m));
    delete m.pointScans;
    this._measurements.push(m);
    this._draft = null;
    this._emitChange();
  }

  /**
   * Profile-only: stamp a sampled chart onto the record. The sampler may fail
   * (no cloud, streaming still warming up); null leaves the scalar metrics row,
   * and the reason when the scans it was drawn on give one.
   */
  private _sampleProfile(m: Measurement): void {
    if (m.kind === 'profile' && this._profileSampler && m.points.length >= 2 && !this._isScanClosed(m)) {
      try {
        // Persisted sampler preferences apply to every new profile, through the
        // resample path's clamp. A missing or malformed record means the defaults.
        // A profile that had a chart keeps the corridor it recorded.
        const stored = decodeSamplerParams(storageGet(PROFILE_SAMPLER_DEFAULTS_KEY));
        const opts = m.profileCorridorWidth === undefined
          ? profileSampleParams(stored, m.points[0], m.points[1], this.upFor(m), this.unitFrameOf(m))
          : { corridorWidth: m.profileCorridorWidth, groundPercentile: m.profileGroundPercentile ?? null, sampleCount: null };
        // In the owner's frame: the profile is cut along its layer's own up.
        const sampler = this._profileSampler;
        const result = this._inFrameOf(m, () => sampler(m.points[0], m.points[1], { ...opts, on: this._pickIds(m) }));
        if (result) stampProfileSample(m, result, this._inFrameOf(m, () => this._profileUnits()));
        else this._noteUnread(m);
      } catch {
        // Sampler errors must not poison the measurement; the scalar
        // metrics still display correctly without the chart.
      }
    }
  }

  /**
   * Volume-only: sample cut/fill against the loaded cloud, using the
   * polygon's auto-reference Z (median of vertex heights), along the
   * measurement's own up. The sampler is allowed to fail; a null result
   * leaves `m.volume` unset and the panel shows the polygon area without cut
   * and fill, and the reason when the scans it was drawn on give one.
   */
  private _sampleVolume(m: Measurement): void {
    if (
      m.kind === 'volume' &&
      this._volumeSampler &&
      m.points.length >= MIN_POINTS.volume &&
      !this._isScanClosed(m)
    ) {
      try {
        const up = this.upFor(m);
        const result = this._volumeSampler(m.points, autoReferenceZ(m.points, up), up, this._pickIds(m));
        if (!result) this._noteUnread(m);
        else {
          this._chartWithheld.delete(m.id);
          // Normalise legacy (raw VolumeRecord) and current
          // ({record, residentOnly}) sampler return shapes. The detection
          // looks for the `record` field on the result, which exists only
          // on the wrapped shape — VolumeRecord has `fill` / `cut` / etc.
          if ('record' in result) {
            m.volume = result.record;
            if (result.residentOnly) m.volumeResidentOnly = true;
          } else {
            m.volume = result;
          }
        }
      } catch {
        // Same rationale as the profile branch — sampler errors must not
        // poison the commit; the polygon still appears as a measurement.
      }
    }
  }

  /**
   * Stamp the per-measurement honesty grade from the support under each
   * endpoint. Only graded when a snap index exists (no cloud → no grade) and
   * its own scan is open. That scan's points support it, and those of the
   * scans in one frame with it; another scan's points support nothing. The
   * trust radius is a few nominal point spacings (the index's cell size ≈ one
   * point per cell), so a dense neighbourhood reads as well-supported and a
   * void reads as unsupported.
   */
  private _gradeMeasurement(m: Measurement): MeasurementTrust | undefined {
    if (!this._snap.available || this._isScanClosed(m)) return undefined;
    const layers = this._snap.supporting(this._supporting?.(this._pickIds(m)) ?? null);
    return layers.length === 0 ? undefined : this._inFrameOf(m, () => this._gradeInFrame(m, layers));
  }

  private _gradeInFrame(m: Measurement, layers: readonly ReadyLayer[]): MeasurementTrust {
    const snap = this._snap;
    const vertices = m.points.map((p) => snap.support(p, layers));
    return gradeMeasurement({
      vertices,
      crsKnown: this._crsKnown,
      frameGeographic: this._geographicCrs,
      verticalUnitKnown: this._verticalUnitKnown,
      residentOnly: m.volumeResidentOnly === true || m.profileChartResidentOnly === true,
      // Geographic (degree) frame: the refusal applies to every kind whose
      // NUMBER mixes degree X/Y with linear Z — lengths, areas, grades,
      // profiles, boxes, volumes, AND angles. Only a pure-vertical height (Δ
      // along up, in the Z unit) keeps its ordinary grade. A 3D angle is NOT
      // unit-free unless the axes share a scale: it is invariant under UNIFORM
      // scaling only, so an arm mixing degree horizontal with linear vertical
      // gives a raw-coordinate angle that is physically wrong (pass-6 M3).
      geographicCrs: this._frameRefusal(m.kind) === GEOGRAPHIC_NOT_AVAILABLE,
      verticalRefused: this._frameRefusal(m.kind) === VERTICAL_NOT_AVAILABLE,
      verticalScaleInvalid: this._frameRefusal(m.kind) === VERTICAL_SCALE_NOT_AVAILABLE,
      ...(m.derivedWithheld ? { derivedWithheld: m.derivedWithheld } : {}),
      upConflict: this._upRefusalText === UP_AXIS_CONFLICT && upAxisRefusesKind(m.kind),
      ...(this._upRefusalText !== null && this._upRefusalText !== UP_AXIS_CONFLICT && upAxisRefusesKind(m.kind) ? { upRefusal: this._upRefusalText } : {}),
    });
  }

  /** Keep the phone line beside the bar and shown exactly when the bar is. */
  private _syncPhoneHint(): void {
    if (!this._phoneHintEl.isConnected && this.hint.parentElement) {
      this.hint.parentElement.insertBefore(this._phoneHintEl, this.hint.nextSibling);
    }
    this._phoneHintEl.classList.toggle('olv-hidden', this.hint.classList.contains('olv-hidden'));
  }

  private _setHintText(text: string): void {
    // Write only on a real change so a polite live region announces once.
    if (this._hintEl.textContent !== text) this._hintEl.textContent = text;
    if (this._phoneHintEl.textContent !== text) this._phoneHintEl.textContent = text;
    this._clearBtn.classList.toggle('olv-hidden', this._measurements.length === 0);
  }

  private _renderKindButtons(): void {
    for (const [k, btn] of this._kindButtons) {
      btn.classList.toggle('olv-mkind-active', k === this._kind);
      btn.setAttribute('aria-pressed', String(k === this._kind)); // the chosen kind, for a screen reader
    }
  }

  private _holds = 0;
  private _owed = false;

  private _emitChange(): void {
    this._returnToLoaded();
    if (this._holds > 0) this._owed = true;
    else this._onChange?.();
  }

  /** Run `fn` with change notifications held, then notify once if any fired: a frame change is several writes, and a subscriber must not see the first beside results still cut along the old axis. */
  holdChange<T>(fn: () => T): T {
    this._holds++;
    try { return fn(); } finally { if (--this._holds === 0 && this._owed) { this._owed = false; this._onChange?.(); } }
  }

  /**
   * Pause or resume the tool for navigation. While paused the handles let
   * presses through to the camera, and a press cannot start a vertex edit.
   */
  setNavigationPaused(paused: boolean): void {
    if (paused) this.cancelDrag(); // the pointer goes to the camera, so a drag it began ends unedited
    this._navPaused = paused;
    this._draw.element.classList.toggle('olv-nav-paused', paused);
  }

  /** A saved measurement, or the open draft, by id: both have draggable vertices. */
  private _byId(id: string): Measurement | undefined {
    return this._draft?.id === id ? this._draft : this._measurements.find((x) => x.id === id);
  }

  /** A pointerdown on a vertex handle begins an edit drag. */
  private _handlePointerDown(e: PointerEvent): void {
    if (!this._active || this._navPaused || this._drag) return;
    const target = e.target as SVGElement | null;
    const mid = target?.dataset.mid ?? null;
    const viAttr = target?.dataset.vi ?? null;
    if (mid === null || viAttr === null) return;
    const m = this._byId(mid);
    if (!m) return;
    e.preventDefault();
    this._drag = { id: mid, vi: Number(viAttr), x: e.clientX, y: e.clientY, moved: false, before: this._asItIs(m), withheld: this._chartWithheld.get(mid) };
    this._tapSlop = e.pointerType === 'touch' ? TOUCH_SLOP_PX : CLICK_SLOP_PX;
    this._dragRect = this._draw.element.getBoundingClientRect();
    this._cursor = null;
    // Only this pointer moves or ends the drag; its cancel, a focus loss or Esc puts the vertex back.
    this._detachDrag = listenToDragPointer(e.pointerId, { move: (ev) => this._handleDragMove(ev), up: (ev) => this._endDrag(ev), cancel: () => this.cancelDrag() });
  }

  /** End a handle drag with the measurement as it was before it. True when a drag was open. */
  cancelDrag(): boolean {
    const drag = this._drag;
    if (!drag) return false;
    const m = this._byId(drag.id);
    if (m && drag.moved) this._putBack(m, drag.before);
    this._endDrag();
    return true;
  }

  /** `m` as it is, with the scans of its points, kept while a vertex of it is held. */
  private _asItIs(m: Measurement): OpenShape {
    const before = shapeAsItIs(m);
    this._savedScans.keep(before, this._scansByPoint(m));
    return before;
  }

  /**
   * Run `read`, which computes figures of the list again, with a held vertex of a saved measurement put back where
   * it was before the drag. Until the vertex is released the figures are those of that outline, so the two match
   * when the drag is cancelled or undone, or work leaves the list during it.
   */
  private _withoutDrag<T>(read: () => T): T {
    const drag = this._drag, m = drag ? this._measurements.find((x) => x.id === drag.id) : undefined;
    if (!drag || !m) return read();
    const at = m.points.map((p): Vec3 => [p[0], p[1], p[2]]), on = this._scansByPoint(m);
    this._putBack(m, drag.before);
    const out = read();
    drag.before = this._asItIs(m);
    drag.withheld = this._chartWithheld.get(m.id);
    at.forEach((p, i) => { m.points[i] = p; });
    this._setPointScans(m, on);
    return out;
  }

  /** Put the points of `m`, and the scans they are on, back as in `before`: a scan the drag passed over is not one the points came from. */
  private _putBack(m: Measurement, before: OpenShape): void {
    before.points.forEach((p, i) => { m.points[i] = [p[0], p[1], p[2]]; });
    this._setPointScans(m, this._scansBefore(m, before));
  }

  /** The scans each point of the dragged `m` was on, as `before` has them. */
  private _scansBefore(m: Measurement, before: OpenShape): PointScans[] {
    return m === this._draft ? scansByPoint(before) : this._savedScans.of(before);
  }

  /**
   * Work that `moved` names is about to follow its scan to another origin, or to
   * leave the list. A vertex of it that is held goes back first, so each point
   * follows its own scan and the figures belong to the outline.
   */
  putVertexBack(moved: (m: Measurement) => boolean): void {
    const drag = this._drag;
    const m = drag ? this._byId(drag.id) : undefined;
    if (!drag || !m || !(moved(m) || moved(drag.before))) return;
    if (m === this._draft) this.cancelDrag();
    // A saved one is graded again at its new place when the moved list is loaded; one that stays goes on with the pointer.
    else this._putBack(m, drag.before);
  }

  /** Track the drag pointer; the actual re-pick is coalesced into `render`. */
  private _handleDragMove(e: PointerEvent): void {
    const drag = this._drag;
    if (!drag) return;
    if (!drag.moved) {
      const slop = e.pointerType === 'touch' ? TOUCH_SLOP_PX : CLICK_SLOP_PX;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= slop) return;
      drag.moved = true;
    }
    // Reuse the rect captured at drag start; re-reading per pointermove forces a
    // synchronous reflow. Fall back if it was somehow not captured.
    const rect = this._dragRect ?? this._draw.element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this._dragNdcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this._dragNdcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this._dragDirty = true;
  }

  /** Re-pick the dragged handle's point — at most once per frame. */
  private _applyDrag(): void {
    const drag = this._drag;
    if (!drag || !this._dragDirty || !this._picker) return;
    this._dragDirty = false;
    const picked = this._pickPlacement(this._dragNdcX, this._dragNdcY, false); // a drag places the pick, unsnapped
    if (picked === 'withheld') { this._setHintText(MEASURE_WITHHELD_HINT); return; }
    if (!picked) return;
    const point = picked.point;
    const m = this._byId(drag.id);
    if (!m) return;
    drag.placed = true;
    // Where the scan of the pick is not known, the point may be on any the measurement named.
    const pick = this._scansOfPick(picked.layer), names = drag.before.pickLayers;
    const on = pick.ids.length === 0 && names ? { ids: names, named: true } : pick;
    if (m.kind === 'box' && m.points.length >= 2 && drag.vi >= 0 && drag.vi <= 7) {
      // A box handle names a wireframe corner, not a stored point. Resizing
      // keeps the diagonally opposite corner fixed and re-normalises, so the
      // stored pair stays a valid min/max diagonal and every derived figure
      // (dimensions, volume, surface area) recomputes from the edited box on
      // the next model build.
      const up = this.upFor(drag.before); // the handles were numbered along it
      const next = resizeBoxByCorner(
        boxFromCorners(drag.before.points[0], drag.before.points[1]), // the box as the drag found it: a crossed anchor has re-normalised the live one
        drag.vi as BoxCornerIndex,
        [point[0], point[1], point[2]],
        up,
      );
      m.points[0] = [next.min[0], next.min[1], next.min[2]];
      m.points[1] = [next.max[0], next.max[1], next.max[2]];
      this._setPointScans(m, boxCornerScans(drag.before.points, this._scansBefore(m, drag.before), drag.vi as BoxCornerIndex, point, on, up));
      return;
    }
    if (drag.vi < m.points.length) {
      m.points[drag.vi] = [point[0], point[1], point[2]];
      const start = drag.before.points, last = start.length - 1, s0 = start[0], sl = start[last]; // a polyline closed on its start stores it twice: both handles move together
      const twin = m.kind === 'polyline' && last >= 3 && (drag.vi === 0 || drag.vi === last) && s0.every((c, i) => c === sl[i]) ? last - drag.vi : drag.vi;
      m.points[twin] = [point[0], point[1], point[2]];
      this._setPointScans(m, this._scansByPoint(m).map((s, i) => (i === drag.vi || i === twin ? on : s)));
    }
  }

  /** End a handle drag, detaching the window listeners. */
  private _endDrag(e?: PointerEvent): void {
    const drag = this._drag;
    if (!drag) return;
    // A release can land before the frame that re-picks the last move: apply that move, then the release point if it hits (a cancel passes no event).
    if (e && drag.moved) { this._applyDrag(); this._handleDragMove(e); this._applyDrag(); }
    const draggedId = drag.id;
    this._drag = null;
    this._dragRect = null;
    this._dragDirty = false;
    this._detachDrag?.();
    this._detachDrag = null;
    // Released without moving: a click on the vertex, not an edit. On the
    // draft it is the canvas click it would have been without the handle, so
    // the first vertex still closes the ring and elsewhere a point is placed.
    const draft = this._draft?.id === draggedId;
    if (!drag.moved) {
      const r = draft && e ? this._lastCanvas?.getBoundingClientRect() : null;
      if (r && e) this.clickAt(e.clientX - r.left, e.clientY - r.top);
      else if (e) this._placeOnVertex(draggedId, drag.vi, e.clientX, e.clientY);
      return;
    }
    // A moved draft vertex changes only the running figures in the hint.
    if (draft) { this._updateHint(); return; }
    const m = this._measurements.find((x) => x.id === draggedId);
    if (m && e && drag.placed) {
      this._rederiveEdited(m);
      // A dragged endpoint changes the support under it, so the trust is graded again.
      m.trust = this._gradeMeasurement(m);
      this._undoSlot = { id: m.id, before: drag.before, withheld: drag.withheld };
    } else if (m && m.trust !== drag.before.trust) m.trust = this._gradeMeasurement(m); // the grade was given while the vertex was held elsewhere, and the vertex is back in place
    this._emitChange();
  }

  /** Re-cut a profile chart or volume after its outline was edited; withhold it with the reason when that fails. */
  private _rederiveEdited(m: Measurement): void {
    // Once the points are on one scan, it does not matter that they were on scans drawn apart.
    const note = this._chartWithheld.get(m.id);
    if (note?.apart && new Set(this._pickIds(m)).size < 2) this._chartWithheld.set(m.id, { text: note.text, frames: true });
    if (m.kind === 'profile') {
      delete m.profileFileRead;
      const before = m.profileChart;
      if (!before) { this._askUnread(m); return; }
      if (this._resampleInPlace(m) && m.profileChart !== before) { this._chartWithheld.delete(m.id); return; }
      m.profileChart = undefined;
      m.profileChartResidentOnly = undefined;
      this._noteUnread(m, 'Profile chart withheld: an endpoint moved and the section could not be read again here. Resample the profile.');
    } else if (m.kind === 'volume') {
      const had = m.volume !== undefined || m.derivedWithheld !== undefined;
      if (this._resampleVolume(m) || !had) return;
      m.volume = undefined;
      m.volumeResidentOnly = undefined;
      m.derivedWithheld = 'Cut and fill withheld: the outline was edited. Redraw the volume.';
    }
  }

  // ── unit-aware formatting (B2) ──────────────────────────────────────────
  // Geometry math runs in render (source) units; these three wrappers are
  // the only way a length / area / volume becomes a label, so the CRS unit
  // factor is applied exactly once per readout and can't be missed by a
  // future call site.

  /**
   * No resolved horizontal unit (and not a geographic frame, which carries its
   * own caveat): the factor is an inert 1, so values print in source units
   * marked unverified rather than as metres.
   */
  /** The frame refusal for `kind` in the current frame (see `frameRefusalText`); with `m`, for that measurement. */
  private _frameRefusal(kind: MeasurementKind, m?: Measurement): string | null {
    if (this._crossFrameRefusal) return crossFrameRefusalText(kind, this._upRefusalText);
    if (this._heightRefusal !== null && heightsRefuseKind(kind) && !(m && this._isClipBox(m))) return this._heightRefusal;
    return frameRefusalText(kind, this._geographicCrs, this._verticalRefused, this._verticalUnitInvalid);
  }

  /** Why `m` has no figure in the current frame, or null. A row, its label and its breakdown read this one answer. */
  private _refusalOf(m: Measurement): string | null {
    return !this._crossFrameRefusal && this._upRefusalText !== null && upAxisRefusesKind(m.kind) ? this._upRefusalText : this._frameRefusal(m.kind, m);
  }

  /** A box that is or becomes a clip region: it prints its two sides on the map and no height. */
  private _isClipBox(m: Measurement): boolean {
    return m.kind === 'box' && (m.clipRegion === true || (this.boxFootprint && !this._measurements.includes(m)));
  }

  private _unitUnverified(): boolean {
    return !this._crsKnown && !this._geographicCrs;
  }

  /**
   * No known unit for a height. On a geographic frame the horizontal factor
   * is degrees (an inert 1), so only a declared vertical unit makes a height
   * metres; elsewhere a height follows the horizontal verdict.
   */
  private _heightUnverified(): boolean {
    return this._geographicCrs ? !this._verticalUnitKnown : this._unitUnverified();
  }

  private _fmtLen(renderUnits: number): string {
    const text = this._unitUnverified() ? formatUnitUnverified(renderUnits) : formatLengthRender(renderUnits, this._unitToMetres, this._units, this._lengthFoot());
    return `${text}${this._mapWord()}`;
  }

  /** The word after a length or an area read on the map plane because the points share no height frame. */
  private _mapWord(): string {
    return this._heightRefusal !== null ? ' horizontal' : '';
  }

  /**
   * The unit context a profile record carries, from the frame the profile was
   * cut in: the horizontal linear unit of a known projected CRS, and the
   * vertical factor when the file declares a vertical unit, and the vertical
   * reference resolved from the datum (`unknown` until the host supplies one).
   */
  private _profileUnits(): ProfileUnitContext {
    return profileUnitContextOf({
      unitToMetres: this._unitToMetres, verticalUnitToMetres: this._effVertical(),
      verticalReference: this._verticalReference,
      crsKnown: this._crsKnown, geographic: this._geographicCrs,
      verticalUnitKnown: this._verticalUnitKnown && !this._verticalUnitInvalid && !this._verticalRefused,
    });
  }


  /**
   * The foot an imperial ELEVATION reads in: the US survey foot when the
   * scan's heights are in it, so the figure matches the file's native heights
   * (labelled "US ft"); the international foot otherwise. Decided by the
   * height unit alone, so US-ft eastings over international-foot heights read
   * in the international foot. Heights and the profile headline read in it
   * too, as the profile's chart and station table do. Other lengths stay in
   * the international foot.
   */
  private _foot(): FootKind {
    return isUsSurveyFoot(this._effVertical()) ? 'us' : 'intl';
  }

  /**
   * The foot an imperial distance, area or volume reads in: the US survey foot
   * when the scan's horizontal and height units are both in it, the
   * international foot otherwise.
   */
  private _lengthFoot(): FootKind {
    return isUsSurveyFoot(this._unitToMetres) && this._foot() === 'us' ? 'us' : 'intl';
  }

  /**
   * Format a PURE-VERTICAL length (a height / drop / box height) through the
   * up-axis factor. Equals {@link _fmtLen} on a single-unit CRS (bit-identical);
   * on a compound CRS it honours the height unit the horizontal factor can't.
   */
  private _fmtVertical(renderUnits: number): string {
    if (this._heightUnverified()) return formatUnitUnverified(renderUnits);
    return formatLengthRender(renderUnits, this._effVertical(), this._units, this._foot());
  }

  /**
   * Format a cut/fill volume — a horizontal footprint (linear²) times a
   * vertical thickness (up-axis unit). Scales linear²·vertical, so a compound
   * CRS reads honest cubic metres; on a single-unit CRS this is exactly the
   * uniform `f³` an equal vertical factor collapses to.
   */
  private _fmtCutFill(renderUnitsCu: number): string {
    if (this._unitUnverified()) return formatUnitUnverified(renderUnitsCu);
    const f = this._unitToMetres;
    return formatVolume(renderUnitsCu * f * f * this._effVertical(), this._units, this._lengthFoot());
  }

  /** Whether `ring` establishes an area, judged on the map plane while its points share no height frame. */
  private _ringVerdict(ring: Vec3[]): AreaRingVerdict {
    const drawn = areaRingVerdictCached(ring);
    if (this._heightRefusal === null) return drawn;
    const map = areaRingVerdictCached(this._iso(ring));
    // A fault the outline has in space too keeps its own reason.
    return map.ok || (!drawn.ok && drawn.reason === map.reason) ? map : { ...map, text: NO_MAP_AREA_HEIGHTS_APART };
  }

  /** The same verdict on the outline being drawn, in the frame of its picks. */
  private _draftRingVerdict(d: Measurement): AreaRingVerdict {
    return this._inFrameOf(d, () => this._ringVerdict(d.points));
  }

  /** Formatted area when the ring establishes one, otherwise the stated reason. */
  private _areaFmt(ring: Vec3[], area: () => number): string {
    const v = this._ringVerdict(ring);
    return v.ok ? this._fmtArea(area()) : `no area: ${v.text}`;
  }

  private _fmtArea(renderUnitsSq: number): string {
    const text = this._unitUnverified() ? formatUnitUnverified(renderUnitsSq) : formatAreaRender(renderUnitsSq, this._unitToMetres, this._units, this._lengthFoot());
    return `${text}${this._mapWord()}`;
  }

  /** The headline value string for a measurement, shown in the panel. */
  /** The figures of `m` withheld on its scan's position step, in its own frame. */ private _unresolved(m: Measurement): string[] { return unresolvedKeysFor(this._asRead(m), this._positionSteps?.(m) ?? null, this.upFor(m), this._ownUnitFrame(m) ?? this._activeUnitFrame()); }
  private _unresolvedHeadline(m: Measurement): string | null { return unresolvedHeadlineFor(this._asRead(m), this._positionSteps?.(m) ?? null, this.upFor(m), this._ownUnitFrame(m) ?? this._activeUnitFrame()); }
  /** `m` with the points its figures are read from: on the map plane while they share no height frame. */
  private _asRead(m: Measurement): Measurement { return this._heightRefusal !== null ? { ...m, points: this._iso(m.points) } : m; }
  private _headlineText(m: Measurement): string {
    if (this._crossFrameRefusal) return crossFrameRefusalText(m.kind, this._upRefusalText);
    const p = m.points;
    // Every figure that combines the horizontal and vertical axes is computed
    // on the isotropic points, so a compound CRS reads what the export writes.
    const q = this._iso(p);
    if (this._upRefusalText !== null && upAxisRefusesKind(m.kind)) return this._upRefusalText;
    if (this._heightRefusal !== null && this._frameRefusal(m.kind, m) === this._heightRefusal) return this._heightRefusal;
    const unresolved = this._unresolvedHeadline(m); if (unresolved !== null) return unresolved;
    switch (m.kind) {
      case 'distance': {
        if (p.length < 2) return '—';
        const len = this._fmtLen(distance(q[0], q[1]));
        // A bearing is taken in the plane normal to up; mixed ups have none.
        if (this._upRefusalText !== null) return len;
        const az = bearingDegrees(p[0], p[1], this._worldUp);
        // Append the bearing when the segment has a horizontal run, labelled
        // with what it is measured from. It is taken against +Y, which is grid
        // north only for a projected CRS in a Z-up frame; any other frame
        // gets "(local axes)", and a geographic CRS none (see BearingFrame).
        // Purely vertical pairs have no bearing, so just the length shows.
        const u = this._worldUp;
        const zUp = Math.abs(u[2]) / (Math.hypot(u[0], u[1], u[2]) || 1) > 0.99;
        const frame: BearingFrame = this._geographicCrs
          ? 'none'
          : this._projectedCrs && zUp ? 'grid' : 'local';
        // A grid bearing states true north at the segment's midpoint, from
        // the CRS's projection and the offset of the layers it was picked on
        // (the scene origin when it records none), or why it is not given;
        // with either unknown it stays grid only.
        const base = this._worldBaseOf?.(m);
        const o = base === undefined ? this._origin : base, at = this._trueNorthAt;
        const convergence = frame === 'grid' && o && at && this._projectedEpsg !== null
          ? at(this._projectedEpsg, (p[0][0] + p[1][0]) / 2 + o[0], (p[0][1] + p[1][1]) / 2 + o[1], this._projectedWkt, this._projectedUnitConflict)
          : null;
        const bearing = formatFramedBearing(az, frame, convergence);
        return bearing ? `${len} · ${bearing}` : len;
      }
      case 'polyline':
        return this._fmtLen(polylineLength(q).total);
      case 'area':
        return p.length >= 3 ? this._areaFmt(p, () => polygonAreaPlanar(q)) : '—';
      case 'height':
        return p.length >= 2
          ? this._fmtVertical(Math.abs(verticalDelta(p[0], p[1], this._worldUp).vertical))
          : '—';
      case 'angle':
        return p.length >= 3 ? formatArmAngle(angleAtVertex(q[0], q[1], q[2])) : '—';
      case 'slope': {
        if (p.length < 2) return '—';
        const s = slopeBetween(q[0], q[1], this._worldUp);
        return `${formatGrade(s.gradePercent)} · ${formatAngle(s.angleDeg)}`;
      }
      case 'profile': {
        if (p.length < 2) return '—';
        const pm = profileMetrics(q[0], q[1], this._worldUp);
        return formatProfileHeadline(
          // Isotropic points: both the length and the drop are in the
          // horizontal render unit. Grade is dimensionless.
          pm.length3d * this._unitToMetres,
          pm.verticalDrop * this._unitToMetres,
          pm.gradePercent,
          this._units,
          this._unitUnverified() ? formatUnitUnverified : undefined,
          this._foot(),
        );
      }
      case 'box': {
        if (p.length < 2) return '—';
        const clip = this._isClipBox(m);
        const mb = boxMetrics(boxFromCorners(p[0], p[1]), this._worldUp);
        return formatBoxHeadline(
          // Horizontal axes ×f, the up axis (height) ×vertical factor, volume
          // f²·vertical — each a pure monomial, so a compound CRS reads honest.
          mb.width * this._unitToMetres,
          mb.depth * this._unitToMetres,
          clip ? Number.NaN : mb.height * this._effVertical(),
          clip || flatBox(p[0], p[1], this._worldUp) ? Number.NaN : mb.volume * this._unitToMetres * this._unitToMetres * this._effVertical(),
          this._units,
          this._unitUnverified() ? formatUnitUnverified : undefined,
          this._unitUnverified() ? formatUnitUnverified : undefined,
          this._lengthFoot(),
        );
      }
      case 'volume': {
        if (p.length < MIN_POINTS.volume) return '—';
        // Polygon area always available; cut / fill / net come from the
        // sampler-stamped record. When the record is missing (no cloud,
        // pre-sampler session file) the headline still shows the area.
        // A footprint that is no simple plan ring has no area, as in the exports.
        const ring = volumeFootprintPlanVerdict(p, this._worldUp);
        if (!ring.ok && !m.volume) return `Footprint area withheld: ${ring.text}`;
        const area = ring.ok ? this._fmtArea(polygonAreaHorizontal(p, this._worldUp)) : 'Footprint area withheld';
        if (!m.volume) return `${area} footprint · cut/fill —`;
        // Checked against its own footprint, as the exports check it: a ring
        // that is no simple plan polygon, or stored figures that cannot be a
        // cut-fill result, show the reason and no figure.
        const v = checkedVolumeRecord(m.volume, p, this._worldUp);
        // A withheld grid figure carries no fill/cut/net at all — never a
        // borrowed cut-and-fill number under the grid's name. The point-sample
        // cross-check is not shown either: the grid refused that footprint.
        // The clauses come from the builders the PDF report row uses.
        const { fill: vf, cut: vc, net: vn } = v;
        if (volumeFiguresWithheld(v) || vf === undefined || vc === undefined || vn === undefined) {
          return `${area} · ${volumeWithheldClause(v)}`;
        }
        const fill = this._fmtCutFill(Math.max(0, vf));
        const cut = this._fmtCutFill(Math.max(0, vc));
        const net = this._fmtCutFill(Math.abs(vn));
        const netSign = vn < 0 ? 'cut' : 'fill';
        const caveats = volumeCaveatClauses(v).map((c) => ` · ${c}`).join('');
        return `${area} · +${fill} fill · −${cut} cut · net ${net} ${netSign}${caveats}`;
      }
    }
  }

  private _updateHint(): void {
    if (this._active) {
      // Honest units: a geographic scan measures degrees, not metres — every
      // hint carries the caveat so a raw number is never read as a distance.
      // The draft's running figures in the frame of the layer it is picked on.
      const d = this._draft;
      let hint = this._snapHintPrefix() + (d ? this._inFrameOf(d, () => this._composeHint()) : this._composeHint());
      // Honest units: geographic degrees are the stronger caveat; a compound
      // CRS's vertical/horizontal unit clash is the next — a raw number never
      // reads as a trustworthy distance without its caveat.
      if (this._geographicCrs) {
        hint = `${hint} · ${GEOGRAPHIC_CRS_MEASURE_NOTICE}`;
      } else if (this._unitUnverified()) {
        hint = `${hint} · ${UNIT_UNVERIFIED_MEASURE_NOTICE}`;
      }
      // No local vertical (geocentric, depth-down): heights are refused too.
      if (this._verticalRefused) hint = `${hint} · Heights ${VERTICAL_NOT_AVAILABLE}.`;
      else if (this._verticalUnitInvalid) hint = `${hint} · Figures ${VERTICAL_SCALE_NOT_AVAILABLE}.`;
      this._setHintText(hint);
      if (this._snapMode !== 'off') this._syncSnapBtn(); // the layers on offer may have changed
    }
    this._updateFinishBtnVisibility();
  }

  /**
   * Show the Finish-polygon button only when (a) the user is in a
   * polygon-kind (area / volume / polyline / profile) AND (b) the
   * draft has at least the minimum number of vertices to close. This
   * keeps the actions row uncluttered for k-point kinds (distance /
   * height / angle / slope / box) that don't need it.
   */
  private _updateFinishBtnVisibility(): void {
    if (!this._finishBtn) return;
    const d = this._draft;
    const isPolygonKind =
      this._kind === 'area' ||
      this._kind === 'volume' ||
      this._kind === 'polyline' ||
      this._kind === 'profile';
    const ready = !!d && isPolygonKind && d.points.length >= MIN_POINTS[d.kind];
    this._finishBtn.classList.toggle('olv-hidden', !ready);
    // Undo removes a drafted point, or with none takes back the one kept step.
    const canUndo = !!d && d.points.length > 0;
    this._undoBtn.disabled = !canUndo && !this._undoSlot;
    setStrippableTitle(this._undoBtn, canUndo ? UNDO_TITLE : this._undoSlot ? UNDO_STEP_TITLE : UNDO_DISABLED_TITLE);
  }

  private _composeHint(): string {
    const d = this._draft;
    const n = d ? d.points.length : 0;
    // A figure the panel and the scene refuse in this frame is left out here too.
    const refused = this._frameRefusal(this._kind) !== null || (this._upRefusalText !== null && upAxisRefusesKind(this._kind));
    switch (this._kind) {
      case 'distance':
        if (n === 1) return `${VERB} the second point`;
        if (this._measurements.length > 0) return `${VERB} two more points to measure again`;
        return `${VERB} the first point on the scan`;
      case 'polyline': {
        if (!d || d.points.length < 2) return `${VERB} points along the path`;
        const how = finishStepText('polyline', d.points.length);
        return refused ? how : `${this._fmtLen(polylineLength(this._iso(d.points)).total)} · ${how}`;
      }
      case 'area': {
        if (!d || d.points.length < 3) return `${VERB} polygon vertices: three or more`;
        const how = finishStepText('area', d.points.length);
        return refused ? how : `${this._areaFmt(d.points, () => polygonAreaPlanar(this._iso(d.points)))} · ${how}`;
      }
      case 'volume': {
        if (!d || d.points.length < 3)
          return `${VERB} the volume polygon: three or more vertices on the surface`;
        if (refused) return finishStepText('volume-refused', d.points.length);
        const area = this._fmtArea(polygonAreaHorizontal(d.points, this._worldUp));
        return `${area} footprint · ${finishStepText('volume', d.points.length)}`;
      }
      case 'height':
      case 'slope':
        return n === 1 ? `${VERB} the second point` : `${VERB} the first point`;
      case 'profile':
        if (n === 1) return `${VERB} the end of the section line${COARSE_POINTER ? '' : '. Esc cancels'}`;
        if (this._measurements.some((m) => m.kind === 'profile')) return `Profile drawn. Open it from Measurements, or ${VERB_LOWER} two more points for another`;
        return `${VERB} the start of the section line`;
      case 'box': {
        if (n === 1) return `${VERB} the opposite corner. ${this.boxFootprint ? "The clip keeps this footprint at the scan's full height" : 'The box spans the height between the two corners'}`;
        const last = this._measurements[this._measurements.length - 1];
        if (!this.boxFootprint && last?.kind === 'box' && last.points.length >= 2 && flatBox(last.points[0], last.points[1], this._worldUp)) {
          return `That box is flat: both corners are at one height, so it has no volume. ${VERB} the second corner on a higher surface`;
        }
        return `${VERB} one corner of the box`;
      }
      case 'angle':
        if (n === 1) return `${VERB} the angle vertex`;
        if (n === 2) return `${VERB} the third point`;
        return `${VERB} the first point`;
    }
  }

  /**
   * The intermediate station dots of a profile measurement, in dot order —
   * the single source both the scene dots (`_appendMeasurement`) and the
   * panel-coupling chainages (`getSummaries`) read, so the two can never
   * disagree on how many stations exist or where they sit. The endpoints carry
   * their own vertices, so they are dropped (`slice(1, -1)`). Empty for a
   * non-profile or horizontally-degenerate measurement.
   *
   * The horizontal span comes from the shared section frame under the scene's
   * real up axis, so the dot chainages index the same x-axis `sampleProfile`
   * emits and the same horizontal length `measurementMetrics` reports.
   */
  private _profileStations(m: Measurement): ProfileStation[] {
    if (m.kind !== 'profile' || m.points.length < 2) return [];
    const [a, b] = m.points;
    const up = this._worldUp;
    const horizontal = buildProfileFrame(a, b, up).horizontalLength;
    if (!(horizontal > 0)) return [];
    return stationsAlongLine({ a, b, up, intervalM: horizontal / 7 }).slice(1, -1);
  }

  /** The open shape with the scan under the cursor among its picks, so its live label reads as it will after a click there. */
  private _asClicked(d: Measurement): Measurement {
    const over = this._hoverPick, raw = this._cursorRaw;
    const id = over && raw && sameVec(over.point, raw) ? this._layerOf?.(over.layer) : null;
    return !id || d.pickLayers?.includes(id) ? d : { ...d, pickLayers: [...(d.pickLayers ?? []), id] };
  }

  private _buildModel(): OverlayModel {
    const vertices: OverlayVertex[] = [];
    const edges: OverlayEdge[] = [];
    const polygons: OverlayPolygon[] = [];
    const labels: OverlayLabel[] = [];
    // Each measurement's labels in the frame of the layer it was taken on.
    for (const m of this._measurements) {
      const from = labels.length;
      this._inFrameOf(m, () => {
        this._appendMeasurement(m, vertices, edges, polygons, labels);
        const refused = this._refuseGeographicLabels(m, labels, from); if (this._unresolved(m).length > 0) labels.splice(from, labels.length - from, ...labels.slice(from).filter((l) => l.primary));
        // The headline carries the panel's support word; a refusal prints none.
        const head = m.trust && !refused ? labels.findIndex((l, i) => i >= from && l.primary) : -1;
        if (head >= 0) labels[head] = { ...labels[head]!, support: supportWord(m.trust!.grade) };
      });
      if (this._drag?.id === m.id) for (let i = from; i < labels.length; i++) labels[i] = { ...labels[i]!, priority: true };
    }
    const d = this._draft;
    if (d) {
      const from = labels.length;
      this._inFrameOf(this._asClicked(d), () => {
        this._appendDraft(d, vertices, edges, polygons, labels);
        this._refuseGeographicLabels(d, labels, from);
      });
      for (let i = from; i < labels.length; i++) labels[i] = { ...labels[i]!, priority: true };
    }
    // Where a click would snap: a ring and the target's name, before placement.
    const cs = this._cursorSnap;
    if (this._active && cs && this._cursor && this._snapMode !== 'off') {
      vertices.push({ p: this._cursor, role: 'snap-preview' });
      labels.push({ anchor: this._cursor, text: snapTargetName(cs.kind), primary: false, priority: true });
    }
    return { polygons, edges, vertices, labels };
  }

  /**
   * On a geographic (degree) frame, replace the labels a refused measurement
   * just added. The overlay feeds snapshot PNGs and Studio images, so a grade,
   * angle, length or area the grade refuses must not be drawn as a number:
   * the headline reads the refusal and the secondary labels are dropped.
   * Returns whether the headline was replaced by a refusal.
   */
  private _refuseGeographicLabels(m: Measurement, labels: OverlayLabel[], from: number): boolean {
    const refusal = this._refusalOf(m);
    if (labels.length <= from) return refusal !== null;
    if (refusal === null) {
      if (!this._geographicCrs) return false;
      // A height keeps its vertical figure; its horizontal leg is degrees,
      // which the panel never shows, so the scene drops it too.
      const kept = labels.splice(from).filter((l) => l.primary);
      labels.push(...kept);
      return false;
    }
    const added = labels.splice(from);
    const head = added.find((l) => l.primary) ?? added[0];
    labels.push({ ...head, text: refusal, primary: true });
    return true;
  }

  /** Add a committed measurement's geometry to the draw model. */
  private _appendMeasurement(
    m: Measurement,
    V: OverlayVertex[],
    E: OverlayEdge[],
    P: OverlayPolygon[],
    L: OverlayLabel[],
  ): void {
    const pts = m.points;
    // A box draws its handles on all 8 wireframe corners below, not on the two
    // stored pick points: only two of a box's corners are stored, and offering
    // a handle on just those two would leave six corners that look identical
    // and behave differently.
    if (m.kind !== 'box') {
      pts.forEach((p, i) => {
        V.push({
          p,
          role: 'normal',
          handle: this._active ? { mid: m.id, vi: i } : undefined,
        });
      });
    }

    if (m.kind === 'distance' && pts.length >= 2) {
      E.push({ a: pts[0], b: pts[1], style: 'solid' });
      L.push({
        anchor: midpoint(pts[0], pts[1]),
        text: this._fmtLen(distance(...this._iso(pts.slice(0, 2)) as [Vec3, Vec3])),
        primary: true,
      });
      return;
    }
    if (m.kind === 'polyline' && pts.length >= 2) {
      const r = polylineLength(this._iso(pts));
      for (let i = 1; i < pts.length; i++) {
        E.push({ a: pts[i - 1], b: pts[i], style: 'solid' });
        L.push({
          anchor: midpoint(pts[i - 1], pts[i]),
          text: this._fmtLen(r.segments[i - 1]),
          primary: false,
        });
      }
      L.push({
        anchor: pts.at(-1)!,
        text: this._fmtLen(r.total),
        primary: true,
      });
      return;
    }
    if (m.kind === 'area' && pts.length >= 3) {
      for (let i = 0; i < pts.length; i++) {
        E.push({ a: pts[i], b: pts[(i + 1) % pts.length], style: 'solid' });
      }
      P.push({ points: pts });
      const text = !this._ringVerdict(pts).ok ? 'no area'
        : this._heightRefusal !== null ? this._fmtArea(polygonAreaHorizontal(pts, this._worldUp))
        : `${this._fmtArea(polygonAreaPlanar(this._iso(pts)))} plane · ${this._fmtArea(polygonAreaHorizontal(pts, this._worldUp))} map`;
      L.push({ anchor: centroid(pts), text, primary: true });
      return;
    }
    if (m.kind === 'height' && pts.length >= 2) {
      const [a, b] = pts;
      const elbow = elbowPoint(a, b, this._worldUp);
      const d = verticalDelta(a, b, this._worldUp);
      E.push(
        { a, b: elbow, style: 'solid' },
        { a: elbow, b, style: 'solid' },
      );
      L.push(
        {
          anchor: midpoint(elbow, b),
          text: this._fmtVertical(Math.abs(d.vertical)),
          primary: true,
        },
        {
          anchor: midpoint(a, elbow),
          text: this._fmtLen(d.horizontal),
          primary: false,
        },
      );
      return;
    }
    if (m.kind === 'slope' && pts.length >= 2) {
      const [a, b] = pts;
      const elbow = elbowPoint(a, b, this._worldUp);
      const [ia, ib] = this._iso([a, b]);
      const s = slopeBetween(ia, ib, this._worldUp);
      E.push(
        { a, b, style: 'solid' },
        { a, b: elbow, style: 'preview' },
        { a: elbow, b, style: 'preview' },
      );
      L.push(
        {
          anchor: midpoint(a, b),
          text: `${formatGrade(s.gradePercent)} · ${formatAngle(s.angleDeg)}`,
          primary: true,
        },
        {
          anchor: midpoint(elbow, b),
          text: this._fmtLen(Math.abs(s.rise)),
          primary: false,
        },
        {
          anchor: midpoint(a, elbow),
          text: this._fmtLen(s.run),
          primary: false,
        },
      );
      return;
    }
    if (m.kind === 'angle' && pts.length >= 3) {
      const [a, vertex, c] = pts;
      E.push(
        { a, b: vertex, style: 'solid' },
        { a: vertex, b: c, style: 'solid' },
      );
      L.push({
        anchor: vertex,
        text: formatArmAngle(angleAtVertex(...this._iso([a, vertex, c]) as [Vec3, Vec3, Vec3])),
        primary: true,
      });
    }
    if (m.kind === 'profile' && pts.length >= 2) {
      // Profile draws the 3D segment as the solid headline and an L-bent
      // preview that shows the horizontal run and vertical drop separately
      // — the same idiom the slope tool uses, so users transferring between
      // the two see consistent geometry. The headline label carries the
      // combined readout (length · Δh · grade).
      const [a, b] = pts;
      const elbow = elbowPoint(a, b, this._worldUp);
      const [ia, ib] = this._iso([a, b]);
      const pm = profileMetrics(ia, ib, this._worldUp);
      E.push(
        { a, b, style: 'solid' },
        { a, b: elbow, style: 'preview' },
        { a: elbow, b, style: 'preview' },
      );
      // The drop and run share the headline's unit (the 3D length bounds both).
      const f = this._unitToMetres;
      const [dropText, runText] = this._unitUnverified()
        ? [Math.abs(pm.verticalDrop), pm.lengthHorizontal].map(formatUnitUnverified)
        : formatLengthsInSharedUnit(
            [pm.length3d * f, Math.abs(pm.verticalDrop) * f, pm.lengthHorizontal * f],
            this._units,
            this._foot(),
          ).slice(1);
      L.push(
        // The panel's own headline, so the scene shows the same units.
        { anchor: midpoint(a, b), text: this._headlineText(m), primary: true },
        { anchor: midpoint(elbow, b), text: dropText, primary: false },
        { anchor: midpoint(a, elbow), text: runText, primary: false },
      );
      // Station markers on the cloud — small dim dots at evenly-spaced
      // chainages along the section line, so the profile's stations are visible
      // in 3D, not just on the chart. The endpoints already carry their own
      // vertices, so only the intermediate stations are drawn. The one dot whose
      // (measurement, index) matches `_activeStation` brightens (`is-active`) —
      // the scene half of the chart/table hover coupling.
      this._profileStations(m).forEach((s, idx) => {
        V.push({
          p: s.position,
          role: 'station',
          active: this._activeStation?.id === m.id && this._activeStation.index === idx,
        });
      });
    }
    if (m.kind === 'volume' && pts.length >= MIN_POINTS.volume) {
      // Volume renders as the same closed polygon idiom as `area` — the
      // ring edges + a translucent fill — with the headline label
      // anchored at the centroid carrying the cut/fill record.
      for (let i = 0; i < pts.length; i++) {
        E.push({ a: pts[i], b: pts[(i + 1) % pts.length], style: 'solid' });
      }
      P.push({ points: pts });
      L.push({ anchor: centroid(pts), text: this._headlineText(m), primary: true });
      return;
    }
    if (m.kind === 'box' && pts.length >= 2) {
      // Box renders as a 12-edge wireframe cube. The two pick points are
      // opposite diagonal corners; `boxFromCorners` normalises any axis
      // ordering so the same box reads identically regardless of pick
      // direction. The corner / edge tables in `geometry.ts` define a
      // stable index order so this overlay (and the future renderer
      // clipping uniform) read from one source of truth.
      const box = boxFromCorners(pts[0], pts[1]);
      const corners = boxCorners(box, this._worldUp);
      // The handle index IS the corner index in `boxCorners` order, so the
      // drag resolves the anchor from the same table the wireframe drew.
      for (const ci of BOX_CORNER_INDICES) {
        V.push({
          p: corners[ci],
          role: 'normal',
          handle: this._active ? { mid: m.id, vi: ci } : undefined,
        });
      }
      for (const [aI, bI] of BOX_EDGES) {
        E.push({ a: corners[aI], b: corners[bI], style: 'solid' });
      }
      // The panel's own headline, so the scene shows the same units; a clip region's label is its sides only.
      L.push({ anchor: boxCentre(box), text: splitBoxClipNote(this._headlineText(m)).figure, primary: true });
    }
  }

  /** Add the in-progress draft, including its live preview toward the cursor. */
  private _appendDraft(
    d: Measurement,
    V: OverlayVertex[],
    E: OverlayEdge[],
    P: OverlayPolygon[],
    L: OverlayLabel[],
  ): void {
    const pts = d.points;
    // The first vertex of a closable polygon doubles as the
    // "click here to close" snap target. The overlay renders it with
    // a pulsing cyan ring so the user sees the affordance without
    // reading a hint (Gestalt similarity: the ring is the close cue).
    const isPolygonKind =
      d.kind === 'area' || d.kind === 'volume' || d.kind === 'polyline';
    const closable =
      isPolygonKind && pts.length >= MIN_POINTS[d.kind];
    pts.forEach((p, i) => {
      let role: OverlayVertex['role'];
      if (closable && i === 0) role = 'snap-target';
      else if (i === pts.length - 1) role = 'pending';
      else role = 'normal';
      V.push({ p, role, handle: { mid: d.id, vi: i } }); // a draft vertex drags like a saved one
    });
    for (let i = 1; i < pts.length; i++) {
      E.push({ a: pts[i - 1], b: pts[i], style: 'solid' });
    }

    const cur = this._cursor;
    if (!cur || pts.length === 0) return;
    const last = pts.at(-1)!;

    if (d.kind === 'distance') {
      E.push({ a: last, b: cur, style: 'preview' });
      L.push({
        anchor: midpoint(last, cur),
        text: this._fmtLen(distance(...this._iso([last, cur]) as [Vec3, Vec3])),
        primary: true,
      });
      return;
    }
    if (d.kind === 'polyline') {
      E.push({ a: last, b: cur, style: 'preview' });
      L.push({
        anchor: cur,
        text: this._fmtLen(polylineLength(this._iso([...pts, cur])).total),
        primary: true,
      });
      return;
    }
    if (d.kind === 'area') {
      E.push({ a: last, b: cur, style: 'preview' });
      const ring = [...pts, cur];
      if (ring.length >= 3) {
        E.push({ a: cur, b: pts[0], style: 'preview' });
        P.push({ points: ring });
        L.push({
          anchor: centroid(ring),
          text: this._areaFmt(ring, () => polygonAreaPlanar(this._iso(ring))),
          primary: true,
        });
      }
      return;
    }
    if (d.kind === 'volume') {
      // Same live-polygon preview idiom as `area`: each new vertex
      // closes back to the first point so the in-progress footprint
      // reads as a ring. The live label shows the horizontal-plane area
      // — the headline cut/fill numbers only land after commit, when
      // the sampler walks the cloud.
      E.push({ a: last, b: cur, style: 'preview' });
      const ring = [...pts, cur];
      if (ring.length >= 3) {
        E.push({ a: cur, b: pts[0], style: 'preview' });
        P.push({ points: ring });
        L.push({
          anchor: centroid(ring),
          text: this._fmtArea(polygonAreaHorizontal(ring, this._worldUp)),
          primary: true,
        });
      }
      return;
    }
    if (d.kind === 'height') {
      const elbow = elbowPoint(pts[0], cur, this._worldUp);
      E.push(
        { a: pts[0], b: elbow, style: 'preview' },
        { a: elbow, b: cur, style: 'preview' },
      );
      L.push({
        anchor: midpoint(elbow, cur),
        text: this._fmtVertical(Math.abs(verticalDelta(pts[0], cur, this._worldUp).vertical)),
        primary: true,
      });
      return;
    }
    if (d.kind === 'slope') {
      const elbow = elbowPoint(pts[0], cur, this._worldUp);
      const s = slopeBetween(...this._iso([pts[0], cur]) as [Vec3, Vec3], this._worldUp);
      E.push(
        { a: pts[0], b: cur, style: 'preview' },
        { a: pts[0], b: elbow, style: 'preview' },
        { a: elbow, b: cur, style: 'preview' },
      );
      L.push({
        anchor: midpoint(pts[0], cur),
        text: `${formatGrade(s.gradePercent)} · ${formatAngle(s.angleDeg)}`,
        primary: true,
      });
      return;
    }
    if (d.kind === 'angle') {
      E.push({ a: last, b: cur, style: 'preview' });
      if (pts.length === 2) {
        L.push({
          anchor: pts[1],
          text: formatArmAngle(angleAtVertex(...this._iso([pts[0], pts[1], cur]) as [Vec3, Vec3, Vec3])),
          primary: true,
        });
      }
    }
    if (d.kind === 'profile') {
      // Same preview idiom as `slope` — solid 3D segment with the L-bent
      // run/drop ghost — but the live label carries the combined profile
      // readout (length · Δh · grade).
      const elbow = elbowPoint(pts[0], cur, this._worldUp);
      E.push(
        { a: pts[0], b: cur, style: 'preview' },
        { a: pts[0], b: elbow, style: 'preview' },
        { a: elbow, b: cur, style: 'preview' },
      );
      L.push({
        anchor: midpoint(pts[0], cur),
        text: this._headlineText({ ...d, points: [pts[0], cur] }),
        primary: true,
      });
    }
    if (d.kind === 'box') {
      // Live wireframe preview from the first corner to the cursor. Edges
      // are drawn in the same `preview` style as other in-progress tools
      // so the user sees the box take shape as they sweep the diagonal.
      const box = boxFromCorners(pts[0], cur);
      const corners = boxCorners(box, this._worldUp);
      for (const [aI, bI] of BOX_EDGES) {
        E.push({ a: corners[aI], b: corners[bI], style: 'preview' });
      }
      L.push({
        anchor: boxCentre(box),
        text: splitBoxClipNote(this._headlineText({ ...d, points: [pts[0], cur] })).figure,
        primary: true,
      });
    }
  }
}

/** Centre of an axis-aligned box. */
function boxCentre(box: { min: Vec3; max: Vec3 }): Vec3 {
  return [
    (box.min[0] + box.max[0]) * 0.5,
    (box.min[1] + box.max[1]) * 0.5,
    (box.min[2] + box.max[2]) * 0.5,
  ];
}

/** Midpoint of two points. */
function midpoint(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}

/**
 * The right-angle elbow of a vertical pair: the point at `a`'s height and
 * `b`'s horizontal position, so a height / slope measurement can draw its
 * rise and run as separate legs. `up` must be a unit vector.
 */
function elbowPoint(a: Vec3, b: Vec3, up: Vec3): Vec3 {
  const rise =
    (b[0] - a[0]) * up[0] + (b[1] - a[1]) * up[1] + (b[2] - a[2]) * up[2];
  return [b[0] - rise * up[0], b[1] - rise * up[1], b[2] - rise * up[2]];
}

/** Average position of a set of points. */
function centroid(points: Vec3[]): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  const n = points.length || 1;
  return [x / n, y / n, z / n];
}

/**
 * A unique id — `crypto.randomUUID` when available, else random bytes.
 *
 * `randomUUID` needs a secure context, which a viewer served over plain http on
 * a field laptop does not have. `getRandomValues` works there, so the fallback
 * keeps full entropy instead of leaving two tabs able to mint the same id.
 */
function freshId(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint32Array(2);
  c.getRandomValues(bytes);
  return `m_${bytes[0].toString(36).padStart(7, '0')}${bytes[1].toString(36).padStart(7, '0')}`;
}

/** 'z' or 'y' for an axis-aligned up vector; null for any other (a rotating frame's tangent up). */
function axisOfUp(u: Vec3): 'y' | 'z' | null {
  if (u[0] === 0 && u[1] === 0 && u[2] === 1) return 'z';
  if (u[0] === 0 && u[1] === 1 && u[2] === 0) return 'y';
  return null;
}
