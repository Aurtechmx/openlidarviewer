/**
 * analyseSurfaceTiles.ts
 *
 * The Analyse panel's raster and relief previews: the surface statistics, the
 * bare-earth elevation histogram, the canopy-height tile, the coverage
 * (trust) tile with its confidence toggle, and the relief tile with its
 * interactive sun and palette. Each tile carries its legend and a
 * click-to-sample readout; one sample hint and one print-resolution PNG
 * export serve them all. The host is what the panel
 * lends: its callbacks for the map context, the export basename and the
 * confidence colour toggle, the current result for the samplers, and the slot
 * for the confidence button so the panel keeps its label in step. Browser-
 * bound (DOM and canvas); the readout formatting is exported for Node tests.
 */
import { creditRasterPng, type RasterKind } from '../export/creditedRaster';
import { analysisInputsOf } from '../io/streamedClouds';
import { creditLines } from '../model/sourceCredit';
import { el } from './dom';
import type { AnalyseContoursResult } from '../terrain/contour/analyseContours';
import type { AnalysePanelCallbacks } from './AnalysePanel';
import { confidenceWord } from '../terrain/contour/contourCopy';
import { gradeForConfidence } from '../terrain/ground/cellConfidence';
import { pngExportControl, recordPngStage, saveCanvasPng } from './rasterPngExport';
import { coverageHeatmapImage, COVERAGE_LEGEND, COVERAGE_CAPTION } from '../terrain/surface/coverageHeatmap';
import { confidenceOverlayImage, CONFIDENCE_LEGEND, CONFIDENCE_CAPTION } from '../terrain/surface/confidenceOverlay';
import { colorblindSafeClasses } from '../render/colorModes';
import type { ElevationPalette } from '../render/colorModes';
import { hypsometricColor, DEFAULT_CANOPY_PALETTE, type ColorStop } from '../terrain/contour/hypsometric';
import { builtinHypsometricStops } from '../render/hypsometricPalette';
import { listBuiltinPalettes } from '../render/paletteCatalog';
import { histogramBins, type Histogram } from '../terrain/contour/histogram';
import { computeMultiHillshade, shadeFromSlopeAspect } from '../terrain/surface/hillshade';
import { cellSupport, noTerrainText, supportOverlayPixel, supportText, supportLegend } from '../terrain/surface/groundSupport';
import { sampleTerrain } from '../terrain/contour/sampleTerrain';
import { verticalUnitSuffix, verticalUnitLabel } from '../units/units';
import { convergenceSentence, gridConvergenceAt } from '../geo/gridConvergence';
import { ownCodeUnitConflict, type RecordUnit } from '../convert/epsgUnitConflict';
import type { CrsKind } from '../geo/CoordinateTypes';
import { noiseFreeSurface } from '../terrain/surface/noiseFreeSurface';
import { canopyScale, DemNoiseOption, noiseHeightNote } from './noiseSurfaceControls';

const SAMPLE_HINT = 'Click the map to sample a point.';

/** What the panel lends the tiles. */
export interface SurfaceTilesHost {
  readonly cb: Pick<AnalysePanelCallbacks, 'getMapContext' | 'getExportBasename' | 'onColorByConfidence' | 'onStaleChange'>;
  /** The result the samplers read at click time; null once the panel cleared it. */
  getResult(): AnalyseContoursResult | null;
  /** The scan that result was computed on, or null when not known. */
  getScanId?(): string | null;
  /** The coverage tile built its confidence toggle; the panel owns its label. */
  setConfidenceColorButton(button: HTMLButtonElement): void;
}

/** A preview map the shared PNG export can save. */
interface MapExport {
  readonly label: string;
  readonly canvas: HTMLCanvasElement;
  readonly cols: number;
  readonly rows: number;
  readonly filename: string;
  /** Whether the map shows classes, which must not be blended when it is enlarged. */
  readonly categorical?: () => boolean;
}

/** One tile's way to show the cell the panel has selected. */
interface CellView {
  show(col: number, row: number): void;
  read(col: number, row: number): void;
  /** Drop a reading of another cell. */
  clear(): void;
}

export interface MountedSurfaceTiles {
  readonly elements: readonly HTMLElement[];
  /** Cancels a relief repaint the tile queued, or null when none can be pending. */
  readonly cancelRepaint: (() => void) | null;
}

/** The vertical-unit token ('m' | 'ft' | 'units') for legend captions. */
export function verticalUnitTokenFor(metresPerUnit: number | null | undefined): string {
  return metresPerUnit != null && Number.isFinite(metresPerUnit) && metresPerUnit > 0 ? verticalUnitLabel(metresPerUnit) : 'units';
}

/** What the readout says about a cell: the text for one with no estimate, and what supports the others. */
interface SampleSupport { readonly none: string; readonly text: string }
const NO_SUPPORT_TEXT: SampleSupport = { none: 'No terrain estimate in this cell', text: '' };

/**
 * Format a terrain sample for the readout line; `suffix` is the vertical unit.
 * `originZ` is the height the scan's origin drops, which the terrain files add
 * back; null when it is not known, and the height is then named local.
 */
export function sampleReadoutText(
  sample: ReturnType<typeof sampleTerrain>,
  suffix: string,
  originZ: number | null = 0,
  support: SampleSupport = NO_SUPPORT_TEXT,
): string {
  if (!sample) return SAMPLE_HINT;
  if (!sample.covered) return `Sample · ${support.none}`;
  const f = (v: number, d = 1): string => (Number.isFinite(v) ? v.toFixed(d) : '—');
  return `Sample · ${f(sample.elevationM + (originZ ?? 0), 2)}${suffix}${originZ === null ? ' (local height)' : ''} · slope ${f(sample.slopeDeg)}° · canopy ${f(sample.canopyM)}${suffix}${support.text ? ` · ${support.text}` : ''}`;
}

/**
 * Where true north lies from grid north at the centre of the analysed grid, or
 * why no figure is given. The relief's sun azimuth is measured from the grid's
 * +Y axis, which is grid north on a projected CRS.
 */
export function reliefNorthNote(
  dtm: {
    readonly cols: number; readonly rows: number; readonly cellSizeM: number;
    readonly originH1: number; readonly originH2: number; readonly horizontalEpsg?: number | null;
  },
  ctx: {
    readonly worldOrigin?: { readonly x: number; readonly y: number } | null;
    readonly isGeographic?: boolean;
    readonly sceneUpAxis?: 'y' | 'z' | null;
    readonly crs?: (Partial<RecordUnit> & { readonly epsg?: number; readonly kind?: CrsKind }) | null;
    /** The resolved CRS's WKT; read when OLV holds no definition for the code. */
    readonly wkt?: string | null;
  } | null | undefined,
): string {
  const epsg = dtm.horizontalEpsg ?? ctx?.crs?.epsg ?? null;
  let kind: CrsKind = ctx?.crs?.kind ?? (epsg != null ? 'projected' : 'unknown');
  if (ctx?.isGeographic) kind = 'geographic';
  const o = ctx?.worldOrigin ?? null;
  const centre = o
    ? { x: dtm.originH1 + (dtm.cols * dtm.cellSizeM) / 2 + o.x, y: dtm.originH2 + (dtm.rows * dtm.cellSizeM) / 2 + o.y }
    : null;
  return convergenceSentence(gridConvergenceAt({ kind, epsg, wkt: ctx?.wkt ?? null, unitConflict: ownCodeUnitConflict(ctx?.crs), upIsZ: ctx?.sceneUpAxis !== 'y', centre }));
}

/** The DTM cell a click landed on, on a north-up raster; null off the canvas. */
function cellAtClick(canvas: HTMLCanvasElement, e: MouseEvent, cols: number, rows: number): { col: number; row: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const fx = (e.clientX - rect.left) / rect.width;
  const fy = (e.clientY - rect.top) / rect.height;
  const col = Math.max(0, Math.min(cols - 1, Math.floor(fx * cols)));
  const displayRow = Math.max(0, Math.min(rows - 1, Math.floor(fy * rows)));
  return { col, row: rows - 1 - displayRow }; // undo the north-up flip
}

/** Drop the crosshair at a fractional position; percentages survive a resize. */
function placeCrosshair(crosshair: HTMLElement, fx: number, fy: number): void {
  crosshair.style.left = `${(fx * 100).toFixed(2)}%`;
  crosshair.style.top = `${(fy * 100).toFixed(2)}%`;
  crosshair.style.display = 'block';
}

export class SurfaceTiles {
  /** The DEM package option for the noise these tiles state; the panel mounts it with the other package options. */
  readonly demNoise: DemNoiseOption;
  private _cancelRepaint: (() => void) | null = null;
  /** The maps the PNG export offers, in tile order. */
  private _exports: MapExport[] = [];
  /** The selected grid cell, shown on every map of this result. */
  private _selected: { readonly col: number; readonly row: number } | null = null;
  private _selectedOn: AnalyseContoursResult | null = null;
  private _views: CellView[] = [];
  private readonly host: SurfaceTilesHost;

  constructor(host: SurfaceTilesHost) {
    this.host = host;
    this.demNoise = new DemNoiseOption(() => this.host.cb.onStaleChange?.());
  }

  /** Forget the last result and the maps, exports and selection built from it. */
  clear(): void {
    this._cancelRepaint = null;
    this._exports = [];
    this._views = [];
    this._selected = null;
    this._selectedOn = null;
    this.demNoise.clear();
  }

  /** The tiles for a result: stats, histogram, canopy, coverage and relief, in order. */
  render(r: AnalyseContoursResult): MountedSurfaceTiles {
    this._cancelRepaint = null;
    this._exports = [];
    this._views = [];
    if (this._selectedOn !== r) this._selected = null;
    this._selectedOn = r;
    this.demNoise.update(r, this.host.getScanId?.() ?? null);
    const out: HTMLElement[] = [];
    const s = r.surface;
    if (!s) return { elements: out, cancelRepaint: null };
    const fmt = (v: number, d = 1): string => (Number.isFinite(v) ? v.toFixed(d) : '—');

    const vu = this._verticalSuffix();
    const noiseFree = noiseFreeSurface(r);
    const height = (v: number): string => `${fmt(v)}${vu}`;
    const noise = noiseHeightNote(noiseFree, s.canopy, height);
    const stats = el('div', { className: 'olv-analyse-surface-stats' });
    stats.append(
      el('div', { className: 'olv-analyse-surface-stat', text: `Above-ground height: p95 ${fmt(s.canopy.p95HeightM)}${vu} · max ${fmt(s.canopy.maxHeightM)}${vu}${noise.afterMax}` }),
      ...(noise.line ? [el('div', { className: 'olv-analyse-surface-stat is-dim', text: noise.line })] : []),
      el('div', { className: 'olv-analyse-surface-stat', text: `Slope: mean ${fmt(s.slope.meanDeg)}° · max ${fmt(s.slope.maxDeg)}°` }),
    );
    const total = s.slope.bands.flat + s.slope.bands.moderate + s.slope.bands.steep;
    if (total > 0) {
      const pct = (n: number): number => Math.round((100 * n) / total);
      stats.append(el('div', {
        className: 'olv-analyse-surface-stat is-dim',
        text: `Flat ${pct(s.slope.bands.flat)}% · Moderate ${pct(s.slope.bands.moderate)}% · Steep ${pct(s.slope.bands.steep)}%`,
      }));
    }
    out.push(stats);

    // Bare-earth elevation distribution, a hypsometric read of the DTM.
    const hist = this._elevationHistogram(r.dtm);
    if (hist) out.push(hist);

    // Canopy height model, above-ground height (DSM − DTM) on a green ramp.
    // Ground (≈0 m) is left transparent so the eye reads structure, not a
    // flat green field.
    const scale = canopyScale(noiseFree, s.canopy, height);
    const tiles: HTMLElement[] = [];
    const chm = this._rasterPreview({
      label: 'Canopy height (CHM)',
      caption: `Above ground${noise.caption}${scale.note}`,
      values: s.canopy.heightM,
      cols: r.dtm.cols,
      rows: r.dtm.rows,
      color: (v) => {
        const c = hypsometricColor(v, 0, scale.top, DEFAULT_CANOPY_PALETTE);
        return [c.r, c.g, c.b];
      },
      visible: (v) => Number.isFinite(v) && v > 0.05,
      legend: { min: 0, max: s.canopy.maxHeightM > 0 ? scale.top : s.canopy.maxHeightM, palette: DEFAULT_CANOPY_PALETTE, unit: this._verticalUnitToken() },
      filename: 'canopy-height',
    });
    if (chm) tiles.push(chm);

    // Coverage, a green/yellow/red trust read of the bare-earth DTM. Same
    // confidence the dashed-contour evidence uses, so the two agree.
    const coverage = this._coverageTile(r);
    if (coverage) tiles.push(coverage);

    // Relief, multi-directional / single-sun hillshade with adjustable sun.
    const relief = this._reliefTile(r, s);
    if (relief) tiles.push(relief);
    if (tiles.length > 0) {
      out.push(el('div', { className: 'olv-analyse-caption', text: SAMPLE_HINT }), ...tiles, this._exportBar());
    }
    if (this._selected) this._select(this._selected.col, this._selected.row, null);
    return { elements: out, cancelRepaint: this._cancelRepaint };
  }

  /**
   * The coverage heatmap tile, green (strong/measured) / yellow (moderate/
   * interpolated) / red (weak/extrapolated or gap), with empty cells left
   * transparent. A projection of the per-cell DTM confidence the pipeline
   * already computes; no new analysis. Carries a 3-stop legend, a click-to-
   * sample readout reporting the cell's confidence + grade word, and the
   * honesty caption. Never claims survey-grade.
   */
  private _coverageTile(r: AnalyseContoursResult): HTMLElement | null {
    const cols = r.dtm.cols;
    const rows = r.dtm.rows;
    if (!(cols > 0 && rows > 0) || r.dtm.confidence.length !== cols * rows) return null;

    // Honour the app's colourblind-safe palette preference for this data tile.
    const cvd = colorblindSafeClasses();
    const canvas = this._makeCanvas(cols, rows);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(cols, rows);
      // The rasteriser flips north-up to match the other preview tiles; copy
      // its RGBA straight into the canvas ImageData. Under the colourblind-safe
      // palette, render the Cividis confidence twin instead of the green/yellow/
      // red ramp, same buckets, accessible colours.
      const raster = cvd
        ? confidenceOverlayImage(r.dtm, { northUp: true })
        : coverageHeatmapImage(r.dtm, { northUp: true });
      img.data.set(raster.data);
      ctx.putImageData(img, 0, 0);
    }

    const tile = el('div', { className: 'olv-analyse-raster-tile' });
    tile.append(el('div', { className: 'olv-analyse-sublabel', text: 'Coverage (trust)' }));
    const wrap = this._rasterWrap(canvas);
    tile.append(wrap.wrap);
    tile.append(this._coverageLegend(cvd));
    tile.append(el('div', { className: 'olv-analyse-caption', text: cvd ? CONFIDENCE_CAPTION : COVERAGE_CAPTION }));

    const readout = this._sampleReadout();
    this._attachCoverageSampler(canvas, wrap.crosshair, cols, rows, readout);

    tile.append(readout);
    this._exports.push({ label: 'Coverage (trust)', canvas, cols, rows, filename: 'coverage', categorical: () => true });

    // Link to the 3D 'Confidence' colour mode, the colourblind-safe twin of
    // this tile, painting the SAME buckets onto the point cloud itself. Lives
    // on the tile because the tile's legend is where the buckets are defined;
    // the Inspector's COLOR BY rail carries the matching chip.
    if (this.host.cb.onColorByConfidence) {
      const link = el('button', {
        className: 'olv-analyse-surface-dl',
        title:
          'Colour the 3D point cloud by this per-cell confidence: same ' +
          'strong/moderate/weak buckets, colourblind-safe (Cividis) ramp. ' +
          'Click again to restore the original colour.',
      });
      // The button is a TOGGLE: its label and pressed state reflect whether the
      // confidence overlay is currently on, so there is always an obvious way
      // back to the original colour (the COLOR BY rail on the right is the other
      // route, but the user clicked HERE so the way out belongs here too).
      this.host.setConfidenceColorButton(link);
      link.addEventListener('click', () => this.host.cb.onColorByConfidence?.());
      tile.append(link);
    }
    return tile;
  }

  /** A discrete 3-stop coverage legend: the green/yellow/red ramp, or the Cividis
   *  confidence twin when the colourblind-safe palette is active. Same buckets. */
  private _coverageLegend(colorblindSafe = false): HTMLElement {
    const wrap = el('div', { className: 'olv-analyse-coverage-legend' });
    for (const stop of colorblindSafe ? CONFIDENCE_LEGEND : COVERAGE_LEGEND) {
      const item = el('div', { className: 'olv-analyse-coverage-legend-item' });
      const sw = el('span', { className: 'olv-analyse-coverage-swatch' });
      sw.style.background = `rgb(${stop.color.r},${stop.color.g},${stop.color.b})`;
      item.append(sw, el('span', { text: `${stop.word}: ${stop.meaning}` }));
      wrap.append(item);
    }
    return wrap;
  }

  /**
   * Click-to-sample for the coverage tile: maps a click to a DTM cell and
   * reports that cell's confidence + grade word, reusing the readout style of
   * the other tiles. Reads the confidence grid directly (sampleTerrain doesn't
   * carry confidence), so the readout matches the pixel under the crosshair.
   */
  private _attachCoverageSampler(
    canvas: HTMLCanvasElement,
    crosshair: HTMLElement,
    cols: number,
    rows: number,
    readout: HTMLElement,
  ): void {
    this._attachCell(canvas, crosshair, cols, rows, readout, (col, row) => {
      const r = this.host.getResult();
      if (!r) return;
      const i = row * cols + col;
      const covered = r.dtm.coverage[i] !== 0;
      if (!covered) {
        readout.textContent = `Sample · ${noTerrainText(r.dtm, i)}`;
      } else {
        const conf = r.dtm.confidence[i];
        const grade = gradeForConfidence(conf);
        let support: 'strong' | 'moderate' | 'weak';
        if (grade === 'solid') {
          support = 'strong';
        } else if (grade === 'dashed') {
          support = 'moderate';
        } else {
          support = 'weak';
        }
        const c = Number.isFinite(conf) ? Math.round(conf) : 0;
        readout.textContent = `Sample · ${support} support · confidence ${c}% (${confidenceWord(conf)}) · ${supportText(r.dtm, i, this._cellMetres(r))}`;
      }
      readout.classList.toggle('is-empty', !covered);
    });
  }

  /**
   * Render a grid raster as a north-up preview tile with a heading, caption,
   * optional colour-ramp legend and click-to-sample. Shared raster-preview system used by the canopy-height tile.
   */
  private _rasterPreview(opts: {
    label: string;
    caption: string;
    values: ArrayLike<number>;
    cols: number;
    rows: number;
    /** src grid index → RGB (0–255). */
    color: (value: number, srcIndex: number) => [number, number, number];
    /** src grid index → whether the cell is drawn (else transparent). */
    visible: (value: number, srcIndex: number) => boolean;
    filename: string;
    legend?: { min: number; max: number; palette: typeof DEFAULT_CANOPY_PALETTE; unit: string };
  }): HTMLElement | null {
    const { cols, rows, values } = opts;
    if (!(cols > 0 && rows > 0) || values.length !== cols * rows) return null;

    const canvas = this._makeCanvas(cols, rows);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(cols, rows);
      for (let row = 0; row < rows; row++) {
        const src = (rows - 1 - row) * cols; // flip so north reads up
        const dst = row * cols;
        for (let c = 0; c < cols; c++) {
          const si = src + c;
          const o = (dst + c) * 4;
          if (opts.visible(values[si], si)) {
            const [rr, gg, bb] = opts.color(values[si], si);
            img.data[o] = rr; img.data[o + 1] = gg; img.data[o + 2] = bb; img.data[o + 3] = 255;
          } else {
            img.data[o + 3] = 0;
          }
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    const tile = el('div', { className: 'olv-analyse-raster-tile' });
    tile.append(el('div', { className: 'olv-analyse-sublabel', text: opts.label }));
    const wrap = this._rasterWrap(canvas);
    tile.append(wrap.wrap);

    if (opts.legend && Number.isFinite(opts.legend.max) && opts.legend.max > 0) {
      tile.append(this._legendBar(opts.legend));
    }
    tile.append(el('div', { className: 'olv-analyse-caption', text: opts.caption }));

    const readout = this._sampleReadout();
    this._attachSampler(canvas, wrap.crosshair, cols, rows, readout);

    tile.append(readout);
    this._exports.push({ label: opts.label, canvas, cols, rows, filename: opts.filename });
    return tile;
  }

  /**
   * The relief tile, a hillshade the user can re-light interactively. Defaults
   * to a soft multi-directional shade; a toggle drops to a single sun with an
   * azimuth slider, and altitude applies to both. Re-lighting reuses the cached
   * slope/aspect grids, so it's a cheap per-cell pass with no Horn recompute.
   */
  private _reliefTile(
    r: AnalyseContoursResult,
    s: AnalyseContoursResult['surface'],
  ): HTMLElement | null {
    const cols = r.dtm.cols;
    const rows = r.dtm.rows;
    const { slope, aspect } = s.relief;
    const coverage = r.dtm.coverage;
    if (!(cols > 0 && rows > 0) || slope.length !== cols * rows) return null;

    // Elevation range over the covered cells, for the coloured-relief tint. A
    // flat or empty surface leaves `elevRange` false, so the palette options
    // stay disabled and the tile is grayscale-only.
    const z = r.dtm.z;
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let i = 0; i < z.length; i++) {
      if (coverage[i] !== 0 && Number.isFinite(z[i])) {
        if (z[i] < zMin) zMin = z[i];
        if (z[i] > zMax) zMax = z[i];
      }
    }
    const elevRange = zMax > zMin;

    const tile = el('div', { className: 'olv-analyse-raster-tile' });
    tile.append(el('div', { className: 'olv-analyse-sublabel', text: 'Relief (hillshade)' }));
    const canvas = this._makeCanvas(cols, rows);
    const wrap = this._rasterWrap(canvas);
    tile.append(wrap.wrap);
    // A swappable legend slot: grayscale shade by default, an elevation colour
    // ramp when the analyst picks a palette.
    const legendSlot = el('div', { className: 'olv-analyse-legend-slot' });
    legendSlot.append(this._grayLegend());
    tile.append(legendSlot);

    const caption = el('div', { className: 'olv-analyse-caption' });
    let multi = true;
    let azimuth = 315;
    let altitude = 45;
    // null = grayscale shading; otherwise the coloured-relief ramp, sampled once
    // per selection into hypsometric stops.
    let paletteId: ElevationPalette | null = null;
    let stops: ColorStop[] = [];
    let showSupport = false;

    const repaint = (): void => {
      const res = multi
        ? computeMultiHillshade(slope, aspect, coverage, cols, rows, { altitudeDeg: altitude })
        : shadeFromSlopeAspect(slope, aspect, coverage, cols, rows, {
            azimuthDeg: azimuth,
            altitudeDeg: altitude,
          });
      const tinted = paletteId !== null && elevRange;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(cols, rows);
        for (let row = 0; row < rows; row++) {
          const src = (rows - 1 - row) * cols;
          const dst = row * cols;
          for (let c = 0; c < cols; c++) {
            const si = src + c;
            const o = (dst + c) * 4;
            if (res.coverage[si] !== 0) {
              const v = res.shade[si];
              if (tinted) {
                // Coloured relief: the elevation ramp modulated by the shade, so
                // the hillshade's form reads through the hypsometric colour.
                const base = hypsometricColor(z[si], zMin, zMax, stops);
                const k = v / 255;
                img.data[o] = Math.round(base.r * k);
                img.data[o + 1] = Math.round(base.g * k);
                img.data[o + 2] = Math.round(base.b * k);
              } else {
                img.data[o] = v; img.data[o + 1] = v; img.data[o + 2] = v;
              }
              img.data[o + 3] = 255;
            } else {
              img.data[o + 3] = 0;
            }
            const over = showSupport ? supportOverlayPixel(cellSupport(r.dtm, si), c, row) : null;
            if (over) { img.data[o] = over[0]; img.data[o + 1] = over[1]; img.data[o + 2] = over[2]; img.data[o + 3] = 255; }
          }
        }
        ctx.putImageData(img, 0, 0);
      }
      const light = multi
        ? `Multi-directional · alt ${altitude}°`
        : `Sun ${String(azimuth).padStart(3, '0')}° · alt ${altitude}°`;
      caption.textContent = tinted ? `Coloured relief · ${light}` : light;
    };

    // Coalesce slider repaints into one rAF: dragging fires many `input`
    // events per frame, but a full per-cell hillshade + ImageData write is
    // expensive on a large grid. We keep only a single pending frame; when it
    // runs it reads the LATEST azimuth/altitude (the slider handlers update
    // those before scheduling), so intermediate positions are skipped and the
    // most recent one always wins, including the final value on release.
    // The pending frame is cancellable from outside (see _reliefRepaintCancel)
    // so a re-render or panel close can't leave a queued frame painting a
    // detached canvas.
    let reliefRafId: number | null = null;
    const canSchedule = typeof requestAnimationFrame === 'function';
    const cancelRepaint = (): void => {
      if (reliefRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(reliefRafId);
        reliefRafId = null;
      }
    };
    const scheduleRepaint = (): void => {
      // No rAF (e.g. jsdom in tests), fall back to a synchronous repaint so
      // behaviour is unchanged where coalescing isn't available.
      if (!canSchedule) { repaint(); return; }
      if (reliefRafId !== null) return;
      reliefRafId = requestAnimationFrame(() => {
        reliefRafId = null;
        repaint();
      });
    };
    // Expose the cancel so teardown (surface re-render / panel hide) can drop a
    // queued frame before this tile is detached.
    this._cancelRepaint = cancelRepaint;

    // Controls: multi-directional toggle + azimuth + altitude.
    const controls = el('div', { className: 'olv-analyse-relief-controls' });
    const multiLabel = el('label', { className: 'olv-analyse-relief-toggle' });
    const multiCb = document.createElement('input');
    multiCb.type = 'checkbox';
    multiCb.checked = true;
    multiLabel.append(multiCb, el('span', { text: 'Multi-directional' }));

    const azRow = el('label', { className: 'olv-analyse-relief-slider is-off' });
    const azVal = el('span', { className: 'olv-analyse-relief-val', text: 'off' });
    const azInput = document.createElement('input');
    azInput.type = 'range'; azInput.min = '0'; azInput.max = '360'; azInput.step = '5';
    azInput.value = '315'; azInput.disabled = true;
    azInput.setAttribute('aria-label', 'Sun azimuth');
    azRow.append(el('span', { className: 'olv-analyse-relief-tag', text: 'Sun' }), azInput, azVal);

    const altRow = el('label', { className: 'olv-analyse-relief-slider' });
    const altVal = el('span', { className: 'olv-analyse-relief-val', text: '45°' });
    const altInput = document.createElement('input');
    altInput.type = 'range'; altInput.min = '5'; altInput.max = '85'; altInput.step = '5';
    altInput.value = '45';
    altInput.setAttribute('aria-label', 'Sun altitude');
    altRow.append(el('span', { className: 'olv-analyse-relief-tag', text: 'Alt' }), altInput, altVal);

    multiCb.addEventListener('change', () => {
      multi = multiCb.checked;
      azInput.disabled = multi;
      azRow.classList.toggle('is-off', multi);
      azVal.textContent = multi ? 'off' : `${String(azimuth).padStart(3, '0')}°`;
      repaint();
    });
    azInput.addEventListener('input', () => {
      azimuth = Number(azInput.value);
      azVal.textContent = `${String(azimuth).padStart(3, '0')}°`;
      scheduleRepaint();
    });
    altInput.addEventListener('input', () => {
      altitude = Number(altInput.value);
      altVal.textContent = `${altitude}°`;
      scheduleRepaint();
    });

    // Palette: grayscale shading, or an elevation ramp for coloured relief. The
    // colour-blind-safe ramps are marked so the choice is informed. Disabled on
    // a flat surface, where an elevation ramp would carry no information.
    const palRow = el('label', { className: 'olv-analyse-relief-slider' });
    const palSelect = document.createElement('select');
    palSelect.className = 'olv-analyse-relief-select';
    palSelect.setAttribute('aria-label', 'Relief palette');
    palSelect.setAttribute('data-tip', 'Shade the relief in grey, or colour it by elevation.');
    palSelect.disabled = !elevRange;
    const shadeOpt = document.createElement('option');
    shadeOpt.value = '';
    shadeOpt.textContent = 'Shading';
    palSelect.append(shadeOpt);
    for (const p of listBuiltinPalettes()) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.colorblindSafe ? `${p.label} (CVD-safe)` : p.label;
      palSelect.append(opt);
    }
    palRow.append(el('span', { className: 'olv-analyse-relief-tag', text: 'Colour' }), palSelect);
    palSelect.addEventListener('change', () => {
      paletteId = palSelect.value === '' ? null : (palSelect.value as ElevationPalette);
      stops = paletteId !== null ? builtinHypsometricStops(paletteId) : [];
      // Swap the legend to match: an elevation ramp when tinted, else the shade.
      legendSlot.replaceChildren(
        paletteId !== null && elevRange
          ? this._legendBar({ min: 0, max: zMax - zMin, palette: stops, unit: this._verticalUnitToken() })
          : this._grayLegend(),
      );
      repaint();
    });

    const supLabel = el('label', { className: 'olv-analyse-relief-toggle' });
    const supCb = document.createElement('input');
    supCb.type = 'checkbox';
    supCb.setAttribute('data-tip', 'Mark which cells hold ground returns, which were filled from their neighbours, and where there is no estimate.');
    supLabel.append(supCb, el('span', { text: 'Show ground support' }));
    const supLegend = el('div', { className: 'olv-analyse-coverage-legend' }, supportLegend(r.dtm).map(({ swatch, text }) => {
      const sw = el('span', { className: 'olv-analyse-coverage-swatch' });
      sw.style.background = swatch;
      return el('div', { className: 'olv-analyse-coverage-legend-item' }, [sw, el('span', { text })]);
    }));
    supLegend.hidden = true;
    supCb.addEventListener('change', () => {
      showSupport = supCb.checked;
      supLegend.hidden = !showSupport;
      repaint();
    });

    controls.append(multiLabel, supLabel, azRow, altRow, palRow);
    tile.append(controls, supLegend);
    tile.append(caption);
    // The sun azimuth is taken from grid north; say how far that is from true north.
    tile.append(el('div', { className: 'olv-analyse-caption', text: reliefNorthNote(r.dtm, this.host.cb.getMapContext?.()) }));

    const readout = this._sampleReadout();
    this._attachSampler(canvas, wrap.crosshair, cols, rows, readout);

    tile.append(readout);
    this._exports.push({ label: 'Relief (hillshade)', canvas, cols, rows, filename: 'relief', categorical: () => showSupport });

    repaint();
    return tile;
  }

  /** One PNG export for every map: choose the map, then save it. */
  private _exportBar(): HTMLElement {
    const maps = this._exports;
    const bar = el('div', { className: 'olv-analyse-tile-footer' });
    const select = document.createElement('select');
    select.className = 'olv-analyse-relief-select';
    select.setAttribute('aria-label', 'Map to export');
    select.setAttribute('data-tip', 'Choose which map to save as a PNG image.');
    for (const m of maps) {
      const opt = document.createElement('option');
      opt.value = m.filename;
      opt.textContent = m.label;
      select.append(opt);
    }
    select.value = maps[0].filename;
    const dl = el('button', {
      className: 'olv-analyse-surface-dl', text: 'Export PNG',
      title: 'Save the chosen map as a PNG image at its own cell grid. Not a georeferenced raster.',
    });
    // The map a press chose; a retry saves the same one.
    let chosen = maps[0];
    const control = pngExportControl(dl, async (native, cancelled) =>
      this._downloadRasterPng(chosen.canvas, chosen.cols, chosen.rows, chosen.filename, chosen.categorical?.() ?? false, native, cancelled));
    dl.addEventListener('click', () => {
      chosen = maps.find((x) => x.filename === select.value) ?? chosen;
      void control.run();
    });
    bar.append(select, dl);
    // A class map is saved as an exact mask. With a credit to carry, a copy with
    // the credit printed below it is offered beside the mask.
    if (this._credits().length === 0) return el('div', {}, [bar, control.element]);
    const shared = el('button', {
      className: 'olv-analyse-surface-dl', text: 'PNG with credit',
      title: 'Save the chosen map with the source credit printed below it.',
    });
    let sharedMap = maps[0];
    const sharedControl = pngExportControl(shared, async (native, cancelled) =>
      this._downloadRasterPng(sharedMap.canvas, sharedMap.cols, sharedMap.rows, `${sharedMap.filename}-credited`, sharedMap.categorical?.() ?? false, native, cancelled, 'shared-image'));
    shared.addEventListener('click', () => {
      sharedMap = maps.find((x) => x.filename === select.value) ?? sharedMap;
      void sharedControl.run();
    });
    bar.append(shared);
    return el('div', {}, [bar, control.element, sharedControl.element]);
  }

  /** The credits of the layers this result was made from. */
  private _credits(): string[] {
    return this._selectedOn ? creditLines(analysisInputsOf(this._selectedOn)?.credits) : [];
  }

  /** A grid-sized canvas styled as a preview raster. */
  private _makeCanvas(cols: number, rows: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    canvas.className = 'olv-analyse-raster';
    return canvas;
  }

  /** A colour-ramp legend bar with min/max ticks. */
  private _legendBar(legend: {
    min: number; max: number; palette: typeof DEFAULT_CANOPY_PALETTE; unit: string;
  }): HTMLElement {
    const stops = legend.palette
      .map((s) => `rgb(${s.color.r},${s.color.g},${s.color.b}) ${Math.round(s.t * 100)}%`)
      .join(', ');
    const wrap = el('div', { className: 'olv-analyse-legend' });
    const bar = el('div', { className: 'olv-analyse-legend-bar' });
    bar.style.background = `linear-gradient(90deg, ${stops})`;
    const ticks = el('div', { className: 'olv-analyse-legend-ticks' });
    ticks.append(
      el('span', { text: `${legend.min}` }),
      el('span', { text: `${legend.max.toFixed(1)} ${legend.unit}` }),
    );
    wrap.append(bar, ticks);
    return wrap;
  }

  /** Wrap a raster canvas so a positioned crosshair can ride on top of it. */
  private _rasterWrap(canvas: HTMLCanvasElement): { wrap: HTMLElement; crosshair: HTMLElement } {
    const wrap = el('div', { className: 'olv-analyse-raster-wrap' });
    const crosshair = el('span', { className: 'olv-analyse-xhair' });
    crosshair.style.display = 'none';
    wrap.append(canvas, crosshair);
    return { wrap, crosshair };
  }

  /** A polite live region for sample readouts (screen readers announce updates). */
  private _sampleReadout(): HTMLElement {
    const readout = el('div', { className: 'olv-analyse-sample' });
    readout.setAttribute('role', 'status');
    readout.setAttribute('aria-live', 'polite');
    return readout;
  }

  /** A static dark→light legend strip for the grayscale relief tile. */
  private _grayLegend(): HTMLElement {
    const wrap = el('div', { className: 'olv-analyse-legend' });
    const bar = el('div', { className: 'olv-analyse-legend-bar' });
    bar.style.background = 'linear-gradient(90deg, #1a1d24 0%, #f4f6fb 100%)';
    const ticks = el('div', { className: 'olv-analyse-legend-ticks' });
    ticks.append(el('span', { text: 'shadow' }), el('span', { text: 'light' }));
    wrap.append(bar, ticks);
    return wrap;
  }

  /** Click-to-sample: map a click on a north-up raster to a DTM cell + readout. */
  private _attachSampler(
    canvas: HTMLCanvasElement,
    crosshair: HTMLElement,
    cols: number,
    rows: number,
    readout: HTMLElement,
  ): void {
    this._attachCell(canvas, crosshair, cols, rows, readout, (col, row) => {
      const r = this.host.getResult();
      if (!r) return;
      const sample = sampleTerrain(r, col, row);
      const i = row * cols + col;
      readout.textContent = sampleReadoutText(sample, this._verticalSuffix(), this._originZ(), {
        none: noTerrainText(r.dtm, i), text: supportText(r.dtm, i, this._cellMetres(r)),
      });
      readout.classList.toggle('is-empty', !sample?.covered);
    });
  }

  /** The height the scan's origin drops from every cell; null when it is not known. */
  private _originZ(): number | null {
    const z = this.host.cb.getMapContext?.()?.worldOrigin?.z;
    return typeof z === 'number' && Number.isFinite(z) ? z : null;
  }

  /** The cell size in metres, or null when the horizontal unit is unknown. */
  private _cellMetres(r: AnalyseContoursResult): number | null {
    const f = this.host.cb.getMapContext?.()?.resolvedUnitToMetres;
    return typeof f === 'number' && Number.isFinite(f) && f > 0 ? r.dtm.cellSizeM * f : null;
  }

  /**
   * Select a cell on every map. `by` is the map that reads it; one reading at a
   * time is announced. A move without a reading clears the last one, so no map
   * shows another cell's value and a held key announces nothing.
   */
  private _select(col: number, row: number, by: CellView | null): void {
    if (!by && this._selected?.col === col && this._selected.row === row) {
      for (const v of this._views) v.show(col, row);
      return;
    }
    this._selected = { col, row };
    for (const v of this._views) {
      v.show(col, row);
      if (v === by) v.read(col, row);
      else v.clear();
    }
  }

  /**
   * Make a sampled raster a place to select a cell: a click selects and reads
   * it, the arrow keys move from the selected cell, and Enter or Space reads
   * it. The selection is one cell for all the maps of a result.
   */
  private _attachCell(
    canvas: HTMLCanvasElement,
    crosshair: HTMLElement,
    cols: number,
    rows: number,
    readout: HTMLElement,
    read: (col: number, row: number) => void,
  ): void {
    if (!(cols > 0 && rows > 0)) return;
    canvas.classList.add('is-samplable');
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'application');
    canvas.setAttribute(
      'aria-label',
      'Sampled raster. Arrow keys move the cell cursor, Enter samples the cursor cell.',
    );
    const view: CellView = {
      // Rows count from the south in the grid and from the top on screen.
      show: (col, row) => placeCrosshair(crosshair, (col + 0.5) / cols, (rows - row - 0.5) / rows),
      read,
      clear: () => {
        if (readout.textContent === '') return;
        readout.textContent = '';
        readout.classList.remove('is-empty');
      },
    };
    this._views.push(view);
    canvas.addEventListener('click', (e) => {
      const hit = cellAtClick(canvas, e, cols, rows);
      if (hit) this._select(hit.col, hit.row, view);
    });
    const STEPS: Record<string, readonly [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    canvas.addEventListener('keydown', (e) => {
      const step = STEPS[e.key], from = this._selected;
      if (step) {
        e.preventDefault();
        const at = from ?? { col: 0, row: rows - 1 };
        this._select(Math.max(0, Math.min(cols - 1, at.col + step[0])), Math.max(0, Math.min(rows - 1, at.row + step[1])), null);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const at = from ?? { col: 0, row: rows - 1 };
        this._select(at.col, at.row, view);
      }
    });
  }

  /**
   * The surface rasters (elevation, canopy height) keep Z in the source file's
   * VERTICAL unit, the terrain core never converts it. So the on-screen labels
   * must name that unit, not hardcode "m": a US-foot scan's 30 ft canopy was
   * being printed as "30 m". Derived from the map context's
   * `verticalUnitToMetres`; unknown surfaces as an explicit "unverified" tag,
   * never a false metre claim.
   */
  private _verticalSuffix(): string {
    return verticalUnitSuffix(this.host.cb.getMapContext?.()?.verticalUnitToMetres);
  }

  /** The bare vertical-unit token ('m' | 'ft' | 'units') for legend captions. */
  private _verticalUnitToken(): string {
    return verticalUnitTokenFor(this.host.cb.getMapContext?.()?.verticalUnitToMetres);
  }

  /** Draw a preview canvas at ~2048 px on its long edge, or at its own cells when `native`, and save it as a PNG. */
  private _downloadRasterPng(
    source: HTMLCanvasElement,
    cols: number,
    rows: number,
    filename: string,
    categorical: boolean,
    native = false,
    cancelled: () => boolean = () => false,
    kind: RasterKind = categorical ? 'class-mask' : 'shared-image',
  ): Promise<boolean> {
    const started = performance.now();
    const TARGET_LONG_EDGE = 2048;
    const credits = this._credits();
    const longEdge = Math.max(cols, rows);
    const scale = longEdge > 0 && !native ? Math.max(1, TARGET_LONG_EDGE / longEdge) : 1;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(cols * scale));
    out.height = Math.max(1, Math.round(rows * scale));
    const octx = out.getContext('2d');
    if (octx) {
      // Classes keep their own colour and their gaps; a continuous map is smoothed.
      octx.imageSmoothingEnabled = !categorical;
      if (!categorical) octx.imageSmoothingQuality = 'high';
      octx.drawImage(source, 0, 0, out.width, out.height);
    }
    recordPngStage('prepare', started, performance.now());
    return saveCanvasPng(octx ? out : source, `${this.host.cb.getExportBasename?.() ?? 'terrain'}-${filename}.png`, cancelled,
      credits.length > 0 ? { finish: (blob) => creditRasterPng(blob, kind, credits) } : {});
  }

  /**
   * Compact SVG histogram of the bare-earth DTM elevations (covered cells
   * only). A quick read of the terrain's hypsometry, where the ground sits.
   * Returns null when there are too few cells to be meaningful.
   */
  private _elevationHistogram(dtm: { z: Float32Array; coverage: Uint8Array }): HTMLElement | null {
    // The analysis runs in the cloud's RECENTRED frame, so `dtm.z` is local ,
    // the DEM package adds the load-time vertical origin back before writing
    // absolute grids, and this panel must do the same or it labels a local
    // residual "Bare-earth elevation … m". On a Swiss LV95 scan whose true
    // ground sits at 330–467 m, the un-restored read showed −498.9 – −388.8:
    // the right SHAPE at the wrong datum, which is exactly the kind of wrong
    // that survives a glance. No origin ⇒ the frame is local anyway, so the
    // caption says so rather than implying an elevation.
    const oz = this._originZ();
    const shift = oz ?? 0;
    const absolute = oz !== null;
    const covered: number[] = [];
    for (let i = 0; i < dtm.z.length; i++) {
      if (dtm.coverage[i] !== 0 && Number.isFinite(dtm.z[i])) covered.push(dtm.z[i] + shift);
    }
    if (covered.length < 16) return null;
    const hist = histogramBins(covered, 24);
    // Written as a negated comparison on purpose: a NaN bound must also bail out.
    if (hist.peak <= 0 || !(hist.max > hist.min)) return null; // NOSONAR S1940

    const wrap = el('div', { className: 'olv-analyse-hist' });
    wrap.append(el('div', { className: 'olv-analyse-sublabel', text: 'Bare-earth elevation' }));
    wrap.append(this._histogramSvg(hist));
    const fmt = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : '—');
    wrap.append(el('div', {
      className: 'olv-analyse-caption',
      text:
        `${fmt(hist.min)} – ${fmt(hist.max)}${this._verticalSuffix()} · ${hist.total.toLocaleString('en-US')} cells` +
        (absolute ? '' : ' · local frame (no vertical origin)'),
    }));
    return wrap;
  }

  /** Build the bar SVG for a histogram. Pure layout, no labels (caption carries them). */
  private _histogramSvg(hist: Histogram): SVGSVGElement {
    const W = 240;
    const H = 56;
    const n = hist.counts.length;
    const gap = 1;
    const bw = (W - gap * (n - 1)) / n;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'olv-analyse-hist-svg');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Bare-earth elevation distribution');
    for (let i = 0; i < n; i++) {
      const h = hist.peak > 0 ? (hist.counts[i] / hist.peak) * (H - 2) : 0;
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', `${(bw + gap) * i}`);
      rect.setAttribute('y', `${H - h}`);
      rect.setAttribute('width', `${Math.max(0.5, bw)}`);
      rect.setAttribute('height', `${h}`);
      rect.setAttribute('class', 'olv-analyse-hist-bar');
      svg.append(rect);
    }
    return svg;
  }
}
