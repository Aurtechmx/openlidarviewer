/**
 * lassoVolumeScan.ts
 *
 * The scan a lasso volume belongs to while other scans are open: whose
 * coordinate system converts it and decides whether a volume may be claimed,
 * what the result says when a shown scan is left out, and what a result
 * waiting for Save keeps of the scans its points came from.
 *
 * `Viewer.lassoReads` says which scans are read. The live coordinate system
 * describes the active loaded scan, or a stream that is open alone. A scan it
 * does not describe is resolved on its own, as the frame of a measurement on it
 * is (`measureLayerUnits.ts`).
 */
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { CrsService } from '../geo/CrsService';
import { validateCrsForMeasurement, type CrsValidationResult } from '../geo/CrsValidation';
import { compatibilityFrameOf } from '../model/compatibilityFrame';
import type { PointCloud } from '../model/PointCloud';
import type { Vec3 } from '../render/navMath';
import type { StreamingSource } from '../render/streaming/StreamingSource';
import type { LassoVolumeReturn, Viewer } from '../render/Viewer';
import { makeStreamingCrsResolver } from './exportCrsResolver';
import { scanCrsOf } from './measurementExportFrame';
import { drawnFrom } from './sceneFollow';

/** The open scans and their coordinate systems. */
export interface LassoScans {
  readonly viewer: Pick<Viewer, 'clouds' | 'getCloud' | 'layerProjectOffset' | 'lassoReads' | 'streamingCloud'>;
  readonly crs: Pick<CrsService, 'current' | 'validation' | 'resolveFor'>;
  /** Viewer id of the active scan, or null. */
  readonly activeId: string | null;
  readonly stableIdFor: (viewerId: string) => string | null;
}

/** An open scan. The stream has no viewer id. */
interface OpenScan {
  readonly layer: PointCloud | StreamingSource;
  readonly viewerId: string | null;
}

/** A scan of a result, as it was when the shape was measured. */
interface MeasuredScan {
  readonly layer: PointCloud | StreamingSource;
  /** Its stable id, which a reload at another density keeps, or the name of the stream, which its preview has too. */
  readonly id: string | null;
  /** The origin its points are drawn from. */
  readonly base: readonly [number, number, number];
  /** What its coordinate system converts by and is told apart by. */
  readonly crsKey: string;
}

/** What a lasso result keeps of its scans until it is saved. */
export interface LassoSource {
  /** The scan the volume is recorded on, then the others its points came from. */
  readonly scans: readonly MeasuredScan[];
  /** Whether it was measured with no other scan open. */
  readonly alone: boolean;
  /** The up axis it was cut along. */
  readonly up: Vec3 | undefined;
}

/** The coordinate system a lasso is converted by, and what comes with its points. */
export interface LassoFrame {
  /** That of the scan it is read from, or null when the live one describes that scan. */
  readonly crs: ResolvedCrs | null;
  readonly verdict: CrsValidationResult;
  /** What a refused claim calls it. */
  readonly crsName: string;
  /** What a result keeps for Save, and the clause that names its scans when a shown one is left out. */
  sourceOf(out: LassoVolumeReturn): LassoSource & { readonly clause: string };
}

function openScans({ viewer }: LassoScans): OpenScan[] {
  const open: OpenScan[] = [];
  for (const viewerId of viewer.clouds()) {
    const layer = viewer.getCloud(viewerId);
    if (layer) open.push({ layer, viewerId });
  }
  if (viewer.streamingCloud) open.push({ layer: viewer.streamingCloud, viewerId: null });
  return open;
}

/** The coordinate system of `scan` and what it allows; `own` when the live one describes another scan. */
function crsOf(s: LassoScans, open: readonly OpenScan[], scan: OpenScan | undefined): { crs: ResolvedCrs | null; verdict: CrsValidationResult; own: boolean } {
  const stream = s.viewer.streamingCloud;
  if (!scan || open.length === 1 || (scan.viewerId !== null && scan.viewerId === s.activeId)) return { crs: s.crs.current(), verdict: s.crs.validation(), own: false };
  const crs = scan.viewerId === null ? makeStreamingCrsResolver(() => stream, s.crs)().resolved ?? null : scanCrsOf(s.crs, scan.layer as PointCloud);
  return { crs, verdict: validateCrsForMeasurement(crs), own: true };
}

const crsKeyOf = (crs: ResolvedCrs | null): string =>
  JSON.stringify([crs?.kind, crs?.linearUnitToMetres, crs?.verticalUnitToMetres, compatibilityFrameOf(crs)]);

const idOf = (s: LassoScans, scan: OpenScan): string | null =>
  scan.viewerId === null ? scan.layer.name : s.stableIdFor(scan.viewerId);

const baseOf = (s: LassoScans, scan: OpenScan): MeasuredScan['base'] =>
  scan.viewerId === null ? (scan.layer as StreamingSource).renderOrigin : drawnFrom(s.viewer, scan.viewerId) ?? [0, 0, 0];

/** `a.las`, `a.las and b.las`, or `a.las and 2 others`. */
const named = ([first, ...rest]: readonly string[]): string =>
  rest.length === 0 ? first! : `${first} and ${rest.length === 1 ? rest[0] : `${rest.length} others`}`;

/**
 * The frame of a lasso drawn over the open scans `s`. The active scan gives it
 * when it is read, or when every open scan shares one frame; else the first
 * scan read does. A saved volume is recorded on one of the scans its points
 * came from: the active scan when it is among them, else the first.
 */
export function lassoFrame(s: LassoScans): LassoFrame {
  const reads = s.viewer.lassoReads(s.activeId);
  const open = openScans(s);
  const active = open.find((o) => o.viewerId !== null && o.viewerId === s.activeId);
  const first = (of: readonly OpenScan[]): OpenScan | undefined => (active && of.includes(active) ? active : of[0]);
  const read = new Set(reads.layers.map(([id]) => id));
  const from = active && reads.oneFrame ? active : first(open.filter((o) => (o.viewerId === null ? reads.stream : read.has(o.viewerId))));
  const { crs, verdict, own } = crsOf(s, open, from);
  return {
    crs: own ? crs : null, verdict, crsName: own ? `the CRS of ${from!.layer.name}` : 'this CRS',
    sourceOf(out) {
      const { streamingContributed, up } = out.stockpileInputs.options;
      const gave = open.filter((o) => (o.viewerId === null ? streamingContributed === true : (out.selectionByCloudId.get(o.viewerId)?.length ?? 0) > 0));
      const on = first(gave);
      const scans = on ? [on, ...gave.filter((o) => o !== on)] : [];
      return {
        scans: scans.map((o) => ({ layer: o.layer, id: idOf(s, o), base: baseOf(s, o), crsKey: crsKeyOf(crsOf(s, open, o).crs) })),
        alone: open.length === 1, up,
        clause: reads.leftOut && gave.length > 0 ? ` · from ${named(gave.map((o) => o.layer.name))} only` : '',
      };
    },
  };
}

/**
 * Where a waiting result may be saved: on `layer`, the open scan it is
 * recorded on, or nowhere when `refusal` says why. The saved figure is placed
 * and converted by its scans, so one that was closed, moved or given another
 * coordinate system since the shape was measured refuses it. A result measured
 * and saved with no other scan open follows the coordinate system of its scan.
 */
export function lassoSaveTarget(s: LassoScans, held: LassoSource): { readonly layer: PointCloud | StreamingSource | undefined; readonly refusal?: string } {
  const open = openScans(s);
  const dropped = (name: string, what: string) => ({ layer: undefined, refusal: `Lasso volume not saved: ${name} was ${what} since it was measured. Draw the shape again.` });
  const now = held.scans.map((h) => open.find((o) => o.layer === h.layer || (h.id !== null && idOf(s, o) === h.id)));
  const shut = held.scans.find((_, i) => !now[i]);
  if (shut) return dropped(shut.layer.name, 'closed');
  const { verdict } = crsOf(s, open, now[0]);
  if (!verdict.canSaveMeasurement) return { layer: undefined, refusal: `Can't save volume: ${verdict.reason} ${verdict.suggestion}` };
  for (const [i, h] of held.scans.entries()) {
    const scan = now[i]!, base = baseOf(s, scan);
    if (!(held.alone && open.length === 1) && crsKeyOf(crsOf(s, open, scan).crs) !== h.crsKey) return dropped(h.layer.name, 'given another coordinate system');
    if (h.base.some((c, k) => Math.abs(c - base[k]!) > 1e-6)) return dropped(h.layer.name, 'moved');
  }
  return { layer: now[0]?.layer };
}
