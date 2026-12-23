/**
 * sceneFollow.ts: the camera and the clip box follow the scan they were set on.
 *
 * Both hold scene coordinates, which are local to the origin a scan is drawn
 * from. Each belongs to the scan that was current when it was last set: the
 * streamed scan while one is open, else the active layer; one that a saved view
 * or a session restored belongs to the scan it was saved on. The scan and its
 * origin are kept, also while the scan is closed. When the scan is drawn from
 * another origin, or its file opens again, the camera and the clip box are moved
 * by the difference. Another scan that moves leaves them where they are.
 */
import type { Viewer } from '../render/Viewer';
import type { BoxBounds } from '../render/measure/geometry';
import { recordBase, type SessionLayerRecord } from '../io/sessionFrame';
import { streamRecordOf } from '../io/previewRecord';
import { openLayerRecord, sameSource } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

/** A scan and the scene origin it is drawn from. `record` is null for a scan with no proven identity. */
interface Scan {
  readonly id: string;
  readonly at: Vec3;
  readonly record: SessionLayerRecord | null;
}

/** The camera or the clip box: its numbers when last read, and the scan it is on. */
interface Held {
  read(viewer: Viewer): readonly number[] | null;
  move(viewer: Viewer, d: Vec3): void;
  seen: readonly number[] | null;
  on: Scan | null;
}

export interface SceneFollowDeps {
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly activeId: () => string | null;
  /** The clip box as its panel holds it, which keeps the bounds while the clip is off. */
  readonly clipPanel?: { readonly box: BoxBounds; moveBy(d: Vec3): void };
}

export interface SceneFollow {
  /**
   * Read the camera and the clip box, and move each with its scan. Called when
   * the current scan changes and after every frame pass. One that changed since
   * the last call was set on `on`, else on the scan that was current then.
   */
  follow(viewer: Viewer, on?: SessionLayerRecord | null): void;
  /** Every scan is closed: the camera and the clip box are on none. */
  forget(): void;
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const alike = (a: readonly number[], b: readonly number[]): boolean => a.every((c, k) => Math.abs(c - b[k]!) < 1e-6);

/** The scene origin an open layer is drawn from, or null when it is not open. */
export function drawnFrom(viewer: Pick<Viewer, 'getCloud' | 'layerProjectOffset'>, id: string): Vec3 | null {
  const so = viewer.getCloud(id)?.sourceOrigin;
  return so ? minus([so[0], so[1], so[2]], viewer.layerProjectOffset(id) ?? [0, 0, 0]) : null;
}

export function createSceneFollow(deps: SceneFollowDeps): SceneFollow {
  const { clipPanel } = deps;
  const camera: Held = {
    read: (viewer) => { const p = viewer.cameraGoal(); return [...p.position, ...p.target]; },
    move: (viewer, d) => viewer.moveCameraBy(d),
    seen: null, on: null,
  };
  const clip: Held = {
    read: (viewer) => { const b = viewer.getClip()?.box ?? clipPanel?.box; return b ? [...b.min, ...b.max] : null; },
    move: (viewer, d) => {
      const c = viewer.getClip();
      const at = (p: Vec3): [number, number, number] => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      if (c) viewer.setClip({ ...c, box: { min: at(c.box.min), max: at(c.box.max) } });
      clipPanel?.moveBy(d);
    },
    seen: null, on: null,
  };
  let current: Scan | null = null;
  /** The open scans met with their record. A file that opens again is a scan not met yet. */
  let met = new Set<string>();

  const openScans = (viewer: Viewer): { readonly scans: Scan[]; readonly now: Scan | null } => {
    const scans: Scan[] = [];
    for (const id of viewer.clouds()) {
      const at = drawnFrom(viewer, id);
      if (at) scans.push({ id, at, record: openLayerRecord(viewer, deps.identity, id) });
    }
    const stream = viewer.streamingCloud;
    if (!stream) return { scans, now: scans.find((s) => s.id === deps.activeId()) ?? null };
    const record = streamRecordOf(stream);
    const now: Scan = { id: record?.layerId ?? stream.id, at: stream.renderOrigin, record };
    return { scans: [...scans, now], now };
  };

  /** The open scan that `was` is: itself, the layer that took its record, or its file opened again. */
  const continued = (was: Scan, scans: readonly Scan[]): Scan | undefined => {
    const r = was.record;
    return scans.find((s) => s.id === was.id)
      ?? (r ? scans.find((s) => s.record?.layerId === r.layerId) ?? scans.find((s) => s.record && !met.has(s.id) && sameSource(s.record, r)) : undefined);
  };

  return {
    follow(viewer, on) {
      const { scans, now } = openScans(viewer);
      const setOn = on ? { id: scans.find((s) => s.record?.layerId === on.layerId)?.id ?? on.layerId, at: recordBase(on), record: on } : current ?? now;
      for (const h of [camera, clip]) {
        const value = h.read(viewer);
        if (!value) { h.seen = null; h.on = null; continue; }
        if (!h.on || !h.seen || !alike(value, h.seen)) h.on = setOn;
        h.seen = value;
        const scan = h.on && continued(h.on, scans);
        if (!h.on || !scan) continue;
        const d = minus(h.on.at, scan.at);
        // A layer read again hands its record to the copy while both are open.
        const kept = scan.id === h.on.id && h.on.record && h.on.record.layerId !== scan.record?.layerId;
        h.on = kept ? { ...scan, record: h.on.record } : scan;
        if (alike(d, [0, 0, 0])) continue;
        h.move(viewer, d);
        h.seen = h.read(viewer);
      }
      current = now;
      met = new Set(scans.filter((s) => s.record).map((s) => s.id));
    },
    forget() {
      current = null;
      camera.on = clip.on = null;
    },
  };
}
