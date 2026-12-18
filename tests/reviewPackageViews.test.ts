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
