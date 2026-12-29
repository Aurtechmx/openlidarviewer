/**
 * Which loaded clouds a point-integration walk — volume cut/fill, profile,
 * terrain/DTM, lasso — is allowed to feed into its estimator.
 *
 * The rule matches the picker exactly: a walk integrates only the clouds the
 * user could place its vertices on, which is the visible, unlocked set. A hidden
 * layer stays off the estimate the way it is off the screen, and a locked
 * reference layer that is excluded from picking is excluded from the integration
 * too — otherwise a volume drawn while soloing one epoch would silently absorb
 * the other epoch's points behind it.
 *
 * Kept as one pure predicate so every walk shares the decision instead of each
 * re-deriving it (and drifting from `_pickDetailed`).
 */
import {
  participatesInSharedAnalysis,
  type LayerCompatibility,
} from '../model/layerCompatibility';
import { classOriginOf, producerClassesIntact, type ClassOrigin, type ClassOriginFacts } from '../model/PointCloud';
import { streamRecordOf } from '../io/previewRecord';
import type { LassoEmptyReason } from './measure/lassoVolumeCompute';

export interface IntegrableEntry {
  /** The mesh that draws this cloud; `visible` mirrors the layer toggle. */
  mesh: { visible: boolean };
  /** Locked layers are excluded from picking and measuring. */
  locked?: boolean;
  /**
   * What this layer has PROVEN about sharing the project's frame. Absent is
   * treated as `verified` so the single-scan path — which has no set to be
   * classified against — is unchanged.
   */
  compatibility?: LayerCompatibility;
  /**
   * Whether this layer was actually mounted into the shared project frame.
   *
   * Compatibility says two layers COULD share a frame; mounting is what puts
   * them there. The two came apart when multi-layer rebasing became
   * switchable — with the mount off, two `verified` layers still passed the
   * compatibility gate while sitting at their own origins, and a combined
   * estimator would have averaged points a kilometre apart as neighbours.
   * Absent counts as mounted, so callers that predate the distinction are
   * unaffected.
   */
  mounted?: boolean;
}

/**
 * Whether one entry is eligible to feed an integration walk.
 *
 * Visibility and lock decide what the user is working with; compatibility
 * decides whether the points are even in the same space. Both matter when
 * layers are merged: a visible layer in an unproven frame contributes
 * coordinates that mean something else, and an estimator cannot average
 * across that. Refusing is the honest result — a warning printed beside a
 * computed figure is not, because the figure is what leaves the building.
 *
 * This is the per-entry question, which assumes the entry would be COMBINED
 * with others. {@link integrableClouds} applies the single-layer carve-out.
 */
export function isIntegrable(entry: IntegrableEntry): boolean {
  if (!entry.mesh.visible || entry.locked) return false;
  return participatesInSharedAnalysis(entry.compatibility ?? 'verified');
}

/** The subset of `entries` an integration walk may feed to its estimator. */
export function integrableClouds<T extends IntegrableEntry>(entries: Iterable<T>): T[] {
  // Eligibility is decided in two stages, because the compatibility question
  // only exists when layers are COMBINED. First take everything the user is
  // working with — visible and unlocked. If that is a single layer, it is
  // analysed in its own frame and there is no cross-frame relationship to
  // prove; gating it made the tool refuse to measure one file because of a
  // relationship it was not using. Only when several layers would be merged
  // into one estimator does each have to have proven it shares the frame.
  const available: T[] = [];
  for (const entry of entries) {
    if (entry.mesh.visible && !entry.locked) available.push(entry);
  }
  if (available.length <= 1) return available;
  return available.filter(sharesFrame);
}

/** Whether a layer has proven the frame the layers share and is placed in it. */
export function sharesFrame(entry: IntegrableEntry): boolean {
  return participatesInSharedAnalysis(entry.compatibility ?? 'verified') && entry.mounted !== false;
}

/** Whether a layer that was added beside others still waits for its place: it is out of the frame and nothing has judged it. */
export function awaitsPlace(entry: IntegrableEntry): boolean {
  return entry.mounted === false && entry.compatibility === undefined;
}

/** Whether several layers are shown and none may be combined, so a gather over them is empty by that rule. */
export function noLayerCombines<T extends IntegrableEntry>(entries: Iterable<T>): boolean {
  const all = [...entries];
  return all.filter((e) => e.mesh.visible && !e.locked).length > 1 && integrableClouds(all).length === 0;
}

/** The figures worked out from the points under a line or an outline, and how their refusals start. */
export type WorkFigure = 'profile' | 'volume';
const NO_FIGURE: Readonly<Record<WorkFigure, string>> = { profile: 'No chart', volume: 'No cut and fill' };

/** Why a figure that names no scan is empty when several scans are shown and none can be merged; null otherwise. */
export function sharedDatumRefusal<T extends IntegrableEntry>(entries: Iterable<T>, figure: WorkFigure = 'profile'): string | null {
  if (!noLayerCombines(entries)) return null;
  return `${NO_FIGURE[figure]}: the visible scans have no proven shared vertical datum. Hide all but one, then draw the ${figure} again.`;
}

/** Why nothing is read for work that names its scans: one of them is hidden or locked, or they are not in one frame. */
export type WorkRefusal = 'hidden' | 'locked' | 'no-shared-frame';

/** What a figure of one piece of work is worked out from. */
export interface WorkReads<T> {
  /** The static layers to read. */
  readonly clouds: T[];
  /** Whether the open stream may be read; {@link streamingMayCombine} then decides beside `clouds`. */
  readonly stream: boolean;
  /** Why nothing is read, or null when something is or the frames are not the reason. */
  readonly refusal: WorkRefusal | null;
}

/** The id that work drawn on the open stream records, or null: a COPC or EPT has none. */
export const streamIdOf = (stream: unknown): string | null => streamRecordOf(stream)?.layerId ?? null;

/**
 * The clouds read for a figure drawn on the layers `on`. `idOf` gives the stable
 * id of a layer; `stream` is the open stream with its id, null when none is open.
 * No work can name a stream that has no id.
 *
 * Work that names no layer reads what {@link integrableClouds} gives. Work on
 * layers that all share the frame reads the same, without any layer outside it.
 * Work on one layer outside the frame reads that layer alone, in its own
 * frame. The points of several layers that do not all share the frame are not
 * joined. A stream is never placed in the frame, so it is read alone for its
 * own work and is left out of the work of a static layer.
 */
export function workClouds<T extends IntegrableEntry>(
  entries: Iterable<T>,
  on: readonly string[],
  idOf: (entry: T) => string | null,
  stream: { readonly id: string | null } | null = null,
): WorkReads<T> {
  const all = [...entries];
  if (on.length === 0) return { clouds: integrableClouds(all), stream: true, refusal: null };
  const nothing = (refusal: WorkRefusal | null): WorkReads<T> => ({ clouds: [], stream: false, refusal });
  const names = new Set(on);
  if (stream?.id != null && names.has(stream.id)) return names.size === 1 ? { clouds: [], stream: true, refusal: null } : nothing('no-shared-frame');
  const own: T[] = [];
  for (const name of names) {
    const open = all.filter((e) => idOf(e) === name);
    if (open.length !== 1) return nothing(null); // a scan that is not open, or an id two layers carry
    own.push(open[0]!);
  }
  const shut = own.find((e) => !e.mesh.visible || e.locked);
  const why = shut ? (shut.mesh.visible ? 'locked' : 'hidden') : null;
  if (own.every(sharesFrame)) {
    const clouds = integrableClouds(all).filter(sharesFrame);
    // With every layer in one frame and no stream, the frames are not the reason for an empty read.
    return clouds.length > 0 || (!stream && all.every(sharesFrame)) ? { clouds, stream: false, refusal: null } : nothing(why);
  }
  if (own.length > 1) return nothing('no-shared-frame');
  return why ? nothing(why) : { clouds: own, stream: false, refusal: null };
}

/**
 * The ids of the layers whose points support work drawn on the layers `on`:
 * those layers and, when they all share the frame, every other layer that
 * does. Null for work that names no layer, which every layer supports.
 * `idOf` gives the stable id of a layer.
 */
export function supportLayers<E extends IntegrableEntry>(
  clouds: ReadonlyMap<string, E>,
  on: readonly string[],
  idOf: (entry: E) => string | null,
): ReadonlySet<string> | null {
  if (on.length === 0) return null;
  const own: string[] = [], shared: string[] = [];
  let placed = true;
  for (const [id, entry] of clouds) {
    const name = idOf(entry), inFrame = sharesFrame(entry);
    if (inFrame) shared.push(id);
    if (name === null || !on.includes(name)) continue;
    own.push(id);
    placed &&= inFrame;
  }
  return new Set(placed && own.length > 0 ? shared : own);
}

/**
 * The sentence a figure keeps for a {@link WorkRefusal} it was drawn or edited
 * under; null without one. `apart` marks work drawn across scans that were not
 * in one frame: once they are, its points do not lie on them as they were picked.
 */
export function workRefusalText(figure: WorkFigure, refusal: WorkRefusal | null, apart = false): string | null {
  switch (refusal) {
    case 'hidden': return `${NO_FIGURE[figure]}: a scan this ${figure} is drawn on was hidden. Show it in Data, then draw the ${figure} again.`;
    case 'locked': return `${NO_FIGURE[figure]}: a scan this ${figure} is drawn on was locked. Unlock it in Data, then draw the ${figure} again.`;
    case 'no-shared-frame': return `${NO_FIGURE[figure]}: its points are on scans whose heights are not in one frame. Draw the ${figure} on one scan.`;
    case null: return apart ? `${NO_FIGURE[figure]}: its scans were not in one frame when it was drawn. Draw the ${figure} again.` : null;
  }
}

/**
 * Whether an open streaming source may be merged into a combined estimator.
 *
 * Streaming resident nodes used to be appended to terrain, profile, volume and
 * count walks unconditionally, so a streamed scan joined a static one with
 * nothing proved about their frames — the same defect the static gate closes,
 * in the source type it did not reach.
 *
 * `staticIntegrableCount` is how many static clouds the walk has already
 * accepted. Zero means the stream is the only source, so nothing is being
 * combined and it is analysed in its own frame, exactly as a lone static layer
 * is. Otherwise it has to have proven it shares the frame.
 */
export function streamingMayCombine(
  staticIntegrableCount: number,
  streamingCompatibility: LayerCompatibility | null,
  streamingMounted: boolean,
): boolean {
  if (streamingCompatibility === null) return false;
  // The stream alone: nothing is being combined, so there is no second origin
  // for it to disagree with.
  if (staticIntegrableCount === 0) return true;
  // Sharing a CRS is not sharing a coordinate space. Static points are local
  // to `cloud.origin` and resident streaming nodes are local to
  // `streaming.renderOrigin` — independent numbers. Two sources can agree
  // exactly on CRS and vertical datum, both classify `verified`, and still
  // have local arrays that mean places a kilometre apart. The static path
  // already demands an actual mount; this one was judged on compatibility
  // alone, so the requirement covered one source type and not the other.
  return participatesInSharedAnalysis(streamingCompatibility) && streamingMounted;
}

/** ASPRS class 2. Class 0 means "created, never classified" — not ground. */
const ASPRS_GROUND = 2;

/**
 * Whether a source classification actually classifies any point as ground.
 *
 * "Classified ground" is a claim about the FILE. The provenance flag used to
 * ask whether the viewer had ATTACHED a derived classification, so a LAS
 * carrying an array of all zeros — class 0, "created, never classified" — had
 * attached nothing, read as not-derived, and was announced as classified
 * ground while the same scan's report said `unclassified (0.0 % coverage)`.
 * An array full of zeros is the absence of a classification, not one.
 */
export function sourceClassifiesGround(cls: ArrayLike<number> | undefined | null): boolean {
  if (!cls) return false;
  for (let i = 0; i < cls.length; i++) if (cls[i] === ASPRS_GROUND) return true;
  return false;
}

/**
 * Whether `cls` gives the terrain PRODUCER ground: class 2 read from the source
 * file, as the producer delivered it. Ground the viewer derived, or set after
 * the source classes were cleared, is exploratory and never takes the
 * producer-ground path; nor do codes of unknown origin or producer classes
 * edited by hand in the viewer (`producerClassesIntact`).
 */
export function producerClassifiesGround(
  cloud: ClassOriginFacts & { readonly classificationProvenance: string },
  cls: ArrayLike<number> | undefined | null,
): boolean {
  return producerClassesIntact(cloud) && sourceClassifiesGround(cls);
}

/** What the classified sources of one terrain gather say about its ground. */
export interface GatherGround {
  /** Some source gives the producer's ground as delivered (`producerClassifiesGround`). */
  producer: boolean;
  /** Some source gives ground of another origin: derived, set after a clear, edited by hand or of unknown origin. */
  other: boolean;
}

/**
 * Adds one contributing source's classification to `ground`. A source whose
 * codes hold no class 2 (none, or all class 0) adds nothing either way.
 */
export function addGatherGround(
  ground: GatherGround,
  cloud: ClassOriginFacts & { readonly classificationProvenance: string },
  cls: ArrayLike<number> | undefined | null,
): void {
  if (!sourceClassifiesGround(cls)) return;
  if (producerClassesIntact(cloud)) ground.producer = true;
  else ground.other = true;
}

/**
 * Whether a gather's ground is not the producer's: true unless some source
 * gives producer ground and every source that classifies ground is the
 * producer's as delivered. One tile edited by hand beside an intact one makes
 * the combined ground derived.
 */
export function gatherGroundIsDerived(ground: GatherGround): boolean {
  return !ground.producer || ground.other;
}

/** One static source of a terrain gather and the classification it gives. */
export interface GatherGroundSource {
  readonly cloud: ClassOriginFacts & { readonly classificationProvenance: string };
  readonly cls?: ArrayLike<number> | null;
  /** The layer id and its class epoch when gathered, so a later edit to it can be told apart. */
  readonly id?: string;
  readonly epoch?: number;
}

/**
 * The ground facts of a gather. `clipGround`, when a clip box was on, says per
 * source whether the clip keeps any of its class 2 points; a source whose
 * ground the clip leaves out adds nothing either way.
 */
export function gatherGroundFacts(
  sources: ReadonlyArray<GatherGroundSource>,
  clipGround?: ReadonlyArray<boolean>,
): { groundIsDerived: boolean; nonProducerGround: boolean; groundFromProducer?: boolean; sourceEpochs?: Readonly<Record<string, number>> } {
  const ground: GatherGround = { producer: false, other: false };
  sources.forEach(({ cloud, cls }, i) => {
    if (!clipGround || clipGround[i]) addGatherGround(ground, cloud, cls);
  });
  // Set only when some static source gave ground, so a stream-only run leaves
  // the Analyse panel to read the active scan's own provenance.
  const counted = ground.producer || ground.other;
  return {
    groundIsDerived: gatherGroundIsDerived(ground), nonProducerGround: ground.other, ...(counted ? { groundFromProducer: !gatherGroundIsDerived(ground) } : {}),
    // Every source the run read, whether or not the clip keeps its ground: a
    // class edit can give it ground inside the clip. Unset when one has no id.
    ...(sources.every((s) => s.id !== undefined && s.epoch !== undefined)
      ? { sourceEpochs: Object.fromEntries(sources.map((s) => [s.id!, s.epoch!])) }
      : {}),
  };
}

/**
 * Where the classes of a gather came from. The viewer does not check the
 * origin of a stream's classes, so theirs is unknown. Empty when no source
 * gave any.
 */
export function gatherClassOrigin(sources: ReadonlyArray<GatherGroundSource>, streamClasses: boolean): { classOrigin?: ClassOrigin } {
  const seen = new Set<ClassOrigin>(streamClasses ? ['unknown'] : []);
  for (const { cloud, cls } of sources) {
    const origin = cls ? classOriginOf(cloud) : null;
    if (origin) seen.add(origin);
  }
  if (seen.size === 0) return {};
  if (seen.size === 1) return { classOrigin: [...seen][0]! };
  return { classOrigin: seen.has('unknown') ? 'unknown' : 'mixed' };
}

/**
 * Which classification a terrain gather may hand to a NEW analytical
 * computation. Two independent reasons to withhold an array that exists:
 *
 *   ALIGNMENT. A class array whose length does not match the point count maps
 *   codes to the wrong points, and every downstream product — bare-earth
 *   selection, contours, volumes, export provenance — is then wrong in a way
 *   nothing downstream can detect.
 *
 *   FRAME. A DERIVED classification restates physical metre thresholds in the
 *   source frame's units, so its codes only mean what they say in the frame
 *   they were derived under. Marking prior RESULTS stale does not address this:
 *   the array is an INPUT, and `terrainAnalysisRunner` captures `crsRevision`
 *   when a run STARTS, so a run begun after the frame change compares the new
 *   revision against itself and passes. Withholding the input closes it.
 *
 * Withholding is not deletion. The codes stay on the cloud for the legend, the
 * class colours and the user's editing work; the analysis proceeds as it would
 * for an unclassified scan until a re-derive under the current frame restores
 * them. A producer's classification is never withheld on frame grounds.
 */
/** The read surface this needs from a cloud. */
export interface ClassifiedSource {
  readonly classification?: ArrayLike<number>;
  readonly classificationIsDerived: boolean;
  readonly derivedClassificationFrameInvalid: boolean;
}

/**
 * The classification `cloud` may contribute to an analysis over a position
 * buffer of `positionsLength` floats (three per point), or undefined when it
 * has none, when the array is misaligned, or when derived codes belong to a
 * replaced frame.
 */
export function analysisClassification(
  cloud: ClassifiedSource,
  positionsLength: number,
): ArrayLike<number> | undefined {
  if (cloud.classificationIsDerived && cloud.derivedClassificationFrameInvalid) return undefined;
  const cls = cloud.classification;
  return cls?.length === positionsLength / 3 ? cls : undefined;
}

/**
 * The `[id, entry]` pairs a combined walk may take part in, in map order.
 *
 * Hidden and locked layers are skipped: the picker will not place a vertex on
 * one, so a lasso must not select through it either. Lives here rather than at
 * the call site so the rule and the predicate it applies stay together.
 */
export function integrableEntries<E extends IntegrableEntry>(
  clouds: ReadonlyMap<string, E>,
): Array<readonly [string, E]> {
  // Same two-stage rule as integrableClouds: a lone layer is analysed in its
  // own frame; once several are combined, each must be compatible AND mounted,
  // or an unplaced layer would be merged at the wrong offset.
  const ids = new Map<E, string>();
  for (const [id, entry] of clouds) ids.set(entry, id);
  return integrableClouds(clouds.values()).map((e) => [ids.get(e)!, e] as const);
}

/** What a lasso reads of the open scans. */
export interface LassoReads<E> {
  /** The `[id, entry]` pairs of the static layers read, in map order. */
  readonly layers: Array<readonly [string, E]>;
  /** Whether the open stream is read; it is when no static layer is. */
  readonly stream: boolean;
  /** The kind of a shown scan that is not read: a static layer if there is one, else the stream. Null when every shown scan is read. */
  readonly leftOut: 'layer' | 'stream' | null;
  /** Whether every open scan shares the frame. A stream is never placed in it. */
  readonly oneFrame: boolean;
}

/**
 * What a lasso reads when it is drawn while layer `activeId` is active. The lasso
 * belongs to the active scan: when that one is shown, unlocked and outside the frame
 * the layers share, it is read alone, in its own frame. Otherwise the layers of
 * {@link integrableEntries} are read, or with none of them the open stream.
 */
export function lassoReads<E extends IntegrableEntry>(
  clouds: ReadonlyMap<string, E>,
  activeId: string | null,
  streaming: boolean,
): LassoReads<E> {
  const active = activeId === null ? undefined : clouds.get(activeId);
  const alone = active !== undefined && active.mesh.visible && !active.locked && !sharesFrame(active);
  const layers: Array<readonly [string, E]> = alone ? [[activeId!, active]] : integrableEntries(clouds);
  const all = [...clouds.values()];
  const shown = all.filter((e) => e.mesh.visible && !e.locked).length;
  const stream = streaming && layers.length === 0;
  return {
    layers, stream,
    leftOut: shown > layers.length ? 'layer' : streaming && !stream ? 'stream' : null,
    oneFrame: !streaming && all.every(sharesFrame),
  };
}

/**
 * Why a lasso found too few points: `why` as the walk over `reads` gives it,
 * or, when there were too few, that a shown layer was left out for its frame.
 * The lasso may have been drawn over that layer.
 */
export function lassoShortfall(reads: LassoReads<unknown>, why: LassoEmptyReason): LassoEmptyReason {
  if (why !== 'too-few' || reads.leftOut !== 'layer') return why;
  return reads.layers.length > 0 || reads.stream ? 'left-out' : 'no-shared-frame';
}

/**
 * Whether a gather over `clouds` reads layer `id`: a static layer it keeps by
 * {@link integrableEntries}, or the open stream when `streaming.joins` lets it
 * join the static layers kept. An id that names neither is not held here, so
 * there is nothing to say about it and the answer is true.
 *
 * With `shown`, the answer is for the state after a fix: static layer `id`
 * shown and unlocked, and each other static layer drawn as `shown` says, its
 * lock, compatibility and mount unchanged. The stream does not change whether
 * a static layer is read, so it is left out.
 */
export function gatherReadsLayer<E extends IntegrableEntry>(
  clouds: ReadonlyMap<string, E>,
  id: string,
  streaming: { readonly id: string; joins(staticCount: number): boolean } | null,
  shown?: (layerId: string) => boolean,
): boolean {
  if (shown) {
    const after = new Map<string, IntegrableEntry>();
    for (const [k, e] of clouds) {
      const self = k === id;
      after.set(k, { mesh: { visible: self || shown(k) }, locked: !self && e.locked === true, compatibility: e.compatibility, mounted: e.mounted });
    }
    return gatherReadsLayer(after, id, null);
  }
  const kept = integrableEntries(clouds);
  if (streaming && id === streaming.id) return streaming.joins(kept.length);
  return !clouds.has(id) || kept.some(([k]) => k === id);
}
