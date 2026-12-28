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
 * are kept, also while the scan is closed, so a session names the scan the
 * camera and the clip box were left on. When the scan is drawn from another
 * origin, or its file opens again, the camera and the clip box are moved by the
 * difference. Another scan that moves leaves them where they are. On several
 * scans they move when all of those move alike; else they stay, and a message
 * says so for the clip box.
 *
 * A clip box whose scan left while a scan of another frame stays would cut that
 * one at a wrong place, so {@link SceneFollow.release} takes it out of the scene
 * and holds it. It is put back when its file opens again. So is one on the
 * preview of a large file that ends with nothing else open. A box set while no
 * scan is open, or by a view of a session that waits for its scan, leaves the
 * scene with that session; any other box on an open scan stays then
 * ({@link SceneFollow.keep}).
 */
import type { Viewer } from '../render/Viewer';
import type { BoxBounds } from '../render/measure/geometry';
import { recordBase, shiftClip, type SessionLayerRecord } from '../io/sessionFrame';
import type { ClipBox } from '../render/clip/clipBox';
import { heldSessionClip, holdSessionClip, pendingSessionWaits } from './pendingSessionRestore';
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

/** A scan that closed: the origin it was last drawn from, and its record placed there, null when it has no proven identity. */
export interface ClosedScan {
  readonly at: Vec3;
  readonly record: SessionLayerRecord | null;
}

/**
 * The scans the camera and the clip box are on. Null for a layer with no proven
 * identity; absent when that scan is not open, has no record, or none is known.
 * `closed` has the scan of a clip box, or of a camera that was put on it, when
 * all scans it is on are closed.
 */
export interface SceneScans {
  readonly camera?: SessionLayerRecord | null;
  readonly clip?: readonly SessionLayerRecord[] | null;
  readonly closed?: { readonly camera?: ClosedScan; readonly clip?: ClosedScan };
}

export interface SceneFollowDeps {
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly activeId: () => string | null;
  /**
   * The clip box as its panel holds it, which keeps the bounds while the clip is
   * off. `placed` counts the boxes set anew; a resize is none. `turnedOff` is a
   * box the user set, while the clip is off. `release` forgets the box and fits
   * a new one, and `setState` shows one that is in the viewer.
   */
  readonly clipPanel?: {
    readonly box: BoxBounds; readonly placed: number; moveBy(d: Vec3): void;
    readonly turnedOff?: ClipBox | null; release?(): void; setState?(clip: ClipBox): void;
  };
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
  /** The scans the camera and the clip box are on, open or closed. */
  scans(viewer: Viewer): SceneScans;
  /**
   * Take a clip box the user set out of the scene when no scan it is on is open,
   * and hold it for its file. Returns what to tell the user, or null when the
   * box stays or there is none. With no scan open, one of a session that waits is not held.
   */
  release(viewer: Viewer): string | null;
  /**
   * Called before the work of a waiting session is cleared from the scene.
   * Returns what puts the clip box back after that, or null when there is none
   * on an open scan or it is of that session.
   */
  keep(viewer: Viewer): (() => void) | null;
  /** Every scan is closed: the camera and the clip box are on none. */
  forget(): void;
}

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const alike = (a: readonly number[], b: readonly number[]): boolean => a.every((c, k) => Math.abs(c - b[k]!) < 1e-6);

/** The record of a scan, placed at the scene origin it is drawn from. */
const placedAt = (r: SessionLayerRecord, at: Vec3): SessionLayerRecord => ({ ...r, sourceToProject: minus(r.sourceOrigin, at) });

/** The origin of a scan that is not known. */
const NOWHERE: Vec3 = [0, 0, 0];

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
  /** The scan of the camera was given with it, and not taken to be the current one. */
  let aimed = false;
  /** `Viewer.cameraPlaced` when last read. */
  let placed = 0;
  /** `clipPanel.placed` when last read. */
  let boxPlaced = 0;
  /** The clip box was set while no scan was open, or by a view of a session that waits for its scan. */
  let onNone = false;
  /** The open scans met with their record. A file that opens again is a scan not met yet. */
  let met = new Set<string>();
  /** The scans that were open at the last call. */
  let wasOpen = new Set<string>();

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
  const unknown = (id: string): Scan => ({ id: `closed ${id}`, at: NOWHERE, record: null });

  /** The box the user set, on or off. */
  const ownBox = (viewer: Viewer): ClipBox | null => viewer.getClip() ?? clipPanel?.turnedOff ?? null;

  /** Put `box` in the scene, on the scans `on`. */
  const show = (viewer: Viewer, box: ClipBox, on: readonly Scan[]): void => {
    viewer.setClip(box);
    clipPanel?.setState?.(box);
    clip.on = on;
    clip.seen = clip.read(viewer);
    boxPlaced = clipPanel?.placed ?? 0;
    onNone = false;
  };

  /** Put a held box in the scene when its file has opened, unless another box is set. */
  const putBack = (viewer: Viewer, scans: readonly Scan[]): void => {
    const kept = heldSessionClip();
    if (!(kept?.fromScene || kept?.onOpen) || ownBox(viewer)) return;
    const scan = scans.find((s) => s.record && !met.has(s.id) && (s.record.layerId === kept.on.layerId || sameSource(s.record, kept.on)));
    if (!scan) return;
    holdSessionClip(null);
    show(viewer, shiftClip(kept.clip, minus(recordBase(kept.on), scan.at)), [scan]);
  };

  const follow = (viewer: Viewer, on: { readonly camera?: readonly Scan[]; readonly clip?: readonly Scan[] } = {}): void => {
    const { scans, now } = openScans(viewer);
    putBack(viewer, scans);
    const setOn = current ?? now;
    if (viewer.cameraPlaced !== placed) held = false;
    const boxAnew = !!clipPanel && clipPanel.placed !== boxPlaced;
    const resized = !!clipPanel && !boxAnew;
    for (const [h, given] of [[camera, on.camera], [clip, on.clip]] as const) {
      const value = h.read(viewer);
      if (!value) { h.seen = null; h.on = []; continue; }
      // A scan that closed since the last call was still open when the camera or the box was moved by hand.
      const stays = (h === camera ? held : resized) && h.on.some((was) => wasOpen.has(was.id) || continued(was, scans) !== undefined);
      const anew = !given?.length && (h.on.length === 0 || !h.seen || (h === clip && boxAnew) || (!stays && !alike(value, h.seen)));
      if (given?.length) h.on = given;
      else if (anew) h.on = setOn ? [setOn] : [];
      if (h === camera && (given?.length || anew)) aimed = !anew;
      if (h === clip && (given?.length || boxAnew || !h.seen || !alike(value, h.seen))) onNone = scans.length + wasOpen.size === 0 && ownBox(viewer) !== null;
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
    wasOpen = new Set(scans.map((s) => s.id));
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
      // A view that names no scan is of the session that waits: the views of an open scan name it.
      if ('clip' in on && !on.clip?.length && pendingSessionWaits()) onNone = ownBox(viewer) !== null;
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
      const closed = (h: Held): ClosedScan | undefined => {
        const was = open(h).length > 0 ? undefined : h.on.find((s) => s.at !== NOWHERE);
        return was && { at: was.at, record: was.record && placedAt(was.record, was.at) };
      };
      const [cameraWas, clipWas] = [aimed ? closed(camera) : undefined, closed(clip)];
      return {
        ...(cam && (cam.record || cam.id !== streamId) ? { camera: cam.record } : {}),
        ...(records.length > 0 ? { clip: records } : box.some((s) => s.id !== streamId) ? { clip: null } : {}),
        ...(cameraWas || clipWas ? { closed: { ...(cameraWas ? { camera: cameraWas } : {}), ...(clipWas ? { clip: clipWas } : {}) } } : {}),
      };
    },
    release(viewer) {
      follow(viewer);
      const box = ownBox(viewer), [was] = clip.on, { scans } = openScans(viewer);
      if (!box || !was || (onNone && scans.length === 0) || clip.on.some((s) => continued(s, scans) !== undefined)) return null;
      const { record, at } = was, before = heldSessionClip();
      if (record) holdSessionClip({ clip: box, on: placedAt(record, at), fromScene: true });
      viewer.setClip(null);
      clipPanel?.release?.();
      clip.on = [];
      return record ? keptBox(record.sourceName, before?.on.sourceName) : CLEARED_BOX;
    },
    keep(viewer) {
      follow(viewer);
      const { on } = clip, { scans } = openScans(viewer);
      const box = onNone || !on.some((s) => continued(s, scans)) ? null : ownBox(viewer);
      return box && (() => show(viewer, box, on));
    },
    forget() {
      current = null;
      held = onNone = false;
      camera.on = clip.on = [];
      known.clear();
    },
  };
}

/** Said when the clip box of `name` was taken out of the scene and is held for that file, in the place of one held for `before`. */
const keptBox = (name: string, before?: string): string =>
  `The clip box on “${name}” is kept${!before ? '' : before === name ? ' in place of an earlier one' : ` in place of the one on “${before}”`}. It comes back when the file opens again, unless another box is set.`;
/** Said when it was on a scan with no proven identity, so no record can hold it. */
const CLEARED_BOX = 'The clip box was on a scan that is not open, so it was cleared. Draw it again.';

/** Said when a clip box stays because only some of the scans its corners are on moved. */
export function splitBoxNotice(names: readonly string[]): string {
  const one = names.length === 1;
  return `${names.map((n) => `“${n}”`).join(' and ')} ${one ? 'is' : 'are'} drawn at another place in the scene. The clip box has corners on ${one ? 'it' : 'them'} and on another scan, so it did not move. Check it, or draw it again.`;
}
