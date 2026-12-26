/**
 * copcTypes.ts
 *
 * Pure shared types for the COPC streaming pipeline — the metadata a preflight
 * produces, the octree node records a hierarchy parse produces, and the small
 * geometry types they need. No DOM, no three.js, no I/O.
 */

/** An octree voxel key — depth and integer cell coordinates within that depth. */
export interface VoxelKey {
  depth: number;
  x: number;
  y: number;
  z: number;
}

/** An axis-aligned box, `[minX, minY, minZ, maxX, maxY, maxZ]`. */
export type Box6 = [number, number, number, number, number, number];

/**
 * The COPC octree cube — centre and half-side. This is the *normative* octree
 * definition from the COPC `info` VLR; all node bounds derive from it (not from
 * the LAS header's tight data bounds, which depend on writer convention).
 */
export interface OctreeCube {
  center: [number, number, number];
  halfsize: number;
}

/** The COPC `info` VLR — the octree's defining parameters. */
export interface CopcInfo {
  center: [number, number, number];
  halfsize: number;
  /** Point spacing at the root node; halved per octree level. */
  spacing: number;
  /** File offset of the root hierarchy page. */
  rootHierOffset: number;
  /** Size of the root hierarchy page, in bytes (a multiple of 32). */
  rootHierSize: number;
  gpsTimeRange: [number, number];
}

/** The LAS 1.4 header facts the COPC pipeline needs. */
export interface CopcHeaderInfo {
  /** Point data record format — 6, 7, or 8 for a COPC file. */
  pointDataRecordFormat: number;
  pointRecordLength: number;
  pointCount: number;
  scale: [number, number, number];
  offset: [number, number, number];
  /** Tight data bounds minimum, `[minX, minY, minZ]`. */
  min: [number, number, number];
  /** Tight data bounds maximum, `[maxX, maxY, maxZ]`. */
  max: [number, number, number];
  /** True when the point format carries RGB (PDRF 7 or 8). */
  hasRgb: boolean;
  /** True when the point format carries GPS time (all of 6, 7, 8 do). */
  hasGpsTime: boolean;
  /**
   * CRS parsed from the LASF_Projection VLR(s) at the head
   * of the COPC file. `null` when the file carries no projection metadata
   * (rare for COPC — they're typically georeferenced surveys). Drives the
   * Scan Intelligence CRS row, the scan-report card, and the measurement
   * tool's metres-vs-feet unit conversion.
   */
  crs: import('../crs').CrsInfo | null;
  /**
   * How the file declares its GPS time, from LAS Global Encoding bit 0:
   * Adjusted Standard GPS Time when set, GPS Week Time when clear. The parser
   * always sets it; it is optional so hand-built headers may leave it out.
   */
  gpsTimeType?: 'adjusted-standard' | 'week';
  /** LAS Global Encoding bit 3: the file declares its return numbers generated rather than measured. */
  syntheticReturnNumbers?: boolean;
  /**
   * File offset of the first byte of point data (LAS header offset 96). No
   * node chunk starts before it. Optional so hand-built headers may leave it out.
   */
  pointDataOffset?: number;
  /**
   * Bit 7 of the point format byte: the header states that the point data is
   * LASzip-compressed, so every chunk has at least the size of `minLazChunkBytes`.
   */
  lazCompressed?: boolean;
}

/** The combined COPC metadata produced by the cheap preflight. */
export interface CopcMetadata {
  header: CopcHeaderInfo;
  info: CopcInfo;
}

/**
 * How a node's children relate to the points the node itself holds.
 *
 * `'add'` — the children carry ADDITIONAL points and the parent's are its own,
 * so both belong in any complete reading of the hierarchy. Every source this
 * viewer opens is additive: a COPC octree partitions the file (the LAS header
 * count is the sum of every hierarchy node's count), an EPT octree is the same
 * layout by another name, the OLV tile store settles each point at the coarsest
 * cell with room (`oocIndexer` PYRAMID PLACEMENT), and 3D Tiles refinement is
 * only served when it is ADD — `tilesetNodes` refuses a REPLACE tile that
 * refines into content, so the open fails before a node is fetched.
 *
 * `'replace'` — the children are a finer representation of the same points, so
 * the parent is redundant once they are all present.
 */
export type NodeRefinement = 'add' | 'replace';

/**
 * An immutable octree node record, as parsed from a COPC hierarchy page.
 * Runtime streaming state (loading / resident / evicted) lives on the separate
 * runtime `StreamingNode`, never here.
 */
export interface StreamingNodeRecord {
  /** Deterministic id — the string `"depth-x-y-z"`. */
  id: string;
  key: VoxelKey;
  /**
   * How deep this node sits in its source's refinement tree, root = 0.
   *
   * The scheduler throttles refinement by depth under camera velocity and
   * memory pressure, and used to read `key.depth` for it. That tied the
   * policy to an octree voxel key, which only an octree-organised source can
   * supply. Carrying the number itself lets a source that refines on some
   * other measure state its depth without inventing voxel coordinates.
   */
  depth: number;
  /**
   * Node bounds in WORLD space, derived from the COPC octree cube. Every
   * source's records use that frame: `StreamingScheduler._localBoundsFor`
   * localises a node as `bounds - source.renderOrigin`, so a record built in
   * an already-recentred frame is shifted twice and culls to nothing.
   */
  bounds: Box6;
  /** Number of points in this node's chunk. */
  pointCount: number;
  /** File offset of the LAZ-compressed chunk. */
  byteOffset: number;
  /** Compressed size of the chunk, in bytes. */
  byteSize: number;
  /** Point spacing at this node's depth. */
  spacing: number;
  /** Id of the parent node, when known. */
  parentId?: string;
  /**
   * How this node's children refine it. See {@link NodeRefinement}.
   *
   * Optional rather than required, and the omission is deliberate: EPT builds
   * its records in `render/streaming/EptOctree.ts`, outside this module's io
   * layer, so a required field could not be filled at every construction site
   * in one change. A record that omits it is read as `'add'` — the SAFE
   * direction, because treating an additive node as replacing DELETES its
   * points from an export, while treating a replacing node as additive only
   * exports a coarse sample twice. It is also the correct value for EPT, so
   * nothing is currently reading the default in place of a wrong answer.
   */
  refine?: NodeRefinement;
}

/** A reference to a child hierarchy page (an entry with `pointCount === -1`). */
export interface ChildPageRef {
  key: VoxelKey;
  /** File offset of the child page. */
  pageOffset: number;
  /** Size of the child page, in bytes. */
  pageSize: number;
}
