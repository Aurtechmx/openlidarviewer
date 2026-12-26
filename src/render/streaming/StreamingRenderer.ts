/**
 * StreamingRenderer.ts
 *
 * Manages the GPU meshes of resident COPC streaming nodes. Each resident node
 * is one instanced-quad mesh built by the Viewer's shared `buildPointMesh` —
 * the very same primitive a static cloud uses — so Eye Dome Lighting, point
 * sizing, and the WebGPU / WebGL2 backends all apply to streaming nodes for
 * free.
 *
 * It holds each node's decoded chunk so a colour-mode switch can recolour every
 * resident node without re-streaming. Colours use cloud-global ranges, seeded
 * from the coarse root node, so adjacent nodes never band.
 *
 * Three.js types are imported type-only — the actual meshes are built and
 * disposed by the Viewer; this module only orchestrates.
 */

import { clamp01 } from '../../numeric';
import type * as THREE from 'three/webgpu';
import type { PointMeshHandle } from '../Viewer';
import type { StreamingSource } from './StreamingSource';
import type { StreamingNode } from './StreamingNode';
import type { DecodedChunk } from '../../io/copc/copcChunkDecode';
import { renderLocalPositions } from '../../model/pointFrames';
import { streamMarks } from '../../perf/streamMarksHook';
import type { ColorMode } from '../colorModes';
import { streamingNodeColors, gpsTimeRangeOf, intensityRangeOf, scalarRangeOf } from './streamingColors';
// Shared sRGB → linear seam (a leaf module — no Viewer cycle). The recolour
// path must apply the same EOTF the initial `buildPointMesh` upload does.
import { writeFloatColorsInto } from '../colorEncode';
import { computeElevationRange } from '../elevationRange';
import type { StreamingColorRanges, StreamingRangeChannel } from './streamingColors';
import type { RgbAppearance } from '../rgbAppearance';
import { markNodeResolution } from '../streamingLodSize';
import { VisibilityReasonStore, isDrawn } from './visibilityReasons';
import { cullResidentNodes, planesFromTuples, type FrustumPlanes } from './nodeFrustumCulling';
import { frustumPlanesFromViewProjection } from './streamingScore';
import type { Box6 } from '../../io/copc/copcTypes';

/**
 * Node dissolve tunables. A freshly resident node materialises over `FADE_MS`
 * via an OPAQUE screen-door dissolve (see fadeDither.ts): its per-point keep
 * fraction ramps 0 → 1, and an evicted node dissolves 1 → 0 before removal. The
 * material stays fully opaque throughout, so two overlapping LOD layers never
 * enter the transparent pass to z-fight against depthWrite, and EDL/depth stay
 * exact. Disabled on mobile and the low-tier device profile (hard add/remove) —
 * see `attachStreamingCloud`.
 *
 * FADE_MS is 220 ms (the middle of the 150-250 ms range that reads as smooth
 * without dragging), and eviction dissolves out symmetrically rather than
 * hard-popping — a coarse parent dissolves out while its higher-resolution
 * children dissolve in, with no "LOD pop" and no flicker during refinement.
 */
export const FADE_MS = 220;
// Retained for the fadeOpacity unit tests (the pure ease curve is shared with
// the dissolve-progress ramp, which starts from 0, not this value).
export const FADE_START_OPACITY = 0.5;

/**
 * The pure fade-in math, factored out so it is unit-tested in Node. Maps an
 * `elapsedMs / durationMs` ratio onto an `[startOpacity, 1]` interval with
 * ease-out cubic so the fade lands softly.
 */
export function fadeOpacity(
  elapsedMs: number,
  durationMs: number,
  startOpacity: number,
): number {
  if (durationMs <= 0) return 1;
  const t = clamp01(elapsedMs / durationMs);
  const eased = 1 - Math.pow(1 - t, 3);
  return startOpacity + (1 - startOpacity) * eased;
}

/**
 * Fade-OUT counterpart — maps elapsed/duration onto `[1, 0]` with ease-in
 * cubic so the node lingers at near-full opacity then accelerates into
 * disappearance. The parent stays visible long enough that the user's
 * eye is on the child's fade-in by the time the parent drops below 0.4
 * opacity, completing the cross-fade illusion.
 */
export function fadeOutOpacity(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  const t = clamp01(elapsedMs / durationMs);
  const eased = t * t * t;  // ease-in cubic
  return 1 - eased;
}

/**
 * Should this decoded node (re)seed the cloud-global colour ranges? Only a
 * non-empty node strictly shallower than the last seed qualifies, so the ramp
 * converges to the depth-0 root's whole-cloud percentile band instead of
 * locking onto whichever node won the concurrent decode race. Pure so the
 * race-correctness can be unit-tested without a GPU/Viewer (the stateful
 * bookkeeping lives in StreamingRenderer, mirroring edlMotionGate).
 */
export function shouldReseedColorRange(
  currentSeedDepth: number,
  nodeDepth: number,
  pointCount: number,
): boolean {
  return pointCount > 0 && nodeDepth < currentSeedDepth;
}

/** One resident node's GPU mesh plus the decoded chunk kept for recolouring. */
interface NodeMesh {
  mesh: THREE.Mesh;
  colorAttr: THREE.InstancedBufferAttribute;
  decoded: DecodedChunk;
  /**
   * The node's bounds in WORLD space, as the record states them.
   *
   * World rather than render frame on purpose. The record's own comment warns
   * that a record built in an already-recentred frame is shifted twice and
   * culls to nothing, so the shift happens once, at the moment of culling,
   * from the origin the caller passes.
   */
  bounds: Box6;
}

/** Construction options for {@link StreamingRenderer}. */
export interface StreamingRendererOptions {
  /**
   * Enable the node dissolve on `onNodeReady`. Off on mobile and the low-tier
   * device profile (hard add/remove); otherwise on by default. The dissolve is
   * fully OPAQUE — it discards a per-point fraction of sprites via the size
   * graph rather than blending — so it never touches the transparent pass and
   * never affects EDL or the post-pipeline.
   */
  fadeIn?: boolean;
  /** Monotonic millisecond clock, injected for deterministic fade tests. */
  now?: () => number;
}

/**
 * The narrow slice of the Viewer this renderer drives — the mesh factory the
 * Viewer owns and the dissolve-uniform bookkeeping. Declared structurally (six
 * methods, not the whole class) so the renderer no longer depends on the
 * concrete `Viewer`: the streaming attach path can build it from a plain host,
 * and the fade/reseed tests construct it from a small capture stub. The Viewer
 * satisfies this by having each method public — the same host relationship the
 * export adapter and render loop use (see
 * `docs/architecture/architecture-map.md`).
 */
export interface StreamingRendererHost {
  buildPointMesh(
    positions: Float32Array,
    colorsU8: Uint8Array,
    classification?: ArrayLike<number> | null,
    intensity?: ArrayLike<number> | null,
    attributeInvalid?: ArrayLike<number> | null,
  ): PointMeshHandle;
  addStreamingMesh(mesh: THREE.Mesh, decoded: DecodedChunk, depth: number, key: string): void;
  removeStreamingMesh(mesh: THREE.Mesh): void;
  beginNodeDissolve(material: THREE.PointsNodeMaterial, startProgress: number): number;
  setNodeDissolveProgress(material: THREE.PointsNodeMaterial, progress: number): void;
  endNodeDissolve(material: THREE.PointsNodeMaterial): void;
  /**
   * A fade started, so the render loop needs frames until it finishes.
   *
   * Fades used to drive an animation frame of their own, which competed with
   * the render loop and kept running when it did not. They are stepped from
   * the frame now, so the one thing a fade has to do off-frame is ask for one:
   * a fade beginning while the loop sleeps would otherwise not move until the
   * idle heartbeat, and a heartbeat is slower than the fade.
   */
  requestFrame(): void;
}

/** Manages the per-node meshes of a streaming COPC cloud. */
export class StreamingRenderer {
  private readonly _host: StreamingRendererHost;
  private readonly _meshes = new Map<string, NodeMesh>();
  /**
   * The one place that decides what draws. Each reason is set independently
   * and combined here, so the replace frontier and the draw frustum stop
   * overwriting one another's answer.
   */
  private readonly _visibility = new VisibilityReasonStore();
  private readonly _renderOrigin: readonly [number, number, number];
  private _mode: ColorMode;
  private _ranges: StreamingColorRanges;
  /**
   * The coarsest node that has seeded each colour window so far. Concurrent
   * decode means the first node to *arrive* may be a deep node covering a small
   * spatial extent, whose percentile band is a poor estimate of the whole
   * cloud, so a window is (re)seeded only from a node strictly shallower than
   * its last seed, converging to the depth-0 root (which spans the full
   * extent). A node with no measured value of a channel leaves that channel's
   * window alone, so each window has its own seed.
   *
   * Before any seed the elevation window uses the COPC bounding-box min/max,
   * which tall outliers (a tree, a flag-mast, a power line) would otherwise
   * compress into a single colour stop. The percentile reseed fixes that.
   */
  private readonly _seeds = new Map<StreamingRangeChannel, { readonly depth: number; readonly id: string }>();
  /**
   * Active RGB appearance bundle. Pushed in by the Viewer whenever the
   * user picks an RGB preset or moves the white-balance sliders; every
   * subsequent node decode + recolour applies it. `undefined` = identity
   * (no appearance change), so freshly attached streaming clouds render
   * the source colours unmodified until the user picks a preset.
   */
  private _rgbAppearance: RgbAppearance | undefined;
  private readonly _fadeIn: boolean;
  /** Monotonic millisecond clock — `performance.now()` unless injected. */
  private readonly _now: () => number;
  /** Active fade animations keyed by mesh; the value is its start wall time. */
  /**
   * Active dissolves. Direction `'in'` is a newly-resident node whose dissolve
   * progress ramps 0 → 1 (points materialise); `'out'` is an evicted node
   * ramping 1 → 0 before final removal. The `nodeId` is only set for fade-out
   * entries — when their dissolve completes, the mesh is removed from the scene
   * and the resident map is updated.
   */
  private readonly _fades = new Map<
    THREE.Mesh,
    {
      start: number;
      mat: THREE.PointsNodeMaterial;
      direction: 'in' | 'out';
      nodeId?: string;
      /** For `'out'`, the progress the dissolve started from (ramps this → 0). */
      fromProgress?: number;
    }
  >();
  /** This source's octree — read once, lazily, for the root reference below. */
  private readonly _octree: StreamingSource['octree'];
  /**
   * The reference (root) node resolution for THIS source, resolved once and
   * cached. Node resolution means different things per format, so it is only
   * ever used as the denominator of a same-source ratio — never compared with
   * another source's. `0` means the hierarchy could not state one, which the
   * ratio reads as "no display compensation".
   */
  private _rootResolution: number | null = null;

  constructor(
    host: StreamingRendererHost,
    cloud: StreamingSource,
    mode: ColorMode,
    options: StreamingRendererOptions = {},
  ) {
    this._host = host;
    this._mode = mode;
    this._fadeIn = options.fadeIn ?? false;
    this._now = options.now ?? nowMs;
    this._octree = cloud.octree;
    // The frame streamed positions are drawn in. Held so the per-frame cull
    // shifts world node bounds into it exactly once, from the same origin the
    // scheduler localises with. A source that states no origin is drawn in
    // world coordinates, so the identity shift is the right reading rather
    // than a fallback: zero moves nothing, and the cull then compares world
    // bounds against a world-frame camera.
    const ro = cloud.renderOrigin as ArrayLike<number> | undefined;
    this._renderOrigin = ro ? [ro[0] ?? 0, ro[1] ?? 0, ro[2] ?? 0] : [0, 0, 0];
    // Elevation range from the TIGHT data bounds, not the octree cube. A COPC
    // cube barely over-reports, but an EPT cube is cubic around a thin terrain
    // slab, so its Z can be tens of thousands of metres tall while the data
    // spans a few hundred — seeding the legend off the cube stretched it across
    // empty space (a real dataset showed a −60000..60000 m legend for ~1800 m
    // of terrain). `dataBounds` is the true extent; the source interface points
    // here for exactly this. The per-field scalar ranges (intensity, gpsTime,
    // returnNumber) still seed once the coarse root node arrives; their 0..1
    // placeholders are never painted from — `onNodeReady` reseeds from the first
    // arriving node BEFORE computing its colours.
    const local = cloud.dataBounds();
    this._ranges = {
      minZ: local[2],
      maxZ: local[5],
      minIntensity: 0,
      maxIntensity: 1,
      minGpsTime: 0,
      maxGpsTime: 1,
      minReturnNumber: 0,
      maxReturnNumber: 1,
    };
  }

  /** The active colour mode. */
  get colorMode(): ColorMode {
    return this._mode;
  }

  /**
   * The cloud-global colour ranges every resident node is painted against —
   * exposed (read-only) so the colorbar legend can label EXACTLY the window
   * the streaming pixels normalise to, rather than recomputing an
   * approximation of it. See {@link colorRangesSeeded} for whether the
   * scalar fields hold real data yet.
   */
  get colorRanges(): Readonly<StreamingColorRanges> {
    return this._ranges;
  }

  /**
   * Which windows a decoded node has seeded. Before its first seed, `minZ`/`maxZ`
   * hold the tight data-bounds Z extent (usable for an elevation legend, with no
   * percentile trim to disclose) while the intensity / gpsTime / returnNumber
   * fields are 0..1 placeholders that describe nothing, so a legend must not
   * label them. A channel no decoded node has a measured value for stays false.
   */
  get colorRangesSeeded(): Readonly<Record<StreamingRangeChannel, boolean>> {
    return {
      elevation: this._seeds.has('elevation'),
      intensity: this._seeds.has('intensity'),
      gpsTime: this._seeds.has('gpsTime'),
      returnNumber: this._seeds.has('returnNumber'),
    };
  }

  /** Count of resident node meshes currently in the scene. */
  get residentMeshCount(): number {
    return this._meshes.size;
  }

  /**
   * Which optional channels the resident meshes actually uploaded.
   *
   * The memory readout needs this because a point costs what its attributes
   * cost: a classified node binds `aClass` and one carrying intensity binds
   * `aIntensity`, four bytes each on top of position and colour. Reporting the
   * position-and-colour floor for every cloud understated a classified one by a
   * quarter.
   *
   * Reads the decoded chunks rather than a flag set at construction, so it
   * cannot claim a channel the meshes do not carry. A channel counts as present
   * when any resident node uploaded it, which is what the allocated buffers
   * reflect.
   */
  get uploadedAttributes(): { classification: boolean; intensity: boolean } {
    let classification = false;
    let intensity = false;
    for (const entry of this._meshes.values()) {
      if (entry.decoded.classification !== undefined) classification = true;
      if (entry.decoded.intensity !== undefined) intensity = true;
      if (classification && intensity) break;
    }
    return { classification, intensity };
  }

  /**
   * Ids the replace frontier says must not draw this frame — a coarse parent a
   * REPLACE tileset has refined away, or a node withheld under an incomplete
   * replacement. Held so a mesh that arrives after the frontier was computed is
   * hidden on creation rather than flashing for a frame before the next tick.
   * Empty for every additive source, where nothing is ever hidden.
   */
  private _hiddenIds: ReadonlySet<string> = new Set();

  /**
   * Apply the replace-frontier hidden set: a hidden node's mesh stays resident
   * (so it reappears with no hole if its replacement is later evicted) but is
   * not drawn. A node absent from the set draws normally. Called each scheduler
   * tick for a replacing hierarchy; never called for an additive one, so those
   * meshes keep `visible === true` untouched.
   */
  applyReplaceVisibility(hidden: ReadonlySet<string>): void {
    this._hiddenIds = hidden;
    this._visibility.setFromHiddenSet(this._meshes.keys(), 'replaceHidden', hidden);
    this._applyVisibility();
  }

  /**
   * Update the draw-frustum reason from the camera actually being rendered.
   *
   * Called at RENDER cadence rather than on the scheduler tick, which runs at
   * roughly a sixth of it: a cull that followed the scheduler would lag the
   * camera by several frames and hide a node the viewer is already looking at.
   *
   * Residency is untouched. A node outside the frustum keeps its mesh, its
   * decoded chunk and its place in the cache, so turning back costs a draw
   * rather than a re-stream, and the tools that read chunks directly are
   * unaffected because they never consulted `mesh.visible`.
   *
   * `renderOrigin` shifts the world bounds into the drawn frame exactly once.
   * The records are in world space and the caller's origin is the same one the
   * scheduler localises with; passing an already-recentred origin would shift
   * twice and cull the whole scan away.
   */
  applyFrustumVisibility(
    planes: FrustumPlanes,
    renderOrigin: readonly [number, number, number],
  ): void {
    const nodes = [...this._meshes].map(([key, entry]) => ({ key, bounds: entry.bounds }));
    const { residentNotDrawn } = cullResidentNodes(nodes, planes, renderOrigin);
    const hidden = new Set(residentNotDrawn);
    this._visibility.setFromHiddenSet(this._meshes.keys(), 'frustumHidden', hidden);
    this._applyVisibility();
  }

  /**
   * Cull to the camera about to be rendered, deriving the planes here.
   *
   * The renderer already holds the source, so the render origin comes from its
   * own construction rather than from the caller. That keeps the Viewer's
   * per-frame call to one expression and, more to the point, removes the
   * chance of a caller passing an origin the bounds were already expressed
   * relative to, which the record type warns culls the whole scan away.
   */
  cullToFrustum(camera: THREE.Camera, viewProj: THREE.Matrix4): void {
    camera.updateMatrixWorld();
    viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.applyFrustumVisibility(
      planesFromTuples(frustumPlanesFromViewProjection(viewProj.elements, camera.reversedDepth)),
      this._renderOrigin,
    );
  }

  /**
   * Is a node fade part way through?
   *
   * A fade changes what is on screen without anything asking the renderer for
   * a frame, so a loop that sleeps when nothing asks would stop mid-dissolve
   * and leave a node half drawn. The frame scheduler reads this.
   */
  hasActiveFades(): boolean {
    return this._fades.size > 0;
  }

  /** How many resident meshes the frustum is currently holding back. */
  frustumHiddenCount(): number {
    let n = 0;
    for (const id of this._meshes.keys()) {
      if (this._visibility.reasonsFor(id).frustumHidden === true) n += 1;
    }
    return n;
  }

  /**
   * Write the combined answer to every mesh.
   *
   * The only assignment to `mesh.visible` in this class. Anything that wants to
   * hide a node records a reason and comes through here, which is what stops
   * two systems from overwriting each other.
   */
  private _applyVisibility(): void {
    for (const [id, entry] of this._meshes) {
      entry.mesh.visible = isDrawn(this._visibility.reasonsFor(id));
    }
  }

  /** A decoded node is ready — build its mesh and add it to the scene. */
  onNodeReady(node: StreamingNode, decoded: DecodedChunk): void {
    const existing = this._meshes.get(node.record.id);
    if (existing) {
      const fade = this._fades.get(existing.mesh);
      if (fade?.direction === 'out') {
        // The node was evicted and is mid-fade-OUT, but its chunk arrived
        // again inside the fade window — it is current once more. Bailing here
        // (the old "already resident" guard) let the fade completion later
        // strip this now-current mesh (node vanishes) or strand the node
        // resident-in-store with no mesh. Cancel the fade-out, drop the stale
        // mesh immediately, and fall through to build a fresh one. Clearing the
        // fade entry keeps `_stepFades` from ever re-removing this id — the new
        // mesh is a distinct object with its own (fade-in) entry.
        this._fades.delete(existing.mesh);
        this._host.endNodeDissolve(fade.mat);
        this._removeMesh(existing.mesh);
        this._meshes.delete(node.record.id);
        this._visibility.forget(node.record.id);
      } else {
        return; // settled or fading in — already the current mesh
      }
    }
    // Every mode that colours against a seeded window must repaint the resident
    // nodes when that window moves.
    if (this._seedRanges(node, decoded).has(this._mode)) this._recolorAll();
    const colors = streamingNodeColors(this._mode, decoded, this._ranges, this._rgbAppearance);
    // Pass the node's decoded per-point classification so the shared class
    // mask applies to streaming nodes too. A chunk from a format that carries
    // no classification passes null, exactly as a static cloud without the
    // channel does: `buildPointMesh` then skips the `aClass` attribute
    // entirely and the size graph's guarded mask lookup leaves the mesh fully
    // visible, instead of every point reading as class 0 and disappearing the
    // moment someone unticks "Never classified". Intensity is the same story
    // for the intensity filter.
    //
    // `buildPointMesh` wires every material's size graph to the Viewer's ONE
    // shared `_classMaskUniform` node (not a per-node copy), so a node decoded
    // AFTER a class toggle reads the current mask the moment it is built — no
    // re-application call is needed for late-arriving nodes.
    const handle: PointMeshHandle = this._host.buildPointMesh(
      renderLocalPositions(decoded),
      colors,
      decoded.classification ?? null,
      decoded.intensity ?? null,
      // The intensity filter never passes a point whose intensity is missing.
      decoded.attributeInvalid ?? null,
    );
    // Coarse-LOD display compensation: record this node's resolution and its
    // source's root reference on the material, for the size-graph fold the
    // Viewer applies. Display only — no decoded value is touched.
    try {
      this._mount(node, decoded, handle);
    } catch (err) {
      // The caller counts the node as not drawn, so nothing of it may stay.
      this._discard(node.record.id, handle.mesh);
      throw err;
    }
  }

  /**
   * Seed each colour window from the COARSEST node with a value for it, and
   * return the windows that moved. The seeding node decoded again replaces its
   * own window: its missing-value flags may have been withdrawn since.
   */
  private _seedRanges(node: StreamingNode, decoded: DecodedChunk): Set<ColorMode> {
    const { id, key: { depth } } = node.record;
    const moved = new Set<ColorMode>();
    const seed = (
      channel: StreamingRangeChannel,
      rangeOf: () => { min: number; max: number } | null,
      minKey: keyof StreamingColorRanges,
      maxKey: keyof StreamingColorRanges,
    ): void => {
      const held = this._seeds.get(channel);
      const again = held?.id === id && decoded.pointCount > 0;
      if (!again && !shouldReseedColorRange(held?.depth ?? Number.POSITIVE_INFINITY, depth, decoded.pointCount)) return;
      const r = rangeOf();
      if (!r) return;
      this._seeds.set(channel, { depth, id });
      if (held && r.min === this._ranges[minKey] && r.max === this._ranges[maxKey]) return;
      this._ranges = { ...this._ranges, [minKey]: r.min, [maxKey]: r.max };
      moved.add(channel);
    };
    // A coarse COPC node is a spatially-uniform sample of the whole cloud, so
    // its scalar spans approximate the full acquisition. The gpsTime window
    // routes through the SAME percentile-clipped core the static pipeline's
    // gpsTime mode uses, so one garbage timestamp cannot own the cloud-global
    // window. returnNumber seeds on exact finite min/max: return ordinals are a
    // handful of small integers, so percentile clipping would only merge
    // real ordinals into an endpoint colour.
    //
    // A channel the chunk does not carry, or has no measured value of, seeds
    // NOTHING: a window derived from it would be a statement about a
    // measurement the source never made. Elevation is derived from positions,
    // which every chunk has, so it always seeds.
    seed('elevation', () => {
      const e = computeElevationRange({ positions: renderLocalPositions(decoded), pointCount: decoded.pointCount });
      return { min: e.minZ, max: e.maxZ };
    }, 'minZ', 'maxZ');
    seed('intensity', () => intensityRangeOf(decoded), 'minIntensity', 'maxIntensity');
    seed('gpsTime', () => gpsTimeRangeOf(decoded), 'minGpsTime', 'maxGpsTime');
    seed('returnNumber', () => (decoded.returnNumber ? scalarRangeOf(decoded.returnNumber, decoded.pointCount) : null), 'minReturnNumber', 'maxReturnNumber');
    return moved;
  }

  /** Put a built mesh in the scene and record it. */
  private _mount(node: StreamingNode, decoded: DecodedChunk, handle: PointMeshHandle): void {
    const lodMaterial = handle.material as unknown as { userData?: Record<string, unknown> };
    lodMaterial.userData ??= {};
    markNodeResolution(lodMaterial.userData, node.record.spacing, this._rootReferenceResolution());
    this._host.addStreamingMesh(handle.mesh, decoded, node.record.key.depth, node.record.id);
    // A node whose replace frontier said "withheld" before its mesh existed is
    // hidden on creation, so it does not flash for the frame before the next
    // tick re-applies the frontier. No-op for an additive source (empty set).
    this._meshes.set(node.record.id, {
      mesh: handle.mesh,
      colorAttr: handle.colorAttr,
      decoded,
      bounds: node.record.bounds,
    });
    // A node whose replace frontier said "withheld" before its mesh existed is
    // hidden on creation, so it does not flash for the frame before the next
    // tick re-applies the frontier. Recorded as a reason rather than written
    // to the mesh, so the next frustum pass composes with it instead of
    // clearing it. No-op for an additive source (empty set).
    this._visibility.set(node.record.id, 'replaceHidden', this._hiddenIds.has(node.record.id));
    handle.mesh.visible = isDrawn(this._visibility.reasonsFor(node.record.id));
    // Opaque dissolve-in: the node starts fully dissolved (progress 0) and
    // materialises over FADE_MS as the render loop steps it. A settled node
    // keeps the dither fold at progress 1 (an exact multiplier of 1), so its
    // fade-out later needs no pipeline rebuild.
    if (this._fadeIn) this._startFade(handle.mesh);
    streamMarks()?.drawable(node, handle.mesh);
  }

  /** Drop a node's mesh at once, with no fade. A node it does not hold is ignored. */
  discardNode(node: StreamingNode): void {
    const entry = this._meshes.get(node.record.id);
    if (entry) this._discard(node.record.id, entry.mesh);
  }

  /** Forget a mesh, then take it out of the scene. */
  private _discard(id: string, mesh: THREE.Mesh): void {
    this._fades.delete(mesh);
    this._meshes.delete(id);
    this._visibility.forget(id);
    try {
      this._removeMesh(mesh);
    } catch (err) {
      console.error('[streaming] mesh removal', err);
    }
  }

  /** Take a mesh out of the scene and free its buffers. */
  private _removeMesh(mesh: THREE.Mesh): void {
    streamMarks()?.end(mesh, 'disposal');
    this._host.removeStreamingMesh(mesh);
  }

  /**
   * The root reference resolution for this source: the resolution of the
   * shallowest node the hierarchy knows. Resolved ONCE per source and cached —
   * never re-scanned, and never read per frame. `0` when the hierarchy states
   * nothing usable, which disables compensation for this source.
   */
  private _rootReferenceResolution(): number {
    if (this._rootResolution !== null) return this._rootResolution;
    let bestDepth = Number.POSITIVE_INFINITY;
    let resolution = 0;
    for (const node of this._octree?.nodes?.() ?? []) {
      const depth = node.record.depth;
      const spacing = node.record.spacing;
      if (depth >= bestDepth || !Number.isFinite(spacing) || spacing <= 0) continue;
      bestDepth = depth;
      resolution = spacing;
    }
    this._rootResolution = resolution;
    return resolution;
  }

  /**
   * A node was evicted — start its fade-out. The mesh stays in the scene
   * until the fade completes, at which point `_stepFades` actually
   * removes it. This produces the cross-fade with whatever child node
   * is being faded IN at the same time — no LOD pop.
   *
   * If fade-in is disabled (mobile / low-tier), we still skip the
   * fade-out and remove immediately — matching the existing perf-budget
   * contract for those tiers.
   */
  onNodeEvicted(node: StreamingNode): void {
    const entry = this._meshes.get(node.record.id);
    if (!entry) return;
    if (!this._fadeIn) {
      this._fades.delete(entry.mesh);
      this._removeMesh(entry.mesh);
      this._meshes.delete(node.record.id);
      this._visibility.forget(node.record.id);
      return;
    }
    // Cancel any in-flight fade-IN — we override with the fade-OUT.
    this._fades.delete(entry.mesh);
    this._startFadeOut(entry.mesh, node.record.id);
  }

  /** Switch the colour mode — recolours every resident node in place. */
  setColorMode(mode: ColorMode): void {
    if (mode === this._mode) return;
    this._mode = mode;
    this._recolorAll();
  }

  /**
   * Push a new RGB appearance bundle. Every resident node is recoloured
   * synchronously; subsequent node decodes apply the same bundle on
   * arrival. Pass `undefined` to clear (identity appearance).
   *
   * Cheap when the cloud isn't in RGB mode — `_recolorAll` re-runs but
   * `streamingNodeColors` ignores the appearance for non-RGB modes.
   */
  setRgbAppearance(appearance: RgbAppearance | undefined): void {
    this._rgbAppearance = appearance;
    if (this._mode === 'rgb') this._recolorAll();
  }

  /** Resident node position arrays — for streaming point picking. */
  positionArrays(): Float32Array[] {
    const out: Float32Array[] = [];
    for (const entry of this._meshes.values()) out.push(renderLocalPositions(entry.decoded));
    return out;
  }

  /**
   * The decoded chunk of every resident node — for a resident-snapshot export.
   * Each chunk carries whatever attributes its format states (positions always;
   * intensity, class, returns, GPS time and RGB when the source has them) kept
   * CPU-side for recolouring, so the snapshot needs no GPU readback or
   * re-decode. The snapshot builder writes a channel only when every chunk has
   * it. Positions are in local (render-origin-shifted) space, matching the
   * picking arrays above.
   */
  residentChunks(): DecodedChunk[] {
    const out: DecodedChunk[] = [];
    for (const entry of this._meshes.values()) out.push(entry.decoded);
    return out;
  }

  /**
   * Every resident node tagged with its id and whether it is fading out — the
   * input the export frontier (Gate 5) needs to drop overlapping LOD samples of
   * the same region during a cross-fade. Fade-out state is read from the fade
   * table (`direction: 'out'`), which carries the node id.
   */
  residentFrontierEntries(): { id: string; fadingOut: boolean; decoded: DecodedChunk }[] {
    const fadingOut = new Set<string>();
    for (const state of this._fades.values()) {
      if (state.direction === 'out' && state.nodeId) fadingOut.add(state.nodeId);
    }
    const out: { id: string; fadingOut: boolean; decoded: DecodedChunk }[] = [];
    for (const [id, entry] of this._meshes) {
      out.push({ id, fadingOut: fadingOut.has(id), decoded: entry.decoded });
    }
    return out;
  }

  /** Remove and dispose every resident mesh. */
  dispose(): void {
    // Nothing to cancel: fades are stepped from the render loop, which stops
    // asking for frames as soon as the map below is empty.
    this._fades.clear();
    for (const entry of this._meshes.values()) {
      this._removeMesh(entry.mesh);
    }
    this._meshes.clear();
  }

  /**
   * Begin the opaque dissolve-in for a newly-resident mesh, then schedule the
   * next tick.
   */
  private _startFade(mesh: THREE.Mesh): void {
    const mat = mesh.material as THREE.PointsNodeMaterial;
    // Opaque screen-door dissolve: seed progress at 0 (hidden) and ramp to 1.
    // The material stays fully opaque, so there is no transparent-pass z-fight
    // against depthWrite and EDL/depth stay exact throughout the transition.
    this._host.beginNodeDissolve(mat, 0);
    this._fades.set(mesh, { start: this._now(), mat, direction: 'in' });
    this._host.requestFrame();
  }

  /**
   * Begin a fade-OUT for an evicted node — the inverse of `_startFade`.
   * The mesh stays in the scene (still rendered) until the fade
   * completes, at which point `_stepFades` actually disposes it.
   */
  private _startFadeOut(mesh: THREE.Mesh, nodeId: string): void {
    const mat = mesh.material as THREE.PointsNodeMaterial;
    // Dissolve OUT from the node's CURRENT density down to 0, opaque. A settled
    // node seeds at 1; a node still materialising dissolves out from where it
    // got to (beginNodeDissolve returns that), never snapping to full density.
    const fromProgress = this._host.beginNodeDissolve(mat, 1);
    this._fades.set(mesh, { start: this._now(), mat, direction: 'out', nodeId, fromProgress });
    this._host.requestFrame();
  }

  /**
   * Advance every active fade to the current time. Called once per frame by
   * the render loop, whether or not that frame draws: a fade that only
   * advanced on drawn frames would stall behind the idle throttle.
   */
  stepFades(): void {
    if (this._fades.size === 0) return;
    this._stepFades(this._now());
  }

  /** Advance every active fade to wall time `now` and finalise completed ones. */
  private _stepFades(now: number): void {
    for (const [mesh, state] of this._fades) {
      const elapsed = now - state.start;
      if (state.direction === 'in') {
        // Dissolve IN: progress 0 → 1 (ease-out). Settled, the fold stays for
        // the node's life with progress pinned at 1: step(hash, 1) is 1 for
        // every point, so the size is exact, and dropping the fold now (then
        // adding it back for the fade-out) would rebuild the pipeline twice.
        this._host.setNodeDissolveProgress(state.mat, elapsed >= FADE_MS ? 1 : fadeOpacity(elapsed, FADE_MS, 0));
        if (elapsed >= FADE_MS) this._fades.delete(mesh);
      } else {
        // direction === 'out' — the node was evicted; dissolve from its start
        // density → 0 (fadeOutOpacity is 1 → 0), then remove the mesh + entry.
        this._host.setNodeDissolveProgress(
          state.mat,
          (state.fromProgress ?? 1) * fadeOutOpacity(elapsed, FADE_MS),
        );
        if (elapsed >= FADE_MS) {
          this._host.endNodeDissolve(state.mat);
          this._fades.delete(mesh);
          this._removeMesh(mesh);
          if (state.nodeId) {
            this._meshes.delete(state.nodeId);
            this._visibility.forget(state.nodeId);
          }
        }
      }
    }
  }

  /** Recolour every resident node for the current mode and ranges. */
  private _recolorAll(): void {
    for (const entry of this._meshes.values()) {
      const colors = streamingNodeColors(this._mode, entry.decoded, this._ranges, this._rgbAppearance);
      const array = entry.colorAttr.array as Float32Array;
      // sRGB → linear via the shared EOTF seam — a bare `/255` here left the
      // recoloured nodes sRGB-encoded in a linear attribute, so switching
      // colour mode visibly paled streaming nodes vs their initial upload.
      writeFloatColorsInto(array, colors);
      entry.colorAttr.needsUpdate = true;
    }
  }
}

/** A monotonic millisecond clock — `performance.now()` when available. */
function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
