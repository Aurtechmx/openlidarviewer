/**
 * pointExportRequest.ts: the quick-format point export (PLY, OBJ, XYZ, CSV in
 * the Export panel), lifted out of main.ts.
 *
 * The export is one request, captured synchronously when the button is
 * pressed and before anything is awaited: the active cloud, the clip and
 * placement applied to it (through the same {@link prepareExportScope} step
 * the conversion export takes), the format, the resolved CRS, the
 * lat/lon precision, the source the digest is hashed from and the file name.
 * The class, elevation and intensity filters and the layer's visibility are
 * captured with the clip, so the file holds the points the viewer draws: a
 * hidden scan, or a selection that keeps nothing, is refused, and a filtered
 * file states how many points it kept and which filters chose them.
 * Loading the writer chunk and hashing the source both yield, and another scan
 * can open or become active meanwhile; nothing after the first await reads the
 * live app, so the file always describes the scan that was asked for.
 */

import { prepareExportScope } from '../render/clip/clipExportScope';
import { subsetCloud } from '../render/clip/clipCloud';
import { classVisibleAt } from '../render/class/classMaskUniform';
import type { PointFilterWindow } from '../render/pointFilterAccept';
import type { ExportSourceRef } from '../export/exportDigests';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { ExportFormat, PointExportScope } from '../io/exporters';
import type { PointCloud } from '../model/PointCloud';
import type { ClipBox } from '../render/clip/clipBox';
import type { loadExporters } from '../lazyChunks';
import { geoContextForCloud } from './reportExport';
import { noteMemoryCopyExport } from './memoryCopies';
import { classesHandEdited } from '../export/fullResClassGuard';

type Vec3 = readonly [number, number, number];

/** Refusal for a clip box that keeps none of the active scan. */
export const EMPTY_CLIP_EXPORT_REFUSAL =
  'The clip box keeps no points of this scan, so there is nothing to export. Move or turn off the clip box and export again.';

/** Refusal for an export of a scan that is not drawn. */
export const HIDDEN_SCAN_EXPORT_REFUSAL =
  'This scan is hidden, so no points of it are on screen to export. Show the scan in Data and export again.';

/** What the viewer draws of one cloud: its layer's visibility and its filter test (`Viewer.pointFilterFor`). */
export interface PointExportFilter {
  readonly shown: boolean;
  readonly accept: ((index: number) => boolean) | undefined;
  readonly window: PointFilterWindow;
  /** The elevation window in world units, for the scope note. */
  readonly elevWorld: readonly [number, number] | undefined;
}

/** The parts of the viewer the capture reads. */
export interface PointExportView {
  getClip(): ClipBox | null;
  pointFilterFor(cloud: PointCloud): PointExportFilter;
}

/** Accessors over the live app, read once, at the click. */
export interface PointExportRequestDeps {
  /** The active static cloud, or null. */
  readonly activeCloud: () => PointCloud | null;
  /** The active scan's id. The hand-edit state is read from the cloud itself. */
  readonly activeId?: () => string | null;
  /** The active clip box, or null. Without it the clip is read from `view`. */
  readonly clip?: () => ClipBox | null;
  /** The viewer, for the clip, the layer's visibility and the filters; absent or null, neither filters nor visibility apply. */
  readonly view?: () => PointExportView | null;
  /** The active layer's offset into the project frame the clip box is drawn in. */
  readonly clipOffset: () => Vec3 | null;
  /** The resolved CRS of the active scan. */
  readonly crs: () => ResolvedCrs | null;
  /** Whether the resolved CRS is geographic (lat/lon precision). */
  readonly isGeographic: () => boolean;
  /** A file name without its extension. */
  readonly baseName: (name: string) => string;
}

/** Everything a quick point export writes, frozen at the click. */
export interface PointExportRequest {
  readonly format: ExportFormat;
  /** The cloud the points come from, before any clip. */
  readonly source: PointCloud;
  /** The points to write: `source`, or the part of it the clip keeps. */
  readonly cloud: PointCloud;
  /** How `cloud` relates to `source`, for the header and the file name. */
  readonly scope: PointExportScope;
  /** "k of n points: <filters>" when the filters left points out, for the status line; else null. */
  readonly selection: string | null;
  readonly isGeographic: boolean;
  /** The source the SHA-256 is computed from: the one that supplied the coordinates. */
  readonly digestSource: ExportSourceRef;
  /** The resolved CRS of `source`, for the CRS origin line. */
  readonly crs: ResolvedCrs | null;
  /** The download name's stem. */
  readonly base: string;
  /** Points were reclassified by hand in the app (see {@link classesHandEdited}). */
  readonly handEdited: boolean;
}

// Lives beside the class export guard so the export panel reads the same rule.
export { classesHandEdited };

/** The hand-edit fact for `source`, read from its class edit history at the click. */
function handEditedOf(source: PointCloud): boolean {
  return classesHandEdited(source);
}

/**
 * Capture the request for the active scan, or say why there is none. Pure
 * reads, no await: what this returns is what the file will hold.
 */
export function capturePointExportRequest(
  format: ExportFormat,
  deps: PointExportRequestDeps,
): { readonly request: PointExportRequest } | { readonly refusal: string } | null {
  const source = deps.activeCloud();
  if (!source) return null;
  const view = deps.view?.() ?? null;
  const filter = view ? view.pointFilterFor(source) : null;
  if (filter && !filter.shown) return { refusal: HIDDEN_SCAN_EXPORT_REFUSAL };
  const scopeReq = { clip: deps.clip ? deps.clip() : view?.getClip() ?? null, clipOffset: deps.clipOffset(), displayOrigin: source.sourceOrigin };
  const filtered = filter?.accept ? filterCloud(source, filter.accept) : source;
  // The filters drop nothing: the clip-only path, unchanged.
  if (filtered === source) {
    const { cloud, scopeNote } = prepareExportScope(source, scopeReq);
    if (cloud.pointCount === 0 && source.pointCount > 0) return { refusal: EMPTY_CLIP_EXPORT_REFUSAL };
    return { request: buildRequest(format, deps, source, cloud, scopeNote, null) };
  }
  const named = filterPhrases(source, filter!);
  const { cloud } = prepareExportScope(filtered, scopeReq);
  const clipped = cloud !== filtered;
  if (cloud.pointCount === 0) return { refusal: emptySelectionRefusal(named, clipped && filtered.pointCount > 0) };
  const selection = `${count(cloud.pointCount)} of ${count(source.pointCount)} points: ${[...(clipped ? ['clip box'] : []), ...named].join(', ')}`;
  const note = `${clipped ? 'Clipped and filtered' : 'Filtered'}: ${selection}`;
  return { request: buildRequest(format, deps, source, cloud, note, selection, clipped ? '-clip-filtered' : '-filtered') };
}

function buildRequest(
  format: ExportFormat,
  deps: PointExportRequestDeps,
  source: PointCloud,
  cloud: PointCloud,
  note: string | null,
  selection: string | null,
  suffix?: string,
): PointExportRequest {
  const geo = geoContextForCloud(source, deps.crs());
  return {
    format,
    source,
    cloud,
    scope: suffix ? { basis: source, note, suffix } : { basis: source, note },
    selection,
    isGeographic: deps.isGeographic(),
    digestSource: geo.source ?? { key: source, streamed: false },
    crs: geo.crs ?? null,
    base: deps.baseName(source.name),
    handEdited: handEditedOf(source),
  };
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The points of `source` that pass `accept`; `source` itself when all do. */
function filterCloud(source: PointCloud, accept: (index: number) => boolean): PointCloud {
  const n = Math.trunc(source.pointCount);
  let kept = 0;
  for (let i = 0; i < n; i++) if (accept(i)) kept++;
  if (kept === n) return source;
  const keep = new Uint32Array(kept);
  for (let i = 0, k = 0; i < n; i++) if (accept(i)) keep[k++] = i;
  return subsetCloud(source, keep);
}

/** A filter bound as typed: whole numbers bare, others to at most three decimals. */
function bound(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(3)));
}

/**
 * The filters that apply to `cloud`, named with their windows: the same
 * channels `buildPointFilterAccept` tests (class needs classification codes,
 * intensity needs intensity values).
 */
export function filterPhrases(cloud: PointCloud, f: Pick<PointExportFilter, 'window' | 'elevWorld'>): string[] {
  const w = f.window;
  const out: string[] = [];
  if (w.classActive && w.classMask && cloud.classification) {
    const mask = w.classMask;
    const present = new Set<number>();
    const codes = cloud.classification;
    for (let i = 0; i < codes.length; i++) present.add(codes[i]! & 0xff);
    const hidden = [...present].filter((c) => !classVisibleAt(mask, c)).sort((a, b) => a - b);
    out.push(hidden.length > 0 ? `class filter hiding class${hidden.length === 1 ? '' : 'es'} ${hidden.join(', ')}` : 'class filter');
  }
  if (w.elevActive) {
    const e = f.elevWorld;
    out.push(e ? `elevation filter ${bound(e[0])} to ${bound(e[1])}` : 'elevation filter');
  }
  if (w.intenActive && cloud.intensity) out.push(`intensity filter ${bound(w.intenMin)} to ${bound(w.intenMax)}`);
  return out;
}

/** "the a, the b and the c". */
function listed(parts: readonly string[]): string {
  const the = parts.map((p) => `the ${p}`);
  return the.length > 1 ? `${the.slice(0, -1).join(', ')} and ${the[the.length - 1]}` : the[0] ?? 'the filters';
}

/** Refusal for filters (with the clip box, when both drop points) that keep none of the scan. */
export function emptySelectionRefusal(filters: readonly string[], withClip: boolean): string {
  if (withClip) return `Between them, the clip box and ${listed(filters)} keep no points of this scan, so there is nothing to export. Change the clip box or the filters and export again.`;
  const s = filters.length > 1 ? 'hide' : 'hides';
  return `${listed(filters).replace(/^t/, 'T')} ${s} every point of this scan, so there is nothing to export. Change or reset the filters and export again.`;
}

/** Write a captured request: load the writer, hash the source, serialise. */
export async function writePointExport(
  request: PointExportRequest,
  io: {
    readonly loadExporters: typeof loadExporters;
    readonly download: (filename: string, bytes: Uint8Array, mime: string) => void;
  },
): Promise<void> {
  const m = await io.loadExporters();
  const r = request;
  // The whole scan is written from its own codes, a selection from a copy made at the click.
  const handEdited = (): boolean => (r.cloud === r.source ? handEditedOf(r.source) : r.handEdited);
  const bytes = await m.exportCloudBytesWithDigests(r.cloud, r.format, r.isGeographic, { source: r.digestSource, crs: r.crs }, r.scope, handEdited);
  const name = m.pointExportFileName(r.base, r.cloud, r.format, r.scope);
  io.download(name, bytes, 'text/plain');
  noteMemoryCopyExport(r.source, r.cloud.pointCount);
  if (r.format === 'csv') {
    const sidecar = await m.pointCsvProvenanceWithDigests(r.cloud, { source: r.digestSource, crs: r.crs }, r.scope, handEdited);
    io.download(`${name.replace(/\.csv$/, '')}.provenance.txt`, new TextEncoder().encode(sidecar), 'text/plain');
  }
}

