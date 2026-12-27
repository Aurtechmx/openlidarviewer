/**
 * shareLinkFrame.test.ts: a view link states its camera from the origin of the
 * scan it is made on, which is where that scan is drawn from when it is opened
 * first.
 */
import { expect, test } from 'vitest';
import { decodeShareState, encodeShareState, shareCamera, shareLinkNotice } from '../src/io/shareState';
import type { ShareState } from '../src/io/shareState';

const ORIGIN: [number, number, number] = [500000, 3000000, 0];
/** The world place of a camera target drawn from `origin`. */
const world = (origin: readonly number[], p: readonly number[]): number[] => p.map((v, i) => v + origin[i]!);

test('a link made on a scan placed 1,000 units from the scene origin recovers the same target on that scan alone', () => {
  // The second scan of the scene: drawn from the project origin, 1,000 units west of its own.
  const frame = { sceneOrigin: [ORIGIN[0] - 1000, ORIGIN[1], ORIGIN[2]] as const, sourceOrigin: ORIGIN };
  const pose = { position: [1000, 0, 10] as [number, number, number], target: [1000, 0, 0] as [number, number, number], mode: 'orbit' as const, fov: 55, projection: 'perspective' as const };
  const camera = shareCamera(pose, frame)!;
  const received = decodeShareState(encodeShareState({ camera, pointSize: 2, pointSizeMode: 'adaptive', colorMode: 'elevation' }))!;
  expect(world(frame.sourceOrigin, received.camera!.target)).toEqual(world(frame.sceneOrigin, pose.target));
  expect(world(frame.sourceOrigin, received.camera!.position)).toEqual(world(frame.sceneOrigin, pose.position));
  expect(received.camera).toMatchObject({ mode: 'orbit', fov: 55, projection: 'perspective' });
  expect(received).toMatchObject({ pointSize: 2, pointSizeMode: 'adaptive', colorMode: 'elevation' });
});

test('a scan placed in plan only keeps its own height', () => {
  const frame = { sceneOrigin: [ORIGIN[0] - 1000, ORIGIN[1] + 250, ORIGIN[2]] as const, sourceOrigin: ORIGIN };
  expect(shareCamera({ position: [1000, -250, 10], target: [1000, -250, 0] }, frame)).toEqual({ position: [0, 0, 10], target: [0, 0, 0] });
});

test('a link made on one scan drawn from its own origin is the link made before', () => {
  const state: ShareState = { camera: { position: [1.25, 2.5, 3.75], target: [4, 5, 6], mode: 'orbit', fov: 55 }, colorMode: 'height', pointSize: 1.5, pointSizeMode: 'adaptive' };
  const camera = shareCamera(state.camera!, { sceneOrigin: ORIGIN, sourceOrigin: ORIGIN })!;
  expect(camera).toEqual(state.camera);
  expect(encodeShareState({ ...state, camera })).toBe(encodeShareState(state));
});

test('with no scan frame to read the link leaves the camera out', () => {
  expect(shareCamera({ position: [0, 0, 10], target: [0, 0, 0] }, null)).toBeNull();
  expect(shareCamera({ position: [0, 0, 10], target: [0, 0, 0] }, { sceneOrigin: [NaN, 0, 0], sourceOrigin: ORIGIN })).toBeNull();
});

test('a link without the frame step still decodes to its camera', () => {
  const old = encodeShareState({ camera: { position: [1, 2, 3], target: [4, 5, 6] }, colorMode: 'height' });
  expect(decodeShareState(old)).toEqual({ camera: { position: [1, 2, 3], target: [4, 5, 6] }, colorMode: 'height' });
});

test('the notice names the scan the link is for when other scans are open', () => {
  expect(shareLinkNotice(true, null)).toBe('View link copied. It restores the camera and colour settings on the same scan file.');
  expect(shareLinkNotice(true, 'north.las')).toBe('View link copied. It restores the camera and colour settings on “north.las”. Open that scan first.');
  expect(shareLinkNotice(false, null)).toMatch(/camera is left out/);
});
