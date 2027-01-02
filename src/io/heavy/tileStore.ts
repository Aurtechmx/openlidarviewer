/**
 * tileStore.ts — the persistent shape of an out-of-core index.
 *
 * The indexer produces leaves and their tiles; a store makes that durable and
 * navigable. It is three things: a `manifest` (the global facts — bounds, the
 * octree root and depth, the record schema, the point and leaf counts), a
 * plaintext `hierarchy` (one line per leaf, `key count`), and the per-leaf tile
 * blobs the indexer already wrote by key. The split matters: a reader parses the
 * manifest and the hierarchy to know the whole tree, which leaves exist and how
 * many points each holds, WITHOUT reading a single tile, and pulls a tile only
 * when its points are actually wanted.
 *
 * Both text artifacts are parsed, not cast: a stored file can be edited or
 * truncated, so {@link parseTileManifest} and {@link parseHierarchy} fail closed
 * on anything that does not describe a consistent store. Pure — no I/O; the
 * caller reads and writes the blobs through a store of its choice.
 */
import { octreeGridOf, type Cube, type OctreeGrid } from './octreeGrid';
import {
  ALL_MARKS,
  readTileRecord,
  tileRecordBytes,
  TileTruncationError,
  type TilePoint,
  type TileSchema,
} from './tileRecord';
import type { OocIndex } from './oocIndexer';
import type { Truncation } from '../truncation';

/**
 * Bumped when the manifest, the hierarchy or the point record changes meaning.
 * v3 stores each point's classification flags and the marks of its missing
 * values. A v2 store is refused, since it marks neither Withheld points nor
 * missing values.
 */
export const TILE_STORE_SCHEMA_VERSION = 3;

export interface TileManifest {
  readonly schemaVersion: number;
  readonly pointCount: number;
  /**
   * The point count the source header declared. Equals {@link pointCount} for a
   * complete scan; larger when the file was physically truncated, so a consumer
   * can report declared-vs-loaded honesty rather than presenting a truncated scan
   * as a complete smaller one. Optional so a store written before this field is
   * read as complete (declared === loaded).
   */
  readonly declaredPointCount?: number;
  /** `false` when the source held fewer physical points than it declared. */
  readonly complete?: boolean;
  readonly recordBytes: number;
  readonly schema: TileSchema;
  /**
   * The world coordinate every stored position is relative to — the recentring
   * origin the LAS reader used. Tile positions are float32, so the store cannot
   * hold world coordinates directly; without this the reader would present
   * source-local numbers as world ones, which for a projected CRS is an error of
   * whole map units. A consumer adds it back to recover world coordinates.
   */
  readonly origin: [number, number, number];
  readonly bounds: { readonly min: [number, number, number]; readonly max: [number, number, number] };
  /** The octree root cube; with `depth` it rebuilds the exact grid the build used. */
  readonly root: Cube;
  readonly depth: number;
  readonly leafCount: number;
  /** What to tell the user about the file's header, as for the file loaded whole. */
  readonly loadWarning?: string;
  /**
   * The points read and the points the file holds, when its header declares too
   * few. Absent otherwise, and in a store written before this field: a file cut
   * short shows in {@link declaredPointCount}.
   */
  readonly truncation?: Truncation;
}

export interface TileStoreLeaf {
  readonly key: string;
  readonly pointCount: number;
}

/** The empty root key has no printable token, so it is written as `-`. */
const ROOT_TOKEN = '-';

/**
 * Build the manifest and hierarchy text for an index whose tiles use `schema`.
 * `origin` is the recentring origin the point source used, carried into the
 * manifest so world coordinates can be recovered from the stored float32.
 */
export function buildTileStore(
  index: OocIndex,
  schema: TileSchema,
  origin: readonly [number, number, number],
  provenance?: { readonly declaredPointCount: number; readonly complete: boolean; readonly loadWarning?: string; readonly truncation?: Truncation },
): { manifest: TileManifest; manifestJson: string; hierarchy: string } {
  if (tileRecordBytes(schema) !== index.recordBytes) {
    throw new Error(
      `tileStore: schema is ${tileRecordBytes(schema)} bytes but the index records are ${index.recordBytes}`,
    );
  }
  const manifest: TileManifest = {
    schemaVersion: TILE_STORE_SCHEMA_VERSION,
    pointCount: index.pointCount,
    // Carry declared-vs-loaded honesty when the source knows it. Default the
    // declared count to the loaded count (a complete scan) so a store built
    // without provenance reads as complete rather than unknown.
    declaredPointCount: provenance ? provenance.declaredPointCount : index.pointCount,
    complete: provenance ? provenance.complete : true,
    recordBytes: index.recordBytes,
    schema: { hasGps: schema.hasGps, hasRgb: schema.hasRgb, marks: schema.marks ?? 0 },
    origin: [origin[0], origin[1], origin[2]],
    bounds: {
      min: [index.bounds.min[0], index.bounds.min[1], index.bounds.min[2]],
      max: [index.bounds.max[0], index.bounds.max[1], index.bounds.max[2]],
    },
    root: { min: [index.grid.root.min[0], index.grid.root.min[1], index.grid.root.min[2]], size: index.grid.root.size },
    depth: index.grid.depth,
    leafCount: index.leaves.length,
    ...(provenance?.loadWarning ? { loadWarning: provenance.loadWarning } : {}),
    ...(provenance?.truncation ? { truncation: provenance.truncation } : {}),
  };
  const hierarchy =
    index.leaves.map((l) => `${l.key === '' ? ROOT_TOKEN : l.key} ${l.pointCount}`).join('\n') + '\n';
  return { manifest, manifestJson: JSON.stringify(manifest, null, 2) + '\n', hierarchy };
}

function fail(message: string): never {
  throw new Error(`tileStore: ${message}`);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${what} must be a finite number, got ${JSON.stringify(value)}`);
  return value;
}

function nonNegativeInt(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) fail(`${what} must be a non-negative integer, got ${JSON.stringify(value)}`);
  return value;
}

function triple(value: unknown, what: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) fail(`${what} must be a 3-number array`);
  return [finite(value[0], `${what}[0]`), finite(value[1], `${what}[1]`), finite(value[2], `${what}[2]`)];
}

function bool(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') fail(`${what} must be a boolean`);
  return value;
}

/** The manifest's `truncation`, which has to describe the points the store holds. */
function parseTruncation(value: unknown, pointCount: number): Truncation {
  const t = asRecord(value, 'truncation');
  const read = nonNegativeInt(t.read, 'truncation.read');
  const declared = nonNegativeInt(t.declared, 'truncation.declared');
  if (read !== pointCount) fail(`truncation.read ${read} differs from pointCount ${pointCount}`);
  if (declared <= read) fail(`truncation.declared ${declared} is not above truncation.read ${read}`);
  return {
    read,
    declared,
    ...(t.lowCount === undefined ? {} : { lowCount: bool(t.lowCount, 'truncation.lowCount') }),
    ...(t.atLeast === undefined ? {} : { atLeast: bool(t.atLeast, 'truncation.atLeast') }),
  };
}

export function parseTileManifest(input: unknown): TileManifest {
  const m = asRecord(input, 'manifest');
  if (m.schemaVersion !== TILE_STORE_SCHEMA_VERSION) {
    fail(`schema version ${JSON.stringify(m.schemaVersion)} is not ${TILE_STORE_SCHEMA_VERSION}`);
  }
  const schemaRec = asRecord(m.schema, 'schema');
  const marks = nonNegativeInt(schemaRec.marks, 'schema.marks');
  if (marks > ALL_MARKS) fail(`schema.marks ${marks} is above ${ALL_MARKS}`);
  const schema: TileSchema = { hasGps: bool(schemaRec.hasGps, 'schema.hasGps'), hasRgb: bool(schemaRec.hasRgb, 'schema.hasRgb'), marks };
  const recordBytes = nonNegativeInt(m.recordBytes, 'recordBytes');
  if (recordBytes !== tileRecordBytes(schema)) {
    fail(`recordBytes ${recordBytes} does not match the ${tileRecordBytes(schema)} the schema implies`);
  }
  const boundsRec = asRecord(m.bounds, 'bounds');
  const rootRec = asRecord(m.root, 'root');
  const pointCount = nonNegativeInt(m.pointCount, 'pointCount');
  // Optional, so a store written before these fields round-trips as complete.
  const declaredPointCount =
    m.declaredPointCount === undefined
      ? pointCount
      : nonNegativeInt(m.declaredPointCount, 'declaredPointCount');
  const complete = m.complete === undefined ? true : bool(m.complete, 'complete');
  // A truncated source has more declared than loaded; a complete one has them
  // equal. Anything else — declared below loaded, or a `complete` flag that
  // disagrees with the counts — is an inconsistent manifest, not a store to
  // trust, so refuse it here rather than let a grade read the mismatch as truth.
  if (declaredPointCount < pointCount) {
    fail(`declaredPointCount ${declaredPointCount} is below pointCount ${pointCount}`);
  }
  if (complete && declaredPointCount !== pointCount) {
    fail(
      `complete is true but declaredPointCount ${declaredPointCount} differs from pointCount ${pointCount}`,
    );
  }
  const bounds = { min: triple(boundsRec.min, 'bounds.min'), max: triple(boundsRec.max, 'bounds.max') };
  for (let a = 0; a < 3; a++) {
    if (bounds.min[a] > bounds.max[a]) {
      fail(`bounds.min[${a}] ${bounds.min[a]} exceeds bounds.max[${a}] ${bounds.max[a]}`);
    }
  }
  if (m.loadWarning !== undefined && typeof m.loadWarning !== 'string') fail('loadWarning must be text');
  const rootSize = finite(rootRec.size, 'root.size');
  if (rootSize <= 0) fail(`root.size must be positive, got ${rootSize}`);
  return {
    schemaVersion: TILE_STORE_SCHEMA_VERSION,
    pointCount,
    declaredPointCount,
    complete,
    recordBytes,
    schema,
    origin: triple(m.origin, 'origin'),
    bounds,
    root: { min: triple(rootRec.min, 'root.min'), size: rootSize },
    depth: nonNegativeInt(m.depth, 'depth'),
    leafCount: nonNegativeInt(m.leafCount, 'leafCount'),
    ...(m.loadWarning ? { loadWarning: m.loadWarning } : {}),
    ...(m.truncation === undefined ? {} : { truncation: parseTruncation(m.truncation, pointCount) }),
  };
}

/** Parse the hierarchy text into leaves, without touching any tile. */
export function parseHierarchy(text: string): TileStoreLeaf[] {
  const leaves: TileStoreLeaf[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const sep = line.lastIndexOf(' ');
    if (sep < 0) fail(`hierarchy line ${i + 1} is not "key count": ${JSON.stringify(line)}`);
    const token = line.slice(0, sep);
    const count = Number(line.slice(sep + 1));
    if (!Number.isInteger(count) || count < 0) fail(`hierarchy line ${i + 1} has a bad count: ${JSON.stringify(line)}`);
    const key = token === ROOT_TOKEN ? '' : token;
    if (key !== '' && !/^[0-7]+$/.test(key)) fail(`hierarchy line ${i + 1} has a bad key: ${JSON.stringify(token)}`);
    leaves.push({ key, pointCount: count });
  }
  return leaves;
}

/**
 * Reads a stored index. Built from the parsed manifest and hierarchy alone, it
 * knows the whole tree and every leaf's count without a tile read; tiles are
 * decoded only when {@link decodeTile} is called with their bytes.
 */
export class TileStoreReader {
  readonly manifest: TileManifest;
  readonly grid: OctreeGrid;
  private readonly countByKey: Map<string, number>;

  constructor(manifest: TileManifest, leaves: readonly TileStoreLeaf[]) {
    this.manifest = manifest;
    this.grid = octreeGridOf(manifest.root, manifest.depth);
    // Build the index by hand rather than `new Map(entries)`: a Map silently
    // keeps the last value for a duplicate key, which would collapse two nodes
    // that claim the same octant into one and quietly drop the other's points.
    // A duplicate key is a corrupt hierarchy, so refuse it. While walking, check
    // the depth and the running sum: a node deeper than the declared octree, or
    // leaves that between them claim MORE points than the manifest declares, is
    // corruption and is refused here. A sum BELOW the manifest total is not
    // refused — that is a dropped node, the tolerated hole `OlvTileOctree`
    // records as a completeness error while still offering the points it has.
    const countByKey = new Map<string, number>();
    let sum = 0;
    for (const leaf of leaves) {
      if (countByKey.has(leaf.key)) {
        fail(`hierarchy has a duplicate node key ${JSON.stringify(leaf.key)}`);
      }
      if (leaf.key.length > manifest.depth) {
        fail(
          `hierarchy node ${JSON.stringify(leaf.key)} is deeper than the declared octree depth ${manifest.depth}`,
        );
      }
      countByKey.set(leaf.key, leaf.pointCount);
      sum += leaf.pointCount;
    }
    if (sum > manifest.pointCount) {
      fail(
        `hierarchy leaf counts sum to ${sum}, more than the ${manifest.pointCount} points the manifest declares`,
      );
    }
    this.countByKey = countByKey;
  }

  get schema(): TileSchema {
    return this.manifest.schema;
  }
  get recordBytes(): number {
    return this.manifest.recordBytes;
  }

  /** Every leaf key and count, no tile read. */
  leaves(): TileStoreLeaf[] {
    return [...this.countByKey].map(([key, pointCount]) => ({ key, pointCount }));
  }

  cubeFor(key: string): Cube {
    return this.grid.cubeFor(key);
  }

  pointCountOf(key: string): number {
    return this.countByKey.get(key) ?? 0;
  }

  /**
   * Decode a leaf tile's bytes into points. Strict: the byte length must be an
   * exact multiple of the record size. Trailing bytes that do not complete a
   * record mean a truncated or corrupt tile, not a shorter valid one, so this
   * refuses rather than floor the count and silently present a broken tile as a
   * smaller good one — matching the strictness of the streaming `decodeTile`.
   */
  decodeTile(bytes: Uint8Array): TilePoint[] {
    const recordBytes = this.manifest.recordBytes;
    if (recordBytes <= 0 || bytes.byteLength % recordBytes !== 0) {
      throw new TileTruncationError(
        `tileStore: tile is ${bytes.byteLength} bytes, not a whole multiple of the ${recordBytes}-byte record; the store is truncated or corrupt`,
      );
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = bytes.byteLength / recordBytes;
    const out: TilePoint[] = [];
    for (let i = 0; i < n; i++) {
      out.push(readTileRecord(view, i * recordBytes, this.manifest.schema));
    }
    return out;
  }
}
