/**
 * tests/sessionGroupMembersFreshPage.test.ts
 *
 * A layer group names its members by stable layer id, and a stable id is
 * minted per page. A session read in a fresh page therefore finds each member
 * through the source record its group stores, by the same key, origin, axis,
 * EPSG and content rules a project frame record uses. These tests run save →
 * fresh page → import → save → import through the real writer, importer and
 * Layers panel, with new ids on every page, for scans with and without a
 * shared frame.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import * as sessionModule from '../src/io/session';
import { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict, sessionScanOrigin, serializeSession } from '../src/io/session';
import type { InspectionSession, SessionLayerGroup } from '../src/io/session';
import { resolveLayerGroups, type LiveLayerEvidence } from '../src/io/sessionOwnership';
import { fingerprintKey } from '../src/model/layerIdentity';
import { importSession, type SessionIoDeps, type SessionModule } from '../src/app/sessionIo';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import { projectFrameInputFrom, sceneOriginFor } from '../src/app/projectFrame';
import { clearPendingSessionRestore } from '../src/app/pendingSessionRestore';
import { LayerGroupsPanel } from '../src/ui/LayerGroupsPanel';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ fragment: true }));
afterEach(() => clearPendingSessionRestore());

type V3 = [number, number, number];

interface Scan {
  readonly name: string;
  readonly points: number;
  readonly span: V3;
  readonly so: V3;
  /** Declared horizontal EPSG, or null for a local scan with no CRS. */
  readonly epsg: number | null;
  /** The sampled content fingerprint of the file's bytes. */
  readonly content?: string;
}

const content = (c: string): string => `olvsrc1-file:${c.repeat(64).slice(0, 64)}`;
const UTM = (epsg: number) => ({ name: `UTM ${epsg}`, epsg, linearUnit: 'metre' });

const P1: Scan = { name: 'north.las', points: 30351, span: [40, 30, 0.5], so: [500_000, 4_000_000, 99], epsg: 32613, content: content('a') };
const P2: Scan = { name: 'south.las', points: 2601, span: [10, 10, 0], so: [500_100, 4_000_000, 50], epsg: 32613, content: content('b') };
const L1: Scan = { name: 'room.las', points: 1200, span: [6, 4, 3], so: [0, 0, 0], epsg: null, content: content('c') };
const L2: Scan = { name: 'hall.las', points: 800, span: [12, 3, 3], so: [0, 0, 0], epsg: null, content: content('d') };

const keyOf = (s: Scan): string => fingerprintKey({
  fileName: s.name, sourcePoints: s.points, width: s.span[0], depth: s.span[1], height: s.span[2],
  ...(s.epsg != null ? { epsg: s.epsg, crs: UTM(s.epsg).name } : {}), origin: s.so,
});

/** The project origin of a set of open scans: the per-axis floor. */
const floorOf = (scans: readonly Scan[]): V3 => [0, 1, 2].map((k) => Math.min(...scans.map((s) => s.so[k]!))) as V3;

let serial = 0;

/**
 * One page: the open scans in load order, each with an id this page minted,
 * the active one, a Layers panel, and whether the scans share a project frame.
 */
class Page {
  readonly ids: string[];
  readonly toasts: string[] = [];
  readonly panel: LayerGroupsPanel;
  active: number;
  private readonly page = ++serial;
  readonly scans: Scan[];
  constructor(scans: Scan[], opts: { shared?: boolean; active?: number } = {}) {
    this.scans = scans;
    this.ids = scans.map((s, i) => `layer_${this.page}_${i}_${s.content?.slice(-4)}`);
    this.active = opts.active ?? scans.length - 1;
    this.shared = !!opts.shared;
    this.panel = new LayerGroupsPanel(new FakeEl('div') as unknown as HTMLElement, {
      layerIds: () => this.scans.map((_, i) => `cloud_${i}`),
      nameOf: (v) => this.scans[Number(v.slice(6))]!.name,
      rowFor: () => null,
      visibilityOf: () => true,
      setVisible: () => {},
      stableIdOf: (v) => this.ids[Number(v.slice(6))] ?? null,
    });
  }
  private readonly shared: boolean;
  get frameOrigin(): V3 | null {
    return this.shared && this.scans.length >= 2 ? floorOf(this.scans) : null;
  }
  layerOrigin(id: string): V3 | null {
    const i = this.ids.indexOf(id);
    if (i < 0) return null;
    return sceneOriginFor(this.frameOrigin, this.scans[i]!.so, this.frameOrigin ? { vertical: false } : null);
  }
  private readonly clouds: object[] = [];
  /** One object per open scan, as the viewer holds it. */
  private cloud(i: number): object {
    const s = this.scans[i]!;
    return this.clouds[i] ??= {
      name: s.name, pointCount: s.points, declaredPointCount: s.points, sourceFormat: 'las', sourceOrigin: s.so, sourceDigest: s.content,
      bounds: () => ({ min: [0, 0, 0], max: s.span }),
      metadata: s.epsg != null ? { crs: UTM(s.epsg) } : {},
    };
  }
  /** Put the scans at these indices in one group, as the user would. */
  group(name: string, indices: number[]): void {
    this.panel.restoreFromSession([{ id: 'g', name, memberIds: indices.map((i) => this.ids[i]!) }]);
  }
  /** The open members of each group, as scan names. */
  members(): string[][] {
    return this.panel.groupsForSession().map((g) => g.memberIds.filter((id) => this.ids.includes(id)).map((id) => this.scans[this.ids.indexOf(id)]!.name));
  }

  importDeps(): SessionIoDeps {
    const viewer = {
      clouds: () => this.scans.map((_, i) => `cloud_${i}`),
      hasStreamingCloud: false,
      streamingCloud: null,
      getCloud: (v: string) => (this.scans[Number(v.slice(6))] ? this.cloud(Number(v.slice(6))) : undefined),
      measure: { loadMeasurements: () => {}, getMeasurements: () => [] },
      annotate: { loadAnnotations: () => {}, getAnnotations: () => [] },
    };
    const module: SessionModule = { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict, sessionScanOrigin };
    const evidence = (s: Scan, i: number): LiveLayerEvidence => ({
      layerId: this.ids[i]!, fingerprint: keyOf(s), contentFingerprint: s.content, sourceOrigin: s.so, upAxis: 'z', epsg: s.epsg,
    });
    return {
      viewerReady: Promise.resolve(),
      getViewer: () => viewer as never,
      loadSession: async () => module,
      appVersion: 'test',
      getActiveScanId: () => `cloud_${this.active}`,
      getActiveLayerId: () => this.ids[this.active]!,
      getActiveCloud: () => this.cloud(this.active) as never,
      exportOrigin: () => this.layerOrigin(this.ids[this.active]!)!,
      layerOrigin: (id) => this.layerOrigin(id),
      projectOrigin: () => this.frameOrigin,
      liveLayers: () => this.scans.map(evidence),
      bookmarks: { restore: () => {}, names: () => [] },
      setInspectorViews: () => {},
      restoreLayerGroups: (g) => this.panel.restoreFromSession(g),
      refreshMeasurePanel: () => {},
      refreshAnnotationPanel: () => {},
      applyViewState: () => {},
      setCrsOverride: () => null,
      showToast: (m) => { this.toasts.push(m); },
      setDropError: (m) => { throw new Error(`drop error: ${m}`); },
    };
  }

  saveDeps(): SessionSnapshotDeps {
    const viewer = { clouds: () => [], streamingCloud: null, measure: { unitSystem: 'metric', getMeasurements: () => [] }, annotate: { getAnnotations: () => [] } };
    const frame = this.frameOrigin;
    return {
      getViewer: () => viewer as never,
      activeCloud: () => this.cloud(this.active) as never,
      analysedResult: () => null,
      verticalUnitToMetres: () => null,
      captureViewState: () => ({}) as never,
      savedViews: () => [],
      origin: () => this.layerOrigin(this.ids[this.active]!)!,
      crs: () => null,
      layerGroups: () => this.panel.groupsForSession(),
      appVersion: 'test',
      projectFrame: (force) => projectFrameInputFrom({
        frame: frame ? { projectOrigin: frame } : null,
        layerIds: this.scans.map((_, i) => `cloud_${i}`),
        cloud: (v) => this.cloud(Number(v.slice(6))) as never,
        record: (v) => {
          const i = Number(v.slice(6));
          return { layerId: this.ids[i]!, fingerprint: keyOf(this.scans[i]!), displayName: this.scans[i]!.name };
        },
        placement: () => (frame ? { vertical: false } : null),
      }, force),
    };
  }

  saveText(): string {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    try {
      return serializeActiveSession(sessionModule, this.saveDeps());
    } finally {
      vi.useRealTimers();
    }
  }

  save(): InspectionSession {
    return parseSession(this.saveText());
  }

  async import(session: InspectionSession): Promise<boolean> {
    const text = JSON.stringify(session);
    return importSession({ text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File, {}, this.importDeps());
  }
}

describe('group members in a session read in a fresh page', () => {
  it('keep a single projected scan in its group', async () => {
    const p1 = new Page([P1]);
    p1.group('Survey', [0]);
    const saved = p1.save();
    expect(saved.projectFrame).toBeUndefined();
    const p2 = new Page([P1]);
    expect(p2.ids[0]).not.toBe(p1.ids[0]);
    await p2.import(saved);
    expect(p2.members()).toEqual([['north.las']]);
    expect(p2.save().layerGroups![0]!.memberIds).toEqual([p2.ids[0]]);
  });

  it('keep a single local scan with no CRS in its group', async () => {
    const p1 = new Page([L1]);
    p1.group('Rooms', [0]);
    const p2 = new Page([L1]);
    await p2.import(p1.save());
    expect(p2.members()).toEqual([['room.las']]);
  });

  it('keep one grouped scan of two local scans with no shared frame', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0]);
    const saved = p1.save();
    expect(saved.projectFrame?.layers.map((l) => l.sourceToProject)).toEqual([[0, 0, 0], [0, 0, 0]]);
    const p2 = new Page([L1, L2]);
    await p2.import(saved);
    expect(p2.members()).toEqual([['room.las']]);
  });

  it('keep two grouped local scans opened in the reverse order', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0, 1]);
    const saved = p1.save();
    // Opened the other way round, with the session's own scan active.
    const p2 = new Page([L2, L1], { active: 0 });
    await p2.import(saved);
    expect(p2.members()).toEqual([['room.las', 'hall.las']]);
    expect(p2.save().layerGroups![0]!.memberIds).toEqual([p2.ids[1], p2.ids[0]]);
  });

  it('keep two projected scans that share a frame, as before', async () => {
    const p1 = new Page([P1, P2], { shared: true });
    p1.group('Survey', [0, 1]);
    const saved = p1.save();
    expect(saved.projectFrame?.layers).toHaveLength(2);
    const p2 = new Page([P2, P1], { shared: true });
    await p2.import(saved);
    expect(p2.members()).toEqual([['north.las', 'south.las']]);
  });

  it('keep the membership through a save and a third page', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0, 1]);
    const p2 = new Page([L1, L2]);
    await p2.import(p1.save());
    const p3 = new Page([L1, L2]);
    await p3.import(p2.save());
    expect(p3.members()).toEqual([['room.las', 'hall.las']]);
  });
});

describe('group members that cannot be placed', () => {
  it('do not cross-match a file of the same name with different bytes', async () => {
    const copy: Scan = { ...L1, content: content('e') };
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0]);
    const saved = p1.save();
    const p2 = new Page([copy, L2]);
    await p2.import(saved);
    expect(p2.members()).toEqual([[]]);
    expect(p2.toasts.join(' ')).toMatch(/1 layer group member is waiting for its scan \(“room\.las”\)/);
    // With both open, the member is the file with its own bytes.
    const p3 = new Page([copy, L1, L2]);
    await p3.import(saved);
    expect(p3.members()).toEqual([['room.las']]);
    expect(p3.panel.groupsForSession()[0]!.memberIds).toEqual([p3.ids[1]]);
  });

  it('keep a member whose scan is not open through a save, and place it once it is', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0, 1]);
    const p2 = new Page([L2]);
    await p2.import(p1.save());
    expect(p2.members()).toEqual([['hall.las']]);
    const resaved = p2.save();
    const g = resaved.layerGroups![0]!;
    expect(g.memberIds).toEqual([p2.ids[0], p1.ids[0]]);
    expect(g.memberSources!.map((s) => s.sourceName)).toEqual(['hall.las', 'room.las']);
    const p3 = new Page([L1, L2]);
    await p3.import(resaved);
    expect(p3.members()).toEqual([['hall.las', 'room.las']]);
  });

  it('go on the first of two open copies of their file', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0]);
    const p2 = new Page([L1, L1, L2]);
    await p2.import(p1.save());
    expect(p2.panel.groupsForSession()[0]!.memberIds).toEqual([p2.ids[0]]);
  });

  it('hold a member two open scans match, and say so', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0]);
    const unread = { ...L1, content: undefined };
    const p2 = new Page([unread, unread, L2]);
    await p2.import(p1.save());
    expect(p2.members()).toEqual([[]]);
    expect(p2.toasts.join(' ')).toMatch(/1 layer group member \(“room\.las”\) matches more than one open scan/);
    expect(p2.save().layerGroups![0]!.memberIds).toEqual([p1.ids[0]]);
  });

  it('keep an old session without member records working as before', async () => {
    const p1 = new Page([L1, L2]);
    p1.group('Rooms', [0, 1]);
    const saved = p1.save();
    const old = { ...saved, projectFrame: undefined, layerGroups: saved.layerGroups!.map(({ memberSources: _s, ...g }) => g) };
    // In the page that saved it the ids still name the open layers.
    await p1.import(old);
    expect(p1.members()).toEqual([['room.las', 'hall.las']]);
    // In a fresh page they name nothing open; they are kept, not emptied.
    const p2 = new Page([L1, L2]);
    await p2.import(old);
    expect(p2.members()).toEqual([[]]);
    expect(p2.save().layerGroups![0]!.memberIds).toEqual(p1.ids);
  });
});

describe('member source records in the file', () => {
  it('are not written for a session without groups, or with only empty groups', () => {
    const p = new Page([L1, L2]);
    expect(p.saveText()).not.toContain('memberSources');
    p.panel.restoreFromSession([{ id: 'g', name: 'Empty', memberIds: [] }]);
    expect(p.saveText()).not.toContain('memberSources');
  });

  it('record the source facts, not only the file name', () => {
    const p = new Page([P1]);
    p.group('Survey', [0]);
    const src = p.save().layerGroups![0]!.memberSources![0]!;
    expect(src).toEqual({
      layerId: p.ids[0], sourceFingerprint: keyOf(P1), contentFingerprint: P1.content, sourceName: 'north.las', sourceOrigin: P1.so, upAxis: 'z',
    });
  });

  it('drop a malformed record or one for an id the group does not hold', () => {
    const good = { layerId: 'a', sourceFingerprint: keyOf(L1), sourceName: 'room.las', sourceOrigin: [0, 0, 0], upAxis: 'z' };
    const groups = [{ id: 'g', name: 'G', memberIds: ['a'], memberSources: [good, { ...good, layerId: 'b' }, { layerId: 'a', upAxis: 'up' }, 7] }];
    const back = parseSession(serializeSession({ ...parseSession(new Page([L1]).saveText()), layerGroups: groups as unknown as SessionLayerGroup[] }));
    expect(back.layerGroups![0]!.memberSources).toEqual([good]);
  });

  it('never resolve on a key that holds only a file name', () => {
    const bare = fingerprintKey({ fileName: 'room.las' });
    const live: LiveLayerEvidence[] = [{ layerId: 'live', fingerprint: bare, sourceOrigin: [0, 0, 0], upAxis: 'z' }];
    const r = resolveLayerGroups([{ id: 'g', name: 'G', memberIds: ['a'], memberSources: [{ layerId: 'a', sourceFingerprint: bare, sourceName: 'room.las', sourceOrigin: [0, 0, 0], upAxis: 'z' }] }], null, live);
    expect(r.groups[0]!.memberIds).toEqual(['a']);
    expect(r.unplaced.get('a')).toEqual({ reason: 'missing', name: 'room.las' });
  });
});

describe('waiting group members in the Layers panel', () => {
  const mount = (order: string[], stable: Record<string, string>) => new LayerGroupsPanel(new FakeEl('div') as unknown as HTMLElement, {
    layerIds: () => order, nameOf: (id) => id, rowFor: () => null, visibilityOf: () => true, setVisible: () => {}, stableIdOf: (id) => stable[id] ?? null,
  });

  it('join their group when their scan opens in the same page', () => {
    const order = ['cloud_0'];
    const panel = mount(order, { cloud_0: 's0', cloud_1: 's1' });
    panel.restoreFromSession([{ id: 'g', name: 'G', memberIds: ['s0', 's1'] }]);
    expect(panel.groupsForSession()[0]!.memberIds).toEqual(['s0', 's1']);
    order.push('cloud_1');
    panel.render();
    expect(panel.groupOf('cloud_1')?.name).toBe('G');
    expect(panel.groupsForSession()[0]!.memberIds).toEqual(['s0', 's1']);
  });

  it('are dropped with their group, and by a new arrangement', () => {
    const panel = mount(['cloud_0'], { cloud_0: 's0' });
    panel.restoreFromSession([{ id: 'g', name: 'G', memberIds: ['gone'] }]);
    panel.restoreFromSession([{ id: 'g', name: 'G', memberIds: [] }]);
    expect(panel.groupsForSession()[0]!.memberIds).toEqual([]);
  });
});
