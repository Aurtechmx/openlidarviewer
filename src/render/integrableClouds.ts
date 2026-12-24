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
  return available.filter(
    (e) => participatesInSharedAnalysis(e.compatibility ?? 'verified') && e.mounted !== false,
  );
}

/** Whether several layers are shown and none may be combined, so a gather over them is empty by that rule. */
export function noLayerCombines<T extends IntegrableEntry>(entries: Iterable<T>): boolean {
  const all = [...entries];
  return all.filter((e) => e.mesh.visible && !e.locked).length > 1 && integrableClouds(all).length === 0;
}

/** Why a profile has no chart when several scans are shown and none can be merged; null otherwise. */
export function sharedDatumRefusal<T extends IntegrableEntry>(entries: Iterable<T>): string | null {
  const all = [...entries];
  const shown = all.filter((e) => e.mesh.visible && !e.locked);
  if (shown.length < 2 || integrableClouds(all).length > 0) return null;
  return 'No chart: the visible scans have no proven shared vertical datum. Hide all but one, then draw the profile again.';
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
