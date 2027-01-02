/**
 * profileSectionSeam.ts
 *
 * The one place a profile reads the scene.
 *
 * Two products come off a section line. The derived series reduces the
 * corridor to one height per station; the section keeps the returns
 * themselves. They have to agree about which layers contributed, or a chart
 * and the points behind it describe different scenes. Both are served here
 * from a single eligibility decision, {@link workClouds} over the layers the
 * profile was drawn on. The volume walk uses it too.
 *
 * The host is reached only through {@link ProfileSectionSeamDeps}, a set of
 * accessor functions closing over whatever holds the layers and the resident
 * streaming nodes. Nothing here imports the viewer, the scheduler or the DOM,
 * which is what lets the whole seam run under Node against plain arrays.
 *
 * The two products read the scene differently on purpose. The derived series
 * concatenates positions, because a percentile per bin needs every candidate
 * in one buffer and the buffer is thrown away immediately. A section keeps a
 * small fraction of the returns, so it walks each source in place through
 * `readProjectXYZ` and copies nothing.
 */
import {
  sampleProfile,
  assembleProfileBuffers,
  autoCorridorWidth,
  AUTO_CORRIDOR_FRACTION,
  DEFAULT_GROUND_PERCENTILE,
  DEFAULT_PROFILE_SAMPLE_COUNT,
  dropWithheld,
  PROFILE_SERIES_METHOD_TAG,
  type ProfileSourceBuffer,
} from './profileSampler';
import {
  alignedFlags,
  withheldReadCounts,
  type WithheldReadCounts,
  type SourceReduction,
} from '../../science/withheldCounts';
import {
  resolveCorridorHalfWidth, profileCorridorAccepts, createProfileHitScratch,
  profileChainageFeedsStation, profileEndSlack, PROFILE_HIT_CHAINAGE,
} from './profileCorridor';
import type { ProfileClassificationKind, ProfileProvenanceInput } from './profileProvenance';
import { NON_GROUND_CLASSES } from '../../terrain/ground/classificationFilter';
import { cloudReduction, summariseReductions, type CloudReduction, type ReductionSource } from './volumeReduction';
import { describeSampleBasis } from './profileProvenance';
import { producerClassesEditedInViewer, type ClassOriginFacts } from '../../model/PointCloud';
import { buildProfileFrame, type ProfileFrame } from './profileGeometry';
import {
  extractProfileSectionChunks,
  type ProfileSectionSourceView,
  type ProfileSourceBounds,
} from './profileSectionExtract';
import type { ProfileSourceChannels, ProfileSectionPoints } from './profileSectionBuilder';
import type { ProfileStationReads } from './profileStationReads';
import {
  orderResidentNodes,
  streamingIsComplete,
  resolveSectionScope,
  describeSectionScope,
  SectionGeneration,
  type ProfileSectionScope,
  type ResidentNodeRef,
  type StreamingCoverage,
} from './profileSectionSnapshot';
import { integrableClouds, workClouds, type IntegrableEntry, type WorkReads, type WorkRefusal } from '../integrableClouds';
import { accumulatorOffset } from '../layerPlacement';
import type { LayerSpatialTransform } from '../../geo/ProjectSpatialFrame';
import type { ProfileChartSample, Vec3 } from './types';
import { combinedTruncationNote, type Truncation } from '../../io/truncation';
import { renderLocalPositions, type DecodedChunkPositions } from '../../model/pointFrames';
import { describeFileRead, type ProfileFileRead } from '../../science/profileFileRead';

/**
 * Where a layer's class codes came from. Cleared codes are no classes, unless
 * some were assigned by hand after. Codes of unknown origin (`unknown`: an
 * earlier build changed them) are not the producer's. Producer classes
 * edited by hand in the viewer (`edited`) are named so, as the returns CSV
 * and the report name them.
 */
function classesOrigin(c: ProfileSeamLayer['classes'], codes: ArrayLike<number>): ProfileClassificationKind {
  if (!c || c.provenance === 'none') return 'producer';
  if (c.provenance === 'unknown') return 'origin-unknown';
  if (c.provenance === 'source') return 'producer';
  if (c.provenance === 'edited') return 'edited';
  if (c.provenance !== 'cleared') return 'derived';
  for (let i = 0; i < codes.length; i++) if (codes[i] !== 1) return 'derived';
  return 'absent';
}

/**
 * A loaded cloud's class facts as the seam reads them: its provenance, with
 * source codes of unknown origin (an earlier build changed them) as
 * `unknown` and producer classes edited by hand in the viewer as `edited`
 * (`producerClassesEditedInViewer`), and its edit count.
 */
export function seamClassesOf(
  cloud: ClassOriginFacts & { readonly classificationProvenance: string },
  epoch: number,
): { readonly provenance: string; readonly epoch: number } {
  const p = cloud.classificationProvenance;
  const provenance = p === 'source' && cloud.classMark?.originUnknown === true ? 'unknown' : producerClassesEditedInViewer(cloud) ? 'edited' : p;
  return { provenance, epoch };
}

/**
 * One loaded static layer offered to the seam.
 *
 * Extends {@link IntegrableEntry} rather than restating its fields, so the
 * eligibility rule reads the same properties here that it reads at the
 * picker: a layer cannot be visible to one and hidden from the other.
 */
export interface ProfileSeamLayer extends IntegrableEntry {
  /** Stable identity recorded against every return this layer contributes. */
  readonly id: string;
  /** Interleaved source-local XYZ, or null when the layer holds no points. */
  readonly positions: Float32Array | null;
  /** Channels aligned to this layer's own point index, or null. */
  readonly channels: ProfileSourceChannels | null;
  /** Conservative project-frame bounds, or null when unknown. */
  readonly bounds: ProfileSourceBounds | null;
  /** Float64 placement into the project frame; null/absent = identity. */
  readonly placement?: LayerSpatialTransform | null;
  /** Display name for the provenance record. Absent = the id. */
  readonly displayName?: string;
  /** The cloud's class provenance (`unknown` for source codes of unknown origin, `edited` for producer classes edited by hand) and edit count, read as the section is. Absent = classes from the file. */
  readonly classes?: { readonly provenance: string; readonly epoch: number };
  /** The source file's truncation, or null / absent for a complete read. */
  readonly truncation?: Truncation | null;
  /**
   * The cloud's point counts and reduction mode, when the loader reduced it.
   * Read through `cloudReduction` so a whole cloud contributes nothing.
   */
  readonly reductionSource?: ReductionSource | null;
  /** The point data record format the layer's file declares, when it declares one. */
  readonly pointFormat?: number;
}

/** One resident streaming node offered to the seam. */
export interface ProfileSeamResidentNode {
  /** Octree key, `depth-x-y-z`. Identity comes from this, never from arrival. */
  readonly key: string;
  /** Interleaved render-local XYZ, or null. */
  readonly positions: Float32Array | null;
  readonly channels: ProfileSourceChannels | null;
}

/**
 * The host's services, as accessors.
 *
 * Every one is a thunk because the scene changes under the seam: layers are
 * added and hidden, nodes stream in and are evicted. Reading them at call
 * time is what makes a section a snapshot of the moment it was asked for
 * rather than of the moment the seam was built.
 */
export interface ProfileSectionSeamDeps {
  /** Every loaded static layer, eligible or not. The seam applies the rule. */
  layers: () => Iterable<ProfileSeamLayer>;
  /** Resident streaming nodes, in whatever order the host happens to hold. */
  residentNodes: () => Iterable<ProfileSeamResidentNode>;
  /**
   * Whether resident nodes may join `staticCount` static layers already
   * accepted. Owned by the host because it turns on what the open streaming
   * source has proven about the project frame.
   */
  streamingMayCombine: (staticCount: number) => boolean;
  /** The configured world up. Not a hardcoded Z: a Y-up scan cuts along Y. */
  worldUp: () => Vec3;
  /** Node coverage of the open streaming source, or null when none is open. */
  streamingCoverage: () => StreamingCoverage | null;
  /** What the open streaming source is recorded as. Absent = {@link STREAMING_SOURCE_ID}. */
  streamingSourceId?: () => string;
  /** The layer id that work drawn on the open streaming source records, or null when it records none. */
  streamingLayerId?: () => string | null;
  /** The point data record format the streamed source declares (COPC), or undefined (EPT). */
  streamingPointFormat?: () => number | undefined;
  /** The truncation of the open streamed file, or null / absent for a complete read. */
  streamingTruncation?: () => Truncation | null | undefined;
}

/**
 * `summary` with how many of the sources it covers, when some sources were
 * read whole: a sample statement must not read as covering every point.
 */
function withSourceMix(
  summary: SourceReduction | undefined,
  perStatic: ReadonlyArray<CloudReduction | undefined>,
  residentSources: number,
): SourceReduction | undefined {
  if (!summary) return undefined;
  const reduced = perStatic.filter((r) => r !== undefined).length;
  const total = perStatic.length + residentSources;
  return reduced < total ? { ...summary, reducedSources: reduced, totalSources: total } : summary;
}

/** What the derived sampler hands back, with the values that shaped it. */
export interface ProfileSeriesResult {
  samples: ProfileChartSample[];
  residentOnly: boolean;
  corridorWidth: number;
  groundPercentile: number;
  /** Points walked, Withheld left out, and points the percentile read. */
  withheld: WithheldReadCounts;
  /** The method tag the series was sampled under. */
  method: string;
  /** Truncation note when a source file was not read whole; absent otherwise. */
  coverageNote?: string;
  /**
   * The sources the series read, with the corridor's accepted count per
   * source, for the measurement's provenance record. The caller stamps the
   * capture time. Units are left `unknown`: the seam does not know the frame,
   * and an unknown reference defers to the declared datum downstream.
   */
  provenanceInput?: Omit<ProfileProvenanceInput, 'capturedAt'>;
}

/** User overrides for the derived series. Absent fields take the defaults. */
export interface ProfileSeriesOptions {
  corridorWidth?: number | null;
  groundPercentile?: number | null;
  sampleCount?: number | null;
  /** Read the loaded points although the corridor is held from the file. */
  loadedOnly?: boolean;
  /** The stable ids of the layers the profile was drawn on. Absent or empty: it names none. */
  on?: readonly string[];
}

/**
 * Where a source's points are read: a loaded layer, a loaded node of the
 * stream, or the returns of one node kept by a read of the file. An index
 * into a `file` source counts the kept returns, not the node's records.
 */
export type ProfileReadKind = 'static' | 'resident' | 'file';

/**
 * One corridor read from the file and held for the profile it was read for.
 * Nothing in it changes: every surface of that profile reads these returns.
 */
export interface HeldFileRead {
  readonly a: Vec3;
  readonly b: Vec3;
  /** The up axis the corridor was cut along. */
  readonly up: Vec3;
  /** Corridor half-width, in the units of the positions. */
  readonly halfWidth: number;
  readonly record: ProfileFileRead;
  /** The returns kept, by octree node. Withheld records are not among them. */
  readonly nodes: readonly (ProfileSeamResidentNode & DecodedChunkPositions)[];
  /** Chainages of the Withheld records in the corridor. Absent when they were not all noted. */
  readonly withheldChainage?: Float64Array;
  /** False once the source, its frame or the layers beside it are not the ones the read was made with. */
  readonly current: () => boolean;
}

/** Where one slot's returns came from. */
export interface ProfileSectionSourceRef {
  readonly slot: number;
  readonly kind: ProfileReadKind;
  /** Layer id, or octree key. */
  readonly id: string;
  /** A static layer's display name, when it differs from the id. */
  readonly name?: string;
  readonly pointCount: number;
  /**
   * The point data record format the source declares (a LAS or LAZ file, a
   * COPC stream), which names its class codes. Absent when it declares none.
   */
  readonly pointFormat?: number;
}

/** A raw section, with what it was read from and whether that was all of it. */
export interface ProfileSectionResult {
  readonly points: ProfileSectionPoints;
  readonly frame: ProfileFrame;
  /** Corridor half-width actually walked. */
  readonly band: number;
  readonly scope: ProfileSectionScope;
  /** The sentence a header shows for {@link scope}. */
  readonly scopeLabel: string;
  /** How the static sources were reduced, when they were. Absent for whole clouds. */
  readonly reduction?: SourceReduction;
  /**
   * True only when every contributing source carried a usable classification
   * channel, so the class exclusion could act on all of them. The same
   * question `ProfileClassPolicy.availableOnEverySource` answers for the
   * exported record, decided here by the same channel-alignment rule, so the
   * screen and the sheet cannot disagree about what shaped the heights.
   *
   * False when nothing contributed: no availability can be asserted over an
   * empty read.
   */
  readonly classificationOnEverySource: boolean;
  /** Visible, unlocked scans kept out of this section. */
  readonly leftOutScans?: number;
  /** For a profile that names its scans: why none of them was read, or null when they were. */
  readonly unread?: WorkRefusal | null;
  /** Null when the streaming source's node count is not known. */
  readonly streamingComplete: boolean | null;
  readonly sources: readonly ProfileSectionSourceRef[];
  /** What a profile record names the streaming source, when resident nodes were read. */
  readonly streamingSourceId?: string;
  /** The token this extraction ran under; -1 for an independent read. */
  readonly generation: number;
  /** True when the scan stopped early because the signal aborted. */
  readonly aborted: boolean;
  readonly skippedSlots: readonly number[];
  readonly examined: number;
  /** Points examined, Withheld left out, and points the corridor test read. */
  readonly withheld: WithheldReadCounts;
  /** The read of the file the returns came from, when they did. */
  readonly fileRead?: ProfileFileRead;
  /** What the stations were made from, when the request asked. Held in memory only. */
  readonly stationReads?: ProfileStationReads;
}

/** A section request. */
export interface ProfileSectionRequest {
  readonly a: Vec3;
  readonly b: Vec3;
  /** Corridor half-width; null/absent takes the same auto width the series does. */
  readonly corridorWidth?: number | null;
  /** The up axis to cut the corridor along: the measurement's own frame. Absent takes the scene's. */
  readonly up?: Vec3 | null;
  /** Points examined between yields. */
  readonly chunkSize?: number;
  readonly signal?: { readonly aborted: boolean };
  /**
   * An export's own read: it neither supersedes the section the workbench is
   * computing nor is superseded by it. Its result carries generation -1.
   */
  readonly independent?: boolean;
  /** Also hold what each station is made from ({@link ProfileSectionResult.stationReads}). */
  readonly stationReads?: boolean;
  /** The stable ids of the layers the profile was drawn on. Absent or empty: it names none. */
  readonly on?: readonly string[];
}

/** The seam a host wires its measure controller and section workbench to. */
export interface ProfileSectionSeam {
  /**
   * True when a streaming source is open and every known node is resident,
   * read from `streamingCoverage` through `streamingIsComplete`. This is the
   * one residency test the profile caption and the terrain analysis share.
   */
  fullyResident(): boolean;
  /**
   * Record the current residency and say whether it crossed the
   * fully-resident line (either way) since the last call. The host calls it on
   * every node change and re-samples its profiles when it returns true.
   */
  residencyChanged(): boolean;
  /** The derived height-vs-chainage series. Null when nothing is loaded. */
  sampleSeries(a: Vec3, b: Vec3, opts?: ProfileSeriesOptions): ProfileSeriesResult | null;
  /**
   * Walk the corridor for its raw returns, yielding the count examined so
   * far so a host can spread the scan across frames.
   *
   * Returns null when a newer request was made while this one ran, so a slow
   * extraction can never replace the section the user is actually looking at.
   */
  sectionChunks(req: ProfileSectionRequest): Generator<number, ProfileSectionResult | null, void>;
  /** The sources a section of work drawn on `on` would read, as one key: it changes when a layer is shown, hidden, opened or closed. */
  sourcesKey(on?: readonly string[]): string;
  /** Whether the open layer a section recorded under `id` is hidden. */
  sourceHidden(id: string): boolean;
  /** {@link sectionChunks} run to completion. */
  section(req: ProfileSectionRequest): ProfileSectionResult | null;
  /**
   * Read one source point's CURRENT project-frame coordinate, by the identity
   * a section recorded for it.
   *
   * The counterpart to {@link sectionChunks}: the section is a snapshot, this
   * is the scene now. It exists so a consumer can follow a return back to the
   * scan WITHOUT matching coordinates — a corridor's returns sit within a few
   * metres of each other, so a nearest-position lookup answers with a
   * neighbour more often than not.
   *
   * `evicted` is reserved for a streaming node that is no longer resident, the
   * one way a source routinely disappears under a section that is still on
   * screen. Everything else that yields no coordinate is `unavailable`. A
   * missing source is never reported as `linked`. `on` is the layers the
   * section's profile was drawn on.
   */
  locateReturn(ref: ProfileReturnRef, out: Float64Array, on?: readonly string[]): ProfileReturnLocation;
  /**
   * One walk of the scene, then a reader per source: the bulk form of
   * {@link locateReturn}, for a caller reading many returns of each source.
   * The buffers and placements are held for as long as the lookup is.
   */
  returnReaders(on?: readonly string[]): (kind: ProfileReadKind, id: string) => ProfileReturnReader;
  /** Hold a corridor read from the file; it replaces the one held before. */
  holdFileRead(held: HeldFileRead): void;
  /** Let the held read go. Its profile reads the loaded points again. */
  dropFileRead(): void;
  /** The held read, or null. One whose source is not current is let go here. */
  fileRead(): HeldFileRead | null;
  /** Refuse every outstanding and future extraction. Permanent. */
  abandon(): void;
}

/** One source point, addressed the way a section records it. */
export interface ProfileReturnRef {
  readonly kind: ProfileReadKind;
  /** Layer id for a static source; octree node key for the others. */
  readonly id: string;
  /** The point's index in its own source. */
  readonly pointIndex: number;
}

/** Reads one source's current project-frame coordinates, or why it cannot. */
export type ProfileReturnReader =
  | ((pointIndex: number, out: Float64Array) => boolean)
  | Exclude<ProfileReturnLocation, 'linked'>;

/** Whether a recorded return still has a live coordinate, and if not, why. */
export type ProfileReturnLocation = 'linked' | 'evicted' | 'unavailable';

/**
 * A channel is used only when its length agrees with the point count it is
 * supposed to be aligned to. A misaligned array is the absence of the
 * channel, not a channel to be read with a shifted index — the rule
 * `sampleProfile` already applies to classification, applied to the same
 * decision here so the series and the section drop the same arrays.
 */
function alignedClassification(
  channels: ProfileSourceChannels | null,
  positionLength: number,
): Uint8Array | undefined {
  const cls = channels?.classification;
  return cls?.length === positionLength / 3 ? cls : undefined;
}

/** A source view over an in-memory buffer, read in the project frame. */
function viewOf(
  slot: number,
  positions: Float32Array,
  channels: ProfileSourceChannels | null,
  bounds: ProfileSourceBounds | null,
  placement: LayerSpatialTransform | null | undefined,
): ProfileSectionSourceView {
  // The placement is resolved once, as float64, and added per read. The
  // source buffer is never written and never copied: a section over a
  // hundred returns must not cost a copy of the layer that holds them.
  const [dx, dy, dz] = accumulatorOffset(placement);
  return {
    slot,
    pointCount: positions.length / 3,
    channels,
    bounds,
    readProjectXYZ(index: number, out: Float64Array): void {
      const base = index * 3;
      out[0] = positions[base]! + dx;
      out[1] = positions[base + 1]! + dy;
      out[2] = positions[base + 2]! + dz;
    },
  };
}

/** A static layer that holds points, with the buffer already resolved. */
interface StaticSource {
  readonly layer: ProfileSeamLayer;
  readonly pos: Float32Array;
}

/** A resident node that holds points, with the buffer already resolved. */
interface ResidentSource {
  readonly node: ProfileSeamResidentNode;
  readonly pos: Float32Array;
}

/** What one pass over the scene found, shared by both products. */
interface SceneWalk {
  readonly statics: readonly StaticSource[];
  readonly residents: readonly ResidentSource[];
  /** Whether the open stream is part of the read, whatever nodes of it are loaded. */
  readonly streamed: boolean;
  /** Set when `residents` are the returns of a held read of the file. */
  readonly held?: HeldFileRead;
}

/** Stream nodes that hold points, in the fixed read order. */
function orderedNodes(nodes: Iterable<{ readonly node: ProfileSeamResidentNode; readonly pos: Float32Array | null }>): ResidentSource[] {
  // `orderResidentNodes` decides the read order from the octree key alone, so
  // its input is a bare ref. The buffer is carried back through the ref's own
  // identity rather than by re-parsing the key.
  const refs: ResidentNodeRef[] = [];
  const held = new Map<ResidentNodeRef, ResidentSource>();
  for (const { node, pos } of nodes) {
    if (!pos || pos.length === 0) continue;
    const ref: ResidentNodeRef = { key: node.key, pointCount: pos.length / 3 };
    refs.push(ref);
    held.set(ref, { node, pos });
  }
  return orderResidentNodes(refs).flatMap((ref) => held.get(ref) ?? []);
}

/** The same corridor: the same ends, the same axis, and a width that may have gone through metres and back. */
function sameCorridor(h: HeldFileRead, a: Vec3, b: Vec3, up: Vec3, halfWidth: number): boolean {
  const dot = up[0] * h.up[0] + up[1] * h.up[1] + up[2] * h.up[2];
  const len = Math.hypot(...up) * Math.hypot(...h.up);
  return h.a.every((v, i) => v === a[i]) && h.b.every((v, i) => v === b[i])
    && len > 0 && dot / len >= 1 - 1e-12 && Math.abs(halfWidth - h.halfWidth) <= h.halfWidth * 1e-9;
}

/** What a profile drawn on the layers `on` reads. The open stream is passed on only when it may be read with no static layer. */
function readsFor(deps: ProfileSectionSeamDeps, on: readonly string[]): WorkReads<ProfileSeamLayer> {
  return workClouds(deps.layers(), on, (l) => l.id, deps.streamingMayCombine(0) ? { id: deps.streamingLayerId?.() ?? null } : null);
}

/**
 * The eligible sources of a profile drawn on the layers `on`, in a fixed order.
 *
 * Static layers come from {@link workClouds}, so a hidden or locked
 * layer stays off a section the way it is off the screen and an unmounted
 * layer cannot contribute coordinates that mean somewhere else. Resident
 * nodes join only on the terms a static layer would have to meet, and are
 * ordered by {@link orderResidentNodes} so the result does not depend on the
 * order the network happened to deliver them in.
 */
function walkScene(deps: ProfileSectionSeamDeps, on: readonly string[]): SceneWalk {
  const statics: StaticSource[] = [];
  const reads = readsFor(deps, on);
  for (const layer of reads.clouds) {
    const pos = layer.positions;
    if (pos && pos.length > 0) statics.push({ layer, pos });
  }
  // The stream is judged against the static layers the walk has ALREADY
  // accepted, so it can never get in on terms a static cloud would be
  // refused on.
  if (!reads.stream || !deps.streamingMayCombine(statics.length)) return { statics, residents: [], streamed: false };
  return { statics, residents: orderedNodes(Array.from(deps.residentNodes(), (node) => ({ node, pos: node.positions }))), streamed: true };
}

/** Layer id the provenance record files every resident streaming node under. */
export const STREAMING_SOURCE_ID = 'streaming';

/** A held read's counts: the records in the corridor, the Withheld ones left out, and the returns kept. */
const heldCounts = (r: ProfileFileRead): WithheldReadCounts => withheldReadCounts(r.inCorridor, r.withheld, true);

/** Chainages of a held read's Withheld records between the line ends, or null when they were not all noted. */
function heldWithheld(held: HeldFileRead, frame: ProfileFrame): Float64Array | null {
  const slack = profileEndSlack(frame);
  return held.withheldChainage?.filter((c) => profileChainageFeedsStation(c, frame.horizontalLength, slack)) ?? null;
}

function formatInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * The provenance slot of every return that feeds a station: inside the
 * corridor and between the line ends, read from the same buffers (placement
 * applied) and the same half-width the series used. A return in an end cap
 * feeds no station, so a scan whose only returns lie there is not listed as
 * used. The class rule is the sampler's too: a return in an excluded class
 * (`NON_GROUND_CLASSES`, when a classification channel is aligned) feeds no
 * station, so it is not counted, and the total equals the station counts.
 * `corridorSlots` lists the sources with a corridor return before the class
 * rule, so a scan whose returns there are all excluded still reads as read.
 * Counts only; nothing here changes what the series samples.
 */
function corridorSlots(
  a: Vec3,
  b: Vec3,
  up: Vec3,
  halfWidth: number,
  positions: Float32Array,
  buffers: readonly ProfileSourceBuffer[],
  bufferSlots: readonly number[],
  classification?: Uint8Array,
): { count: number; sourceSlot: Uint32Array; corridorSlots: Uint32Array } {
  const frame = buildProfileFrame(a, b, up);
  const band = Math.max(0, halfWidth);
  const bandSq = band * band;
  const slack = profileEndSlack(frame);
  const out = createProfileHitScratch();
  const cls = classification?.length === positions.length / 3 ? classification : null;
  const drop = cls ? new Set<number>(NON_GROUND_CLASSES) : null;
  const slots: number[] = [];
  const inCorridor = new Set<number>();
  let off = 0;
  buffers.forEach((buf, bi) => {
    const end = off + buf.pos.length;
    for (let i = off; i + 2 < end; i += 3) {
      if (
        profileCorridorAccepts(frame, band, bandSq, positions[i]!, positions[i + 1]!, positions[i + 2]!, out)
        && profileChainageFeedsStation(out[PROFILE_HIT_CHAINAGE]!, frame.horizontalLength, slack)
      ) {
        inCorridor.add(bufferSlots[bi]!);
        if (!drop?.has(cls![i / 3]!)) slots.push(bufferSlots[bi]!);
      }
    }
    off = end;
  });
  return { count: slots.length, sourceSlot: Uint32Array.from(slots), corridorSlots: Uint32Array.from(inCorridor) };
}

export function createProfileSectionSeam(deps: ProfileSectionSeamDeps): ProfileSectionSeam {
  const generation = new SectionGeneration();
  let lastFullyResident = false;
  let holding: { held: HeldFileRead; walk: SceneWalk } | null = null;

  function fileRead(): HeldFileRead | null {
    // Another layer in the read is a scene the file's corridor does not cover.
    if (holding && (!holding.held.current() || integrableClouds(deps.layers()).length > 0)) holding = null;
    return holding?.held ?? null;
  }

  /** What a request for this corridor reads: the held returns when they are the same corridor and the work reads the stream, else the scene. */
  function walkFor(a: Vec3, b: Vec3, up: Vec3, halfWidth: number, on: readonly string[]): SceneWalk {
    const held = fileRead();
    return held && sameCorridor(held, a, b, up, halfWidth) && readsFor(deps, on).stream ? holding!.walk : walkScene(deps, on);
  }

  function fullyResident(): boolean {
    const coverage = deps.streamingCoverage();
    return coverage !== null && streamingIsComplete(coverage) === true;
  }

  function sampleSeries(
    a: Vec3,
    b: Vec3,
    opts?: ProfileSeriesOptions,
  ): ProfileSeriesResult | null {
    // Track each buffer's classification alongside it so the profile can be
    // computed over classified ground (vegetation / buildings dropped).
    const buffers: ProfileSourceBuffer[] = [];
    let total = 0;
    let streamingPoints = 0;
    let anyClass = false;
    // Withheld points are left out before the buffers are joined, as the
    // terrain gather leaves them out before it samples. A source with no
    // flags channel (a voxel-reduced display cloud, a decoder that produced
    // none) is read whole and makes the excluded count 'unknown'. The
    // full-resolution re-decode the terrain path can fall back on is not
    // used here: a profile is sampled synchronously on every commit and
    // resample, and a whole-file re-decode per line drawn is not a cost that
    // step can carry. The record says 'unknown' instead of guessing.
    let sourcePoints = 0;
    let withheldExcluded = 0;
    let everySourceFlagged = true;
    const reductions: Array<CloudReduction | undefined> = [];
    // The configured world up: a phone scan can have Y up.
    const up = deps.worldUp();
    // Absent or null fields take the defaults: a corridor of 5 % of the length,
    // the 25th percentile and 64 bins. The values used are passed back, so the
    // measurement record and the PDF and CSV provenance print them.
    const askedWidth = opts?.corridorWidth ?? autoCorridorWidth(a, b, up);
    const on = opts?.on ?? [];
    const { statics, residents, held } = opts?.loadedOnly ? walkScene(deps, on) : walkFor(a, b, up, askedWidth, on);
    const corridorWidth = held?.halfWidth ?? askedWidth;
    // Provenance slot per buffer: one per static layer, and one shared slot
    // for every resident node of the streaming source.
    const bufferSlots: number[] = [];
    let streamingClassified = residents.length > 0;
    const take = (
      raw: ProfileSourceBuffer,
      channels: ProfileSourceChannels | null,
      streaming: boolean,
    ): void => {
      const n = raw.pos.length / 3;
      sourcePoints += n;
      const flags = alignedFlags(channels?.classificationFlags, n);
      let buf = raw;
      if (flags) {
        const dropped = dropWithheld(raw, flags);
        buf = dropped.buffer;
        withheldExcluded += dropped.excluded;
      } else {
        everySourceFlagged = false;
      }
      if (buf.cls) anyClass = true;
      buffers.push(buf);
      total += buf.pos.length;
      if (streaming) streamingPoints += raw.pos.length;
    };
    for (const { layer, pos } of statics) {
      const cls = alignedClassification(layer.channels, pos.length);
      bufferSlots.push(bufferSlots.length);
      take({ pos, cls, placement: layer.placement }, layer.channels, false);
      reductions.push(layer.reductionSource ? cloudReduction(layer.reductionSource) : undefined);
    }
    for (const { node, pos } of residents) {
      const cls = alignedClassification(node.channels, pos.length);
      bufferSlots.push(statics.length);
      if (!cls) streamingClassified = false;
      take({ pos, cls }, node.channels, true);
    }
    if (total === 0) return null;
    const streamCut = residents.length > 0 ? deps.streamingTruncation?.() ?? null : null;
    const coverageNote = combinedTruncationNote([...statics.map(({ layer }) => layer.truncation), streamCut]);
    // Flatten — cheap because only the resident set is walked. The assembler
    // folds each layer's Float64 placement into the project frame as it
    // copies (identity while mounting is off = the same bytes as before).
    const { positions, classification } = assembleProfileBuffers(buffers, total, anyClass);
    const groundPercentile = opts?.groundPercentile ?? DEFAULT_GROUND_PERCENTILE;
    const sampleCount = opts?.sampleCount ?? DEFAULT_PROFILE_SAMPLE_COUNT;
    const samples = sampleProfile({
      a,
      b,
      up,
      positions,
      samples: sampleCount,
      bandWidth: corridorWidth,
      groundPercentile,
      classification,
    });
    // "Resident-only" whenever streaming bytes are in the walk and the source
    // is not fully resident: those nodes may still refine the profile as they
    // stream in, and a fully-loaded static cloud beside them does not complete
    // the streaming part (gating on `staticPoints === 0` hid the
    // caveat in mixed scenes). Once every known node is resident, the walk
    // covers the whole stream. That is the same test the terrain analysis
    // applies (`fullyResident` below).
    const withheldReduction = withSourceMix(summariseReductions(reductions), reductions, residents.length);
    return {
      samples,
      residentOnly: !held && streamingPoints > 0 && !fullyResident(),
      corridorWidth,
      groundPercentile,
      withheld: {
        ...(held ? heldCounts(held.record) : withheldReadCounts(sourcePoints, withheldExcluded, everySourceFlagged)),
        ...(withheldReduction ? { reduction: withheldReduction } : {}),
      },
      method: PROFILE_SERIES_METHOD_TAG,
      ...(coverageNote ? { coverageNote } : {}),
      provenanceInput: {
        method: PROFILE_SERIES_METHOD_TAG,
        up: [up[0], up[1], up[2]],
        sources: [
          ...statics.map(({ layer, pos }, slot) => ({
            slot,
            layerId: layer.id,
            displayName: layer.displayName ?? layer.id,
            classification:
              ((codes) => (codes === undefined ? ('absent' as const) : classesOrigin(layer.classes, codes)))(alignedClassification(layer.channels, pos.length)),
            streaming: false,
            truncation: layer.truncation ?? null,
          })),
          ...(residents.length > 0
            ? [{
                slot: statics.length,
                layerId: deps.streamingSourceId?.() ?? STREAMING_SOURCE_ID,
                displayName: held ? held.record.sourceName : `Streaming source (${formatInt(residents.length)} resident nodes)`,
                classification: streamingClassified ? ('producer' as const) : ('absent' as const),
                streaming: true,
                coverage: held ? null : deps.streamingCoverage(),
                truncation: streamCut,
              }]
            : []),
        ],
        accepted: corridorSlots(a, b, up, corridorWidth, positions, buffers, bufferSlots, classification),
        excludedClasses: anyClass ? [...NON_GROUND_CLASSES] : [],
        // A placeholder: the seam does not hold the CRS. The measure controller
        // replaces it with the scan's units when it stamps the record.
        units: { linearUnit: 'unknown', verticalReference: 'unknown', verticalMetresPerUnit: null },
        ...(withheldReduction ? { reduction: withheldReduction } : {}),
        ...(held ? { fileRead: held.record } : {}),
      },
    };
  }

  function* sectionChunks(
    req: ProfileSectionRequest,
  ): Generator<number, ProfileSectionResult | null, void> {
    const token = req.independent ? -1 : generation.next();
    const up = req.up ?? deps.worldUp();
    const frame = buildProfileFrame(req.a, req.b, up);
    const askedBand = resolveCorridorHalfWidth(
      frame.horizontalLength,
      req.corridorWidth,
      AUTO_CORRIDOR_FRACTION,
    );
    const on = req.on ?? [];
    const reads = readsFor(deps, on);
    const leftOutScans = [...deps.layers()].filter((l) => l.mesh.visible && !l.locked).length - reads.clouds.length;
    const { statics, residents, held } = walkFor(req.a, req.b, up, askedBand, on);
    const band = held?.halfWidth ?? askedBand;
    const sources: ProfileSectionSourceView[] = [];
    const refs: ProfileSectionSourceRef[] = [];
    // Tallied while the views are built, from the same `alignedClassification`
    // decision `viewOf` makes, so a channel rejected for misalignment counts as
    // absent here too rather than as classification that was never applied.
    let classifiedSources = 0;
    const reductions: Array<CloudReduction | undefined> = [];
    // A declared format names the source's class codes; EPT's -1 sentinel and an absent one do not.
    const formatOf = (f: number | undefined): { pointFormat?: number } => (f !== undefined && f >= 0 ? { pointFormat: f } : {});
    const streamFormat = residents.length > 0 ? deps.streamingPointFormat?.() : undefined;
    for (const { layer, pos } of statics) {
      reductions.push(layer.reductionSource ? cloudReduction(layer.reductionSource) : undefined);
      const slot = sources.length;
      sources.push(viewOf(slot, pos, layer.channels, layer.bounds, layer.placement));
      if (alignedClassification(layer.channels, pos.length) !== undefined) classifiedSources++;
      refs.push({ slot, kind: 'static', id: layer.id, ...(layer.displayName != null && layer.displayName !== layer.id ? { name: layer.displayName } : {}), pointCount: pos.length / 3, ...formatOf(layer.pointFormat) });
    }
    for (const { node, pos } of residents) {
      const slot = sources.length;
      // A resident node carries no placement: it is local to the streaming
      // render origin, and the terms it was admitted on are what say that
      // origin is the project's.
      sources.push(viewOf(slot, pos, node.channels, null, null));
      if (alignedClassification(node.channels, pos.length) !== undefined) classifiedSources++;
      refs.push({ slot, kind: held ? 'file' : 'resident', id: node.key, pointCount: pos.length / 3, ...formatOf(streamFormat) });
    }
    const extraction = extractProfileSectionChunks({
      frame,
      band,
      sources,
      chunkSize: req.chunkSize,
      signal: req.signal,
      ...(req.stationReads ? { stationReads: true } : {}),
    });
    let step = extraction.next();
    while (!step.done) {
      yield step.value;
      step = extraction.next();
    }
    // Checked after the walk, never before it: the point of the token is that
    // a request made WHILE this one ran wins, and only the end of the scan
    // can know whether that happened.
    if (!req.independent && !generation.accepts(token)) return null;
    const scope = held ? 'file-corridor' : resolveSectionScope({
      staticSourceCount: statics.length,
      streamingSourceCount: residents.length,
    });
    const coverage = deps.streamingCoverage();
    const complete = coverage === null ? null : streamingIsComplete(coverage);
    const reduction = withSourceMix(summariseReductions(reductions), reductions, residents.length);
    return {
      points: step.value.points,
      frame,
      band,
      scope,
      // A reduced static source is named as the sample it is, not as "the
      // full static source": the heights are read off the sample.
      scopeLabel: held ? describeFileRead(held.record) :
        reduction && scope === 'full-static-source'
          ? describeSampleBasis(reduction)
          : describeSectionScope(scope, complete),
      ...(reduction ? { reduction } : {}),
      classificationOnEverySource: sources.length > 0 && classifiedSources === sources.length,
      leftOutScans,
      ...(on.length > 0 ? { unread: reads.refusal } : {}),
      streamingComplete: complete,
      sources: refs,
      ...(residents.length > 0 ? { streamingSourceId: deps.streamingSourceId?.() ?? STREAMING_SOURCE_ID } : {}),
      generation: token,
      aborted: step.value.aborted,
      skippedSlots: step.value.skippedSlots,
      examined: step.value.examined,
      withheld: held ? heldCounts(held.record) : withheldReadCounts(
        step.value.examined,
        step.value.withheldExcluded,
        step.value.everySourceFlagged,
      ),
      ...(held ? { fileRead: held.record } : {}),
      ...(step.value.stationReads
        ? { stationReads: held ? { ...step.value.stationReads, withheld: heldWithheld(held, frame) } : step.value.stationReads }
        : {}),
    };
  }

  function sourcesKey(on: readonly string[] = []): string {
    const reads = readsFor(deps, on);
    const ids = reads.clouds.map((l) => l.id);
    const stream = reads.stream && deps.streamingMayCombine(ids.length);
    return JSON.stringify(on.length > 0 ? [ids, stream, on, reads.refusal] : [ids, stream]);
  }

  /**
   * The current coordinate of one recorded source point.
   *
   * Reads the SAME accessors an extraction reads, so a return the section
   * accepted and a marker placed on it can never come from different scenes.
   * Static layers go through {@link workClouds}, the seam's one
   * eligibility rule: a layer hidden since the section was taken is off the
   * screen, and a marker on it would point into a scan the user cannot see.
   *
   * Residency is decided by the node KEY, never by arrival order or by the
   * buffer's contents. A key no resident node carries is `evicted`; a key that
   * is still resident but holds no coordinate at that index is `unavailable`.
   */
  function locateReturn(ref: ProfileReturnRef, out: Float64Array, on?: readonly string[]): ProfileReturnLocation {
    const reader = returnReaders(on)(ref.kind, ref.id);
    if (typeof reader === 'string') return reader;
    return reader(ref.pointIndex, out) ? 'linked' : 'unavailable';
  }

  function returnReaders(on: readonly string[] = []): (kind: ProfileReadKind, id: string) => ProfileReturnReader {
    // The SAME walk an extraction runs, so a return the section accepted and a
    // marker placed on it can never come from different scenes. Static layers
    // come through `workClouds`: a layer hidden since the section was
    // taken is off the screen, and a marker on it would point into a scan the
    // user cannot see.
    const { statics, residents, streamed } = walkScene(deps, on);
    const layers = new Map<string, StaticSource>();
    for (const source of statics) if (!layers.has(source.layer.id)) layers.set(source.layer.id, source);
    const nodes = new Map<string, ResidentSource>();
    for (const source of residents) if (!nodes.has(source.node.key)) nodes.set(source.node.key, source);
    // Folded exactly once, through the same view the extraction reads, so a
    // mounted layer's mark lands where its returns were read from rather than
    // at its unplaced source position.
    const reader = (pos: Float32Array, placement: LayerSpatialTransform | null | undefined): ProfileReturnReader => {
      const view = viewOf(0, pos, null, null, placement);
      return (index, out) => {
        if (!Number.isInteger(index) || index < 0 || index * 3 + 2 >= pos.length) return false;
        view.readProjectXYZ(index, out);
        return true;
      };
    };
    const kept = new Map((fileRead() ? holding!.walk.residents : []).map((s) => [s.node.key, s]));
    return (kind, id) => {
      if (kind === 'file') {
        const node = kept.get(id);
        return node ? reader(node.pos, null) : 'unavailable';
      }
      if (kind === 'resident') {
        // Residency is decided by the node KEY, never by arrival order or by
        // what a buffer happens to hold.
        const node = nodes.get(id);
        if (node) return reader(node.pos, null);
        // A stream the host is not combining is not an eviction: the node may
        // well still be loaded, and saying it was evicted would name the wrong
        // reason for the missing mark.
        return streamed ? 'evicted' : 'unavailable';
      }
      const source = layers.get(id);
      return source ? reader(source.pos, source.layer.placement) : 'unavailable';
    };
  }

  return {
    fullyResident,
    residencyChanged() {
      const now = fullyResident();
      const changed = now !== lastFullyResident;
      lastFullyResident = now;
      return changed;
    },
    sampleSeries,
    sectionChunks,
    sourcesKey,
    sourceHidden: (id) => [...deps.layers()].some((l) => l.id === id && !l.mesh.visible),
    locateReturn,
    returnReaders,
    fileRead,
    holdFileRead(held) {
      holding = { held, walk: { statics: [], residents: orderedNodes(held.nodes.map((node) => ({ node, pos: renderLocalPositions(node) }))), streamed: true, held } };
    },
    dropFileRead() {
      holding = null;
    },
    section(req) {
      const it = sectionChunks(req);
      let step = it.next();
      while (!step.done) step = it.next();
      return step.value;
    },
    abandon() {
      generation.abandon();
    },
  };
}
