/**
 * CheckpointOverlay.ts: the three.js binding that draws compared checkpoints.
 *
 * Four scene objects whatever the number of checkpoints: one batch of markers
 * and one of lines for the rows shown, and the same pair for the selected one.
 * The buffers come from `checkpointMarkerGeometry.ts`. Markers keep their size
 * in pixels and are drawn through the scan, so a checkpoint among the points
 * stays in view. Nothing here enters a pick of scan points, a measurement or
 * a count.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  LineBasicMaterial,
  LineSegments,
  PointsNodeMaterial,
  Sprite,
} from 'three/webgpu';
import { abs, attribute, float, length, max, mix, positionGeometry, select, smoothstep, vec3 } from 'three/tsl';
import { MARKER_COLOUR, MARKER_SHAPE, type CheckpointMarkerBuffers } from './checkpointMarkerGeometry';
import type { SceneOverlayHost } from './sceneLineOverlay';
import type { TslNode } from './viewerRenderBootstrap';

const MARKER_PX = 15;
const SELECTED_PX = 27;
/** Drawn over the scan, with its own depth: the depth shading of the view would otherwise print the scan points behind onto it. */
const OVER_SCAN = { transparent: true, depthTest: false, depthWrite: true } as const;
/** The unit quad each marker is drawn on. */
const QUAD = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);

/** Signed distance from the outline of a marker shape, negative inside, on a quad of side 1. */
function shapeDistance(shape: TslNode): TslNode {
  const p = (positionGeometry as TslNode).xy;
  const r: TslNode = length(p);
  const triangle = (flip: number): TslNode => {
    const y: TslNode = p.y.mul(flip);
    return max(abs(p.x).sub(float(0.44).sub(y).mul(0.55)), y.negate().sub(0.4));
  };
  const is = (k: number): TslNode => abs(shape.sub(k)).lessThan(0.5);
  const cases: ReadonlyArray<[number, TslNode]> = [
    [MARKER_SHAPE.above, triangle(1)],
    [MARKER_SHAPE.below, triangle(-1)],
    [MARKER_SHAPE.missing, abs(r.sub(0.33)).sub(0.13)],
    [MARKER_SHAPE.terrain, max(abs(p.x), abs(p.y)).sub(0.24)],
    [MARKER_SHAPE.selected, abs(r.sub(0.41)).sub(0.08)],
  ];
  return cases.reduce<TslNode>((other, [k, d]) => select(is(k), d, other), r.sub(0.4));
}

function markerMaterial(size: number): PointsNodeMaterial {
  const m = new PointsNodeMaterial({ ...OVER_SCAN, sizeAttenuation: false });
  const style = attribute('aStyle', 'vec4') as TslNode;
  const d = shapeDistance(style.w);
  m.positionNode = attribute('aPos', 'vec3') as TslNode;
  // A dark rim keeps a marker apart from scan points of its own colour.
  m.colorNode = mix(style.xyz, vec3(0.01), smoothstep(float(-0.09), float(-0.05), d)) as TslNode;
  m.opacityNode = smoothstep(float(-0.01), float(0.01), d).oneMinus() as TslNode;
  m.alphaTest = 0.4;
  m.size = size;
  return m;
}

/** One batch: its markers and its lines. */
class Batch {
  readonly markers: Sprite;
  readonly lines: LineSegments;
  constructor(size: number, line: { color: number; opacity: number }, order: number) {
    this.markers = new Sprite(markerMaterial(size) as unknown as ConstructorParameters<typeof Sprite>[0]);
    // A geometry of its own: the default one is shared by every sprite.
    this.markers.geometry = new BufferGeometry();
    this.markers.count = 0;
    this.lines = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ ...line, ...OVER_SCAN }));
    this.lines.renderOrder = order;
    this.markers.renderOrder = order + 1;
    for (const o of [this.markers, this.lines]) {
      o.frustumCulled = false;
      o.visible = false;
    }
  }

  /** Draw `b`, or nothing. The buffers of the last call are freed. */
  set(b: CheckpointMarkerBuffers | null): void {
    this.markers.geometry.dispose();
    this.lines.geometry.dispose();
    const quad = new BufferGeometry();
    const lines = new BufferGeometry();
    if (b) {
      quad.setAttribute('position', new BufferAttribute(QUAD, 3));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      quad.setAttribute('aPos', new InstancedBufferAttribute(b.points, 3));
      quad.setAttribute('aStyle', new InstancedBufferAttribute(b.styles, 4));
      lines.setAttribute('position', new BufferAttribute(b.lineVerts, 3));
      lines.setIndex(new BufferAttribute(b.lineIndex, 1));
    }
    this.markers.geometry = quad;
    this.lines.geometry = lines;
    this.markers.count = b?.pickIds.length ?? 0;
    this.markers.visible = this.markers.count > 0;
    this.lines.visible = (b?.lineIndex.length ?? 0) > 0;
  }

  dispose(): void {
    this.markers.geometry.dispose();
    this.markers.material.dispose();
    this.lines.geometry.dispose();
    (this.lines.material as LineBasicMaterial).dispose();
  }
}

export class CheckpointOverlay {
  private readonly _host: SceneOverlayHost;
  private readonly _group = new Group();
  private readonly _all = new Batch(MARKER_PX, { color: 0xffffff, opacity: 0.6 }, 7);
  private readonly _selected = new Batch(SELECTED_PX, { color: 0xfaf359, opacity: 1 }, 9);
  private _checkpoints = 0;
  private _attached = false;
  private _disposed = false;

  constructor(host: SceneOverlayHost) {
    this._host = host;
    this._group.name = 'olv-checkpoints';
    this._group.add(this._all.lines, this._all.markers, this._selected.lines, this._selected.markers);
  }

  /** Checkpoints drawn; 0 while hidden. */
  get drawn(): number {
    return this._attached ? this._checkpoints : 0;
  }

  /** Replace the checkpoints drawn. */
  set(b: CheckpointMarkerBuffers): void {
    if (this._disposed) return;
    this._all.set(b);
    this._checkpoints = b.checkpoints;
    this._host.requestFrame();
  }

  /** Mark one checkpoint, or none. */
  select(b: CheckpointMarkerBuffers | null): void {
    if (this._disposed) return;
    this._selected.set(b && b.checkpoints > 0 ? asSelected(b) : null);
    this._host.requestFrame();
  }

  setVisible(visible: boolean): void {
    if (this._disposed || visible === this._attached) return;
    if (visible) this._host.add(this._group);
    else this._host.remove(this._group);
    this._attached = visible;
    this._host.requestFrame();
  }

  /** Detach and free every buffer and material. Idempotent. */
  dispose(): void {
    if (this._disposed) return;
    this.setVisible(false);
    this._disposed = true;
    this._all.dispose();
    this._selected.dispose();
  }
}

/** The same buffers with every marker drawn as the selection ring. */
function asSelected(b: CheckpointMarkerBuffers): CheckpointMarkerBuffers {
  const styles = new Float32Array(b.styles.length);
  for (let i = 0; i < styles.length; i += 4) styles.set([...MARKER_COLOUR.selected, MARKER_SHAPE.selected], i);
  return { ...b, styles };
}
