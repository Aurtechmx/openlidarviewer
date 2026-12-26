/**
 * referenceGrid.ts: read an elevation raster as numbers, for comparison with a
 * terrain grid.
 *
 * Two steps. `probeReferenceGrid` reads the metadata of a GeoTIFF or an Esri
 * ASCII Grid and allocates no grid. `importReferenceGrid` reads one rectangle
 * of it at native resolution, after checking its size against the memory
 * budget. Nothing is resampled, and no part of the file is left out unless the
 * rectangle asked for leaves it out.
 *
 * A file that states something this reader cannot apply, or states two things
 * that disagree, is refused. What the file does not state (the surface its
 * heights show, a coordinate system, a vertical reference) stays unstated in
 * the result; `terrain/change/referenceComparison.ts` decides what that blocks.
 *
 * No DOM.
 */
import { crsFromPrj } from './esriPrj';
import { withMercatorScale } from '../geo/mercatorScale';
import { metresPerLinearUnit, namedUnitForName, type CrsInfo } from './crs';
import { GeoTiffError, type TiffDeclarations } from './geotiffRead';
import { openRaster, type OpenRaster, type RasterMetadata, type RasterSampleType } from './rasterWindow';
import { LocalFileRangeSource } from './range/LocalFileRangeSource';
import { sourceContentDigestFromRange } from './heavy/fileFingerprint';
import { AsciiGridError, readAsciiGridHeader, type AsciiGridHeader, type AsciiGridRequest, type AsciiGridValues } from './asciiGridRead';
import { readAsciiGridInWorker } from './referenceAsciiWorkerClient';
import { spatialContextFrom, type SpatialContext } from '../geo/SpatialContext';
import { checkGridBudget, DEFAULT_HARD_MAX_CELLS } from '../terrain/quality/gridBudget';
import type { SurfacePolicy } from '../terrain/export/surfacePolicyRecord';

export type ReferenceErrorCode = 'schema.unsupported' | 'artifact.mismatch' | 'budget.exceeded' | 'source.changed' | 'window.invalid';

/** A refusal. The message says what is wrong and, where there is one, what to do. */
export class ReferenceGridError extends Error {
  override readonly name = 'ReferenceGridError';
  readonly code: ReferenceErrorCode;
  constructor(code: ReferenceErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** What the heights of a grid show. A top surface also states what it does with returns classed as noise. */
export type HeightSurface = 'dtm' | `dsm:${SurfacePolicy}`;

/** A rectangle of file pixels, counted from the top-left of the raster. */
export interface ReferenceWindow {
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** How cells with no height are told in the file. */
export interface MissingValuePolicy {
  /** The file states a NoData value. */
  readonly declared: boolean;
  /** The value that marks a cell with no height; null when none does. */
  readonly value: number | null;
  /** False while an ASCII grid without NODATA_value waits for `missingValue`. */
  readonly settled: boolean;
}

export interface ReferenceSource {
  readonly name: string;
  readonly byteLength: number;
  readonly lastModified: number;
  /** Name of the .prj file the coordinate system came from, or null. */
  readonly prj: string | null;
}

/** What a file says about itself. No height has been read. */
export interface ReferenceProbe {
  readonly format: 'geotiff' | 'esri-ascii';
  readonly file: File;
  readonly source: ReferenceSource;
  /** Size of the raster in the file. */
  readonly cols: number;
  readonly rows: number;
  /** South-west outer corner of the raster, and its square cell, in the units of its coordinate system. */
  readonly originX: number;
  readonly originY: number;
  readonly cellSize: number;
  readonly sampleType: RasterSampleType | 'text';
  /** Height = stored value x scale + offset. */
  readonly scale: number;
  readonly offset: number;
  readonly missing: MissingValuePolicy;
  /** The file's coordinate system; its kind is `unknown` when none was read. */
  readonly context: SpatialContext;
  /** The WKT the coordinate system came from, or null when the file holds none. */
  readonly crsWkt: string | null;
  /** Decimal year the coordinates refer to, when the file states one. */
  readonly coordinateEpoch: number | null;
  /** What the file states a top surface does with noise returns; only this app's own packages state it. */
  readonly statedPolicy: SurfacePolicy | null;
  /** Bytes the reader needs beside the grid while it reads a rectangle of this size. Never less for a larger one. */
  readonly scratchBytes: (w: Pick<ReferenceWindow, 'width' | 'height'>) => number;
  /** Facts about the file that qualify its heights. */
  readonly notes: readonly string[];
}

export interface ReferenceGrid {
  readonly source: ReferenceSource & {
    /** SHA-256 of the whole file. */
    readonly sha256: string;
  };
  /** The rectangle read, in file pixels. */
  readonly window: ReferenceWindow;
  readonly cols: number;
  readonly rows: number;
  /** South-west outer corner of the rectangle, and its square cell. */
  readonly originX: number;
  readonly originY: number;
  readonly cellSize: number;
  /** Absolute heights in the file's vertical unit, south row first; NaN where `valid` is 0. */
  readonly heights: Float64Array;
  readonly valid: Uint8Array;
  readonly context: SpatialContext;
  readonly crsWkt: string | null;
  readonly coordinateEpoch: number | null;
  /** What the heights show, as the person who opened the file states it; null when not stated. */
  readonly surface: HeightSurface | null;
  readonly statedPolicy: SurfacePolicy | null;
  readonly missing: MissingValuePolicy;
  readonly provenance: {
    readonly format: ReferenceProbe['format'];
    readonly sampleType: ReferenceProbe['sampleType'];
    readonly scale: number;
    readonly offset: number;
    readonly cellsWithHeight: number;
    /** Cells in strips or tiles the file leaves out. They are not zero heights. */
    readonly absentCells: number;
  };
}

/** The value Esri software takes for a cell with no height when the header names none. */
export const ESRI_DEFAULT_NODATA = -9999;

/** Bytes of one cell: the height and its validity, then the difference and its state in a comparison. */
export const REFERENCE_BYTES_PER_CELL = 8 + 1 + 8 + 1;
const SOFT_MAX_BYTES = 512 * 1024 * 1024;
const SOFT_MAX_CELLS = 16_000_000;
/** Cells of a GeoTIFF decoded at a time, unless one strip or tile row holds more. */
const DECODE_CELLS = 1024 * 1024;
/** Decoded text and split values of the piece of an ASCII grid that is being read. */
const ASCII_SCRATCH_BYTES = 32 * 1024 * 1024;
const MAX_PRJ_BYTES = 1024 * 1024;
/** Most a cell may be off square, or a lattice off another, in cells. */
export const LATTICE_TOLERANCE_CELLS = 1e-6;

// ── Files ───────────────────────────────────────────────────────────────────

const stemOf = (name: string): string => name.replace(/\.[^.]*$/, '').toLowerCase();
const isPrj = (f: File): boolean => /\.prj$/i.test(f.name);

/** One raster, and the .prj of the same name when it was chosen with it. */
export function pairReferenceFiles(files: readonly File[]): { readonly file: File; readonly prj: File | null } {
  const rasters = files.filter((f) => !isPrj(f));
  const prjs = files.filter(isPrj);
  if (rasters.length !== 1) {
    throw new ReferenceGridError('artifact.mismatch', rasters.length === 0 ? 'Choose an elevation raster (.tif, .tiff or .asc). A .prj file is read beside one.' : 'Choose one elevation raster at a time.');
  }
  const file = rasters[0]!;
  if (!/\.(?:tiff?|asc)$/i.test(file.name)) throw new ReferenceGridError('schema.unsupported', `${file.name} is not a .tif, .tiff or .asc file.`);
  if (prjs.length > 1 || (prjs[0] && stemOf(prjs[0].name) !== stemOf(file.name))) {
    throw new ReferenceGridError('artifact.mismatch', `The .prj file must have the name of the raster: ${file.name.replace(/\.[^.]*$/, '')}.prj.`);
  }
  return { file, prj: prjs[0] ?? null };
}

/** The coordinate epoch a WKT2 text states for its coordinates (not the epoch of its frame), or null. */
export function coordinateEpochOf(wkt: string | null | undefined): number | null {
  const m = /\b(?:EPOCH|COORDEPOCH)\s*[[(]\s*(\d+(?:\.\d*)?)\s*[\])]/i.exec((wkt ?? '').replace(/"[^"]*"/g, '""'));
  return m ? Number(m[1]) : null;
}

// ── Probe ───────────────────────────────────────────────────────────────────

/** Read the metadata of one raster and, for an ASCII grid, its .prj. Throws the abort reason when cancelled. */
export async function probeReferenceGrid(files: readonly File[], signal?: AbortSignal): Promise<ReferenceProbe> {
  const { file, prj } = pairReferenceFiles(files);
  return reading(file, signal, () => (/\.asc$/i.test(file.name) ? probeAscii(file, prj, signal) : probeTiff(file, prj, signal)));
}

/** Turn a reader's own errors into refusals, and let a cancel through as the abort it is. */
async function reading<T>(file: File, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  try {
    return await read();
  } catch (e) {
    signal?.throwIfAborted();
    if (e instanceof ReferenceGridError) throw e;
    if (e instanceof GeoTiffError || e instanceof AsciiGridError) throw new ReferenceGridError('schema.unsupported', e.message);
    throw new ReferenceGridError('source.changed', `${file.name} could not be read: ${e instanceof Error ? e.message : String(e)} Choose it again if it was moved or edited.`);
  }
}

const sourceOf = (file: File, prj: File | null): ReferenceSource => ({ name: file.name, byteLength: file.size, lastModified: file.lastModified, prj: prj?.name ?? null });

async function probeAscii(file: File, prj: File | null, signal?: AbortSignal): Promise<ReferenceProbe> {
  const h = await readAsciiGridHeader(file, signal);
  let crs: CrsInfo | null = null;
  let epoch: number | null = null;
  if (prj) {
    if (prj.size > MAX_PRJ_BYTES) throw new ReferenceGridError('schema.unsupported', `${prj.name} is too large to be a coordinate system.`);
    const wkt = await prj.text();
    signal?.throwIfAborted();
    const read = crsFromPrj(wkt);
    if ('refusal' in read) throw new ReferenceGridError('schema.unsupported', `${prj.name} cannot be used. ${read.refusal}`);
    crs = withMercatorScale(read, h.yllCorner, h.yllCorner + h.rows * h.cellSize);
    epoch = coordinateEpochOf(wkt);
  }
  return {
    format: 'esri-ascii',
    file,
    source: sourceOf(file, prj),
    cols: h.cols,
    rows: h.rows,
    originX: h.xllCorner,
    originY: h.yllCorner,
    cellSize: h.cellSize,
    sampleType: 'text',
    scale: 1,
    offset: 0,
    missing: { declared: h.noData !== null, value: h.noData, settled: h.noData !== null },
    context: spatialContextFrom(crs, undefined, { upAxis: 'z' }),
    crsWkt: crs?.wkt ?? null,
    coordinateEpoch: epoch,
    statedPolicy: null,
    scratchBytes: () => ASCII_SCRATCH_BYTES,
    notes: h.origin === 'center' ? ['The header gives the centre of the lower-left cell. The grid is placed by its corner, half a cell south-west.'] : [],
  };
}

function refuse(message: string): never {
  throw new ReferenceGridError('schema.unsupported', message);
}

async function probeTiff(file: File, prj: File | null, signal?: AbortSignal): Promise<ReferenceProbe> {
  const raster = await openRaster(new LocalFileRangeSource(file), signal, { declarations: true });
  try {
    return probeOf(raster.metadata, file, prj);
  } finally {
    await raster.close();
  }
}

function probeOf(m: RasterMetadata, file: File, prj: File | null): ReferenceProbe {
  const d = m.declarations!;
  if (m.photometric === 3) refuse('The image is a palette of colours and holds no heights.');
  if (m.samplesPerPixel !== 1) refuse(`The file has ${m.samplesPerPixel} bands. An elevation raster with one band is read.`);
  if (m.photometric !== 1) refuse('The image is stored as inverted grey, which is a picture and not an elevation band.');
  if (!m.lossless) refuse('The file is compressed with loss, so its heights are not the ones that were written.');
  if (d.reduced) refuse('The first image of the file is a reduced copy. Heights are read at full resolution only.');
  if (d.fullImages > 1) refuse(`The file holds ${d.fullImages} full images. Save the elevation raster as a file of its own.`);
  if (m.images[0]!.maskNotApplied) refuse(`The file has a mask that could not be applied: ${m.images[0]!.maskNotApplied}`);
  if (d.noDataText !== null && m.noData === null) refuse(`The NoData value "${d.noDataText.slice(0, 40)}" is not a number.`);
  const t = m.transform;
  if (!t) refuse('The file does not say where its cells are. A GeoTIFF with a tie point and a cell size is needed.');
  if (t.b !== 0 || t.d !== 0) refuse('The raster is rotated or sheared. A raster with rows running west to east is read.');
  if (!(t.a > 0 && t.e < 0)) refuse('The raster is mirrored: its rows must run from north to south and its columns from west to east.');
  if (Math.abs(t.a + t.e) * Math.max(m.width, m.height) > LATTICE_TOLERANCE_CELLS * t.a) refuse(`The cells are ${t.a} by ${-t.e}. Square cells are read.`);
  const band = bandItems(d.gdalMetadata);
  const values = scaleAndOffset(band, d.heightPlacement, m.crs?.verticalEpsg != null || !!m.crs?.verticalDatum);
  const crs = m.crs && withMercatorScale(m.crs, t.f, t.f + t.e * m.height);
  const { context, notes } = verticalUnitOf(crs, band.unit);
  if (m.noData !== null && !fitsType(m.noData, m.sampleType)) notes.push(`The declared NoData value ${m.noData} cannot occur in ${m.sampleType} samples, so it marks no cell.`);
  if (m.noData === null) notes.push('The file declares no NoData value. Every stored cell its mask shows is read as a height.');
  if (prj) notes.push(`${prj.name} is not used. A GeoTIFF is placed by its own coordinate system.`);
  return {
    format: 'geotiff',
    file,
    source: sourceOf(file, null),
    cols: m.width,
    rows: m.height,
    originX: t.c,
    originY: t.f + t.e * m.height,
    cellSize: t.a,
    sampleType: m.sampleType,
    scale: values.scale,
    offset: values.offset,
    missing: { declared: m.noData !== null, value: m.noData, settled: true },
    context,
    crsWkt: m.crs?.wkt ?? null,
    coordinateEpoch: d.coordinateEpoch ?? coordinateEpochOf(m.crs?.wkt),
    statedPolicy: band.policy,
    scratchBytes: (w) => tiffScratch(m, w),
    notes,
  };
}

const INTEGER_RANGE: Readonly<Record<Exclude<RasterSampleType, 'float32'>, readonly [number, number]>> = {
  uint8: [0, 255], uint16: [0, 65535], int16: [-32768, 32767],
};

function fitsType(x: number, type: RasterSampleType): boolean {
  if (type === 'float32') return true;
  const [low, high] = INTEGER_RANGE[type];
  return Number.isInteger(x) && x >= low && x <= high;
}

/** Rows of a rectangle decoded at a time: whole strips or tiles when they are compressed, so none is decoded twice. */
function decodeRows(m: RasterMetadata, width: number): number {
  const { blockHeight, compression, tiled } = m.images[0]!;
  const rows = Math.max(1, Math.floor(DECODE_CELLS / width));
  return compression === 1 && !tiled ? rows : Math.max(1, Math.floor(rows / blockHeight)) * blockHeight;
}

function tiffScratch(m: RasterMetadata, w: Pick<ReferenceWindow, 'width' | 'height'>): number {
  const image = m.images[0]!;
  // The most cells decodeRows gives for this width or a smaller one, so a part of a rectangle never needs more than the rectangle.
  const cells = Math.min(Math.max(DECODE_CELLS, w.width * image.blockHeight), w.width * w.height);
  // The stored bytes, the typed samples, and one byte each for validity, mask and absent blocks.
  return cells * (2 * m.bytesPerSample + 3) + image.blockBytes + Math.min(image.largestStoredBlock, image.blockBytes * 2) + image.maskBlockBytes + m.maskCacheBytes;
}

const unescapeXml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

interface BandItems {
  /** Null when the metadata gives none. */
  readonly scale: number | null;
  readonly offset: number | null;
  readonly unit: string | null;
  readonly policy: SurfacePolicy | null;
}

/** The scale, offset and unit GDAL's metadata gives the band, refused when it gives two or one that cannot be applied. */
export function bandItems(xml: TiffDeclarations['gdalMetadata']): BandItems {
  if (!xml) return { scale: null, offset: null, unit: null, policy: null };
  // Each search is linear in the length of the text, which comes from the file. An item in any other form is refused, not skipped.
  const open = xml.search(/<GDALMetadata\b/);
  const items = [...xml.matchAll(/<Item\b([^<>]*?)(?:\/>|>([^<]*)<\/Item\s*>)/g)];
  const whole = open >= 0 && (xml.includes('</GDALMetadata>', open) || /<GDALMetadata\s*\/>/.test(xml));
  if (!whole || items.length !== (xml.match(/<Item\b/g)?.length ?? 0)) refuse('The metadata of the file could not be read, so a scale or an offset of its heights cannot be ruled out.');
  const found = new Map<string, string>();
  let policy: SurfacePolicy | null = null;
  for (const [, attributes, text] of items) {
    const attribute = (name: string): string | null => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(attributes!)?.[1] ?? null;
    const name = (attribute('name') ?? '').toLowerCase();
    const role = attribute('role')?.toLowerCase() ?? null;
    const value = unescapeXml(unescapeXml(text ?? '')).trim();
    if (name === 'surface_policy' && role === null) {
      if (value !== 'all-returns' && value !== 'exclude-noise-7-18') refuse(`The file states a surface policy "${value.slice(0, 40)}" that is not known.`);
      policy = value;
    }
    const kind = role ?? (['scale', 'offset', 'unittype'].includes(name) ? name : null);
    if (kind !== 'scale' && kind !== 'offset' && kind !== 'unittype') continue;
    const what = kind === 'unittype' ? 'unit' : kind;
    if (role === null || (attribute('sample') ?? '0') !== '0') refuse(`The metadata names a ${what} that is not the ${what} of the one band.`);
    const before = found.get(kind);
    if (before !== undefined && before !== value) refuse(`The metadata gives two values for the ${what} of the band: ${before} and ${value}.`);
    found.set(kind, value);
  }
  const number = (kind: 'scale' | 'offset'): number | null => {
    const text = found.get(kind);
    if (text === undefined) return null;
    const x = text === '' ? NaN : Number(text);
    if (!Number.isFinite(x) || (kind === 'scale' && x <= 0)) refuse(`The band ${kind} "${text.slice(0, 40)}" cannot be applied.`);
    return x;
  };
  return { scale: number('scale'), offset: number('offset'), unit: found.get('unittype') || null, policy };
}

/**
 * The scale and offset of the stored values. GDAL writes them as band metadata,
 * or as the Z terms of the georeferencing when the file has a vertical
 * coordinate system. Two that differ are refused.
 */
function scaleAndOffset(band: BandItems, placed: TiffDeclarations['heightPlacement'], vertical: boolean): { scale: number; offset: number } {
  const own = { scale: band.scale ?? 1, offset: band.offset ?? 0 };
  if (!placed || (placed.scale === 0 && placed.offset === 0)) return own;
  const plain = placed.scale === 1 && placed.offset === 0;
  if (plain && (!vertical || (own.scale === 1 && own.offset === 0))) return own;
  const terms = `a height scale of ${placed.scale} and an offset of ${placed.offset}`;
  if (!Number.isFinite(placed.scale) || !Number.isFinite(placed.offset) || placed.scale <= 0) refuse(`The georeferencing gives ${terms}, which cannot be applied.`);
  if (!vertical) refuse(`The georeferencing gives ${terms}, and the file states no vertical coordinate system for them.`);
  if ((band.scale !== null || band.offset !== null) && (own.scale !== placed.scale || own.offset !== placed.offset)) {
    refuse(`The georeferencing gives ${terms}, and the band metadata gives ${own.scale} and ${own.offset}.`);
  }
  return placed;
}

/** The file's frame, with the band unit as its height unit when the coordinate system gives none. */
function verticalUnitOf(crs: CrsInfo | null, unit: string | null): { context: SpatialContext; notes: string[] } {
  const notes: string[] = [];
  const contextOf = (info: CrsInfo | null): SpatialContext => spatialContextFrom(info, undefined, { upAxis: 'z' });
  if (unit === null) return { context: contextOf(crs), notes };
  const named = namedUnitForName(unit);
  if (!named) refuse(`The band unit "${unit.slice(0, 40)}" is not a length that is read here: metres, feet and US survey feet are.`);
  const toMetres = metresPerLinearUnit(named);
  const stated = crs?.verticalUnitToMetres;
  if (stated !== undefined && !(Math.abs(stated - toMetres) < 1e-9)) {
    refuse(`The band unit is ${unit} and the vertical coordinate system is in another unit, so the unit of the heights is not known.`);
  }
  if (!crs || stated !== undefined) return { context: contextOf(crs), notes };
  notes.push(`The height unit (${unit}) is the band's. The file states no vertical coordinate system unit.`);
  return { context: contextOf({ ...crs, verticalLinearUnit: named, verticalUnitToMetres: toMetres }), notes };
}

// ── Windows and memory ──────────────────────────────────────────────────────

/** Any grid of a raster that can be placed: the probe itself, or a read rectangle. */
export type WholeWindow = Pick<ReferenceProbe, 'cols' | 'rows'>;

export const wholeWindow = (p: WholeWindow): ReferenceWindow => ({ col: 0, row: 0, width: p.cols, height: p.rows });

/** South-west outer corner of a rectangle of the raster. */
export function windowOrigin(p: Pick<ReferenceProbe, 'rows' | 'originX' | 'originY' | 'cellSize'>, w: ReferenceWindow): { readonly x: number; readonly y: number } {
  return { x: p.originX + w.col * p.cellSize, y: p.originY + (p.rows - w.row - w.height) * p.cellSize };
}

export interface MapBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** The cells of the raster that meet a box, or null when none does. */
export function windowOver(p: Pick<ReferenceProbe, 'cols' | 'rows' | 'originX' | 'originY' | 'cellSize'>, box: MapBox): ReferenceWindow | null {
  const from = (v: number, origin: number, n: number): number => Math.max(0, Math.min(n, Math.floor((v - origin) / p.cellSize + LATTICE_TOLERANCE_CELLS)));
  const to = (v: number, origin: number, n: number): number => Math.max(0, Math.min(n, Math.ceil((v - origin) / p.cellSize - LATTICE_TOLERANCE_CELLS)));
  const [c0, c1] = [from(box.minX, p.originX, p.cols), to(box.maxX, p.originX, p.cols)];
  const [s0, s1] = [from(box.minY, p.originY, p.rows), to(box.maxY, p.originY, p.rows)];
  return c1 > c0 && s1 > s0 ? { col: c0, row: p.rows - s1, width: c1 - c0, height: s1 - s0 } : null;
}

export interface ReferenceBudget {
  readonly verdict: 'ready' | 'crop' | 'blocked';
  /** The grid, its differences and masks, and what the reader needs beside them. */
  readonly requiredBytes: number;
  /** The limit less what is held at the same time. */
  readonly availableBytes: number;
  /** Why the rectangle is not read; null when it can be. */
  readonly reason: string | null;
  /** A smaller rectangle inside this one that can be read, when the size is the only obstacle. */
  readonly crop: ReferenceWindow | null;
}

const count = (n: number): string => n.toLocaleString('en-US');
const mib = (bytes: number): string => `${count(Math.ceil(bytes / 1048576))} MiB`;

/** Whether a rectangle fits beside `concurrentBytes` already held, counting its differences, masks and scratch. Allocates nothing. */
export function referenceBudget(p: Pick<ReferenceProbe, 'scratchBytes'>, w: ReferenceWindow, concurrentBytes = 0): ReferenceBudget {
  const availableBytes = Math.max(0, SOFT_MAX_BYTES - concurrentBytes);
  const scratch = p.scratchBytes(w);
  const r = checkGridBudget({ cols: w.width, rows: w.height, bytesPerCell: REFERENCE_BYTES_PER_CELL, softMaxCells: SOFT_MAX_CELLS, softMaxCpuBytes: availableBytes - scratch });
  const figures = { requiredBytes: r.cpuBytes + scratch, availableBytes };
  if (r.verdict === 'ready') return { verdict: 'ready', ...figures, reason: null, crop: null };
  if (r.verdict === 'blocked') return { verdict: 'blocked', ...figures, reason: `${count(w.width)} by ${count(w.height)} cells need ${mib(figures.requiredBytes)}. A request of ${count(DEFAULT_HARD_MAX_CELLS)} cells or more is never read, and ${mib(availableBytes)} can be used. Cut the file to the area of the scan.`, crop: null };
  const crop = largestCrop(p, w, availableBytes);
  const part = crop ? ` A part of ${count(crop.width)} by ${count(crop.height)} cells can be read.` : '';
  return {
    verdict: 'crop',
    ...figures,
    reason: `${count(w.width)} by ${count(w.height)} cells need ${mib(figures.requiredBytes)}. Up to ${count(SOFT_MAX_CELLS)} cells and ${mib(availableBytes)} can be used.${part}`,
    crop,
  };
}

/** The largest middle part of a rectangle that fits, or null when none does. */
function largestCrop(p: Pick<ReferenceProbe, 'scratchBytes'>, w: ReferenceWindow, availableBytes: number): ReferenceWindow | null {
  // Both terms grow with the number of cells allowed, so the most that fits is found by halving.
  let [fits, over] = [0, SOFT_MAX_CELLS + 1];
  while (over - fits > 1) {
    const most = Math.floor((fits + over) / 2);
    if (most * REFERENCE_BYTES_PER_CELL + p.scratchBytes(cropTo(w, most)) <= availableBytes) fits = most;
    else over = most;
  }
  return fits === 0 ? null : cropTo(w, fits);
}

/** The middle of a rectangle, in its own proportions, with at most `most` cells. */
function cropTo(w: ReferenceWindow, most: number): ReferenceWindow {
  const scale = Math.sqrt(most / (w.width * w.height));
  const width = Math.min(w.width, most, Math.max(1, Math.floor(w.width * scale)));
  const height = Math.min(w.height, Math.max(1, Math.floor(most / width)));
  return { col: w.col + Math.floor((w.width - width) / 2), row: w.row + Math.floor((w.height - height) / 2), width, height };
}

// ── Import ──────────────────────────────────────────────────────────────────

export interface ReferenceImportOptions {
  /** The cells to read; the whole raster by default. */
  readonly window?: ReferenceWindow;
  /** What the heights show. */
  readonly surface?: HeightSurface | null;
  /**
   * For a file that declares no NoData value: the value that marks a cell with
   * no height, or null when every value is a height. Left out, the grid is
   * read with every value as a height and marked as not settled.
   */
  readonly missingValue?: number | null;
  /** Bytes the caller holds at the same time, such as the terrain grid to compare with. */
  readonly concurrentBytes?: number;
  readonly signal?: AbortSignal;
  /** Reads an ASCII grid; in a worker by default. Resolves to null when cancelled. */
  readonly readAscii?: (request: AsciiGridRequest, signal: AbortSignal) => Promise<AsciiGridValues | null>;
}

/** Read one rectangle of the raster. Throws the abort reason when cancelled. */
export async function importReferenceGrid(p: ReferenceProbe, options: ReferenceImportOptions = {}): Promise<ReferenceGrid> {
  const { signal, surface = null, missingValue } = options;
  const w = options.window ?? wholeWindow(p);
  if (![w.col, w.row, w.width, w.height].every(Number.isSafeInteger) || w.col < 0 || w.row < 0 || w.width < 1 || w.height < 1 || w.col + w.width > p.cols || w.row + w.height > p.rows) {
    throw new ReferenceGridError('window.invalid', 'The part asked for lies outside the raster.');
  }
  const budget = referenceBudget(p, w, options.concurrentBytes);
  if (budget.reason) throw new ReferenceGridError('budget.exceeded', budget.reason);
  const missing: MissingValuePolicy = p.missing.settled || missingValue === undefined ? p.missing : { declared: false, value: missingValue, settled: true };
  return reading(p.file, signal, async () => {
    const read = p.format === 'geotiff' ? await readTiff(p, w, signal) : await readAscii(p, w, missing, options);
    const sha256 = await sourceContentDigestFromRange(new LocalFileRangeSource(p.file), p.file.size, signal);
    signal?.throwIfAborted();
    if (sha256 === null) throw new Error('its bytes changed while it was read.');
    let cellsWithHeight = 0;
    for (const v of read.valid) cellsWithHeight += v;
    const origin = windowOrigin(p, w);
    return {
      source: { ...p.source, sha256 },
      window: w,
      cols: w.width,
      rows: w.height,
      originX: origin.x,
      originY: origin.y,
      cellSize: p.cellSize,
      heights: read.heights,
      valid: read.valid,
      context: p.context,
      crsWkt: p.crsWkt,
      coordinateEpoch: p.coordinateEpoch,
      surface,
      statedPolicy: p.statedPolicy,
      missing,
      provenance: { format: p.format, sampleType: p.sampleType, scale: p.scale, offset: p.offset, cellsWithHeight, absentCells: read.absent },
    };
  });
}

interface ReadCells {
  readonly heights: Float64Array;
  readonly valid: Uint8Array;
  readonly absent: number;
}

async function readTiff(p: ReferenceProbe, w: ReferenceWindow, signal?: AbortSignal): Promise<ReadCells> {
  const raster: OpenRaster = await openRaster(new LocalFileRangeSource(p.file), signal);
  try {
    const m = raster.metadata;
    const heights = new Float64Array(w.width * w.height).fill(NaN);
    const valid = new Uint8Array(w.width * w.height);
    let absent = 0;
    const step = decodeRows(m, w.width);
    const end = w.row + w.height;
    for (let row = w.row; row < end;) {
      const height = Math.min(end, (Math.floor(row / step) + 1) * step) - row;
      const part = await raster.readRasterWindow({ ifd: m.images[0]!.ifd, col: w.col, row, width: w.width, height }, signal);
      const samples = part.samples[0]!;
      for (let r = 0; r < height; r++) {
        const to = (w.height - 1 - (row - w.row + r)) * w.width;
        for (let c = 0; c < w.width; c++) {
          const i = r * w.width + c;
          if (part.absent?.[i]) absent++;
          if (!part.valid[i]) continue;
          heights[to + c] = samples[i]! * p.scale + p.offset;
          valid[to + c] = 1;
        }
      }
      row += height;
    }
    return { heights, valid, absent };
  } finally {
    await raster.close();
  }
}

async function readAscii(p: ReferenceProbe, w: ReferenceWindow, missing: MissingValuePolicy, options: ReferenceImportOptions): Promise<ReadCells> {
  const signal = options.signal ?? new AbortController().signal;
  const read = options.readAscii ?? readAsciiGridInWorker;
  let grid: AsciiGridValues | null;
  try {
    grid = await read({ blob: p.file, window: w, ...(missing.value === null ? {} : { missingValue: missing.value }) }, signal);
  } catch (e) {
    // The worker sends its refusal as text, which already names the line.
    if (e instanceof AsciiGridError) throw e;
    throw new AsciiGridError(e instanceof Error ? e.message : String(e));
  }
  signal.throwIfAborted();
  if (!grid) throw new AsciiGridError('The grid file was not read.');
  if (!sameHeader(grid.header, p)) throw new ReferenceGridError('source.changed', `${p.file.name} changed since it was chosen. Choose it again.`);
  return { heights: grid.heights, valid: grid.valid, absent: 0 };
}

const sameHeader = (h: AsciiGridHeader, p: ReferenceProbe): boolean =>
  h.cols === p.cols && h.rows === p.rows && h.cellSize === p.cellSize && h.xllCorner === p.originX && h.yllCorner === p.originY && Object.is(h.noData, p.missing.declared ? p.missing.value : null);
