/**
 * profileGroundCompare.ts
 *
 * Gather the returns around one profile line and run the ground comparison on
 * them. A whole open scan is read in memory, placed as the section placed it;
 * a streamed COPC scan is read from its file. Withheld returns are left out of
 * both methods. The labels are copied and never written. The walk yields to the
 * page and can be cancelled, and the inputs are checked again after the filter.
 */
import { cloudReduction } from '../render/measure/volumeReduction';
import { DEPTH_AXIS_REFUSAL, elevationWorkflowRefusal, spatialContextFrom } from '../geo/SpatialContext';
import { alignedFlags } from '../science/withheldCounts';
import { isWithheld } from '../science/withheldPolicy';
import { ASPRS_GROUND_CLASS } from '../terrain/ground/liveDtmConstants';
import { comparisonCellMetres, COMPARISON_MARGIN_CELLS } from '../terrain/ground/groundComparisonGrid';
import { creditText, sourceCreditsOf } from '../model/sourceCredit';
import { ownerIdsOf, ownershipOf } from './measurementOwnership';
import { corridorBlocks } from './groundCompareIndex';
import { CorridorChunks, readStreamedCorridor, streamRefusal, StreamedReadError } from './groundCompareStream';
import { beginReturnsSection, coordinateMatchesRow, frameKey, openLayers, type ProfileReturnsPorts, type ProfileReturnsSnapshot } from './profileReturnsExport';
import { pauser } from './pagePause';

import type { GroundComparison } from '../render/measure/groundComparisonDisplay';
import type { GroundComparisonRequest, GroundComparisonTraces } from '../terrain/ground/groundMethodComparison';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ProfileSectionResult } from '../render/measure/profileSectionSeam';
import type { PointCloud } from '../model/PointCloud';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import type { ProfileReturnReader } from '../render/measure/profileSectionSeam';
import type { ClassificationProvenance } from '../render/measure/profileReturnsCsv';

export { compareGroundInWorker } from './groundComparisonWorkerClient';

/** A reason the comparison is not available, in words for the user. */
export class GroundCompareRefusal extends Error {
  override readonly name = 'GroundCompareRefusal';
}

/** Most returns compared at once; the filter holds them all in memory. */
const MAX_COMPARED_RETURNS = 5_000_000;
/** Most grid cells, for a long line over a sparse scan. */
const MAX_COMPARED_CELLS = 4_000_000;
/** Half-width, metres, the density that picks the cell is read from. */
const DENSITY_HALF_WIDTH_M = 10;
const SLICE_MS = 10;
/** Least time between progress lines of a file read. */
const PROGRESS_MS = 500;

const PREFIX = 'Ground comparison unavailable: ';
export const GROUND_COMPARE_REASONS = {
  empty: `${PREFIX}no returns fell inside this corridor.`,
  ept: `${PREFIX}this scan is streamed from EPT, and reading every return around a line from EPT is not supported yet. Open a COPC, LAS or LAZ file of this area to compare.`,
  tiles: `${PREFIX}this file was too large to load whole, so its points are streamed. Open a COPC copy of it, or a smaller LAS or LAZ extract, to compare.`,
  mesh: `${PREFIX}this scan is streamed as 3D Tiles, which carry no publisher ground classes to compare. Open the COPC, LAS or LAZ file it came from.`,
  beside: `${PREFIX}another scan is open beside the streamed one. Close it, then reopen the Profile Workbench.`,
  sampled: `${PREFIX}this scan is shown as a reduced sample, not every return in the file.`,
  partial: `${PREFIX}the file was not read to its end.`,
  scans: `${PREFIX}this profile spans more than one scan.`,
  closed: `${PREFIX}the scan this section was read from is no longer open and visible, or has changed.`,
  noGroundHere: `${PREFIX}the file holds no class 2 (ground) returns around this line.`,
  noGround: `${PREFIX}the file supplies no class 2 (ground) returns.`,
  derived: `${PREFIX}the classes were derived, cleared or edited in this app, or changed by an earlier OpenLiDARViewer build without a record of how, so they are not known to be the publisher's.`,
  moved: `${PREFIX}the profile line, its units or the scene changed after this section was read. Reopen the Profile Workbench.`,
  degrees: `${PREFIX}the scan's coordinates are in degrees.`,
  mercator: `${PREFIX}the scan is on a world or ocean-wide Mercator grid (Web Mercator, World Mercator), whose lengths are not ground lengths.`,
  depth: `${PREFIX}${DEPTH_AXIS_REFUSAL.charAt(0).toLowerCase()}${DEPTH_AXIS_REFUSAL.slice(1)}`,
  noVertical: `${PREFIX}the scan's frame has no valid local vertical.`,
  line: `${PREFIX}the profile line has no horizontal length.`,
  long: `${PREFIX}there are too many returns around this line. Draw a shorter profile.`,
  off: `${PREFIX}the line misses the returns around it.`,
} as const;
export type GroundCompareReason = keyof typeof GROUND_COMPARE_REASONS;

export interface GroundCompareFacts {
  /** The kinds of the sources whose returns the section accepted. */
  readonly sources: readonly ('static' | 'resident')[];
  /** Scans the profile records it was measured on. */
  readonly owners: number;
  readonly cloud: PointCloud | null;
  /** For a streamed section: the scan's own refusal, 'ok', or absent when none is open. */
  readonly stream?: 'ok' | NonNullable<ReturnType<typeof streamRefusal>>;
  readonly classes: ClassificationProvenance;
  readonly frameHeld: boolean;
  readonly geographic: boolean;
  /** Web Mercator, World Mercator or an ocean-wide Mercator grid. */
  readonly mercator: boolean;
  /** The frame's Z is not a positive-up height: a depth axis, or no local vertical. */
  readonly elevation: 'depth' | 'noVertical' | null;
  readonly lineLength: number;
}

function scanRefusal(f: GroundCompareFacts): GroundCompareReason | null {
  const streamed = f.sources.includes('resident') || (f.sources.length === 0 && f.stream !== undefined);
  if (streamed) {
    if (f.sources.includes('static')) return 'scans';
    if (f.stream === undefined) return 'closed';
    return f.stream === 'ok' ? null : f.stream;
  }
  if (f.sources.length === 0) return 'empty';
  if (f.sources.length > 1 || f.owners > 1) return 'scans';
  const c = f.cloud;
  if (!c) return 'closed';
  if (cloudReduction(c) || (c.loadStride ?? 1) > 1) return 'sampled';
  if (c.metadata?.truncation) return 'partial';
  if (f.classes === 'derived' || f.classes === 'edited' || f.classes === 'cleared' || f.classes === 'unknown') return 'derived';
  const codes = c.classification;
  if (f.classes === 'none' || !codes || codes.length !== c.pointCount || !holdsGround(codes)) return 'noGround';
  return null;
}

// The codes of a file's classes do not change without an edit, which is refused above.
const groundFound = new WeakSet<Uint8Array>();
function holdsGround(codes: Uint8Array): boolean {
  if (groundFound.has(codes)) return true;
  if (!codes.includes(ASPRS_GROUND_CLASS)) return false;
  groundFound.add(codes);
  return true;
}

/** Why a comparison cannot be made, or null. */
export function groundCompareRefusal(f: GroundCompareFacts): GroundCompareReason | null {
  const why = scanRefusal(f);
  if (why) return why;
  if (!f.frameHeld) return f.elevation ?? 'moved';
  // `geographic` is the Measure tool's horizontal refusal, which a Mercator grid sets too.
  if (f.mercator) return 'mercator';
  if (f.geographic) return 'degrees';
  if (f.elevation) return f.elevation;
  if (!(f.lineLength > 0)) return 'line';
  return null;
}

/** The section was cut along the profile's own up axis. */
function sameUp(up: readonly [number, number, number] | undefined, cut: readonly [number, number, number]): boolean {
  return !up || up[0] * cut[0] + up[1] * cut[1] + up[2] * cut[2] >= 1 - 1e-9;
}

interface GroundCompareRequest {
  readonly id: string;
  readonly section: ProfileSectionResult;
  readonly snapshot: ProfileReturnsSnapshot;
  readonly signal: AbortSignal;
  /** Runs the filter. The app passes the worker client. */
  readonly run: (request: GroundComparisonRequest, signal: AbortSignal) => Promise<GroundComparisonTraces | null>;
  /** One line about how far a read from the file has come. */
  readonly onProgress?: (text: string) => void;
  /** For tests of the bound. */
  readonly maxReturns?: number;
}

/** What a comparison reads: one section of one profile, and the circumstances it was read under. */
type GroundCompareInputs = Pick<GroundCompareRequest, 'id' | 'section' | 'snapshot'>;

// The slots a section's returns came from. A section's arrays are never written
// after it is cut, so the set is kept per slot array and its count, and the
// check that runs every few hundred milliseconds does not walk every return.
const slotsRead = new WeakMap<object, { readonly count: number; readonly slots: ReadonlySet<number> }>();
function sectionSlots(points: ProfileSectionResult['points']): ReadonlySet<number> {
  const held = slotsRead.get(points.sourceSlot);
  if (held && held.count === points.count) return held.slots;
  const slots = new Set<number>();
  for (let i = 0; i < points.count; i++) slots.add(points.sourceSlot[i]!);
  slotsRead.set(points.sourceSlot, { count: points.count, slots });
  return slots;
}

type UnitFrame = ReturnType<ReturnType<ProfileReturnsPorts['measure']>['unitFrameOf']>;
type ScanReader = Extract<ProfileReturnReader, (pointIndex: number, out: Float64Array) => boolean>;

/** What a comparison reads now: the refusal in force, or the one source it reads, checked. */
type InputsNow =
  | { readonly why: GroundCompareReason; readonly unit: UnitFrame | null }
  | { readonly why: null; readonly unit: UnitFrame | null; readonly from: 'stream'; readonly cloud: StreamingPointCloud; readonly decoder: ChunkDecoder }
  | { readonly why: null; readonly unit: UnitFrame | null; readonly from: 'scan'; readonly cloud: PointCloud; readonly codes: Uint8Array; readonly read: ScanReader };

function inputsNow(ports: ProfileReturnsPorts, r: GroundCompareInputs): InputsNow {
  const { section, snapshot } = r;
  const { points, frame } = section;
  const slots = sectionSlots(points);
  const refs = section.sources.filter((s) => slots.has(s.slot));
  const ref = refs[0];
  const measure = ports.measure();
  const m = measure.getMeasurements().find((x) => x.id === r.id);
  const unit = m ? measure.unitFrameOf(m) : null;
  const crs = ports.crs();
  const layer = ref ? openLayers(ports).get(ref.id) : undefined;
  const cloud = ref && layer && snapshot.clouds.get(ref.id) === layer.cloud ? layer.cloud : null;
  const stream = ports.streamed?.() ?? null;
  const owned = m && ownershipOf(m, { layers: [], activeViewerId: null }).kind === 'own';
  const now = ref ? beginReturnsSection(ports, r.id).classes.get(ref.id) : undefined;
  const classesNow = now?.source ?? 'unknown';
  // Any class change since the read (an edit and its Undo too) moves the epoch.
  const classesRead = ref && now && snapshot.classEpochOf?.(ref.id) === now.epoch ? snapshot.classOf(ref.id) : 'unknown';
  const context = spatialContextFrom(crs);
  const up = frame.up;
  const why = groundCompareRefusal({
    // The comparison reads the scan's file itself, whichever returns the section drew.
    sources: refs.map((s) => (s.kind === 'static' ? 'static' : 'resident')),
    owners: m ? new Set(ownerIdsOf(m)).size : 0,
    cloud,
    ...(stream ? { stream: streamRefusal(stream) ?? (stream.cloud === snapshot.stream && owned ? 'ok' as const : 'closed' as const) } : {}),
    // Labels that changed while the section was read, or since, are not the publisher's.
    classes: classesRead === classesNow ? classesRead : 'derived',
    frameHeld: snapshot.frame !== null && snapshot.frame === frameKey(ports, r.id) && sameUp(unit?.up, up),
    geographic: unit?.geographic === true,
    mercator: context.metricValidity === 'grid-only',
    elevation: elevationWorkflowRefusal(context) === DEPTH_AXIS_REFUSAL || (unit?.verticalRefused === true && context.verticalAxisDown)
      ? 'depth' : unit?.verticalRefused === true || context.kind === 'geocentric' ? 'noVertical' : null,
    lineLength: frame.horizontalLength,
  });
  if (why) return { why, unit };
  if (refs.some((s) => s.kind !== 'static') || refs.length === 0) {
    // COPC is Z-up, and the corridor is found by its plan outline.
    const flat = Math.abs(up[0]) + Math.abs(up[1]) < 1e-9 && up[2] > 0;
    if (!flat) return { why: 'moved', unit };
    // The refusal above has already turned away a stream without a decoder.
    if (!stream?.decoder) return { why: 'closed', unit };
    return { why: null, unit, from: 'stream', cloud: stream.cloud as StreamingPointCloud, decoder: stream.decoder };
  }
  // The refusal above has already turned away a missing scan and one without classes.
  const codes = cloud?.classification;
  if (!ref || !cloud || !codes) return { why: 'closed', unit };
  const read = ports.returnReaders(m ? ownerIdsOf(m) : [])('static', ref.id);
  if (typeof read === 'string') return { why: 'closed', unit };
  // The first and last return, where the section recorded them: a scan placed elsewhere since is not the one it read.
  const p = new Float64Array(3);
  const datum = snapshot.datum ?? 0;
  const still = (row: number): boolean => read(points.pointIndex[row]!, p) && coordinateMatchesRow(points, frame, datum, row, p);
  if (!(still(0) && still(points.count - 1))) return { why: 'moved', unit };
  return { why: null, unit, from: 'scan', cloud, codes, read };
}

/** Why a comparison made from these inputs no longer holds, or null. */
export function groundCompareStale(ports: ProfileReturnsPorts, r: GroundCompareInputs): string | null {
  const { why } = inputsNow(ports, r);
  return why ? GROUND_COMPARE_REASONS[why] : null;
}

/** The returns both methods read, in corridor coordinates. */
interface Gathered {
  readonly xyz: Float32Array;
  readonly publisherGround: Uint8Array;
  readonly cellSize: number;
  readonly margin: number;
  readonly withheld: number | null;
  readonly sourceRead: string | null;
}

/** Corridor rows collected without knowing their count first. */
class Rows {
  private readonly _xyz: Float32Array[] = [];
  private readonly _ground: Uint8Array[] = [];
  count = 0;
  push(at: Float64Array, ground: boolean): void {
    const k = this.count++ % ROWS_PER_PART;
    if (k === 0) {
      this._xyz.push(new Float32Array(ROWS_PER_PART * 3));
      this._ground.push(new Uint8Array(ROWS_PER_PART));
    }
    this._xyz.at(-1)!.set(at, k * 3);
    this._ground.at(-1)![k] = ground ? 1 : 0;
  }
  /** The rows in order. The parts are released as they are copied. */
  take(): { xyz: Float32Array; publisherGround: Uint8Array } {
    const xyz = new Float32Array(this.count * 3);
    const publisherGround = new Uint8Array(this.count);
    for (let at = 0; at < this.count; at += ROWS_PER_PART) {
      const n = Math.min(ROWS_PER_PART, this.count - at);
      xyz.set(this._xyz.shift()!.subarray(0, n * 3), at * 3);
      publisherGround.set(this._ground.shift()!.subarray(0, n), at);
    }
    return { xyz, publisherGround };
  }
}
const ROWS_PER_PART = 65_536;

/** The comparison, or null when cancelled. Throws {@link GroundCompareRefusal} with the reason. */
export async function compareSectionGround(ports: ProfileReturnsPorts, r: GroundCompareRequest): Promise<GroundComparison | null> {
  const refuse = (why: GroundCompareReason): never => { throw new GroundCompareRefusal(GROUND_COMPARE_REASONS[why]); };
  const { section, snapshot } = r;
  const { frame } = section;
  const inputs = inputsNow(ports, r);
  if (inputs.why) return refuse(inputs.why);
  const { unit } = inputs;
  const toMetres = ports.metresPerUnit();
  const scale = toMetres ?? 1;
  const verticalToMetres = unit?.verticalUnitInvalid ? null : unit?.verticalUnitKnown ? unit.verticalUnitToMetres ?? toMetres : toMetres;
  const { up, along, lateral, horizontalAnchor: anchor, horizontalLength: length } = frame;
  const base = frame.a[0] * up[0] + frame.a[1] * up[1] + frame.a[2] * up[2];
  const maxReturns = r.maxReturns ?? MAX_COMPARED_RETURNS;
  const near = DENSITY_HALF_WIDTH_M / scale;
  const p = new Float64Array(3);
  const local = new Float64Array(3);
  /** Set `local` to the distance along, offset and height of `p`; false outside the box or without a coordinate. */
  const inBox = (alongBy: number, offsetBy: number): boolean => {
    const h = p[0]! * up[0] + p[1]! * up[1] + p[2]! * up[2];
    const dx = p[0]! - up[0] * h - anchor[0];
    const dy = p[1]! - up[1] * h - anchor[1];
    const dz = p[2]! - up[2] * h - anchor[2];
    local[0] = dx * along[0] + dy * along[1] + dz * along[2];
    local[1] = dx * lateral[0] + dy * lateral[1] + dz * lateral[2];
    local[2] = h - base;
    return Number.isFinite(local[0]) && Number.isFinite(local[2])
      && Math.abs(local[1]!) <= offsetBy && local[0]! >= -alongBy && local[0]! <= length + alongBy;
  };
  /** The cell the density along the line calls for, and the margin the filter needs around it. */
  const gridFor = (inStrip: number): { cellSize: number; margin: number } => {
    const cellSize = comparisonCellMetres(inStrip / (length * scale * 2 * DENSITY_HALF_WIDTH_M)) / scale;
    const margin = cellSize * COMPARISON_MARGIN_CELLS;
    if (((length + 2 * margin) / cellSize) * ((2 * margin) / cellSize) > MAX_COMPARED_CELLS) return refuse('long');
    return { cellSize, margin };
  };
  const { pause, close } = pauser();
  let since = performance.now();
  /** Let the page in when a slice is spent; false when cancelled. */
  const slice = async (): Promise<boolean> => {
    if (performance.now() - since >= SLICE_MS) {
      await pause();
      since = performance.now();
    }
    return !r.signal.aborted;
  };

  const fromScan = async (scan: PointCloud, codes: Uint8Array, read: ScanReader): Promise<Gathered | null> => {
    const n = scan.pointCount;
    const flags = alignedFlags(scan.classificationFlags, n);
    const query = { scan, pointCount: n, read, pause: slice };
    /** Visit every eligible return in the box; the Withheld ones in it, or null when cancelled. */
    const walk = async (alongBy: number, offsetBy: number, visit: (i: number) => void): Promise<number | null> => {
      const blocks = await corridorBlocks(query, frame, Math.max(alongBy, offsetBy));
      if (!blocks) return null;
      let withheld = 0;
      for (const { start, end } of blocks) {
        for (let i = start; i < end; i++) {
          if (!read(i, p) || !inBox(alongBy, offsetBy)) continue;
          if (flags && isWithheld(flags[i]!)) withheld++;
          else visit(i);
        }
        if (!(await slice())) return null;
      }
      return r.signal.aborted ? null : withheld;
    };
    let inStrip = 0;
    if ((await walk(0, near, () => { inStrip++; })) === null) return null;
    const { cellSize, margin } = gridFor(inStrip);
    const rows = new Rows();
    const withheld = await walk(margin, margin, (i) => {
      if (rows.count >= maxReturns) refuse('long');
      rows.push(local, codes[i] === ASPRS_GROUND_CLASS);
    });
    if (withheld === null) return null;
    return { ...rows.take(), cellSize, margin, withheld: flags ? withheld : null, sourceRead: null };
  };

  const fromFile = async (cloud: StreamingPointCloud, decoder: ChunkDecoder): Promise<Gathered | null> => {
    let told = -Infinity;
    const chunks = new CorridorChunks(cloud.source);
    const read = (alongBy: number, offsetBy: number, what: string) => readStreamedCorridor({
      cloud, decoder, frame, chunks, along: alongBy, offset: offsetBy, maxPoints: maxReturns, signal: r.signal,
      onProgress: (q) => {
        if (performance.now() - told < PROGRESS_MS) return;
        told = performance.now();
        r.onProgress?.(q.phase === 'hierarchy'
          ? `Finding the returns ${what} in the file.`
          : `Reading the returns ${what} from the file: ${q.done} of ${q.total ?? 0} nodes.`);
      },
    });
    const each = (xyz: Float32Array, alongBy: number, offsetBy: number, visit: (i: number) => void): void => {
      for (let i = 0; i * 3 < xyz.length; i++) {
        p[0] = xyz[i * 3]!;
        p[1] = xyz[i * 3 + 1]!;
        p[2] = xyz[i * 3 + 2]!;
        if (inBox(alongBy, offsetBy)) visit(i);
      }
    };
    try {
      let inStrip = 0;
      each((await read(0, near, 'along the line')).xyz, 0, near, () => { inStrip++; });
      const { cellSize, margin } = gridFor(inStrip);
      chunks.keeping = false;
      const got = await read(margin, margin, 'around the line');
      if (!(await slice())) return null;
      const rows = new Rows();
      each(got.xyz, margin, margin, (i) => rows.push(local, got.classification[i] === ASPRS_GROUND_CLASS));
      const taken = rows.take();
      if (!taken.publisherGround.includes(1)) return refuse('noGroundHere');
      return {
        ...taken, cellSize, margin, withheld: got.withheldExcluded,
        sourceRead: `every return read from the COPC file, ${got.nodesRead} of ${got.nodesRequired} nodes`,
      };
    } catch (err) {
      if (r.signal.aborted) return null;
      if (!(err instanceof StreamedReadError)) throw err;
      if (err.tooLarge) return refuse('long');
      throw new GroundCompareRefusal(`${PREFIX}not every return around this line could be read from the file (${err.message.replace(/\.$/, '')}).${err.remedy}`);
    }
  };

  try {
    const gathered = await (inputs.from === 'stream' ? fromFile(inputs.cloud, inputs.decoder) : fromScan(inputs.cloud, inputs.codes, inputs.read));
    if (!gathered) return null;
    const { xyz, publisherGround, cellSize, margin } = gathered;
    const changed = inputsNow(ports, r).why;
    if (changed) return refuse(changed);

    const traces = await r.run({ xyz, publisherGround, lineLength: length, cellSize, horizontalUnitToMetres: scale, verticalUnitToMetres: verticalToMetres ?? 1 }, r.signal);
    if (!traces) return null;
    const late = inputsNow(ports, r).why;
    if (late) return refuse(late);
    if (traces.chainage.length === 0) return refuse('off');
    // The section's heights: the project frame plus the datum it was drawn on.
    const shift = base + (snapshot.datum ?? 0);
    const layer = inputs.cloud;
    return {
      chainage: traces.chainage,
      firstEdge: traces.firstEdge,
      lineLength: length,
      publisher: traces.publisher.map((h) => h + shift),
      olv: traces.olv.map((h) => h + shift),
      verticalToMetres,
      horizontalToMetres: toMetres,
      scanName: layer.name,
      provider: creditText(sourceCreditsOf(layer)),
      cellSize,
      aggregation: traces.aggregation,
      settings: traces.settings,
      margin,
      returns: traces.returns,
      publisherReturns: traces.publisherReturns,
      olvReturns: traces.olvReturns,
      withheldExcluded: gathered.withheld,
      ...(gathered.sourceRead ? { sourceRead: gathered.sourceRead } : {}),
    };
  } finally {
    close();
  }
}
