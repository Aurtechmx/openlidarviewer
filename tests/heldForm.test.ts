/**
 * heldForm.test.ts: the form in which work is held for a scan that is not open,
 * and the scene origin of a layer that closed. What these tests would catch: an
 * item, a height or a clip box that is not at its survey position once its
 * record and the origin of its file place it again, and an item on several
 * scans that is read through the wrong one.
 */
import { describe, expect, it } from 'vitest';
import { createDrawnLayers } from '../src/app/drawnLayers';
import { heldForm, type LeavingScan, type LeavingWork } from '../src/app/heldForm';
import type { StoredView } from '../src/app/appContext';
import { recordBase, type SessionLayerRecord } from '../src/io/sessionFrame';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';

type V3 = [number, number, number];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

/** The scene is drawn from the origin of first.las, and second.las beside it from the same one. */
const SCENE: V3 = [399000, 5199000, 10];
const record = (layerId: string, sourceName: string, sourceOrigin: V3, upAxis: 'y' | 'z' = 'z'): SessionLayerRecord =>
  ({ layerId, sourceName, sourceFingerprint: `las\0${sourceName}`, contentFingerprint: `c-${layerId}`, sourceOrigin, sourceToProject: sub(sourceOrigin, SCENE), upAxis });
const FIRST = record('L1', 'first.las', SCENE);
const SECOND = record('L2', 'second.las', [399100, 5199100, 12]);
const drawn = (r: SessionLayerRecord, origin: V3 = SCENE): LeavingScan => ({ record: r, origin });
/** `last` is the last loaded layer, which work that names no scan is on too. The others closed before. */
const scansOf = (last: LeavingScan, ...before: LeavingScan[]): Map<string, LeavingScan> =>
  new Map([['', last], ...[last, ...before].map((s): [string, LeavingScan] => [s.record.layerId, s])]);
const SCANS = scansOf(drawn(SECOND), drawn(FIRST));
const AT: V3 = [399110, 5199120, 14];
const local = sub(AT, SCENE);

const measurement = (over: Partial<Measurement> = {}): Measurement => ({ id: 'm1', kind: 'distance', name: 'Distance 1', points: [local, add(local, [5, 0, 0])], ...over }) as Measurement;
const annotation = (over: Partial<Annotation> = {}): Annotation => ({ id: 'a1', title: 'Crack', localPosition: { x: local[0], y: local[1], z: local[2] }, cameraState: { position: add(local, [20, 30, 40]), target: local }, ...over }) as Annotation;
const view = (over: Partial<StoredView> = {}): StoredView => ({ name: 'North', pose: { position: add(local, [20, 30, 40]), target: local }, scan: SECOND, ...over }) as StoredView;
const box = { box: { min: local, max: add(local, [10, 10, 10]) }, mode: 'keep-inside', enabled: true };
const held = (work: Partial<LeavingWork>, scans: ReadonlyMap<string, LeavingScan> = SCANS) => heldForm({ measurements: [], annotations: [], views: [], ...work }, scans)!;

describe('the form work is held in', () => {
  it('holds nothing when there is no work', () => {
    expect(heldForm({ measurements: [], annotations: [], views: [] }, SCANS)).toBeNull();
  });

  it('names the record of the scan and is local to the origin of its file', () => {
    const h = held({ measurements: [measurement()], annotations: [annotation({ owner: { layerId: 'L2', frame: 'project' } })], views: [view()] });
    expect([h.projectOrigin, h.upAxis]).toEqual([SECOND.sourceOrigin, 'z']);
    // Read with no placement, the base of the record is the origin of the file.
    expect(h.layers).toEqual([{ ...SECOND, sourceToProject: [0, 0, 0] }]);
    expect(recordBase(h.layers[0]!)).toEqual(SECOND.sourceOrigin);
    const [m] = h.measurements, [a] = h.annotations, [v] = h.views!;
    expect([m!.owner, a!.owner, v!.layerId]).toEqual([{ layerId: 'L2', frame: 'source-local' }, { layerId: 'L2', frame: 'source-local' }, 'L2']);
    const { x, y, z } = a!.localPosition;
    for (const at of [m!.points[0]!, [x, y, z], a!.cameraState!.target, v!.view.camera.target]) expect(add(at, SECOND.sourceOrigin)).toEqual(AT);
  });

  it('changes neither the work nor the record', () => {
    const work = { measurements: [measurement()], annotations: [annotation()], views: [view()] }, before = structuredClone([work, SECOND]);
    held(work);
    expect([work, SECOND]).toEqual(before);
  });

  const VOLUME = { referenceZ: 1, cut: 5, fill: 0, net: 5 } as unknown as Measurement['volume'];
  const CHART = [{ height: 2 }, { height: Number.NaN }] as unknown as Measurement['profileChart'];
  it.each<[string, 'y' | 'z', 'y' | 'z' | undefined, number]>([
    ['a Z-up scan', 'z', undefined, 2],
    ['a Y-up scan', 'y', undefined, 1],
    ['a Y-up scan, cut along Z', 'y', 'z', 2],
    ['a Z-up scan, cut along Y', 'z', 'y', 1],
  ])('heights move along the axis they were read along: on %s', (_what, up, derivedUpAxis, k) => {
    const scan = record('L3', 'third.las', [399100, 5199300, 57], up);
    const h = held({ measurements: [measurement({ volume: VOLUME, profileChart: CHART, ...(derivedUpAxis ? { derivedUpAxis } : {}) }), measurement({ id: 'm2' })] }, scansOf(drawn(scan)));
    const by = SCENE[k]! - scan.sourceOrigin[k]!, [m, plain] = h.measurements;
    expect(m!.volume!.referenceZ).toBe(1 + by);
    expect(m!.profileChart!.map((s) => s.height)).toEqual([2 + by, Number.NaN]);
    // The axis travels with the heights, and only with them.
    expect([m!.derivedUpAxis, plain!.derivedUpAxis, h.upAxis]).toEqual([derivedUpAxis ?? up, undefined, up]);
  });

  it('an item on two scans names both, and is local to the one that closed before', () => {
    // second.las is drawn from its own origin; the item stayed at its place for first.las.
    const h = held({ measurements: [measurement({ owner: { layerId: 'L2', frame: 'project' }, pickLayers: ['L2', 'L1'] })] }, scansOf(drawn(SECOND, [399100, 5199100, 12]), drawn(FIRST)));
    expect(h.measurements[0]).toMatchObject({ owner: { layerId: 'L1', frame: 'source-local' }, pickLayers: ['L2', 'L1'] });
    expect(add(h.measurements[0]!.points[0]!, FIRST.sourceOrigin)).toEqual(AT);
    expect(h.layers.map((l) => l.layerId).sort()).toEqual(['L1', 'L2']);
  });

  it('a view keeps its clip box on the scan the box is on', () => {
    const [own, other] = [SECOND, FIRST].map((on) => held({ views: [view({ state: { clip: box }, clipScans: [on] } as unknown as Partial<StoredView>)] }));
    expect(own!.views![0]!.view.clipLayerId).toBeUndefined();
    expect(add(own!.views![0]!.view.clip!.box.min, SECOND.sourceOrigin)).toEqual(AT);
    expect(other!.views![0]!.view.clipLayerId).toBe('L1');
    expect(add(other!.views![0]!.view.clip!.box.min, FIRST.sourceOrigin)).toEqual(AT);
    expect(other!.layers.map((l) => l.layerId).sort()).toEqual(['L1', 'L2']);
  });

  it('a view whose clip box is on a layer with no proven identity is held without the box', () => {
    const [v] = held({ views: [view({ state: { clip: box, colorMode: 'rgb' }, clipScans: [] } as unknown as Partial<StoredView>)] }).views!;
    expect(v!.view.clip).toBeUndefined();
    expect(v!.view.colorMode).toBe('rgb');
    expect(add(v!.view.camera.target, SECOND.sourceOrigin)).toEqual(AT);
  });
});

describe('the scene origin of a layer that closed', () => {
  it('is the one it was drawn from last, until no scan is open', () => {
    const layers = createDrawnLayers();
    layers.follow([{ id: 'v1', origin: SCENE, record: FIRST }, { id: 'v2', origin: SCENE, record: SECOND }], null, false);
    expect([layers.at('L1'), layers.at('L2'), layers.at('L3')]).toEqual([{ record: FIRST, origin: SCENE }, { record: SECOND, origin: SCENE }, undefined]);
    // first.las closes, and second.las is drawn from its own origin.
    layers.follow([{ id: 'v2', origin: SECOND.sourceOrigin, record: SECOND }], null, false);
    expect([layers.at('L1')?.origin, layers.at('L2')?.origin]).toEqual([SCENE, SECOND.sourceOrigin]);
    layers.follow([], null, true);
    expect([layers.at('L1'), layers.at('L2')]).toEqual([undefined, undefined]);
  });
});
