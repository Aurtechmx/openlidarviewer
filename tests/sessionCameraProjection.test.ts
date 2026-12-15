import { describe, it, expect } from 'vitest';
import { serializeSession, parseSession } from '../src/io/session';
import { encodeShareState, decodeShareState } from '../src/io/shareState';
import type { SavedCameraState } from '../src/render/annotate/types';

const ORTHO: SavedCameraState = { position: [1, 2, 3], target: [4, 5, 6], mode: 'orbit', projection: 'orthographic' };

function sessionWith(camera: SavedCameraState): string {
  return serializeSession({
    upAxis: 'z',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    camera,
    views: [{ name: 'Plan', camera }],
    measurements: [],
    annotations: [{
      id: 'an1', title: 'Pin', note: '', type: 'note', createdAt: 1, updatedAt: 1,
      localPosition: { x: 0, y: 0, z: 0 }, cameraState: camera,
    }],
  });
}

describe('camera projection survives a session round trip', () => {
  it('keeps an orthographic session camera, saved view and annotation camera', () => {
    const back = parseSession(sessionWith(ORTHO));
    expect(back.camera?.projection).toBe('orthographic');
    expect(back.views[0].camera.projection).toBe('orthographic');
    expect(back.annotations[0].cameraState?.projection).toBe('orthographic');
  });

  it('keeps an explicit perspective projection', () => {
    const back = parseSession(sessionWith({ ...ORTHO, projection: 'perspective' }));
    expect(back.camera?.projection).toBe('perspective');
    expect(back.views[0].camera.projection).toBe('perspective');
    expect(back.annotations[0].cameraState?.projection).toBe('perspective');
  });

  it('ignores an unknown projection value and leaves a file without one unchanged', () => {
    const doc = JSON.parse(sessionWith(ORTHO)) as Record<string, any>;
    doc.camera.projection = 'fisheye';
    doc.views[0].camera.projection = 7;
    delete doc.annotations[0].cameraState.projection;
    const back = parseSession(JSON.stringify(doc));
    expect(back.camera).toEqual({ position: [1, 2, 3], target: [4, 5, 6], mode: 'orbit' });
    expect('projection' in back.views[0].camera).toBe(false);
    expect('projection' in (back.annotations[0].cameraState ?? {})).toBe(false);
  });
});

describe('camera projection survives a share link round trip', () => {
  it('keeps orthographic and perspective', () => {
    expect(decodeShareState(encodeShareState({ camera: ORTHO }))?.camera?.projection).toBe('orthographic');
    expect(decodeShareState(encodeShareState({ camera: { ...ORTHO, projection: 'perspective' } }))?.camera?.projection).toBe('perspective');
  });

  it('ignores an unknown projection value', () => {
    const bad = { ...ORTHO, projection: 'fisheye' } as unknown as SavedCameraState;
    const back = decodeShareState(encodeShareState({ camera: bad }));
    expect(back?.camera).toEqual({ position: [1, 2, 3], target: [4, 5, 6], mode: 'orbit' });
  });
});
