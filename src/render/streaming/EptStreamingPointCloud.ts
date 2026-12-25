/**
 * EptStreamingPointCloud.ts
 *
 * The EPT analogue of `StreamingPointCloud`. Implements the format-
 * agnostic {@link StreamingSource} interface (`kind: 'ept'`) so the
 * scheduler, renderer, picking path, and Viewer can stream EPT datasets
 * exactly like COPC ones — no code path in those modules needs to know
 * which format it's working with.
 *
 * Construction is async via `open(...)`:
 *   1. The caller fetches `ept.json`, parses + validates it.
 *   2. Calls `EptStreamingPointCloud.open(meta, baseUrl, name, ...)`.
 *   3. The constructor:
 *      • picks a render origin from the EPT cube centre (Float64-stable)
 *      • builds an EptOctree and loads its full hierarchy (cheap — only
 *        the per-node index, not the point data; same cost profile as
 *        the COPC loader)
 *      • returns a ready-to-stream cloud.
 *
 * Tile-data fetches happen on demand through `readNodeChunk`, which the
 * scheduler calls for every wanted node. The HTTP layer is injected as
 * a `TileFetcher` callback so the class stays unit-testable in Node
 * without a live network stack.
 *
 * Supports both `dataType: binary` and `dataType: laszip` end-to-end. The
 * `laszip` branch reuses the cached laz-perf WASM module shared with the
 * COPC path; each EPT laszip tile is a complete LAZ file with its own LAS
 * header (not a raw COPC chunk), and `EptChunkDecoder` dispatches on the
 * source's `dataType` to the right decoder.
 *
 * Pure of three.js; async only through the injected fetchers.
 */

import type {
  Box6,
  StreamingNodeRecord,
} from '../../io/copc/copcTypes';
import type {
  ChunkDecodeMetadata,
  DecodedChunk,
} from '../../io/copc/copcChunkDecode';
import type { NodeCounts } from './StreamingNodeStore';
import type {
  HierarchyPageGaps,
  StreamingColorMode,
  StreamingSource,
  StreamingSourceKind,
} from './StreamingSource';
import type { EptDataType, EptKey, EptMetadata } from '../../io/ept/eptTypes';
import { eptStringToKey } from '../../io/ept/eptTypes';
import { eptHierarchyUrl, eptTileUrl } from '../../io/ept/eptUrls';
import { fingerprintParts } from '../../io/sourceFingerprint';
import { indexOverLimit, noReadablePoints } from '../../io/noReadablePoints';
import { canonicalJson } from '../../canonicalHash';
import { decodeEptBinaryTile, eptFlagLayoutNotes } from '../../io/ept/eptBinaryDecode';
import { EptOctree } from './EptOctree';
import { MAX_HIERARCHY_NODES } from './StreamingOctree';
import { nextStreamingScanId } from './streamingScanId';
import type { CrsInfo } from '../../io/crs';
import type { SourceFloat32Step } from '../../model/PointCloud';
import { float32Spacing } from '../../geo/inMemoryPrecision';
import { resolveEptCrs } from './eptCrs';
import { withMercatorScale } from '../../geo/mercatorScale';
import { createTranslatedFrame, type SpatialFrame } from '../../geo/frame/spatialFrame';

/**
 * Hierarchy files to load before a streaming EPT scan attaches. The root file
 * alone carries the shallow LODs that span the whole extent, so a small budget
 * is already a full coarse octree; the deeper sub-files load in the background.
 * Kept low so a billion-point dataset paints in a second or two rather than
 * fetching thousands of files first. A dataset whose entire hierarchy fits under
 * this attaches complete, exactly as the old full-load did.
 */
const FIRST_PAINT_HIERARCHY_FILES = 24;

/** The injected HTTP layer — fetch a URL and return its bytes / text. */
export interface EptTransport {
  fetchText: (url: string, signal?: AbortSignal) => Promise<string>;
  fetchBytes: (url: string, signal?: AbortSignal) => Promise<ArrayBuffer>;
}

/**
 * Pick a stable render origin from the EPT cube centre. The COPC version
 * floors the cube centre; we do the same so the precision contract is
 * identical between formats.
 */
function pickRenderOriginFromCube(cube: Box6): [number, number, number] {
  const cx = (cube[0] + cube[3]) / 2;
  const cy = (cube[1] + cube[4]) / 2;
  const cz = (cube[2] + cube[5]) / 2;
  return [Math.floor(cx), Math.floor(cy), Math.floor(cz)];
}

/**
 * Fan two abort signals into one: the returned signal aborts when EITHER input
 * aborts, carrying the tripping signal's reason. `a` is the optional per-load
 * signal; `b` is the always-present session lifetime. Kept local so this module
 * stays free of the app layer's `linkAbortSignals`. If neither ever aborts the
 * two `once` listeners live as long as the session — bounded to one instance.
 */
function composeAbort(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  if (!a) return b;
  const child = new AbortController();
  const tripA = (): void => child.abort(a.reason);
  const tripB = (): void => child.abort(b.reason);
  if (a.aborted) child.abort(a.reason);
  else if (b.aborted) child.abort(b.reason);
  else {
    a.addEventListener('abort', tripA, { once: true });
    b.addEventListener('abort', tripB, { once: true });
  }
  return child.signal;
}

export class EptStreamingPointCloud implements StreamingSource {
  /** Stable shell id for this streaming session; see {@link nextStreamingScanId}. */
  readonly id: string = nextStreamingScanId();
  readonly kind: StreamingSourceKind = 'ept';
  /** An EPT dataset holds no OpenLiDARViewer declaration of how its classes arose. */
  readonly classOrigin = null;
  readonly name: string;
  readonly renderOrigin: [number, number, number];
  /**
   * The source-to-render conversion. A recentring with no rotation: this format
   * is LAS-derived and Z-up, so render up is the source's own +Z.
   */
  readonly frame: SpatialFrame;

  readonly octree: EptOctree;
  readonly metadata: EptMetadata;
  /**
   * Content fingerprint of the manifest and root hierarchy document this open
   * read (`olvsrc1-ept:`), or null when either was unavailable.
   */
  sourceDigest: string | null = null;
  /** Dataset base URL — every tile + hierarchy URL builds from this. */
  readonly baseUrl: string;
  /**
   * Auth query string (e.g. `?token=…`) carried from the manifest URL and
   * re-attached to every derived hierarchy + tile request, so a signed EPT
   * dataset (Azure SAS / CDN token / prefix-scoped credential) keeps its
   * credential past the manifest fetch. `''` for an unsigned dataset.
   */
  private readonly _search: string;
  private readonly _transport: EptTransport;
  /**
   * Session-lifetime abort. Its signal composes into the background hierarchy
   * deepening so {@link close} — which `disposeStreamingSession` calls when the
   * scan is replaced or dismissed — stops the deepening. Without it the
   * fire-and-forget `continueHierarchy` kept fetching thousands of hierarchy
   * files for a scan the user had already navigated away from, on the per-load
   * controller that is never aborted once the load succeeds.
   */
  private readonly _lifetime = new AbortController();
  /** Dataset-level RGB bit-depth: `false` once a decoded tile proved 16-bit
   *  colour (see {@link noteDecodedRgbDepth}), otherwise undefined. */
  private _rgbEightBit: boolean | undefined;

  private constructor(
    metadata: EptMetadata,
    baseUrl: string,
    name: string,
    renderOrigin: [number, number, number],
    octree: EptOctree,
    transport: EptTransport,
    search: string,
  ) {
    this.metadata = metadata;
    this.baseUrl = baseUrl;
    this.name = name;
    this.renderOrigin = renderOrigin;
    this.frame = createTranslatedFrame(renderOrigin);
    this.octree = octree;
    this._transport = transport;
    this._search = search;
  }

  /**
   * Open an EPT cloud against an already-parsed manifest + a base URL.
   * Loads the full hierarchy (index only, never point data) before
   * returning so the scheduler can start streaming immediately.
   */
  static async open(
    metadata: EptMetadata,
    baseUrl: string,
    name: string,
    transport: EptTransport,
    signal?: AbortSignal,
    search = '',
    onNotice?: (message: string) => void,
  ): Promise<EptStreamingPointCloud> {
    const renderOrigin = pickRenderOriginFromCube(metadata.bounds.cubic as Box6);
    // The root hierarchy document is kept for the source fingerprint.
    let rootHierarchy: string | null = null;
    const fetcher = async (key: EptKey, s?: AbortSignal): Promise<string> => {
      const text = await transport.fetchText(eptHierarchyUrl(baseUrl, key, search), s);
      if (key.d === 0 && rootHierarchy === null) rootHierarchy = text;
      return text;
    };
    const octree = new EptOctree(metadata, fetcher, { onNotice });
    // Load only enough hierarchy to render coarse geometry, then attach — a
    // multi-billion-point EPT links to thousands of sub-files, and waiting for
    // all of them looked like a hang. The root file alone spans the whole extent
    // at shallow LOD, so a small first-paint budget is a full coarse octree; the
    // rest deepen in the background and the scheduler refines as they arrive. A
    // small dataset whose hierarchy fits the budget finishes here, unchanged.
    await octree.loadInitialHierarchy(FIRST_PAINT_HIERARCHY_FILES, signal);
    // Files that hold only links name no tile yet: follow them until one does.
    let files = FIRST_PAINT_HIERARCHY_FILES;
    while (octree.nodes().length === 0 && !octree.fullyLoaded) {
      files *= 2;
      await octree.loadInitialHierarchy(files, signal);
    }
    signal?.throwIfAborted();
    // The octree records a file that failed and carries on, so a walk with no
    // tile in it also ends here. That is a refused open, not an empty scan.
    if (octree.nodes().length === 0) {
      if (octree.readFailure !== undefined) {
        throw new Error(`unable to open EPT hierarchy: no nodes loaded from the root index (${octree.readFailure})`);
      }
      if (octree.capNotice !== undefined) throw indexOverLimit(name, MAX_HIERARCHY_NODES);
      throw noReadablePoints(name, metadata.points, metadata.points === 0 && octree.errors.length === 0);
    }
    const cloud = new EptStreamingPointCloud(
      metadata, baseUrl, name, renderOrigin, octree, transport, search,
    );
    if (rootHierarchy !== null) {
      const enc = new TextEncoder();
      const manifest = enc.encode(canonicalJson(metadata));
      const root = enc.encode(rootHierarchy);
      cloud.sourceDigest = await fingerprintParts('ept', manifest.byteLength + root.byteLength, [manifest, root]);
    }
    cloud._onNotice = onNotice;
    // A flag layout the decoder cannot read is said before any return is used.
    if (metadata.dataType === 'binary') for (const note of eptFlagLayoutNotes(metadata.schema)) cloud._notify(note);
    if (!octree.fullyLoaded) {
      // Fire-and-forget: the coarse cloud already renders, so a failed or
      // aborted deepening just leaves the scheduler fewer deep nodes to choose.
      // Compose the load signal with the cloud's lifetime signal so the
      // deepening stops on EITHER a load cancel OR close() — otherwise it runs
      // to completion for a scan the user has already closed or replaced.
      void octree.continueHierarchy(composeAbort(signal, cloud._lifetime.signal)).catch(() => {});
    }
    return cloud;
  }

  // ── StreamingSource surface ─────────────────────────────────────────────

  get sourcePointCount(): number {
    return this.metadata.points;
  }

  get residentPointCount(): number {
    return this.octree.store.residentPointCount;
  }

  counts(): NodeCounts {
    return this.octree.store.counts();
  }

  /** {@link StreamingSource.hierarchyPageGaps} */
  hierarchyPageGaps(): HierarchyPageGaps {
    return this.octree.pageGaps();
  }

  /** {@link StreamingSource.retryHierarchyPages} */
  async retryHierarchyPages(): Promise<void> {
    // Only a close aborts it, and then nothing shows the outcome.
    await this.octree.retryMissingPages(this._lifetime.signal).catch(() => {});
  }

  maxDepth(): number {
    let depth = 0;
    for (const node of this.octree.nodes()) {
      if (node.record.key.depth > depth) depth = node.record.key.depth;
    }
    return depth;
  }

  /**
   * format-aware default colour mode. RGB if the schema carries
   * Red / Green / Blue attributes; elevation otherwise. Mirrors the
   * COPC implementation's contract.
   */
  defaultColorMode(): StreamingColorMode {
    return this._hasRgb() ? 'rgb' : 'elevation';
  }

  /**
   * colour modes the EPT cloud can drive. Inspects the schema:
   * RGB requires Red/Green/Blue, Intensity needs Intensity, Classification
   * needs Classification. Elevation is always available (always have X/Y/Z).
   */
  availableColorModes(): readonly StreamingColorMode[] {
    const out: StreamingColorMode[] = [];
    if (this._hasRgb()) out.push('rgb');
    if (this._schemaHas('Intensity')) out.push('intensity');
    out.push('elevation');
    if (this._schemaHas('Classification')) out.push('classification');
    return out;
  }

  /**
   * Whether the tiles carry GPS time, from the `ept.json` schema — the same
   * declaration {@link availableColorModes} reads for every other channel.
   *
   * X, Y and Z are the only dimensions an EPT must declare, so a pyramid that
   * names no `GpsTime` has none. The answer covers both `dataType`s: the schema
   * describes the point layout the writer produced, so a laszip pyramid whose
   * tiles are PDRF 0 or 2 declares no `GpsTime` either. This is metadata, not a
   * decode, so it is available before the first tile lands, which is when the
   * export panel has to decide what to offer.
   */
  hasGpsTime(): boolean {
    return this._schemaHas('GpsTime');
  }

  /**
   * the CRS extracted from `ept.json`'s `srs` object. Prefers the WKT (richest),
   * then falls back to the authority codes (`horizontal` / `vertical`). When the
   * WKT carries no vertical datum but the codes name one, the vertical datum is
   * merged in — so a streamed dataset surfaces its height datum exactly like an
   * uploaded file. Parsed lazily and cached. Returns `null` for EPTs without a
   * recoverable SRS (raw drone exports often skip it).
   */
  crs(): CrsInfo | null {
    if (this._crsCached !== undefined) return this._crsCached;
    const crs = resolveEptCrs(this.metadata);
    const extent = this.metadata.bounds.conforming;
    this._crsCached = crs && withMercatorScale(crs, extent[1], extent[4]);
    return this._crsCached;
  }

  private _crsCached: CrsInfo | null | undefined = undefined;

  private _hasRgb(): boolean {
    return (
      this._schemaHas('Red') &&
      this._schemaHas('Green') &&
      this._schemaHas('Blue')
    );
  }

  private _schemaHas(name: string): boolean {
    return this.metadata.schema.some((f) => f.name === name);
  }

  /** The step of X, Y and Z where binary tiles declare them as 4-byte floats, at the dataset's declared extent. */
  get sourceFloat32(): SourceFloat32Step | undefined {
    if (this.metadata.dataType !== 'binary') return undefined;
    const b = this.metadata.bounds.conforming;
    const fields = ['X', 'Y', 'Z'].map((n) => this.metadata.schema.find((f) => f.name === n));
    const float = fields.map((f) => f?.type === 'float' && f.size === 4);
    if (!float.some(Boolean)) return undefined;
    const scale = fields.map((f) => f?.scale ?? 1), zero = fields.map((f) => f?.offset ?? 0);
    const step = [0, 1, 2].map((a) => float[a]
      ? float32Spacing(Math.max(Math.abs(b[a] - zero[a]), Math.abs(b[a + 3] - zero[a])) / scale[a]) * scale[a]
      : 0) as [number, number, number];
    return scale.every((s, a) => s === 1 || !float[a]) ? { step, zero: [zero[0], zero[1], zero[2]] } : { step };
  }

  /** Local-space cube bounds for camera framing. */
  localBounds(): Box6 {
    const c = this.metadata.bounds.cubic;
    const [rx, ry, rz] = this.renderOrigin;
    return [
      c[0] - rx, c[1] - ry, c[2] - rz,
      c[3] - rx, c[4] - ry, c[5] - rz,
    ];
  }

  /** The tight data AABB (EPT `bounds.conforming`), origin-shifted into local space. */
  dataBounds(): Box6 {
    const c = this.metadata.bounds.conforming;
    const [rx, ry, rz] = this.renderOrigin;
    return [
      c[0] - rx, c[1] - ry, c[2] - rz,
      c[3] - rx, c[4] - ry, c[5] - rz,
    ];
  }

  /**
   * Fetch the tile bytes for one node. The node record's `id` IS the
   * EPT address string `"D-X-Y-Z"`, so we can rebuild the key + URL.
   */
  readNodeChunk(
    record: StreamingNodeRecord,
    signal?: AbortSignal,
  ): Promise<ArrayBuffer> {
    const key = eptStringToKey(record.id);
    if (!key) {
      return Promise.reject(
        new Error(`EPT readNodeChunk: bad node id "${record.id}"`),
      );
    }
    const url = eptTileUrl(this.baseUrl, key, this.metadata.dataType, this._search);
    return this._transport.fetchBytes(url, signal);
  }

  /**
   * Release the session. Aborts the background hierarchy deepening so a closed
   * or replaced scan stops fetching hierarchy files it will never render. There
   * is no file handle or range reader to release (unlike the COPC source), so
   * the octree + tile buffers are reclaimed by GC with the instance. Idempotent:
   * a second call on an already-aborted controller is a no-op. `disposeStreaming
   * Session` invokes this via the optional `StreamingSource.close` contract.
   */
  close(): Promise<void> {
    this._lifetime.abort();
    return Promise.resolve();
  }

  /**
   * Build decode metadata for one node. The scheduler hands this to the
   * worker along with the tile bytes; the worker uses it to dispatch on
   * `dataType` and reconstruct positions in render space.
   *
   * For `binary` dataType the scheduler can also call {@link decodeBinary}
   * directly on the main thread (the synthetic fixture path); for
   * `laszip` the per-tile laz-perf decoder is used.
   */
  decodeMeta(record: StreamingNodeRecord): ChunkDecodeMetadata {
    return {
      // EPT doesn't carry the LAS PDRF concept — tiles are pure schema
      // arrays. The decoder uses dataType + schema instead. We set a
      // sentinel PDRF that the worker recognises as "use the EPT path".
      pointDataRecordFormat: -1,
      pointRecordLength: 0,
      pointCount: record.pointCount,
      scale: [1, 1, 1],
      offset: [0, 0, 0],
      renderOrigin: this.renderOrigin,
      // Dataset-level RGB bit-depth: 16-bit once any tile proved it
      // (noteDecodedRgbDepth), else undefined so the tile decides.
      rgbEightBit: this._rgbEightBit,
    };
  }

  /**
   * Record the RGB bit-depth a decoded tile showed. Only 16-bit is pinned: a
   * tile with a channel above 255 proves the file stores 16-bit colour, and
   * every later tile then narrows by the high byte. A tile whose channels all
   * fit in 8 bits proves nothing (a dark 16-bit tile looks the same), so it
   * leaves the decision open and each tile decides from its own values. The
   * result no longer depends on which tile happens to finish decoding first;
   * the scheduler re-decodes tiles narrowed as 8-bit before the proof arrived.
   */
  noteDecodedRgbDepth(eightBit: boolean | undefined): void {
    if (eightBit === false) this._rgbEightBit = false;
  }

  // ── EPT-specific helpers ────────────────────────────────────────────────

  /**
   * Synchronously decode an EPT binary tile against this cloud's schema +
   * render origin. Exposed so the scheduler / tests can decode without
   * the laz-perf worker round-trip on the binary path. `rgbEightBit` is the
   * dataset-level colour bit-depth decision from {@link decodeMeta} —
   * callers routing through `EptChunkDecoder` pass `meta.rgbEightBit`.
   */
  decodeBinary(
    buffer: ArrayBuffer,
    pointCount: number,
    rgbEightBit?: boolean,
    pointSemantics?: boolean,
  ): DecodedChunk {
    const decoded = decodeEptBinaryTile(
      buffer,
      pointCount,
      this.metadata.schema,
      this.renderOrigin,
      rgbEightBit,
      undefined,
      pointSemantics,
    );
    return this.noteBinaryDecode(decoded);
  }

  /** Report what a decoded binary tile says about the dataset, and return the tile. */
  noteBinaryDecode(decoded: DecodedChunk): DecodedChunk {
    for (const note of decoded.attributeNotes ?? []) this._notify(note);
    if (decoded.classificationFlagConflicts) {
      this.classificationFlagConflicts += decoded.classificationFlagConflicts;
      const n = this.classificationFlagConflicts;
      this._notify(
        `This EPT dataset states classification flags twice, and the two disagree on ${n.toLocaleString('en-US')} ` +
          `point${n === 1 ? '' : 's'} decoded so far. Those flags are unknown; the points are left out of terrain as withheld.`,
        'flag-conflict',
      );
    }
    return decoded;
  }

  /** Tell the user why tiles above `fallbackMaxPoints` points are missing. */
  noteDecodeWorkerMissing(fallbackMaxPoints: number): void {
    this._notify(
      `The decode worker could not start, so tiles above ${fallbackMaxPoints.toLocaleString('en-US')} points are not shown. ` +
        'Use Retry in the streaming panel to try again.',
    );
  }

  /** Points decoded so far whose packed and separate classification flags disagree. */
  classificationFlagConflicts = 0;
  private _onNotice: ((message: string) => void) | undefined;
  private readonly _noticed = new Set<string>();
  private _conflictTimer: ReturnType<typeof setTimeout> | null = null;

  /** Show `message` once; a keyed message is batched so a running count shows once per second. */
  private _notify(message: string, key?: string): void {
    if (!key) {
      if (this._noticed.has(message)) return;
      this._noticed.add(message);
      this._onNotice?.(message);
      return;
    }
    this._pendingKeyed = message;
    if (this._conflictTimer !== null) return;
    this._conflictTimer = setTimeout(() => {
      this._conflictTimer = null;
      if (this._pendingKeyed) this._onNotice?.(this._pendingKeyed);
      this._pendingKeyed = null;
    }, 1000);
  }
  private _pendingKeyed: string | null = null;

  /** The dataset's dataType — `binary` / `laszip` / `zstandard`. */
  get dataType(): EptDataType {
    return this.metadata.dataType;
  }
}
