/**
 * posedCapture.ts: draws the scene from a stored camera state with a camera of
 * its own, so the live camera is not moved or read.
 */
import { Matrix4, PerspectiveCamera, Vector3, type Camera, type OrthographicCamera, type Scene } from 'three';
import type { SavedCameraState } from '../annotate/types';
import type { SizedCapture } from '../snapshot';
import { followPerspective, makeOrthoCamera } from '../camera/orthoCamera';
import { projectionFromLegacyFov } from '../camera/orthoProjection';
import { DEFAULT_FOV } from '../viewerRenderBootstrap';

/** What `Viewer.renderFigure` draws: the live view, or `pose`, with the place of the scene point `mark` on it. */
export interface FigureRequest {
  widthPx?: number;
  heightPx?: number;
  pose?: SavedCameraState;
  mark?: readonly [number, number, number];
}
export type FigureCapture = SizedCapture & { mark?: PosedCapture['mark'] };

/** A shader value the point size reads. */
interface SizeUniform { value: number }

/** A streamed scan hides the nodes outside one camera's view. `live` is the camera on screen. */
interface StreamedView {
  readonly stream: { cullToFrustum(camera: Camera, viewProj: Matrix4): void } | null | undefined;
  readonly live: Camera;
}

export interface PosedCapture {
  readonly projection: 'perspective' | 'parallel';
  /** Where `mark` falls, as shares of the picture's width and height from its lower left; null when it is outside. */
  readonly mark: readonly [number, number] | null;
  /**
   * Draw one frame, with the streamed nodes this camera sees. The two point-size
   * values and the nodes the live camera sees are put back before it returns,
   * also when drawing fails.
   */
  readonly draw: (renderer: { render(scene: Scene, camera: Camera): void }, scene: Scene, parallel: SizeUniform, distance: SizeUniform, view?: StreamedView) => void;
}

/** Whether a stored state shows a parallel projection. An old view stored it as a lens of about 2 degrees. */
export function isParallel(state: Pick<SavedCameraState, 'projection' | 'fov'>): boolean {
  return state.projection === 'orthographic' || projectionFromLegacyFov(state.fov, 2) === 'orthographic';
}

export function posedCapture(
  state: SavedCameraState, aspect: number, depth: { readonly near: number; readonly far: number }, up: Vector3, mark: readonly [number, number, number] | null = null,
): PosedCapture {
  const parallel = isParallel(state);
  const fov = Number.isFinite(state.fov) ? state.fov! : DEFAULT_FOV;
  const lens = new PerspectiveCamera(parallel ? fov : Math.min(120, Math.max(10, fov)), aspect, depth.near, depth.far);
  const target = new Vector3(...state.target);
  lens.up.copy(up);
  lens.position.set(...state.position);
  lens.lookAt(target);
  lens.updateMatrixWorld(true);
  const distance = Math.max(lens.position.distanceTo(target), 1e-4);
  let camera: PerspectiveCamera | OrthographicCamera = lens;
  if (parallel) {
    camera = makeOrthoCamera(depth.near, depth.far);
    followPerspective(camera, lens, target, lens.fov, aspect, depth.near, depth.far);
  }
  const at = mark ? new Vector3(...mark).project(camera) : null;
  const inside = at !== null && [at.x, at.y, at.z].every((v) => Number.isFinite(v) && Math.abs(v) <= 1);
  const viewProj = new Matrix4();
  return {
    projection: parallel ? 'parallel' : 'perspective',
    mark: inside ? [(at.x + 1) / 2, (at.y + 1) / 2] : null,
    draw: (renderer, scene, flag, dist, view) => {
      const before = [flag.value, dist.value] as const;
      flag.value = parallel ? 1 : 0;
      dist.value = distance;
      try {
        view?.stream?.cullToFrustum(camera, viewProj);
        renderer.render(scene, camera);
      } finally {
        view?.stream?.cullToFrustum(view.live, viewProj);
        [flag.value, dist.value] = before;
      }
    },
  };
}
