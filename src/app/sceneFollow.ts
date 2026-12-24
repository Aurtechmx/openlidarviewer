/**
 * sceneFollow.ts: the camera and the clip box follow the scan they were set on.
 *
 * Both hold scene coordinates, which are local to the origin a scan is drawn
 * from. Each belongs to the scan that was current when it was last set: the
 * streamed scan while one is open, else the active layer; one that a saved view
 * or a session restored belongs to the scan it was saved on, one made from a
 * box measurement to the scan its corners were picked on, and a camera that went
 * to a note, a measurement, a result or a picked point to the scan of that item
 * or point. A camera put on a scan in one of these ways stays on it while it is
 * moved by hand, until it is put on another place or another layer is made
 * active. A clip box that is resized stays on its scan while that scan is open;
 * one drawn, adopted or fitted is on the current scan. The scan and its origin
 * are kept, also while the scan is closed. When the scan is drawn from another
 * origin, or its file opens again, the camera and the clip box are moved by the
 * difference. Another scan that moves leaves them where they are. On several
 * scans they move when all of those move alike; else they stay, and a message
 * says so for the clip box.
 */
import type { Viewer } from '../render/Viewer';
import type { BoxBounds } from '../render/measure/geometry';
import { recordBase, type SessionLayerRecord } from '../io/sessionFrame';
import { openLayerRecord, openStreamScan, sameSource } from './sessionViewFrame';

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
  /** More than one for a clip box with corners on several scans, or a camera that went to a measurement on several. */
  on: readonly Scan[];
}

/**
 * The scans the camera and the clip box are on. Null for a layer with no proven
 * identity; absent when that scan is not open, has no record, or none is known.
 */
export interface SceneScans {
  readonly camera?: SessionLayerRecord | null;
  readonly clip?: readonly SessionLayerRecord[] | null;
}

export interface SceneFollowDeps {
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly activeId: () => string | null;
  /** The clip box as its panel holds it, which keeps the bounds while the clip is off. `placed` counts the boxes set anew; a resize is none. */
  readonly clipPanel?: { readonly box: BoxBounds; readonly placed: number; moveBy(d: Vec3): void };
  /** Says that a clip box with corners on several scans did not move with one of them. */
  readonly showToast?: (message: string) => void;
}

export interface SceneFollow {
  /**
   * Read the camera and the clip box, and move each with its scan. Called when
   * the current scan changes and after every frame pass. One that `on` holds was
   * just set on the scan given for it, or on the current one when none is given.
   * Any other that changed since the last call was set on the scan that was
   * current then, except a camera moved by hand from a place on a given scan and
   * a clip box resized on an open one.
   */
  follow(viewer: Viewer, on?: SceneScans): void;
  /**
   * Run `set`, which sets the clip box on the scans `layerIds` name and may frame
   * the camera on it. Without `layerIds` it only frames the camera on the clip box.
   */
  place(viewer: Viewer, set: () => void, layerIds?: readonly string[]): void;
  /**
   * Run `set`, which moves the camera to an item on the scans `ids` name, by
   * record id or, for a scan with no record, by viewer id. With no known scan
   * among them the camera is on the current one.
   */
  aim(viewer: Viewer, set: () => void, ids: readonly string[]): void;
  /** The scans the camera and the clip box are on. */
  scans(viewer: Viewer): SceneScans;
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
    seen: null, on: [],
  };
  const clip: Held = {
    read: (viewer) => { const b = viewer.getClip()?.box ?? clipPanel?.box; return b ? [...b.min, ...b.max] : null; },
    move: (viewer, d) => {
      const c = viewer.getClip();
      const at = (p: Vec3): [number, number, number] => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      if (c) viewer.setClip({ ...c, box: { min: at(c.box.min), max: at(c.box.max) } });
      clipPanel?.moveBy(d);
    },
    seen: null, on: [],
  };
  let current: Scan | null = null;
  /** The camera was put on the scan it is on, so moving it by hand leaves it there. */
  let held = false;
  /** `Viewer.cameraPlaced` when last read. */
  let placed = 0;
  /** `clipPanel.placed` when last read. */
  let boxPlaced = 0;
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
    const record = openStreamScan(stream);
    const now: Scan = { id: record?.layerId ?? stream.id, at: stream.renderOrigin, record };
    return { scans: [...scans, now], now };
  };

  /** The open scan that `was` is: itself, the layer that took its record, or its file opened again. */
  const continued = (was: Scan, scans: readonly Scan[]): Scan | undefined => {
    const r = was.record;
    return scans.find((s) => s.id === was.id)
      ?? (r ? scans.find((s) => s.record?.layerId === r.layerId) ?? scans.find((s) => s.record && !met.has(s.id) && sameSource(s.record, r)) : undefined);
  };

  /** Each scan met since a scan was first open, by record id, as it was last drawn. */
  const known = new Map<string, Scan>();
  /** The scan a record names, or the open scan of the same file, at the origin the record is drawn from. */
  const scanOf = (r: SessionLayerRecord, scans: readonly Scan[]): Scan => {
    const open = scans.find((s) => s.record?.layerId === r.layerId) ?? scans.find((s) => s.record && sameSource(s.record, r));
    return { id: open?.id ?? r.layerId, at: recordBase(r), record: r };
  };

  /** A scan that is not known, so that nothing on it is moved. */
  const unknown = (id: string): Scan => ({ id: `closed ${id}`, at: [0, 0, 0], record: null });

  const follow = (viewer: Viewer, on: { readonly camera?: readonly Scan[]; readonly clip?: readonly Scan[] } = {}): void => {
    const { scans, now } = openScans(viewer);
    const setOn = current ?? now;
    if (viewer.cameraPlaced !== placed) held = false;
    const boxAnew = !!clipPanel && clipPanel.placed !== boxPlaced;
    const resized = !!clipPanel && !boxAnew;
    for (const [h, given] of [[camera, on.camera], [clip, on.clip]] as const) {
      const value = h.read(viewer);
      if (!value) { h.seen = null; h.on = []; continue; }
      const stays = (h === camera ? held : resized) && h.on.some((was) => continued(was, scans) !== undefined);
      if (given?.length) h.on = given;
      else if (h.on.length === 0 || !h.seen || (h === clip && boxAnew) || (!stays && !alike(value, h.seen))) h.on = setOn ? [setOn] : [];
      h.seen = value;
      const moves: Vec3[] = [];
      const moved: string[] = [];
      h.on = h.on.map((was) => {
        const scan = continued(was, scans);
        const d: Vec3 = scan ? minus(was.at, scan.at) : [0, 0, 0];
        moves.push(d);
        if (!alike(d, [0, 0, 0])) moved.push(was.record?.sourceName ?? '');
        if (!scan) return was;
        // A layer read again hands its record to the copy while both are open.
        const kept = scan.id === was.id && was.record && was.record.layerId !== scan.record?.layerId;
        return kept ? { ...scan, record: was.record } : scan;
      });
      const [d] = moves;
      if (!d || moved.length === 0) continue;
      if (!moves.every((m) => alike(m, d))) {
        if (h === clip) deps.showToast?.(splitBoxNotice([...new Set(moved)]));
        continue;
      }
      h.move(viewer, d);
      h.seen = h.read(viewer);
    }
    if (on.camera?.length) held = true;
    // The layer that was current is still open, so another was made active.
    else if (current && current.id !== now?.id && scans.some((s) => s.id === current!.id)) held = false;
    placed = viewer.cameraPlaced;
    boxPlaced = clipPanel?.placed ?? 0;
    current = now;
    met = new Set(scans.filter((s) => s.record).map((s) => s.id));
    for (const s of scans) if (s.record) known.set(s.record.layerId, s);
  };

  return {
    follow(viewer, on = {}) {
      if (!('camera' in on || 'clip' in on)) { follow(viewer); return; }
      const { scans, now } = openScans(viewer);
      const given = (records: readonly SessionLayerRecord[]): Scan[] => (records.length > 0 ? records.map((r) => scanOf(r, scans)) : now ? [now] : []);
      follow(viewer, {
        ...('camera' in on ? { camera: given(on.camera ? [on.camera] : []) } : {}),
        ...('clip' in on ? { clip: given(on.clip ?? []) } : {}),
      });
    },
    place(viewer, set, layerIds) {
      follow(viewer);
      const before = camera.read(viewer);
      set();
      const on = layerIds?.map((id) => known.get(id) ?? unknown(id));
      const framed = !!before && !alike(camera.read(viewer)!, before);
      const { scans } = openScans(viewer);
      const target = (on ?? clip.on).filter((s) => continued(s, scans) !== undefined);
      follow(viewer, { clip: on, camera: framed ? target.slice(0, 1) : [] });
    },
    aim(viewer, set, ids) {
      follow(viewer);
      const { scans } = openScans(viewer);
      const on = ids.map((id) => known.get(id) ?? scans.find((s) => s.id === id));
      set();
      follow(viewer, on.some((s) => s) ? { camera: on.map((s, k) => s ?? unknown(ids[k]!)) } : {});
    },
    scans(viewer) {
      follow(viewer);
      const { scans } = openScans(viewer);
      const streamId = viewer.streamingCloud ? scans[scans.length - 1]!.id : null;
      const open = (h: Held): Scan[] => h.on.flatMap((was) => scans.find((s) => s.id === was.id) ?? []);
      const [cam] = open(camera);
      const box = open(clip);
      const records = box.flatMap((s) => s.record ?? []);
      return {
        ...(cam && (cam.record || cam.id !== streamId) ? { camera: cam.record } : {}),
        ...(records.length > 0 ? { clip: records } : box.some((s) => s.id !== streamId) ? { clip: null } : {}),
      };
    },
    forget() {
      current = null;
      held = false;
      camera.on = clip.on = [];
      known.clear();
    },
  };
}

/** Said when a clip box stays because only some of the scans its corners are on moved. */
export function splitBoxNotice(names: readonly string[]): string {
  const one = names.length === 1;
  return `${names.map((n) => `“${n}”`).join(' and ')} ${one ? 'is' : 'are'} drawn at another place in the scene. The clip box has corners on ${one ? 'it' : 'them'} and on another scan, so it did not move. Check it, or draw it again.`;
}
