/**
 * sceneFollow.test.ts: the camera and the clip box are on the scan that was
 * current when each was set, and move when that scan is drawn elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { createSceneFollow } from '../src/app/sceneFollow';
import { setStreamRecord } from '../src/io/previewRecord';
import { fingerprintKey } from '../src/model/layerFingerprintKey';
import type { SessionLayerRecord } from '../src/io/sessionFrame';
import type { Viewer } from '../src/render/Viewer';
import type { ClipBox } from '../src/render/clip/clipBox';

type V3 = [number, number, number];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];

const key = (name: string): string => fingerprintKey({ format: 'las', fileName: name, sourcePoints: 10, origin: [0, 0, 0], extent: [1, 1, 1], crs: null } as never);

/** A scene of layers and one stream, with a clip panel that holds the box. */
function scene() {
  const layers = new Map<string, { name: string; at: V3; bound: boolean }>();
  let active: string | null = null;
  let stream: { id: string; renderOrigin: V3 } | null = null;
  let clip: ClipBox | null = null;
  const pose = { position: [0, 0, 0] as V3, target: [0, 0, 0] as V3 };
  const panel = { box: { min: [0, 0, 0] as V3, max: [1, 1, 1] as V3 }, placed: 0, moveBy(d: readonly number[]) { panel.box = { min: add(panel.box.min, d), max: add(panel.box.max, d) }; } };
  const viewer = {
    clouds: () => [...layers.keys()],
    getCloud: (id: string) => { const l = layers.get(id); return l && { sourceOrigin: l.at, sourceFormat: 'las', sourceDigest: `digest of ${l.name}` }; },
    layerProjectOffset: () => null,
    get streamingCloud() { return stream; },
    getClip: () => clip, setClip: (c: ClipBox | null) => { clip = c; },
    cameraGoal: () => pose,
    moveCameraBy: (d: readonly number[]) => { pose.position = add(pose.position, d); pose.target = add(pose.target, d); },
  } as unknown as Viewer;
  const identity = { recordFor: (id: string) => { const l = layers.get(id); return l?.bound ? { layerId: `layer_${id}`, fingerprint: key(l.name), displayName: l.name } : null; } };
  const f = createSceneFollow({ identity: identity as never, activeId: () => active, clipPanel: panel });
  const follow = (on?: SessionLayerRecord): void => f.follow(viewer, on && { camera: on, clip: [on] });
  return {
    follow, panel, pose, forget: () => f.forget(),
    put: (id: string, at: V3, name = id, bound = true) => { layers.set(id, { name, at, bound }); follow(); },
    drop: (id: string) => { layers.delete(id); follow(); },
    activate: (id: string | null) => { active = id; follow(); },
    stream: (s: typeof stream) => { stream = s; follow(); },
    /** Set the box anew. */
    box: (min: V3, on = true) => { panel.placed++; panel.box = { min, max: add(min, [1, 1, 1]) }; clip = on ? { box: panel.box, mode: 'keep-inside', enabled: true } : null; },
    clip: () => clip,
  };
}
const streamAt = (id: string, name: string, at: V3): { id: string; renderOrigin: V3 } => {
  const s = { id, renderOrigin: at };
  setStreamRecord(s, { layerId: `preview-${id}`, sourceFingerprint: key(name), contentFingerprint: `digest of ${name}`, sourceName: name, sourceOrigin: at, sourceToProject: [0, 0, 0], upAxis: 'z' });
  return s;
};

describe('the clip box', () => {
  it('moves with its scan while the clip is off, in the panel that keeps it', () => {
    const s = scene();
    s.put('a', [100, 0, 0]);
    s.activate('a');
    s.box([5, 5, 5], false);
    s.put('a', [90, 0, 0]);
    expect(s.panel.box.min).toEqual([15, 5, 5]);
    expect(s.clip()).toBeNull();
  });

  it('is one box in the viewer and the panel', () => {
    const s = scene();
    s.put('a', [100, 0, 0]);
    s.activate('a');
    s.box([5, 5, 5]);
    s.put('a', [90, 0, 0]);
    expect(s.panel.box).toEqual(s.clip()!.box);
    expect(s.clip()!.box.min).toEqual([15, 5, 5]);
  });

  it('goes on the scan that is current when it is set anew', () => {
    const s = scene();
    s.put('a', [100, 0, 0]);
    s.activate('a');
    s.box([5, 5, 5]);
    s.put('b', [200, 0, 0]);
    s.activate('b');
    s.put('b', [190, 0, 0]);
    expect(s.panel.box.min).toEqual([5, 5, 5]);
    s.box([6, 6, 6]);
    s.put('a', [90, 0, 0]);
    expect(s.panel.box.min).toEqual([6, 6, 6]);
    s.put('b', [180, 0, 0]);
    expect(s.panel.box.min).toEqual([16, 6, 6]);
  });

  it('is on the streamed scan while one is open, and on the active layer after it is closed', () => {
    const s = scene();
    s.put('a', [100, 0, 0]);
    s.activate('a');
    s.stream(streamAt('s', 's.las', [50, 0, 0]));
    s.box([5, 5, 5]);
    s.put('a', [90, 0, 0]);
    expect(s.panel.box.min).toEqual([5, 5, 5]);
    s.stream(null);
    s.box([6, 6, 6]);
    s.put('a', [80, 0, 0]);
    expect(s.panel.box.min).toEqual([16, 6, 6]);
  });

  it('goes from the preview of a file on the layer its sample opens as', () => {
    const s = scene();
    s.stream(streamAt('s', 's.las', [50, 0, 0]));
    s.box([5, 5, 5]);
    s.stream(null);
    s.put('c', [40, 0, 0], 's.las', false);
    expect(s.panel.box.min).toEqual([5, 5, 5]);
    s.put('c', [40, 0, 0], 's.las');
    expect(s.panel.box.min).toEqual([15, 5, 5]);
  });

  it('of a closed scan does not go on a copy of its file that was open beside it', () => {
    const s = scene();
    s.put('a', [100, 0, 0], 'x.las');
    s.put('b', [90, 0, 0], 'x.las');
    s.activate('a');
    s.box([5, 5, 5]);
    s.drop('a');
    s.activate('b');
    expect(s.panel.box.min).toEqual([5, 5, 5]);
  });

  it('is on no scan once every scan is closed', () => {
    const s = scene();
    s.put('a', [100, 0, 0], 'x.las');
    s.activate('a');
    s.box([5, 5, 5]);
    s.follow();
    s.drop('a');
    s.forget();
    s.put('b', [90, 0, 0], 'x.las');
    s.activate('b');
    expect(s.panel.box.min).toEqual([5, 5, 5]);
  });
});

describe('the camera', () => {
  it('framed on a file as it opens again is not moved by where the file was drawn before', () => {
    const s = scene();
    s.put('a', [100, 0, 0]);
    s.put('b', [200, 0, 0], 'b.las');
    s.activate('b');
    s.pose.target = [7, 0, 0];
    s.drop('b');
    s.activate('a');
    s.put('b2', [180, 0, 0], 'b.las', false);
    s.activate('b2');
    s.pose.target = [3, 0, 0];
    s.put('b2', [180, 0, 0], 'b.las');
    expect(s.pose.target).toEqual([3, 0, 0]);
    s.put('b2', [170, 0, 0], 'b.las');
    expect(s.pose.target).toEqual([13, 0, 0]);
  });

  it('goes on the open scan of a file whose earlier record is named', () => {
    const s = scene();
    s.stream(streamAt('v', 'x.las', [200, 0, 0]));
    s.pose.target = [7, 0, 0];
    s.follow({ layerId: 'layer_x', sourceFingerprint: key('x.las'), contentFingerprint: 'digest of x.las', sourceName: 'x.las', sourceOrigin: [100, 0, 0], sourceToProject: [0, 0, 0], upAxis: 'z' });
    expect(s.pose.target).toEqual([-93, 0, 0]);
  });
});
