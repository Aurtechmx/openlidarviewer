/**
 * reviewPackageViews.test.ts: each packaged finding opens a saved view that
 * holds its camera and display settings.
 */
import { describe, it, expect } from 'vitest';
import { planPackageViews } from '../src/review/packageViews';
import type { InspectionSession } from '../src/io/session';
import type { Annotation } from '../src/render/annotate/types';

const cam = (x: number) => ({ position: [x, 0, 10] as [number, number, number], target: [x, 0, 0] as [number, number, number] });

function ann(id: string, title: string, camera = true): Annotation {
  return {
    id,
    title,
    type: 'issue',
    createdAt: 0,
    updatedAt: 0,
    localPosition: { x: 0, y: 0, z: 0 },
    ...(camera ? { cameraState: cam(id.length) } : {}),
  } as Annotation;
}

function session(): InspectionSession {
  return {
    app: 'OpenLiDARViewer',
    kind: 'measurement-session',
    version: 8,
    upAxis: 'z',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    views: [{ name: 'Overview', camera: cam(1), colorMode: 'elevation' }],
    measurements: [],
    annotations: [ann('a1', 'Crack'), ann('a2', 'Spall'), ann('a3', 'Note', false)],
    colorMode: 'intensity',
    classFilter: [7],
  } as unknown as InspectionSession;
}

describe('planPackageViews', () => {
  it('links a finding to an existing view without moving it', () => {
    const p = planPackageViews(session(), [{ id: 'a1', choice: { kind: 'existing', viewName: 'Overview' } }], ['s1']);
    expect(p.views).toEqual([{ id: 'view-1', title: 'Overview', sourceIds: ['s1'], sessionView: 0 }]);
    expect(p.findings[0]!.viewId).toBe('view-1');
    expect(p.session.views).toHaveLength(1);
  });

  it('snapshots the finding camera with the current display settings', () => {
    const p = planPackageViews(session(), [{ id: 'a2', sourceId: 's1', choice: { kind: 'snapshot' } }], ['s1', 's2']);
    expect(p.session.views).toHaveLength(1);
    expect(p.session.views[0]).toMatchObject({ name: 'Finding: Spall', camera: cam(2), colorMode: 'intensity', classFilter: [7] });
    expect(p.views[0]).toMatchObject({ sessionView: 0, sourceIds: ['s1'] });
    expect(p.viewsLeftOut).toEqual(['Overview']);
  });

  it('reports a finding with no camera to snapshot', () => {
    const s = session();
    delete (s as { camera?: unknown }).camera;
    const p = planPackageViews(s, [{ id: 'a3', choice: { kind: 'snapshot' } }], ['s1']);
    expect(p.findings[0]!.viewId).toBeUndefined();
    expect(p.withoutView).toEqual([{ id: 'a3', reason: 'The finding has no recorded camera and the session has none.' }]);
  });

  it('keeps snapshot names unique and shares one entry per session view', () => {
    const s = session();
    s.annotations.push(ann('a4', 'Crack'));
    const p = planPackageViews(
      s,
      [
        { id: 'a1', choice: { kind: 'snapshot' } },
        { id: 'a4', choice: { kind: 'snapshot' } },
        { id: 'a2', choice: { kind: 'existing', viewName: 'Overview' } },
      ],
      ['s1'],
      ['Overview'],
    );
    expect(p.session.views.map((v) => v.name)).toEqual(['Overview', 'Finding: Crack', 'Finding: Crack (2)']);
    expect(p.views.map((v) => v.sessionView)).toEqual([0, 1, 2]);
    expect(p.findings[2]!.viewId).toBe('view-1');
  });

  it('does not change the input session', () => {
    const s = session();
    planPackageViews(s, [{ id: 'a1', choice: { kind: 'snapshot' } }], ['s1']);
    expect(s.views).toHaveLength(1);
  });

  it('refuses an unknown finding or view name', () => {
    expect(() => planPackageViews(session(), [{ id: 'zz', choice: { kind: 'snapshot' } }], [])).toThrow(/not in the session/);
    expect(() => planPackageViews(session(), [{ id: 'a1', choice: { kind: 'existing', viewName: 'Nope' } }], [])).toThrow(/not in the session/);
  });
});

describe('two saved views with one name', () => {
  const twins = (): InspectionSession => ({
    ...session(),
    views: [{ name: 'A', camera: cam(1), colorMode: 'rgb' }, { name: 'B', camera: cam(2) }, { name: 'A', camera: cam(3), colorMode: 'classification' }],
  } as unknown as InspectionSession);

  it('opens the one at the chosen place', () => {
    const p = planPackageViews(twins(), [
      { id: 'a1', choice: { kind: 'existing', viewName: 'A', viewIndex: 0 } },
      { id: 'a2', choice: { kind: 'existing', viewName: 'A', viewIndex: 2 } },
    ], ['s1']);
    expect(p.session.views.map((v) => v.colorMode)).toEqual(['rgb', 'classification']);
    expect(p.findings.map((f) => p.views.find((v) => v.id === f.viewId)!.sessionView)).toEqual([0, 1]);
    expect(p.viewsLeftOut).toEqual(['B']);
  });

  it('refuses a place that holds another view, or none', () => {
    for (const viewIndex of [1, 3, -1, 0.5]) {
      expect(() => planPackageViews(twins(), [{ id: 'a1', choice: { kind: 'existing', viewName: 'A', viewIndex } }], [])).toThrow(/"A" is not in the session/);
    }
  });

  it('opens the last one when no place is given', () => {
    const p = planPackageViews(twins(), [{ id: 'a1', choice: { kind: 'existing', viewName: 'A' } }], ['s1']);
    expect(p.session.views.map((v) => v.colorMode)).toEqual(['classification']);
  });
});

describe('the scans of a view made for a finding', () => {
  const record = (layerId: string, at: [number, number, number], toProject: [number, number, number] = [0, 0, 0]) => ({
    layerId, sourceFingerprint: `${layerId}.las|1000`, contentFingerprint: `c-${layerId}`, sourceName: `${layerId}.las`, sourceOrigin: at, sourceToProject: toProject, upAxis: 'z' as const,
  });
  const CLIP = { box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-inside' as const, enabled: true };
  /** Two scans; the summary is of `one`. */
  const two = (over: Record<string, unknown> = {}): InspectionSession => ({
    ...session(),
    scanSummary: { fileName: 'one.las', sourcePoints: 1000, contentFingerprint: 'c-one', boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] },
    projectFrame: { projectOrigin: [0, 0, 0], layers: [record('one', [0, 0, 0]), record('two', [500, 0, 0], [500, 0, 0])] },
    clip: CLIP,
    ...over,
  } as unknown as InspectionSession);
  const onLayer = (layerId: string, frame: 'project' | 'source-local' = 'project'): Annotation => ({ ...ann('a1', 'Crack'), owner: { layerId, frame } });
  const viewOf = (s: InspectionSession, id = 'a1') => planPackageViews(s, [{ id, choice: { kind: 'snapshot' } }], ['one', 'two']);

  it('are the scan of the finding for the camera, and the recorded one for the clip box', () => {
    const v = viewOf(two({ annotations: [onLayer('one')], clipLayerId: 'two' })).session.views[0]!;
    expect(v).toMatchObject({ layerId: 'one', clipLayerId: 'two', clip: CLIP, camera: cam(2) });
  });

  it('name the scan of the summary for a clip box that records none', () => {
    const v = viewOf(two({ annotations: [onLayer('two')] })).session.views[0]!;
    expect(v).toMatchObject({ layerId: 'two', clipLayerId: 'one' });
  });

  it('move a clip box on a streamed scan to the origin its record is read from', () => {
    const streamed = { ...record('preview-big', [100, 0, 0], [60, 0, 0]), sourceName: 'big.laz', contentFingerprint: 'c-big' };
    const v = viewOf(two({
      annotations: [onLayer('two')], scanSummary: { fileName: 'big.laz', sourcePoints: 9, contentFingerprint: 'c-big', streamOrigin: [100, 0, 0] },
      projectFrame: { projectOrigin: [40, 0, 0], layers: [record('two', [500, 0, 0], [460, 0, 0]), streamed] },
    })).session.views[0]!;
    expect(v).toMatchObject({ layerId: 'two', clipLayerId: 'preview-big' });
    expect(v.clip!.box).toEqual({ min: [60, 0, 0], max: [61, 1, 1] });
  });

  it('follow the camera on screen when the finding has none', () => {
    const v = viewOf(two({ annotations: [ann('a3', 'Note', false)], camera: cam(9), cameraLayerId: 'two', clipLayerId: 'two' }), 'a3').session.views[0]!;
    expect(v).toMatchObject({ camera: cam(9), layerId: 'two' });
    expect(v).not.toHaveProperty('clipLayerId');
  });

  it('read a camera local to its own file through the record of that file', () => {
    const v = viewOf(two({ annotations: [onLayer('two', 'source-local')] })).session.views[0]!;
    expect(v.layerId).toBe('two');
    expect(v.camera.position).toEqual([502, 0, 10]);
    expect(v.camera.target).toEqual([502, 0, 0]);
  });

  it('withhold the view when the file cannot say which scan the clip box is on', () => {
    const p = viewOf(two({ annotations: [onLayer('two')], scanSummary: { fileName: 'other.las', sourcePoints: 5, boundsMin: [0, 0, 0] } }));
    expect(p.session.views).toEqual([]);
    expect(p.withoutView).toEqual([{ id: 'a1', reason: 'The session does not record which scan the clip box is on.' }]);
  });

  it('are not named in a session of one scan with no layer record', () => {
    const v = viewOf(two({ annotations: [onLayer('one')], projectFrame: undefined })).session.views[0]!;
    expect(v.clip).toEqual(CLIP);
    expect(v).not.toHaveProperty('layerId');
    expect(v).not.toHaveProperty('clipLayerId');
  });

  it('leave out a clip box that is off, and state the clip as clear', () => {
    const v = viewOf(two({ annotations: [onLayer('one')], clip: { ...CLIP, enabled: false }, clipLayerId: 'two', display: { revision: 1, cleared: ['classes'] } })).session.views[0]!;
    expect(v).not.toHaveProperty('clip');
    expect(v).not.toHaveProperty('clipLayerId');
    expect(v.display).toEqual({ revision: 1, cleared: ['classes', 'clip'] });
  });
});
