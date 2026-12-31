/**
 * profileWorkbenchSection.ts
 *
 * What the docked workbench shows: the returns inside a measured corridor,
 * with the figures that describe them as text beside the plot.
 *
 * The section comes off `profileSectionSeam`, the one place a profile reads
 * the scene, so the workbench and the chart in the Measurements panel are
 * looking at the same corridor over the same eligible layers. Nothing is
 * re-derived here.
 *
 * Colour, scale and drawing are the existing modules, composed:
 * `colourProfileSection` decides what each return looks like, `fitProfileView`
 * decides what fits, and `ProfileSectionRenderer` draws. This module owns only
 * the joins — the index list, the viewport read off the canvas, and the rows.
 *
 * A canvas states nothing an assistive technology can read, so every figure
 * the plot is drawn from also appears in the detail rows the panel renders as
 * text. That is the same rule the panel itself applies to a selected return.
 *
 * THE CORRIDOR IS WALKED ACROSS FRAMES, AND SO IS THE DISPLAY SELECTION.
 * `sectionChunks` yields the count examined so far and
 * `selectProfileSectionLodChunks` yields the steps it has taken; both are
 * consumed here under the same millisecond budget and through the same
 * scheduler, so neither a dense cloud nor the section it produces holds the
 * main thread with the dock already mounted and empty.
 *
 * THE PLOT REDRAWS WHEN ITS BOX CHANGES. A dock restored collapsed has no
 * canvas box at all, a splitter drag changes it, and so does a window resize;
 * a picture drawn once at the first of those sizes is blank or stretched at
 * every later one.
 *
 * DRAWS ONLY WHAT A CONTEXT ALLOWS. `getContext('2d')` returns null in a test
 * double and in a browser that refuses another context; the composition still
 * produces its rows, and the plot is simply absent rather than throwing on the
 * way to them.
 */

import { sheetStyle } from '../render/measure/mapSheetExportOptions';
import {
  colourProfileSection,
  type ProfileColourMode,
  profileClassFormats,
} from '../render/measure/profileColour';
import {
  fitProfileView,
  profileDataToScreen,
} from '../render/measure/profileViewTransform';
import {
  ProfileSectionRenderer,
  type ProfileRenderingContext,
  type ProfileSurface,
} from '../render/measure/profileSectionRenderer';
import {
  describeClassBasis,
  describeProfilePointsRead,
  describeSampleBasis,
  describeSampleCaveat,
  formatCount,
  GROUND_BASIS_UNVERIFIED_NOTE,
} from '../render/measure/profileProvenance';
import {
  axisLabelWidth,
  axisSpanCaption,
  CHAINAGE_TICK_SPACING_PX,
  fitAxisLabels,
  HEIGHT_TICK_SPACING_PX,
  heightAxisTitle,
  NO_AXIS_UNIT,
  profileAxes,
  profileAxisUnit,
  targetTicksForLength,
} from '../render/measure/profileAxes';
import {
  selectProfileSectionLod,
  selectProfileSectionLodChunks,
} from '../render/measure/profileSectionLod';
import {
  buildProfileHitTestIndex,
  queryProfileHitTest,
} from '../render/measure/profileHitTest';
import { buildProfilePointDetail } from '../render/measure/profilePointDetail';
import { formatLength, isUsSurveyFoot, type FootKind } from '../render/measure/format';
import {
  buildProfileCorridorOutline,
  type ProfileCorridorOutline,
} from '../render/measure/profileCorridorOutline';
import {
  filterProfileRaw,
  type ProfileRawFilterRequest,
  type ProfileRawFilterDescriptor,
} from '../render/measure/profileRawFilter';
import {
  profileDetailSources,
  profileHoverReadout,
  profileLinkStatusText,
  profileMarkerSize,
  profileReturnIdentity,
} from '../render/measure/profilePointLink';
import { profileRulerText, type ProfileRulerScale } from '../render/measure/profileRuler';
import { drawProfileLinkOverlay } from '../render/measure/profileLinkOverlay2d';
import {
  composeProfileSectionImage,
  profileImageThemeFor,
  type ProfileImageSurface,
  type ProfileSectionImageRequest,
} from '../render/measure/profileSectionImage';
import {
  CANDIDATE_NOTE,
  drawGroundComparison,
  groundComparisonLegend,
  groundComparisonRows,
  groundReadingAt,
  wrapWords,
  type GroundComparison,
  type GroundUnits,
} from '../render/measure/groundComparisonDisplay';
import { boundsWithSightline, drawSightline, sightlineLegendLines, viewWithSightline, type Sightline } from '../render/measure/profileSightlineDisplay';
import { drawSupportStrip, SUPPORT_STRIP_KEY, supportAlong, supportSharesText, type SupportSpan } from '../terrain/surface/groundSupport';
import { annotationToMapXY } from '../render/measure/annotationMapProjection';
import type { ProfileTerrainRef } from './profileSheetExtras';
import { triggerDownload } from '../io/download';
import { pointVerticalReference } from '../render/pointInfo';
import { createProfileLinkController, type ProfileLinkView } from './profileLinkController';

import { attachStationView, type ProfileStationSeries, type StationView } from './profileStationView';

import type { ProfileWorkbenchDetailRow, ProfileWorkbenchStations } from '../ui/ProfileWorkbench';
import type { ProfileHitTestIndex } from '../render/measure/profileHitTest';
import type {
  ProfileDataBounds,
  ProfileView,
  ProfileViewport,
} from '../render/measure/profileViewTransform';
import type { ProfileAxesModel, ProfileAxisUnit } from '../render/measure/profileAxes';
import type { UnitSystem } from '../render/measure/types';
import type { VerticalReference } from '../geo/height';
import type { ProfileLinkOverlayContext } from '../render/measure/profileLinkOverlay2d';
import type { ClassificationProvenance, ProfileReturnsSource } from '../render/measure/profileReturnsCsv';
import type { ProfileLinkController, ProfileLinkMarker } from './profileLinkController';
import type {
  ProfileReadKind,
  ProfileReturnLocation,
  ProfileReturnRef,
  ProfileSectionRequest,
  ProfileSectionResult,
} from '../render/measure/profileSectionSeam';
import type { WorkRefusal } from '../render/integrableClouds';
import type { Vec3 } from '../render/measure/types';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { spatialContextFrom } from '../geo/SpatialContext';

/**
 * Most returns drawn at once.
 *
 * A corridor around one line is small by construction, but a dense scan can
 * still put more returns in it than a plot a few hundred pixels tall can
 * distinguish. Beyond this the section is stratified by
 * `selectProfileSectionLod`, which spends the budget per occupied region of
 * the section rather than per return, so a thin ground band and a rare class
 * both survive a cap that a stride would have thinned them out of. The
 * selection is a pure function of the section and the cap, so the same
 * section draws the same picture every time.
 */
export const MAX_DRAWN_RETURNS = 120_000;

/** The colour mode a section opens in. Height is the one every scan carries. */
export const DEFAULT_SECTION_COLOUR_MODE: ProfileColourMode = 'height';

/** Points the seam examines, and steps the selection takes, between yields. */
export const SECTION_CHUNK_SIZE = 64_000;

/**
 * Milliseconds one slice may hold the main thread.
 *
 * One budget for both stages. The corridor walk and the display selection run
 * back to back on the same thread over the same section, so a budget that
 * covered only the first would leave the second free to stall exactly the
 * frame the first was broken up to protect.
 */
export const SLICE_BUDGET_MS = 8;

/** What the panel says while the corridor is still being walked. */
export const SECTION_WORKING_STATUS = 'Reading the returns inside this corridor.';

/** Splat and station weights the dock opens at, in CSS pixels. */
const SECTION_STYLE = {
  pointSizePx: 2,
  pointAlpha: 0.85,
  stationWidthPx: 1,
  stationColour: 'rgb(255, 214, 102)',
  stationAlpha: 0.55,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Axis indicators
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Tick label size, CSS pixels.
 *
 * Fixed rather than read from the stylesheet: the labels are drawn into a
 * canvas, and a canvas has no cascade to read a token out of. The value is the
 * one `--text-xs` resolves to for the panel around it, so the plot's numbers
 * and the detail list's numbers are the same size on screen.
 */
export const AXIS_FONT_PX = 11;

/** How far a label sits from the edge of the plot it labels, CSS pixels. */
export const AXIS_LABEL_INSET_PX = 4;
/** Clear space between the height axis title and the label under it, CSS pixels. */
const AXIS_TITLE_GAP_PX = 2;

/**
 * Rule, label and title inks.
 *
 * The axes are drawn OVER the plot rather than in a gutter carved out of it.
 * Carving would change the box `fitProfileView` is given, so the picture a
 * reader has been looking at would shift the moment an axis appeared. Drawing
 * over it means the ink has to stay quieter than the returns underneath: the
 * rules read as a grid behind the section, not as another series in it.
 */
const AXIS_RULE_COLOUR = 'rgba(255, 255, 255, 0.10)';
const AXIS_TEXT_COLOUR = 'rgba(255, 255, 255, 0.62)';
const AXIS_TITLE_COLOUR = 'rgba(255, 255, 255, 0.45)';

/**
 * The 2D context, with the text calls the axis needs.
 *
 * Separate from `ProfileRenderingContext` because that one is the splat
 * renderer's contract and states only what the splats use. Every text member
 * is feature-detected before it is called, so a context without them (an
 * older test double, a stub surface) draws the rules and skips the words
 * rather than throwing on the way.
 */
export interface AxisTextContext extends ProfileRenderingContext {
  font: string;
  textAlign: string;
  textBaseline: string;
  fillText(text: string, x: number, y: number): void;
}

function canDrawText(ctx: ProfileRenderingContext): ctx is AxisTextContext {
  return typeof (ctx as Partial<AxisTextContext>).fillText === 'function';
}

/** A label's width: measured where the context can, estimated from its length where not. */
function textWidth(ctx: ProfileRenderingContext, label: string): number {
  const measure = (ctx as { measureText?: (t: string) => { width: number } }).measureText;
  return measure ? measure.call(ctx, label).width : axisLabelWidth(label, AXIS_FONT_PX);
}

/**
 * Draw both axes over a plot that has already been rendered.
 *
 * The ticks come from `profileAxes`, so a rule here falls exactly where the
 * same transform put the returns beside it, and every tick is an exact
 * multiple of its step. Which labels are actually printed comes from
 * `fitAxisLabels`, so a narrow dock loses labels rather than stacking them
 * into an unreadable smear.
 *
 * The height axis is titled by what the scan supports and nothing more: a
 * section with no declared datum reads "Height (datum unknown)" here for the
 * same reason it does in the point inspector and on the exported sheet.
 */
export function drawWorkbenchAxes(
  ctx: ProfileRenderingContext,
  axes: ProfileAxesModel,
  viewport: ProfileViewport,
): void {
  const width = viewport.width;
  const height = viewport.height;
  if (!(width > 0) || !(height > 0)) return;

  ctx.globalAlpha = 1;
  ctx.strokeStyle = AXIS_RULE_COLOUR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const x of axes.x.pixels) {
    if (!Number.isFinite(x) || x < 0 || x > width) continue;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (const y of axes.y.pixels) {
    if (!Number.isFinite(y) || y < 0 || y > height) continue;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  if (!canDrawText(ctx)) return;
  const text = ctx;
  text.font = `${AXIS_FONT_PX}px system-ui, sans-serif`;

  // Chainage labels run along the bottom edge; the strip they compete for is
  // the plot's width.
  const keepX = fitAxisLabels({
    labels: axes.x.labels,
    pixels: axes.x.pixels,
    containerPx: width,
    fontPx: AXIS_FONT_PX,
  });
  text.fillStyle = AXIS_TEXT_COLOUR;
  text.textAlign = 'center';
  text.textBaseline = 'bottom';
  // The axis title sits at the right end of the same baseline; a label that
  // would run into it is left out rather than printed through it.
  const titleLeft = width - AXIS_LABEL_INSET_PX - textWidth(text, axes.x.title) - AXIS_FONT_PX;
  for (let i = 0; i < axes.x.labels.length; i++) {
    if (!keepX[i]) continue;
    if (axes.x.pixels[i]! + textWidth(text, axes.x.labels[i]!) / 2 > titleLeft) continue;
    text.fillText(axes.x.labels[i]!, axes.x.pixels[i]!, height - AXIS_LABEL_INSET_PX);
  }

  // Height labels are stacked down the left edge, so what one of them can
  // collide with is the LINE HEIGHT of its neighbour, never its width.
  const keepY = fitAxisLabels({
    labels: axes.y.labels,
    pixels: axes.y.pixels,
    containerPx: height,
    fontPx: AXIS_FONT_PX,
    extentPx: () => AXIS_FONT_PX,
  });
  text.textAlign = 'left';
  text.textBaseline = 'middle';
  // The axis title sits at the top of the same edge; a label that would run
  // into it is left out, and its grid rule stays.
  const titleBottom = AXIS_LABEL_INSET_PX + AXIS_FONT_PX + AXIS_TITLE_GAP_PX;
  for (let i = 0; i < axes.y.labels.length; i++) {
    if (!keepY[i]) continue;
    if (axes.y.pixels[i]! - AXIS_FONT_PX / 2 < titleBottom) continue;
    text.fillText(axes.y.labels[i]!, AXIS_LABEL_INSET_PX, axes.y.pixels[i]!);
  }

  // The titles carry the units, because a tick label is a bare number and an
  // axis holds one unit down its whole column.
  text.fillStyle = AXIS_TITLE_COLOUR;
  text.textAlign = 'right';
  text.textBaseline = 'bottom';
  text.fillText(axes.x.title, width - AXIS_LABEL_INSET_PX, height - AXIS_LABEL_INSET_PX);
  text.textAlign = 'left';
  text.textBaseline = 'top';
  text.fillText(axes.y.title, AXIS_LABEL_INSET_PX, AXIS_LABEL_INSET_PX);
}

/** The canvas the dock hands over, reduced to what is read from it. */
export interface WorkbenchCanvas {
  width: number;
  height: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  getContext(id: '2d'): ProfileRenderingContext | null;
}

/** The returns a section draws: every one under the cap, a stratified sample above it. */
export function drawIndices(
  section: ProfileSectionResult,
  cap: number = MAX_DRAWN_RETURNS,
): Uint32Array {
  return selectProfileSectionLod(section.points, { cap, chunkSize: SECTION_CHUNK_SIZE });
}

/**
 * The extent of the section, over EVERY accepted return.
 *
 * Not over the drawn subset. The display cap decides how much of a dense
 * corridor is worth splatting, and a span derived from it understates the
 * corridor by however much the stride skipped — while sitting in the same
 * list as "Returns in corridor: N". A figure presented as a property of the
 * section has to be measured over the section.
 */
function boundsOf(
  section: ProfileSectionResult,
): { minChainage: number; maxChainage: number; minHeight: number; maxHeight: number } {
  let minC = Infinity;
  let maxC = -Infinity;
  let minH = Infinity;
  let maxH = -Infinity;
  const { chainage, height, count } = section.points;
  for (let i = 0; i < count; i++) {
    const c = chainage[i]!;
    const h = height[i]!;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  if (!Number.isFinite(minC)) return { minChainage: 0, maxChainage: 0, minHeight: 0, maxHeight: 0 };
  return { minChainage: minC, maxChainage: maxC, minHeight: minH, maxHeight: maxH };
}

/** Everything the panel is told about a composed section. */
export interface WorkbenchSectionView {
  /** The scope sentence the seam composed for this extraction. */
  readonly scope: string;
  /**
   * What a missing classification means for the heights, or null when every
   * source carried one. The exported sheet has always stated this basis; the
   * note exists so a reader working on screen is told the same thing without
   * having to export a PDF to find it.
   */
  readonly groundBasisNote: string | null;
  /** One polite line about what was drawn. */
  readonly status: string;
  /** The figures behind the plot, as text. */
  readonly detail: ProfileWorkbenchDetailRow[];
  /** Returns actually drawn — fewer than `section.points.count` when capped. */
  readonly drawn: number;
}

/** The placement the last draw used, so a hit-test can agree with the picture. */
export interface WorkbenchPlotFrame {
  readonly view: ProfileView;
  readonly viewport: ProfileViewport;
}

/** A composed section, with the means to draw it again at a new size. */
export interface WorkbenchSectionPlot {
  readonly view: WorkbenchSectionView;
  /** The section drawn, whole: a returns export writes every one of its points. */
  readonly section: ProfileSectionResult;
  /** What the display filter kept and why, or null when nothing is filtered. */
  readonly filter: ProfileRawFilterDescriptor | null;
  /** The ground comparison this plot draws, or null. */
  readonly groundComparison?: GroundComparison | null;
  /** The section indices actually drawn, in draw order. */
  readonly indices: Uint32Array;
  /**
   * Assemble a {@link ProfileSectionImageRequest} for a PNG export of this
   * section against `surface` at `size`.
   *
   * The request is built from the SAME state the plot drew from — the section's
   * points, the drawn indices, the colours already resolved for them, and the
   * extent over every accepted return — so an exported PNG cannot decimate,
   * recolour or re-fit differently from the on-screen view. `acceptedCount` is
   * every accepted return, and the compose counts the drawn ones from the draw,
   * which is what keeps the caption's two figures honest.
   */
  imageRequest(
    surface: ProfileImageSurface,
    size: ProfileViewport,
    opts: { name: string; generatedAt: string | null },
  ): ProfileSectionImageRequest;
  /** Draw at the canvas's current box. A box with no area draws nothing. */
  draw(): void;
  /**
   * The view and viewport the last successful draw used, or null when nothing
   * has been drawn.
   *
   * Published rather than kept private because a hit-test has to be built over
   * the SAME placement the picture was drawn with. Re-deriving it from the
   * canvas would be a second `fitProfileView` call that a resize between the
   * two could make disagree, and a hover would then name a return the reader
   * is not pointing at.
   */
  frame(): WorkbenchPlotFrame | null;
}

export interface ComposeSectionOptions {
  readonly section: ProfileSectionResult;
  readonly canvas: WorkbenchCanvas;
  /** Device pixels per CSS pixel. Absent or non-finite reads as 1. */
  readonly devicePixelRatio?: number;
  /** Unit of the chainage axis. Absent names none. */
  readonly horizontalUnit?: ProfileAxisUnit;
  /** Unit of the height axis, never taken from the horizontal one here. */
  readonly verticalUnit?: ProfileAxisUnit;
  /**
   * The unit system and foot the detail rows' corridor width and spans read
   * in, as the Measurements panel does. Absent reads them in metres.
   */
  readonly spanUnits?: { readonly system: UnitSystem; readonly foot?: FootKind };
  readonly colourMode?: ProfileColourMode;
  /**
   * The returns to draw, when the caller has already chosen them.
   *
   * The presenter walks {@link selectProfileSectionLodChunks} across frames
   * and hands the answer over here, so the selection is not paid twice.
   * Absent, this composes the same selection in one pass.
   */
  readonly indices?: Uint32Array;
  /**
   * The raw-scatter attribute/source filter to draw through. A non-'all' filter
   * (or a source-slot selection) narrows the drawn returns to those it keeps and
   * records the choice in the detail rows. Absent or 'all' draws every corridor
   * return, exactly as before this existed.
   */
  readonly rawFilter?: ProfileRawFilterRequest;
  /** The ground comparison to draw over the returns and list in the rows. */
  readonly groundComparison?: GroundComparison | null;
  /** The line of sight to draw over the returns. */
  readonly sightline?: Sightline | null;
  /** What the scan's terrain grid rests on along the line, from a fresh terrain run. */
  readonly support?: readonly SupportSpan[] | null;
  /**
   * Vertical reference of the section's heights, for the height-axis title.
   *
   * Absent reads as `unknown`, which titles the axis "Height (datum unknown)".
   * That is the honest default for a caller that has not resolved a CRS: the
   * axis must never promise a datum the section cannot show one for.
   */
  readonly reference?: VerticalReference;
}

/** The legend of what is drawn over the returns: the ground comparison, the line of sight and the terrain strip. */
function sectionLegend(input: { readonly size: { readonly width: number }; readonly groundComparison?: GroundComparison | null; readonly groundUnits?: GroundUnits; readonly sightline?: Sightline | null; readonly support?: readonly SupportSpan[] | null }): ProfileSectionImageRequest['legend'] {
  const maxChars = Math.floor((input.size.width - 40) / 6);
  const parts: NonNullable<ProfileSectionImageRequest['legend']>[] = [];
  if (input.groundComparison) parts.push(groundComparisonLegend(input.groundComparison, maxChars, input.groundUnits));
  if (input.sightline) {
    const [caption, ...lines] = sightlineLegendLines(input.sightline, input.groundUnits).flatMap((l) => wrapWords(l, maxChars));
    parts.push({ caption: caption!, lines });
  }
  if (input.support?.length) {
    parts.push(parts.length > 0 ? { caption: SUPPORT_STRIP_KEY, lines: [] } : { caption: 'Terrain grid along the line', lines: [`${supportSharesText(input.support)}. ${SUPPORT_STRIP_KEY}`] });
  }
  const [first, ...rest] = parts;
  return first ? { ...first, lines: [...first.lines, ...rest.flatMap((p) => [p.caption, ...p.lines])] } : null;
}

/**
 * Assemble a section-image (PNG) request from live section state.
 *
 * The one place the exported raster's inputs are gathered, so an export cannot
 * quietly draw a different section from the one on screen. `indices` are the
 * returns actually drawn and `colours` are the ones already resolved for them,
 * both in draw order; `bounds` is the extent over EVERY accepted return, and
 * `acceptedCount` is that same accepted total — the compose counts the drawn
 * ones from its own draw, so the caption's two figures stay honest. The axes
 * name each axis's own source unit, matching what the on-screen axes show.
 */
export function buildProfileSectionImageRequest(input: {
  readonly surface: ProfileImageSurface;
  readonly size: ProfileViewport;
  readonly section: ProfileSectionResult;
  readonly indices: Uint32Array;
  readonly colours: Uint8Array;
  readonly bounds: ProfileDataBounds;
  readonly reference: VerticalReference;
  readonly horizontalUnit: ProfileAxisUnit;
  readonly verticalUnit: ProfileAxisUnit;
  readonly name: string;
  readonly generatedAt: string | null;
  readonly groundComparison?: GroundComparison | null;
  /** The unit system the comparison's legend is printed in; metres when absent. */
  readonly groundUnits?: GroundUnits;
  readonly sightline?: Sightline | null;
  readonly support?: readonly SupportSpan[] | null;
}): ProfileSectionImageRequest {
  return {
    surface: input.surface,
    size: input.size,
    scene: {
      points: input.section.points,
      indices: input.indices,
      colours: input.colours,
      stations: null,
    },
    bounds: input.bounds,
    scaleMode: { kind: 'fit' },
    axes: {
      reference: input.reference,
      horizontalUnit: input.horizontalUnit.axis,
      verticalUnit: input.verticalUnit.axis,
      units: { horizontalToMetres: null, verticalToMetres: null },
    },
    style: SECTION_STYLE,
    name: input.name,
    scope: input.section.scope,
    streamingComplete: input.section.streamingComplete,
    fileRead: input.section.fileRead ?? null,
    // Every accepted return, never the display cap: the drawn count is counted
    // from the draw inside the compose, so decimation discloses itself.
    acceptedCount: input.section.points.count,
    legend: sectionLegend(input),
    ...(input.groundComparison ? { groundComparison: input.groundComparison } : {}),
    ...(input.sightline ? { sightline: input.sightline } : {}),
    ...(input.support?.length ? { support: { spans: input.support, length: input.section.frame.horizontalLength } } : {}),
    generatedAt: input.generatedAt,
    ...(input.section.reduction
      ? {
          sampleBasis: {
            basis: describeSampleBasis(input.section.reduction),
            caveat: describeSampleCaveat(input.section.reduction),
          },
        }
      : {}),
  };
}

/** Default export raster size — a readable report-page figure at 2× backing. */
export const SECTION_IMAGE_EXPORT_SIZE: ProfileViewport = {
  width: 1600,
  height: 900,
  devicePixelRatio: 2,
};

/**
 * Sanitise a section name into a safe download file stem.
 *
 * Unicode-aware: `\w` would collapse an all-non-ASCII name ("測線",
 * "Sección-Ñ") to the fallback, so any letter or number in any script rides
 * through, and only a genuinely empty result becomes "section".
 */
function safeImageFileName(name: string): string {
  return name.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '') || 'section';
}

/** A 2D-capable canvas the PNG export composes onto and encodes from. */
export interface SectionImageCanvas {
  width: number;
  height: number;
  getContext(id: '2d'): ProfileImageSurface['ctx'] | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
}

/** How the export reaches the DOM, injectable so the wiring is testable. */
export interface SectionImageExportPorts {
  /** A blank raster canvas. Defaults to a detached `<canvas>` element. */
  createCanvas?: () => SectionImageCanvas;
  /** Hand the encoded PNG to the browser. Defaults to {@link triggerDownload}. */
  download?: (blob: Blob, filename: string) => void;
  /** Sheet style for the image's ink. Defaults to the session's choice. */
  style?: 'light' | 'dark' | 'classic';
}

function defaultSectionImageCanvas(): SectionImageCanvas {
  if (typeof document === 'undefined') {
    throw new Error('No document to create a canvas for the section-image export.');
  }
  return document.createElement('canvas') as unknown as SectionImageCanvas;
}

/**
 * Render one section to a PNG and download it.
 *
 * The compose is the same DOM-free routine the unit tests drive; this only
 * gives it a real canvas context, encodes the result, and funnels the blob
 * through the shared download helper. A context or an encode that the browser
 * refuses throws, so the control the user pressed can show the failure rather
 * than appearing to have saved a file.
 */
export async function exportProfileSectionImagePng(
  plot: WorkbenchSectionPlot,
  opts: { name: string; generatedAt: string | null; size?: ProfileViewport; fileName?: string },
  ports: SectionImageExportPorts = {},
): Promise<void> {
  const canvas = (ports.createCanvas ?? defaultSectionImageCanvas)();
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('A 2D canvas context is unavailable for the section-image export.');
  const surface: ProfileImageSurface = {
    ctx,
    setBackingSize: (deviceWidth, deviceHeight) => {
      canvas.width = deviceWidth;
      canvas.height = deviceHeight;
    },
  };
  const request = plot.imageRequest(surface, opts.size ?? SECTION_IMAGE_EXPORT_SIZE, {
    name: opts.name,
    generatedAt: opts.generatedAt,
  });
  // The ink of the sheet style chosen for the session, so the PNG matches the profile sheet.
  composeProfileSectionImage({ ...request, theme: profileImageThemeFor(ports.style ?? sheetStyle()) });
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/png');
  });
  if (!blob) throw new Error('The browser could not encode the section image as a PNG.');
  (ports.download ?? triggerDownload)(blob, opts.fileName ?? `${safeImageFileName(opts.name)}.png`);
}

/**
 * Compose `section` against `canvas`, draw it once, and hand back both the
 * description and the means to draw it again.
 *
 * The description is produced whether or not a drawing context was available,
 * because it is the readable half of the same information — a workbench that
 * reported nothing when the plot could not be drawn would leave the reader
 * with an empty panel and no reason for it.
 */
/**
 * The status of a section with no returns. `unread` is why the scans the
 * profile was drawn on were not read, or null when they were. It is absent for
 * a profile that names no scan: scans left out, if any, are then the cause.
 */
export function emptySectionStatus(leftOut: number | undefined, unread?: WorkRefusal | null): string {
  switch (unread) {
    case 'hidden': return 'No returns to show: a scan this profile was drawn on is hidden. Show it in Data to section it.';
    case 'locked': return 'No returns to show: a scan this profile was drawn on is locked. Unlock it in Data to section it.';
    case 'no-shared-frame': return 'No returns to show: this profile is on scans whose heights are not in one frame. Draw it on one scan to section it.';
  }
  if (!leftOut || unread === null) return 'No returns fell inside this corridor.';
  return `No returns to show: ${leftOut} visible scan${leftOut === 1 ? ' was' : 's were'} left out, with no proven shared vertical datum. Hide all but one to section it.`;
}

export function prepareWorkbenchSection(options: ComposeSectionOptions): WorkbenchSectionPlot {
  const { section, canvas } = options;
  const h = options.horizontalUnit ?? NO_AXIS_UNIT;
  const v = options.verticalUnit ?? NO_AXIS_UNIT;
  const reference: VerticalReference = options.reference ?? 'unknown';
  let indices = options.indices ?? drawIndices(section);
  // The raw-scatter filter narrows what draws to the returns it keeps. Applied
  // AFTER the display selection (a drawn point is always in the kept set), so the
  // dots stay a spread subsample of the kept population — the descriptor reports
  // that population, which the "Kept" row shows beside the "Drawn" count.
  let filterDescriptor: ProfileRawFilterDescriptor | null = null;
  const rawFilter = options.rawFilter;
  const filterActive =
    rawFilter != null &&
    (((rawFilter.filter?.kind ?? 'all') !== 'all') || rawFilter.slots != null);
  if (filterActive) {
    const filtered = filterProfileRaw(section.points, rawFilter);
    filterDescriptor = filtered.descriptor;
    const kept = new Uint8Array(section.points.count);
    for (const i of filtered.indices) kept[i] = 1;
    indices = indices.filter((i) => kept[i] === 1);
  }
  const colours = new Uint8Array(indices.length * 3);
  const colouring = colourProfileSection(
    {
      points: section.points,
      mode: options.colourMode ?? DEFAULT_SECTION_COLOUR_MODE,
      indices,
      classFormats: profileClassFormats(section.sources),
    },
    colours,
  );

  const bounds = boundsOf(section);
  const plotBounds = boundsWithSightline(bounds, options.sightline ?? null);
  const devicePixelRatio = options.devicePixelRatio ?? 1;

  const ctx = canvas.getContext('2d');
  const surface: ProfileSurface | null = ctx
    ? {
        ctx,
        setBackingSize: (deviceWidth, deviceHeight) => {
          canvas.width = deviceWidth;
          canvas.height = deviceHeight;
        },
      }
    : null;
  // Drawn through the immediate scheduler: every draw here is already a
  // response to something that happened, and the panel has nothing to show
  // until it has run.
  const renderer = surface ? new ProfileSectionRenderer(surface, (draw) => draw()) : null;

  let lastFrame: WorkbenchPlotFrame | null = null;

  function draw(): void {
    if (!renderer || !ctx) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    // A collapsed dock's body is `display: none`, so its canvas reads 0x0.
    // Sizing a backing store from that leaves one device pixel of plot behind,
    // and one device pixel is what an expand would then be showing.
    if (!(width > 0) || !(height > 0)) return;
    const viewport: ProfileViewport = { width, height, devicePixelRatio };
    // `fit` claims no ratio, which is the honest mode for a plot whose box the
    // user drags: a stated exaggeration would need both unit scales AND a box
    // that does not change under it.
    const fitted = fitProfileView(plotBounds, viewport, { kind: 'fit' }, {
      horizontalToMetres: null,
      verticalToMetres: null,
    });
    if (!fitted) return;
    const view = viewWithSightline(fitted, viewport, options.sightline);
    renderer.setFrame({
      scene: { points: section.points, indices, colours, stations: null },
      view,
      viewport,
      style: SECTION_STYLE,
    });
    renderer.renderNow();
    // After the returns, so the grid sits over the section rather than under
    // splats that would hide the rules the reader is measuring against.
    drawWorkbenchAxes(
      ctx,
      profileAxes(view, viewport, {
        reference,
        // Ticks are in source units, so each axis names its own; the detail
        // rows carry the converted spans.
        horizontalUnit: h.axis,
        verticalUnit: v.axis,
        units: { horizontalToMetres: null, verticalToMetres: null },
        // Derived from the plot, not fixed: this canvas is often ten times the
        // width of the panel thumbnail, and a constant target spends that room
        // on whitespace.
        targetXTicks: targetTicksForLength(viewport.width, CHAINAGE_TICK_SPACING_PX),
        targetYTicks: targetTicksForLength(viewport.height, HEIGHT_TICK_SPACING_PX),
      }),
      viewport,
    );
    if (options.groundComparison) {
      ctx.globalAlpha = 1;
      drawGroundComparison(ctx, options.groundComparison, view, viewport);
    }
    if (options.sightline) drawSightline(ctx, options.sightline, view, viewport);
    if (options.support?.length) {
      const at = new Float64Array(2), len = section.frame.horizontalLength;
      drawSupportStrip(ctx, options.support, (t) => { profileDataToScreen(view, viewport, t * len, 0, at); return at[0]!; }, viewport.width, viewport.height);
    }
    lastFrame = { view, viewport };
  }

  draw();

  // A span in a known unit reads in the Measurements panel's system; an
  // unverified unit keeps its source figure.
  const spanText = (sourceSpan: number, u: ProfileAxisUnit): string => {
    const su = options.spanUnits;
    if (su?.system !== 'imperial' || u.value === null || !u.value.startsWith('m')) return axisSpanCaption(sourceSpan * u.scale, u.value);
    const metres = sourceSpan * u.scale;
    return Number.isFinite(metres) ? `${formatLength(metres, 'imperial', su.foot)}${u.value.slice(1)}` : axisSpanCaption(metres, u.value);
  };
  const detail: ProfileWorkbenchDetailRow[] = [
    { label: 'Returns in corridor', value: formatCount(section.points.count) },
    { label: 'Drawn', value: formatCount(indices.length) },
    { label: 'Corridor half-width', value: spanText(section.band, h) },
    {
      label: 'Returns chainage span (incl. end caps)',
      value: spanText(bounds.maxChainage - bounds.minChainage, h),
    },
    {
      label: reference === 'depth' ? 'Depth span' : 'Height span',
      value: spanText(bounds.maxHeight - bounds.minHeight, v),
    },
    { label: 'Sources', value: formatCount(section.sources.length) },
    { label: 'Points read', value: describeProfilePointsRead(section.withheld) },
    { label: 'Colour', value: colouring.legend.kind === 'unavailable' ? 'unavailable' : colouring.mode },
  ];
  if (filterDescriptor) {
    detail.push({
      label: 'Kept (filter)',
      value: `${formatCount(filterDescriptor.keptCount)} of ${formatCount(filterDescriptor.acceptedCount)}`,
    });
    const rules = filterDescriptor.scopes.filter((s) => s.active).map((s) => s.rule);
    if (rules.length > 0) detail.push({ label: 'Filter', value: rules.join('; ') });
  }

  if (reference === 'depth') detail.push({ label: 'Vertical axis', value: `${heightAxisTitle(reference, v.axis)}. Values grow downward; not elevations.`, note: true });
  if (options.support?.length) detail.push({ label: 'Terrain grid along the line', value: `${supportSharesText(options.support)}. ${SUPPORT_STRIP_KEY}` });
  // The comparison's last row says how to read it: a caveat, shown as a notice.
  if (options.groundComparison) detail.unshift(...groundComparisonRows(options.groundComparison, options.spanUnits).map((r) => (r.value === CANDIDATE_NOTE ? { ...r, note: true } : r)));

  const status =
    section.points.count === 0
      ? emptySectionStatus(section.leftOutScans, section.unread)
      : indices.length < section.points.count
        ? `Showing ${formatCount(indices.length)} of ${formatCount(section.points.count)} returns.`
        : `Showing ${formatCount(section.points.count)} returns.`;

  return {
    view: {
      // The class clause joins the scope sentence rather than standing apart,
      // because both answer the one question a reader has about the plot:
      // what was read, and what could be excluded from it.
      scope: `${section.scopeLabel} · ${describeClassBasis(section.classificationOnEverySource)}`,
      groundBasisNote:
        [
          section.reduction ? describeSampleCaveat(section.reduction) : null,
          section.classificationOnEverySource ? null : GROUND_BASIS_UNVERIFIED_NOTE,
        ]
          .filter((n): n is string => n != null)
          .join(' ') || null,
      status,
      detail,
      drawn: indices.length,
    },
    section,
    filter: filterDescriptor,
    groundComparison: options.groundComparison ?? null,
    indices,
    imageRequest: (surface, size, opts) =>
      buildProfileSectionImageRequest({
        surface,
        size,
        section,
        indices,
        colours,
        bounds: plotBounds,
        reference,
        horizontalUnit: h,
        verticalUnit: v,
        name: opts.name,
        generatedAt: opts.generatedAt,
        groundComparison: options.groundComparison ?? null,
        sightline: options.sightline ?? null,
        ...(options.spanUnits ? { groundUnits: options.spanUnits } : {}),
        support: options.support ?? null,
      }),
    draw,
    frame: () => lastFrame,
  };
}

/**
 * The section with its heights in the source's vertical coordinate: each
 * project-frame height plus the scene's datum along up, the shift the
 * Measurements chart and the profile sheet apply. Unchanged for a zero or
 * unknown datum. Heights are float64, so the shift loses nothing.
 */
export function sectionOnDatum(section: ProfileSectionResult, datum: number | null): ProfileSectionResult {
  if (datum === null || datum === 0 || !Number.isFinite(datum)) return section;
  const h = section.points.height;
  const out = new Float64Array(h.length);
  for (let i = 0; i < h.length; i++) out[i] = h[i]! + datum;
  return { ...section, points: { ...section.points, height: out } };
}

/**
 * The vertical reference the plotted heights carry. With no shared datum they
 * stay in the project frame and name no surface.
 */
function sectionReference(scene: WorkbenchSectionScene): VerticalReference {
  const crs = scene.crs?.();
  // A down-pointing axis is a depth whatever the datum table says.
  if (crs && spatialContextFrom(crs).verticalAxisDown) return 'depth';
  return scene.heightDatum?.() === null ? 'unknown' : pointVerticalReference(crs);
}

/** What the presenter needs to read a section out of the live scene. */
/** The terrain support along a measurement's line, or null without a fresh terrain run of its scan. */
function supportFor(scene: WorkbenchSectionScene, id: string): readonly SupportSpan[] | null {
  const terrain = scene.terrain?.(id), line = scene.profile(id);
  if (!terrain || !line) return null;
  const xy = (p: Vec3): [number, number] => {
    const m = annotationToMapXY({ x: p[0], y: p[1], z: p[2] }, terrain.sceneUpAxis ?? 'z');
    return [m.x, m.y];
  };
  return supportAlong(terrain.result.dtm, xy(line.a), xy(line.b));
}

/** Metres per height unit, or null; `assumed` when read from the horizontal unit. */
interface ProfileVerticalScale {
  readonly toMetres: number | null;
  readonly assumed: boolean;
}

export interface WorkbenchSectionScene {
  /** A fresh terrain analysis of the scan a measurement was taken on, or null. */
  terrain?(id: string): ProfileTerrainRef | null;
  /** The measurement's render-space endpoints, corridor and the stable ids of the layers it was drawn on, or null. */
  profile(id: string): {
    a: Vec3;
    b: Vec3;
    corridorWidth: number | null;
    on?: readonly string[];
  } | null;
  /**
   * The corridor walk, yielding the count examined so far.
   *
   * The generator rather than the run-to-completion `section()`: every point
   * of every eligible layer is tested, and doing that in one pass freezes the
   * app with the dock already mounted and empty.
   */
  sectionChunks(
    request: ProfileSectionRequest,
  ): Generator<number, ProfileSectionResult | null, void>;
  /** The profile's stations as last sampled. Absent offers no station picks. */
  stations?(id: string): ProfileStationSeries | null;
  /** Changes when a scan is shown, hidden, opened or closed (`profileSeam.sourcesKey`, for work drawn on `on`). */
  sourcesKey?(on?: readonly string[]): string;
  /** Whether a scan the section read is hidden (`profileSeam.sourceHidden`). Absent reads as shown. */
  sourceHidden?(id: string): boolean;
  /** Whether Read from the file can read this corridor. Absent reads as no. */
  fileReadOffered?(): boolean;
  /** Horizontal render units to metres, or null when the frame cannot state a unit. */
  metresPerUnit(): number | null;
  /** The Measurements panel's unit system, so a station reads as it does there. Absent ⇒ metric. */
  unitSystem?(): UnitSystem;
  /** The height axis's own unit. */
  verticalScale(): ProfileVerticalScale;
  devicePixelRatio(): number;
  /** Run the next slice of the walk. Absent ⇒ a frame callback. */
  scheduleSlice?(run: () => void): void;
  /** Milliseconds elapsed, for the slice budget. Absent ⇒ `Date.now`. */
  now?(): number;
  /** Watch the plot's box. Absent ⇒ a `ResizeObserver` on the canvas. */
  observeCanvasSize?(canvas: HTMLCanvasElement, onChange: () => void): () => void;
  /**
   * The CURRENT project-frame coordinate of one recorded source point.
   *
   * `viewer.profileSeam.locateReturn`. Absent leaves the plot exactly as it
   * was before this existed: hover and click still read the section, and no
   * mark is placed in 3D, because there is nothing to route the identity
   * through.
   */
  locateReturn?(ref: ProfileReturnRef, out: Float64Array, on?: readonly string[]): ProfileReturnLocation;
  /** Place or clear the 3D mark. Absent ⇒ the link is 2D only. */
  markLinkedReturn?(marker: (ProfileLinkMarker & { readonly size: number }) | null): void;
  /**
   * Hand the runtime the section's sample-corridor outline (or null to clear) so
   * it can draw the 3D corridor the transect sampled from. The runtime decides
   * whether it is currently shown; this only supplies the geometry when a section
   * finishes. Absent ⇒ no corridor is drawn.
   */
  markSampleCorridor?(outline: ProfileCorridorOutline | null): void;
  /**
   * Move the camera onto a point.
   *
   * Reached ONLY from a deliberate focus action on a clicked selection. A
   * hover has no path to it, which is why it is not part of the marker call.
   */
  focusPoint?(position: readonly [number, number, number]): void;
  /** Resolved CRS of the section frame, for the height wording. */
  crs?(): ResolvedCrs | undefined;
  /**
   * The scene's datum along up: what a project-frame height adds to read in
   * the source's own vertical coordinate, as the Measurements chart and the
   * profile sheet read. Null when the loaded clouds share no render origin.
   * Absent leaves the heights in the project frame.
   */
  heightDatum?(): number | null;
  /**
   * The scene's render origin, added to a located return for the point card's
   * coordinate rows so they read in the source's frame as the height does.
   * Null when the clouds share none; absent leaves them in render space.
   */
  sceneOrigin?(): readonly [number, number, number] | null;
  /** Where a static layer's class codes came from when the section was read, as the returns export names it. Absent reads as unknown. */
  classOf?(layerId: string): ClassificationProvenance;
  /** Subscribe to pointer input on the plot. Absent ⇒ DOM listeners. */
  observePointer?(canvas: HTMLCanvasElement, handlers: WorkbenchPointerHandlers): () => void;
  /** One frame for the pointer flush. Absent ⇒ a frame callback. */
  schedulePointerFlush?(run: () => void): void;
}

/** What the plot does with pointer input, independent of how it arrives. */
export interface WorkbenchPointerHandlers {
  /** `pointerType` is the event's own ('mouse', 'touch', 'pen'); absent means mouse. */
  move(xPx: number, yPx: number, pointerType?: string): void;
  leave(): void;
  click(xPx: number, yPx: number, pointerType?: string): void;
  /**
   * The deliberate focus gesture: lock the return under the pointer AND move
   * the camera onto it.
   *
   * A separate entry from `click` because the camera is exactly what a hover
   * must never do. Hover and click each have their own way in, and only this
   * one reaches a camera at all.
   */
  focus(xPx: number, yPx: number, pointerType?: string): void;
}

/** A frame if the host has one, a task otherwise. */
function scheduleFrame(run: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => run());
  else setTimeout(run, 0);
}

/** A `ResizeObserver` where there is one; an inert subscription otherwise. */
function observeElementSize(canvas: HTMLCanvasElement, onChange: () => void): () => void {
  if (typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(() => onChange());
  observer.observe(canvas);
  return () => observer.disconnect();
}

/**
 * Draw one measurement's section into a mounted dock, and keep it drawn.
 *
 * Every refusal leaves the panel with a sentence rather than an empty plot: a
 * measurement whose endpoints are gone says so, and a scene with no eligible
 * layer says that instead of drawing nothing and explaining nothing.
 *
 * The returned function releases the size subscription and abandons a walk
 * still in flight, so a dock replaced or closed mid-extraction stops working
 * for a plot nobody is looking at.
 */
export function presentWorkbenchSection(
  handle: {
    canvas: HTMLCanvasElement;
    overlay?: HTMLCanvasElement;
    setScope(text: string): void;
    setGroundBasis(note: string | null): void;
    /** `note` marks a line that says why there is no section, which the panel shows as a notice. */
    setStatus(text: string, tone?: 'note'): void;
    setDetail(rows: readonly ProfileWorkbenchDetailRow[] | null): void;
    setReadout?(text: string | null): void;
    stations?: ProfileWorkbenchStations;
  },
  id: string,
  scene: WorkbenchSectionScene,
  hooks: {
    /**
     * The composed plot, once the corridor walk and the display selection have
     * finished. Handed over so an export control can reach the SAME plot the
     * dock is showing rather than re-extract the section. Called at most once
     * per presentation, and never after `dispose`.
     */
    onReady?: (plot: WorkbenchSectionPlot) => void;
    /**
     * Hand the host the controls that re-drive the live plot, once it is ready.
     * `setRawFilter` re-composes the scatter through a new attribute/source
     * filter over the SAME extracted section — no re-walk. Called at most once.
     */
    onControls?: (controls: {
      setRawFilter(request: ProfileRawFilterRequest): void;
      setGroundComparison(comparison: GroundComparison | null): void;
      setSightline(sightline: Sightline | null): void;
      /** Re-compose over the same section when the unit system differs from the one drawn. */
      refreshUnits(): void;
    }) => void;
  } = {},
): () => void {
  let stopped = false;
  let releaseSize: (() => void) | null = null;
  let link: SectionPointLink | null = null;
  let stations: StationView | null = null;
  // The seam reads this on every chunk boundary, so abandoning the walk costs
  // one more chunk rather than the rest of the scene.
  const signal = { aborted: false };

  function dispose(): void {
    stopped = true;
    signal.aborted = true;
    releaseSize?.();
    releaseSize = null;
    // Takes the 3D mark with it: a dock that is gone must not leave a cross
    // standing in the scene over a section nobody can see any more.
    link?.release();
    link = null;
    stations?.release();
    stations = null;
    // …and the sample-corridor outline, for the same reason.
    scene.markSampleCorridor?.(null);
  }

  const profile = scene.profile(id);
  if (!profile) {
    handle.setStatus('This profile no longer has two endpoints to section.', 'note');
    return dispose;
  }

  handle.setStatus(SECTION_WORKING_STATUS);
  const walk = scene.sectionChunks({
    a: profile.a,
    b: profile.b,
    corridorWidth: profile.corridorWidth,
    ...(profile.on ? { on: profile.on } : {}),
    chunkSize: SECTION_CHUNK_SIZE,
    signal,
    ...(handle.stations && scene.stations ? { stationReads: true } : {}),
  });
  const now = scene.now ?? Date.now;
  const schedule = scene.scheduleSlice ?? scheduleFrame;

  // The raw-scatter filter the dock currently draws through, and the state a
  // re-filter needs: the extracted section and the display selection, held so a
  // filter change re-composes from memory rather than re-walking the scene.
  let currentRawFilter: ProfileRawFilterRequest = { filter: { kind: 'all' } };
  let currentGround: GroundComparison | null = null;
  let currentSightline: Sightline | null = null;
  let liveSection: ProfileSectionResult | null = null;
  let liveIndices: Uint32Array | null = null;
  // The unit system the detail rows were last drawn in.
  let composedSystem: UnitSystem | undefined;
  let livePlot: WorkbenchSectionPlot | null = null;

  function compose(section: ProfileSectionResult, indices: Uint32Array): WorkbenchSectionPlot {
    composedSystem = scene.unitSystem?.();
    const metres = scene.metresPerUnit();
    const vertical = scene.verticalScale();
    const verticalUnit = profileAxisUnit(vertical.toMetres, vertical.assumed);
    const plot = prepareWorkbenchSection({
      section,
      indices,
      rawFilter: currentRawFilter,
      groundComparison: currentGround,
      sightline: currentSightline,
      support: supportFor(scene, id),
      canvas: handle.canvas as unknown as WorkbenchCanvas,
      devicePixelRatio: scene.devicePixelRatio(),
      horizontalUnit: profileAxisUnit(metres),
      verticalUnit,
      ...(composedSystem ? { spanUnits: { system: composedSystem, foot: isUsSurveyFoot(vertical.toMetres) ? 'us' as const : 'intl' as const } } : {}),
      // The SAME reference the detail card's height row is worded from, so the
      // axis title and the row beside it cannot name two different surfaces.
      // With no shared datum the heights stay in the project frame, so they
      // name no surface at all.
      reference: sectionReference(scene),
    });
    handle.setScope(plot.view.scope);
    handle.setGroundBasis(plot.view.groundBasisNote);
    handle.setStatus(plot.view.status, section.points.count === 0 ? 'note' : undefined);
    handle.setDetail(plot.view.detail);
    // Re-filtering re-composes over the same section, so drop the previous link
    // and size subscription before building their replacements.
    link?.release();
    link = attachSectionPointLink({
      plot,
      section,
      handle,
      scene,
      on: () => scene.profile(id)?.on,
      unitToMetres: metres,
      ruler: { horizontalToMetres: metres, verticalToMetres: vertical.toMetres, heightAssumed: vertical.assumed },
      heightUnit: verticalUnit.axis,
      // The foot the profile's station table uses, decided by the height unit.
      foot: isUsSurveyFoot(vertical.toMetres) ? 'us' : 'intl',
      ...(scene.unitSystem ? { unitSystem: () => scene.unitSystem!() } : {}), // read at each hover: a switch while the dock is open follows
      devicePixelRatio: scene.devicePixelRatio(),
    });
    releaseSize?.();
    const observe = scene.observeCanvasSize ?? observeElementSize;
    releaseSize = observe(handle.canvas, () => {
      if (stopped) return;
      plot.draw();
      // The plot's placement just changed, so the hit index built over the
      // previous one would answer for pixels that now hold different returns.
      link?.invalidate();
      stations?.refresh();
    });
    livePlot = plot;
    stations?.refresh();
    return plot;
  }

  /** Wire the station picks, once per section: a re-filter keeps them. */
  function attachStations(section: ProfileSectionResult): StationView | null {
    const panel = handle.stations, series = scene.stations;
    if (!panel || !series || !section.stationReads) return null;
    const slots = new Set(section.points.sourceSlot.subarray(0, section.points.count));
    const statics = section.sources.filter((s) => s.kind === 'static' && slots.has(s.slot));
    const streamed = section.sources.some((s) => s.kind === 'resident');
    return attachStationView({
      section, panel, line: profile!,
      lineNow: () => scene.profile(id),
      series: () => series(id),
      sourcesKey: () => scene.sourcesKey?.(scene.profile(id)?.on) ?? '',
      hiddenScans: () => statics.filter((s) => scene.sourceHidden?.(s.id)).map((s) => s.name ?? s.id),
      fileReadOffered: () => streamed && scene.fileReadOffered?.() === true,
      units: () => {
        const vertical = scene.verticalScale();
        return {
          unitToMetres: scene.metresPerUnit(), system: scene.unitSystem?.() ?? 'metric',
          foot: isUsSurveyFoot(vertical.toMetres) ? 'us' : 'intl',
          heightUnit: profileAxisUnit(vertical.toMetres, vertical.assumed).axis,
          reference: sectionReference(scene),
          datum: (scene.heightDatum ? scene.heightDatum() : 0) ?? 0,
        };
      },
      frame: () => livePlot?.frame() ?? null,
      canvas: handle.canvas,
      onClick: (pick) => (scene.observePointer ?? observePointerOnCanvas)(handle.canvas, { move: () => {}, leave: () => {}, focus: () => {}, click: pick }),
    });
  }

  function setRawFilter(request: ProfileRawFilterRequest): void {
    if (JSON.stringify(request) !== JSON.stringify(currentRawFilter)) stations?.clear();
    currentRawFilter = request;
    if (stopped || !liveSection || !liveIndices) return;
    const plot = compose(liveSection, liveIndices);
    // The export control composes from whatever the dock currently shows.
    hooks.onReady?.(plot);
  }

  function setGroundComparison(comparison: GroundComparison | null): void {
    currentGround = comparison;
    setRawFilter(currentRawFilter);
  }

  function setSightline(sightline: Sightline | null): void {
    currentSightline = sightline;
    setRawFilter(currentRawFilter);
  }

  function refreshUnits(): void {
    if (scene.unitSystem?.() !== composedSystem) setRawFilter(currentRawFilter);
  }

  function finish(section: ProfileSectionResult, indices: Uint32Array): void {
    liveSection = section;
    liveIndices = indices;
    const plot = compose(section, indices);
    if (!stopped) stations = attachStations(section);
    // The corridor the section sampled from, built from the SAME frame + resolved
    // half-width the walk used, so the outline encloses exactly the returns the
    // transect drew from. The runtime decides whether it is currently shown. A
    // section with no frame (degenerate transect) simply draws no corridor.
    if (!stopped && section.frame) {
      const halfWidth = Number.isFinite(section.band) ? section.band : 0;
      scene.markSampleCorridor?.(buildProfileCorridorOutline(section.frame, halfWidth));
    }
    // The plot is ready: hand over the re-filter control and let an export
    // control compose from the same state. Skipped if already disposed.
    if (!stopped) {
      hooks.onControls?.({ setRawFilter, setGroundComparison, setSightline, refreshUnits });
      hooks.onReady?.(plot);
    }
  }

  // The second stage: set once the corridor walk has answered, and pumped by
  // the same loop under the same budget.
  let section: ProfileSectionResult | null = null;
  let select: Generator<number, Uint32Array, void> | null = null;

  function slice(): void {
    if (stopped) return;
    try {
      pump();
    } catch (error) {
      console.error('OpenLiDARViewer: the profile section could not be read.', error);
      if (!stopped) handle.setStatus('The section could not be read. Close the workbench and open it again.', 'note');
    }
  }

  function pump(): void {
    const start = now();
    for (;;) {
      if (select) {
        const chosen = select.next();
        if (chosen.done) {
          finish(section!, chosen.value);
          return;
        }
      } else {
        const step = walk.next();
        if (step.done) {
          if (!step.value) {
            handle.setStatus('No layer is currently eligible for a section.', 'note');
            return;
          }
          section = sectionOnDatum(step.value, scene.heightDatum ? scene.heightDatum() : 0);
          select = selectProfileSectionLodChunks(section.points, {
            cap: MAX_DRAWN_RETURNS,
            chunkSize: SECTION_CHUNK_SIZE,
          });
        }
      }
      if (now() - start >= SLICE_BUDGET_MS) break;
    }
    schedule(slice);
  }

  slice();
  return dispose;
}

// ─────────────────────────────────────────────────────────────────────────────
// Point linkage: the section plot to the return it names in 3D
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pixel radius a hover reaches.
 *
 * Wide enough that a single return is catchable with an ordinary pointer, and
 * narrow enough that the nearest-with-deterministic-tie-break rule in
 * `queryProfileHitTest` is deciding between neighbours rather than between
 * halves of the plot.
 */
export const HIT_RADIUS_PX = 8;

/** Pixel radius a touch or pen reaches: a fingertip covers far more than a cursor tip. */
export const TOUCH_HIT_RADIUS_PX = 18;

/** The hit radius for a pointer type; an event that names none is read as a mouse. */
function hitRadiusFor(pointerType: string | undefined): number {
  return pointerType === 'touch' || pointerType === 'pen' ? TOUCH_HIT_RADIUS_PX : HIT_RADIUS_PX;
}

/** The row the detail list carries for the state of the 3D link. */
export const LINK_ROW_LABEL = '3D link';

/** What the plot needs to link its returns to the scene. */
export interface SectionPointLinkOptions {
  readonly plot: WorkbenchSectionPlot;
  readonly section: ProfileSectionResult;
  readonly handle: {
    canvas: HTMLCanvasElement;
    overlay?: HTMLCanvasElement;
    setDetail(rows: readonly ProfileWorkbenchDetailRow[] | null): void;
    setReadout?(text: string | null): void;
  };
  readonly scene: WorkbenchSectionScene;
  /** The stable ids of the layers the profile is drawn on, read at each lookup. Absent: it names none. */
  readonly on?: () => readonly string[] | undefined;
  /** Metres per section unit, or null when the frame cannot state one. */
  readonly unitToMetres: number | null;
  /** Unit of the raw heights, for the readout. */
  readonly heightUnit?: string | null;
  /** The unit system stations are written in, or a getter read at each hover. Absent ⇒ metric. */
  readonly unitSystem?: UnitSystem | (() => UnitSystem);
  /** Which foot imperial stations use. Absent ⇒ the international foot. */
  readonly foot?: FootKind;
  readonly devicePixelRatio: number;
  /** The scales a distance between two returns is stated in. Absent: none is given. */
  readonly ruler?: ProfileRulerScale;
}

/** A live linkage, and the means to take it down. */
export interface SectionPointLink {
  readonly controller: ProfileLinkController;
  /** Rebuild the hit-test index and repaint. Call after the plot redraws. */
  invalidate(): void;
  release(): void;
}

/** A frame if the host has one, a task otherwise. */
function schedulePointerFrame(run: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => run());
  else setTimeout(run, 0);
}

/**
 * Bind pointer input on the plot with plain DOM listeners.
 *
 * `offsetX/offsetY` is the plot's own coordinate space, which is what the hit
 * index and the draw transform are both stated in; a client coordinate would
 * need the canvas rectangle and would be wrong for one frame after any scroll
 * or dock resize that has not laid out yet.
 */
function observePointerOnCanvas(
  canvas: HTMLCanvasElement,
  handlers: WorkbenchPointerHandlers,
): () => void {
  const at = (ev: Event): { x: number; y: number; type: string | undefined } => {
    const p = ev as PointerEvent;
    return { x: p.offsetX, y: p.offsetY, type: p.pointerType || undefined };
  };
  const onMove = (ev: Event): void => {
    const p = at(ev);
    handlers.move(p.x, p.y, p.type);
  };
  const onLeave = (): void => handlers.leave();
  const onClick = (ev: Event): void => {
    const p = at(ev);
    handlers.click(p.x, p.y, p.type);
  };
  // Double click, not a modifier: the camera move is the one action here that
  // changes the 3D view, so it takes a gesture nobody performs by accident
  // while reading along the section.
  const onDoubleClick = (ev: Event): void => {
    const p = at(ev);
    handlers.focus(p.x, p.y, p.type);
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('pointercancel', onLeave);
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('dblclick', onDoubleClick);
  return () => {
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerleave', onLeave);
    canvas.removeEventListener('pointercancel', onLeave);
    canvas.removeEventListener('click', onClick);
    canvas.removeEventListener('dblclick', onDoubleClick);
  };
}

/** The detail rows for one locked return, with the state of its 3D link. */
function lockedDetailRows(
  detail: ReturnType<typeof buildProfilePointDetail>,
  state: ProfileReturnLocation,
): ProfileWorkbenchDetailRow[] {
  const rows: ProfileWorkbenchDetailRow[] = [];
  if (detail) {
    for (const row of detail.rows) {
      // A row the return does not carry keeps its label and says so. Dropping
      // it would make an absent channel indistinguishable from one the section
      // never had, which is the distinction the descriptor exists to hold.
      rows.push({ label: row.label, value: row.known && row.value !== null ? row.value : 'unknown' });
    }
  }
  rows.push({ label: LINK_ROW_LABEL, value: profileLinkStatusText(state) });
  return rows;
}

/**
 * Wire hover and click on the section plot to the return they name in 3D.
 *
 * Returns null when the host offers no way to resolve a return, in which case
 * the plot behaves exactly as it did before: it draws, it reports its figures,
 * and it takes no pointer input at all.
 *
 * EVERY ROUTE IS BY IDENTITY. A pointer position picks a section INDEX through
 * the screen-cell index; the index becomes a slot, a source kind, a source id
 * and that source's own point index; the scene is asked for THAT point. No
 * step of it compares coordinates, so two returns a millimetre apart in a
 * corridor are never confused for one another.
 */
export function attachSectionPointLink(
  options: SectionPointLinkOptions,
): SectionPointLink | null {
  const { plot, section, handle, scene } = options;
  const locateReturn = scene.locateReturn;
  if (!locateReturn) return null;

  const points = section.points;
  const reference = sectionReference(scene);
  const unitToMetres = options.unitToMetres ?? undefined;
  // The card reads its world coordinates through the SAME locator the marker
  // uses, so an evicted node blanks the coordinate rows instead of showing
  // where the point used to be.
  const locator = (
    identity: { kind: ProfileReadKind; sourceId: string; pointIndex: number },
    out: Float64Array,
  ): ProfileReturnLocation =>
    locateReturn(
      { kind: identity.kind, id: identity.sourceId, pointIndex: identity.pointIndex },
      out,
      options.on?.(),
    );
  // The card's rows add the scene origin, the shift the plotted heights took;
  // the marker keeps the render-space position it is drawn at.
  const origin = scene.sceneOrigin?.() ?? null;
  const cardLocator: typeof locator = origin
    ? (identity, out) => {
        const state = locator(identity, out);
        if (state === 'linked') {
          out[0] = out[0]! + origin[0];
          out[1] = out[1]! + origin[1];
          out[2] = out[2]! + origin[2];
        }
        return state;
      }
    : locator;
  // Read for each card: the class source is settled once the section has finished, after this link is made.
  const detailSources = (): ProfileReturnsSource[] => profileDetailSources(section.sources, cardLocator, section.streamingSourceId, scene.classOf);
  // Each return's class is named under the format its own source declares.
  const classFormats = profileClassFormats(section.sources);
  const markerSize = profileMarkerSize(section.band);

  let index: ProfileHitTestIndex | null = null;
  /** The radius of the pointer that last moved or pressed; a hover is flushed a frame later. */
  let radiusPx = HIT_RADIUS_PX;

  /** The hit index for the CURRENT drawn frame, rebuilt only when it changed. */
  function ensureIndex(): ProfileHitTestIndex | null {
    if (index) return index;
    const frame = plot.frame();
    if (!frame) return null;
    index = buildProfileHitTestIndex({
      section: points,
      displayed: plot.indices,
      widthPx: frame.viewport.width,
      heightPx: frame.viewport.height,
      // The affine restated from `profileDataToScreen`: same origin, same
      // scales, same sign flip on height. The two cannot drift because the
      // view they read is the one the draw recorded.
      projection: {
        chainageAtOrigin: frame.view.centreChainage,
        heightAtOrigin: frame.view.centreHeight,
        originXPx: frame.viewport.width / 2,
        originYPx: frame.viewport.height / 2,
        pxPerChainage: frame.view.pxPerChainage,
        pxPerHeight: frame.view.pxPerHeight,
      },
      cellSizePx: HIT_RADIUS_PX * 2,
    });
    return index;
  }

  function paint(
    hover: { x: number; y: number } | null,
    locked: { x: number; y: number } | null,
  ): void {
    const overlay = handle.overlay;
    if (!overlay) return;
    const ctx = overlay.getContext('2d') as ProfileLinkOverlayContext | null;
    if (!ctx) return;
    const width = overlay.clientWidth;
    const height = overlay.clientHeight;
    if (!(width > 0) || !(height > 0)) return;
    const dpr = options.devicePixelRatio > 0 ? options.devicePixelRatio : 1;
    const deviceWidth = Math.max(1, Math.round(width * dpr));
    const deviceHeight = Math.max(1, Math.round(height * dpr));
    // Assigning either dimension clears the surface, so it is written only on
    // a real change; the draw below clears it anyway.
    if (overlay.width !== deviceWidth) overlay.width = deviceWidth;
    if (overlay.height !== deviceHeight) overlay.height = deviceHeight;
    drawProfileLinkOverlay(ctx, {
      widthPx: width,
      heightPx: height,
      devicePixelRatio: dpr,
      hover,
      locked,
    });
  }

  /** The hover line, led by its distance from the selected return when there is one. */
  const withRuler = (hover: ProfileLinkView | null, locked: ProfileLinkView | null): string | null => {
    if (!hover || !locked || !options.ruler) return hover?.readout ?? null;
    const distance = profileRulerText(points, locked.identity.sectionIndex, hover.identity.sectionIndex, { ...options.ruler, depth: reference === 'depth' }, systemOf(options.unitSystem), options.foot);
    return distance ? `${distance} · ${hover.readout}` : hover.readout;
  };

  const controller = createProfileLinkController({
    query: (x, y) => {
      const live = ensureIndex();
      return live ? queryProfileHitTest(live, x, y, radiusPx) : null;
    },
    project: (i, out) => {
      const frame = plot.frame();
      if (!frame || i < 0 || i >= points.count) return false;
      profileDataToScreen(frame.view, frame.viewport, points.chainage[i]!, points.height[i]!, out);
      return Number.isFinite(out[0]!) && Number.isFinite(out[1]!);
    },
    identify: (i) => profileReturnIdentity(points, section.sources, i),
    locate: (identity, out) => locator(identity, out),
    readout: (i) => {
      const line = profileHoverReadout(points, i, { reference, unitToMetres, heightUnit: options.heightUnit, system: systemOf(options.unitSystem), ...(options.foot ? { foot: options.foot } : {}), classFormats });
      const system = systemOf(options.unitSystem);
      const ground = plot.groundComparison ? groundReadingAt(plot.groundComparison, points.chainage[i]!, system ? { system, ...(options.foot ? { foot: options.foot } : {}) } : undefined) : null;
      return line !== null && ground !== null ? `${line} · ${ground}` : line;
    },
    detail: (i) =>
      buildProfilePointDetail(points, i, {
        sources: detailSources(),
        crs: scene.crs?.(),
        heightUnit: options.heightUnit,
        system: systemOf(options.unitSystem),
        ...(options.foot ? { foot: options.foot } : {}),
        ...(unitToMetres === undefined ? {} : { unitToMetres }),
      }),
    schedule: scene.schedulePointerFlush ?? schedulePointerFrame,
    paint,
    mark: (marker) => {
      scene.markLinkedReturn?.(marker ? { ...marker, size: markerSize } : null);
    },
    present: (state) => {
      // The hover line, then the locked one: a pointer that has left the plot
      // leaves the selection's own line standing rather than an empty strip.
      handle.setReadout?.(withRuler(state.hover, state.locked) ?? state.locked?.readout ?? null);
      // With nothing selected the list returns to the section's own figures,
      // which is what the panel showed before anything was clicked.
      handle.setDetail(
        state.locked ? lockedDetailRows(state.detail, state.locked.state) : plot.view.detail,
      );
    },
    ...(scene.focusPoint ? { focus: scene.focusPoint } : {}),
  });

  const observe = scene.observePointer ?? observePointerOnCanvas;
  const release = observe(handle.canvas, {
    move: (x, y, type) => {
      radiusPx = hitRadiusFor(type);
      controller.pointerMove(x, y);
    },
    leave: () => controller.pointerLeave(),
    click: (x, y, type) => {
      radiusPx = hitRadiusFor(type);
      controller.click(x, y);
    },
    focus: (x, y, type) => {
      radiusPx = hitRadiusFor(type);
      controller.click(x, y);
      controller.focusSelection();
    },
  });

  // Keyboard stepping walks the drawn returns in station order, the order a
  // reader follows along the section, not the draw order.
  let byStation: Uint32Array | null = null;
  const stationOrder = (): Uint32Array => {
    if (!byStation) byStation = Uint32Array.from(plot.indices).sort((a, b) => points.chainage[a]! - points.chainage[b]! || a - b);
    return byStation;
  };
  const onKey = (ev: Event): void => {
    const k = ev as KeyboardEvent;
    if (k.key === 'ArrowRight' || k.key === 'ArrowLeft') {
      const order = stationOrder();
      if (order.length === 0) return;
      k.preventDefault();
      const step = (k.key === 'ArrowRight' ? 1 : -1) * (k.shiftKey ? 10 : 1);
      const current = controller.selection()?.identity.sectionIndex;
      const at = current === undefined ? -1 : order.indexOf(current);
      const next = at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + step));
      controller.lockIndex(order[next]!);
    } else if (k.key === 'Enter') {
      if (controller.focusSelection()) k.preventDefault();
    } else if (k.key === 'Escape' && controller.selection()) {
      // Dropping the selection is the first Escape; the panel collapses on the next.
      k.stopPropagation();
      controller.clearSelection();
    }
  };
  handle.canvas.addEventListener('keydown', onKey);

  return {
    controller,
    invalidate: () => {
      index = null;
      byStation = null;
      controller.refresh();
    },
    release: () => {
      release();
      handle.canvas.removeEventListener('keydown', onKey);
      controller.dispose();
    },
  };
}

/** The stations' unit system now, from a fixed value or a getter. */
function systemOf(system: SectionPointLinkOptions['unitSystem']): UnitSystem | undefined {
  return typeof system === 'function' ? system() : system;
}
