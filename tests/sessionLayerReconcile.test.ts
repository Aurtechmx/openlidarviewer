/**
 * tests/sessionLayerReconcile.test.ts
 *
 * A saved session names layers by the ids the saving page minted. A fresh page
 * mints new ones, so before any work is placed the importer maps each saved
 * layer onto an open layer by its source evidence, rewrites every reference,
 * holds back work whose scan is not open (or is open twice), and the next save
 * writes that held work back. These tests run the whole save → fresh page →
 * import → save → import cycle through the real writer and importer with
 * fresh ids on every page.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as sessionModule from '../src/io/session';
import { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict, sessionScanOrigin } from '../src/io/session';
import {
  mapSessionLayers,
  mapSingleScanSession,
  remapSessionLayerIds,
  partitionHeldWork,
  keyHasContentFacts,
  normalizeRestoredOwners,
  alignStreamRecords,
  type LiveLayerEvidence,
} from '../src/io/sessionOwnership';
import { carryHeldSessionWork, recordBase, type SessionLayerRecord, type SessionProjectFrame } from '../src/io/sessionFrame';
import { fingerprintKey } from '../src/model/layerIdentity';
import { importSession, restoreHeldSessionWork, type SessionIoDeps, type SessionModule } from '../src/app/sessionIo';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import { projectFrameInputFrom, sceneOriginFor } from '../src/app/projectFrame';
import { clearPendingSessionRestore, heldSessionWork, markSessionWorkPlaced, offerSessionAwaitingScan, replaceWaitingSessions, sessionRestoreQuestionOpen } from '../src/app/pendingSessionRestore';
import type { ReplaceRequest } from '../src/app/discardGuard';
import { ownershipOf, partitionSessionWork, relabelWorkLayer } from '../src/app/measurementOwnership';
import { createLayerIdentityService } from '../src/app/layerIdentityService';
import { exportLayerHooks } from '../src/ui/ExportPanel';
import { PointCloud } from '../src/model/PointCloud';
import type { Measurement } from '../src/render/measure/types';
import type { Annotation } from '../src/render/annotate/types';
import type { InspectionSession } from '../src/io/session';

type V3 = [number, number, number];

afterEach(() => clearPendingSessionRestore());

// Two scans of one survey: A at the project origin in plan, B 100 m east.
const A_SO: V3 = [500_000, 4_000_000, 99];
const B_SO: V3 = [500_100, 4_000_000, 50];

interface Scan {
  readonly name: string;
  readonly points: number;
  readonly span: V3;
  readonly so: V3;
}
const A: Scan = { name: 'geom-a.las', points: 30351, span: [40, 30, 0.5], so: A_SO };
const B: Scan = { name: 'geom-b.las', points: 2601, span: [10, 10, 0], so: B_SO };

const keyOf = (s: Scan): string => fingerprintKey({
  fileName: s.name, sourcePoints: s.points, width: s.span[0], depth: s.span[1], height: s.span[2], epsg: 32613, crs: 'UTM 13N', origin: s.so,
});

/** The CRS every test scan declares, matching the fingerprints above. */
const UTM13 = { name: 'UTM 13N', epsg: 32613, linearUnit: 'metre' };

const evidence = (id: string, s: Scan): LiveLayerEvidence => ({ layerId: id, fingerprint: keyOf(s), sourceOrigin: s.so, upAxis: 'z', epsg: 32613 });

/** The project origin of a set of open scans: the per-axis floor, as the app takes it. */
const projectOriginOf = (scans: readonly Scan[]): V3 =>
  [0, 1, 2].map((k) => Math.min(...scans.map((s) => s.so[k]!))) as V3;

/**
 * One page: the open scans (in load order, the last one active), each with an
 * id this page minted, placed in plan only (no vertical datum), and the work
 * the measure store holds.
 */
class Page {
  static serial = 0;
  readonly ids: string[];
  measurements: Measurement[] = [];
  annotations: Annotation[] = [];
  readonly toasts: string[] = [];
  groups: unknown[] = [];
  readonly scans: Scan[];
  private readonly serial: number;
  constructor(scans: readonly Scan[]) {
    this.scans = [...scans];
    this.serial = ++Page.serial;
    this.ids = scans.map((s, i) => `page${this.serial}-${i}-${s.name}`);
  }
  /** Open one more scan in this page, as the last (active) layer; returns its id. */
  open(s: Scan): string {
    this.scans.push(s);
    const id = `page${this.serial}-${this.scans.length - 1}-${s.name}`;
    this.ids.push(id);
    return id;
  }
  get frameOrigin(): V3 | null {
    return this.scans.length >= 2 ? projectOriginOf(this.scans) : null;
  }
  private viewerId(i: number): string { return `cloud_${i}`; }
  private indexOfLive(id: string): number { return this.ids.indexOf(id); }
  layerOrigin(id: string): V3 | null {
    const i = this.indexOfLive(id);
    if (i < 0) return null;
    return sceneOriginFor(this.frameOrigin, this.scans[i]!.so, this.frameOrigin ? { vertical: false } : null);
  }
  get activeIndex(): number { return this.scans.length - 1; }

  importDeps(): SessionIoDeps {
    // Read live, one object per scan, so a scan opened after these deps were made is seen.
    const made: object[] = [];
    const cloudAt = (i: number): object | undefined => {
      const s = this.scans[i];
      if (!s) return undefined;
      return (made[i] ??= {
        name: s.name,
        pointCount: s.points,
        declaredPointCount: s.points,
        sourceFormat: 'las',
        sourceOrigin: s.so,
        bounds: () => ({ min: [0, 0, 0], max: s.span }),
        metadata: { crs: UTM13 },
      });
    };
    const viewer = {
      clouds: () => this.scans.map((_, i) => this.viewerId(i)),
      hasStreamingCloud: false,
      streamingCloud: null,
      getCloud: (id: string) => cloudAt(Number(id.slice(6))),
      measure: { loadMeasurements: (m: Measurement[]) => { this.measurements = m; }, loadKeepingDraft: (m: Measurement[]) => { this.measurements = m; }, getMeasurements: () => this.measurements },
      annotate: { loadAnnotations: (a: Annotation[]) => { this.annotations = a; }, loadKeepingCard: (a: Annotation[]) => { this.annotations = a; }, getAnnotations: () => this.annotations },
    };
    const module: SessionModule = { parseSession, rebaseSessionGeometry, matchSessionToScan, detectSessionSpatialConflict, sessionScanOrigin };
    return {
      viewerReady: Promise.resolve(),
      getViewer: () => viewer as never,
      loadSession: async () => module,
      appVersion: 'test',
      getActiveScanId: () => this.viewerId(this.activeIndex),
      getActiveLayerId: () => this.ids[this.activeIndex]!,
      getActiveCloud: () => cloudAt(this.activeIndex) as never,
      exportOrigin: () => this.layerOrigin(this.ids[this.activeIndex]!)!,
      layerOrigin: (id) => this.layerOrigin(id),
      projectOrigin: () => this.frameOrigin,
      liveLayers: () => this.scans.map((s, i) => evidence(this.ids[i]!, s)),
      bookmarks: { restore: () => {}, names: () => [] },
      setInspectorViews: () => {},
      restoreLayerGroups: (g) => { this.groups = [...g]; },
      refreshMeasurePanel: () => {},
      refreshAnnotationPanel: () => {},
      applyViewState: () => {},
      setCrsOverride: () => null,
      showToast: (m) => { this.toasts.push(m); },
      setDropError: (m) => { throw new Error(`drop error: ${m}`); },
    };
  }

  saveDeps(): SessionSnapshotDeps {
    const active = this.scans[this.activeIndex]!;
    const cloud = {
      name: active.name, pointCount: active.points, sourceFormat: 'las', sourceOrigin: active.so, metadata: { crs: UTM13 },
      bounds: () => ({ min: [0, 0, 0], max: active.span }),
    };
    const viewer = {
      clouds: () => [],
      streamingCloud: null,
      measure: { unitSystem: 'metric', getMeasurements: () => this.measurements },
      annotate: { getAnnotations: () => this.annotations },
    };
    const frame = this.frameOrigin;
    return {
      getViewer: () => viewer as never,
      activeCloud: () => cloud as never,
      analysedResult: () => null,
      verticalUnitToMetres: () => null,
      captureViewState: () => ({}) as never,
      savedViews: () => [],
      origin: () => this.layerOrigin(this.ids[this.activeIndex]!)!,
      crs: () => null,
      layerGroups: () => [],
      appVersion: 'test',
      ownershipView: () => ({
        layers: this.scans.map((s, i) => ({ viewerId: this.viewerId(i), stableId: this.ids[i]!, name: s.name })),
        activeViewerId: this.viewerId(this.activeIndex),
      }),
      heldWork: heldSessionWork,
      projectFrame: (force) => projectFrameInputFrom({
        frame: frame ? { projectOrigin: frame } : null,
        layerIds: this.scans.map((_, i) => this.viewerId(i)),
        cloud: (id) => ({ sourceOrigin: this.scans[Number(id.slice(6))]!.so, sourceFormat: 'las' }),
        record: (id) => {
          const i = Number(id.slice(6));
          return { layerId: this.ids[i]!, fingerprint: keyOf(this.scans[i]!), displayName: this.scans[i]!.name };
        },
        placement: () => (frame ? { vertical: false } : null),
      }, force),
    };
  }

  save(): InspectionSession {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    try {
      return parseSession(serializeActiveSession(sessionModule, this.saveDeps()));
    } finally {
      vi.useRealTimers();
    }
  }

  async import(session: InspectionSession): Promise<boolean> {
    const text = JSON.stringify(session);
    return importSession({ text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File, {}, this.importDeps());
  }

  /** Each held measurement's world points, by id. */
  world(): Record<string, number[][]> {
    const out: Record<string, number[][]> = {};
    for (const m of this.measurements) {
      const id = m.owner?.layerId;
      const base = id ? this.layerOrigin(id) : this.layerOrigin(this.ids[this.activeIndex]!);
      out[m.id] = m.points.map((p) => p.map((c, k) => c + base![k]!));
    }
    return out;
  }
}

/** The world points a saved file states for each measurement, by id. */
function fileWorld(s: InspectionSession): Record<string, number[][]> {
  const out: Record<string, number[][]> = {};
  for (const m of s.measurements) {
    let base: readonly number[] = s.origin;
    const rec = s.projectFrame?.layers.find((l) => l.layerId === m.owner?.layerId);
    if (m.owner?.frame === 'project' && rec) base = recordBase(rec);
    else if (m.owner?.frame === 'source-local' && rec) base = rec.sourceOrigin;
    out[m.id] = m.points.map((p) => p.map((c, k) => c + base[k]!));
  }
  return out;
}

/** A measurement taken on `layerId` at world points `world`, stored local to `base`. */
function takenOn(id: string, layerId: string, base: V3, world: V3[], pick?: string[]): Measurement {
  return {
    id, kind: 'distance', name: id,
    points: world.map((p) => [p[0] - base[0], p[1] - base[1], p[2] - base[2]]),
    owner: { layerId, frame: 'project' },
    ...(pick ? { pickLayers: pick } : {}),
  } as Measurement;
}

const ON_A: V3[] = [[500_004, 4_000_002, 100], [500_007, 4_000_006, 100]];
const ON_B: V3[] = [[500_101, 4_000_001, 50], [500_104, 4_000_005, 50]];

/** Page 1: both scans open, one measurement on each, saved. */
function firstSave(): InspectionSession {
  const p = new Page([A, B]);
  p.measurements = [
    takenOn('mA', p.ids[0]!, p.layerOrigin(p.ids[0]!)!, ON_A, [p.ids[0]!]),
    takenOn('mB', p.ids[1]!, p.layerOrigin(p.ids[1]!)!, ON_B, [p.ids[1]!]),
  ];
  return p.save();
}

describe('mapping saved layers onto open layers', () => {
  const frame = (layers: Array<[string, Scan]>): SessionProjectFrame => ({
    projectOrigin: A_SO,
    layers: layers.map(([id, s]) => ({
      layerId: id, sourceFingerprint: keyOf(s), sourceName: s.name, sourceOrigin: s.so, sourceToProject: [0, 0, 0], upAxis: 'z',
    })),
  });

  it('matches each saved layer to the open layer with the same source, whatever its id or order', () => {
    const m = mapSessionLayers(frame([['old-a', A], ['old-b', B]]), [evidence('new-b', B), evidence('new-a', A)]);
    expect(m.byId.get('old-a')).toEqual({ kind: 'resolved', liveId: 'new-a' });
    expect(m.byId.get('old-b')).toEqual({ kind: 'resolved', liveId: 'new-b' });
  });

  it('leaves a saved layer whose source is not open as missing', () => {
    const m = mapSessionLayers(frame([['old-a', A], ['old-b', B]]), [evidence('new-b', B)]);
    expect(m.byId.get('old-a')).toEqual({ kind: 'missing' });
  });

  it('never matches on the file name alone: another scan under the same name is not the saved one', () => {
    const otherUnderSameName: Scan = { ...A, name: B.name };
    const m = mapSessionLayers(frame([['old-b', B]]), [evidence('new', otherUnderSameName)]);
    expect(m.byId.get('old-b')).toEqual({ kind: 'missing' });
  });

  it('refuses a key that records nothing but a file name', () => {
    const nameOnly = fingerprintKey({ fileName: 'x.las' });
    expect(keyHasContentFacts(nameOnly)).toBe(false);
    expect(keyHasContentFacts(keyOf(A))).toBe(true);
    const f: SessionProjectFrame = { projectOrigin: A_SO, layers: [{ layerId: 'old', sourceFingerprint: nameOnly, sourceName: 'x.las', sourceOrigin: A_SO, sourceToProject: [0, 0, 0], upAxis: 'z' }] };
    expect(mapSessionLayers(f, [{ layerId: 'n', fingerprint: nameOnly, sourceOrigin: A_SO, upAxis: 'z' }]).byId.get('old')).toEqual({ kind: 'missing' });
  });

  it('is ambiguous, never the active layer, when two open scans have the key and nothing shows they are one file', () => {
    const m = mapSessionLayers(frame([['old-a', A]]), [evidence('n1', A), evidence('n2', A)]);
    expect(m.byId.get('old-a')).toEqual({ kind: 'ambiguous' });
  });

  it('is ambiguous when two saved layers claim one open layer', () => {
    const m = mapSessionLayers(frame([['old-1', A], ['old-2', A]]), [evidence('n1', A)]);
    expect(m.byId.get('old-1')).toEqual({ kind: 'ambiguous' });
    expect(m.byId.get('old-2')).toEqual({ kind: 'ambiguous' });
  });

  it('does not match a layer at another origin, on another up axis, or in another EPSG', () => {
    const f = frame([['old-a', A]]);
    expect(mapSessionLayers(f, [{ ...evidence('n', A), sourceOrigin: [1, 2, 3] }]).byId.get('old-a')!.kind).toBe('missing');
    expect(mapSessionLayers(f, [{ ...evidence('n', A), upAxis: 'y' }]).byId.get('old-a')!.kind).toBe('missing');
    const withCrs: SessionProjectFrame = { ...f, layers: [{ ...f.layers[0]!, crs: { kind: 'projected', name: 'x', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never }] };
    expect(mapSessionLayers(withCrs, [evidence('n', A)]).byId.get('old-a')!.kind).toBe('missing');
  });

  it('maps the one id a frameless file names onto the active layer, and refuses several', () => {
    const one = { measurements: [{ id: 'm', owner: { layerId: 'x', frame: 'source-local' } }], annotations: [] } as unknown as InspectionSession;
    expect(mapSingleScanSession(one, 'live').byId.get('x')).toEqual({ kind: 'resolved', liveId: 'live' });
    const two = { measurements: [{ id: 'm', owner: { layerId: 'x', frame: 'source-local' }, pickLayers: ['y'] }], annotations: [] } as unknown as InspectionSession;
    expect(mapSingleScanSession(two, 'live').byId.get('x')).toEqual({ kind: 'ambiguous' });
  });

  it('rewrites every reference together and renames an unmatched id that collides with a live one', () => {
    const s = {
      measurements: [{ id: 'm', owner: { layerId: 'old-a', frame: 'project' }, pickLayers: ['old-a', 'old-b'], profileProvenance: { sources: [{ layerId: 'old-a' }] } }],
      annotations: [{ id: 'n', owner: { layerId: 'old-b', frame: 'project' } }],
      layerGroups: [{ id: 'g', name: 'G', memberIds: ['old-a', 'old-b'] }],
      projectFrame: frame([['old-a', A], ['old-b', B]]),
    } as unknown as InspectionSession;
    const mapping = { byId: new Map([['old-a', { kind: 'resolved', liveId: 'new-a' } as const], ['old-b', { kind: 'missing' } as const]]) };
    const r = remapSessionLayerIds(s, mapping, new Set(['new-a', 'old-b']));
    expect(r.measurements[0]!.owner!.layerId).toBe('new-a');
    expect(r.measurements[0]!.pickLayers).toEqual(['new-a', 'old-b~unmatched']);
    expect(r.measurements[0]!.profileProvenance!.sources[0]!.layerId).toBe('new-a');
    expect(r.annotations[0]!.owner!.layerId).toBe('old-b~unmatched');
    expect(r.layerGroups![0]!.memberIds).toEqual(['new-a', 'old-b~unmatched']);
    expect(r.projectFrame!.layers.map((l) => l.layerId)).toEqual(['new-a', 'old-b~unmatched']);
    const part = partitionHeldWork(r, new Map([['old-b~unmatched', 'missing']]));
    expect(part.measurements).toHaveLength(0);
    expect(part.held.measurements).toHaveLength(1);
    expect(part.held.annotations).toHaveLength(1);
    expect(part.missing).toBe(2);
  });
});

describe('one file saved as a layer and as a streamed scan', () => {
  // The layer is drawn from its own origin, the stream from the project origin.
  const AT: V3 = [500_102, 4_000_003, 51];
  const rec = (layerId: string, sourceOrigin: V3, base: V3): SessionLayerRecord => ({
    layerId, sourceFingerprint: keyOf({ ...B, so: sourceOrigin }), contentFingerprint: 'fp-b', sourceName: B.name, sourceOrigin, sourceToProject: [0, 1, 2].map((k) => sourceOrigin[k]! - base[k]!) as V3, upAxis: 'z',
  });
  const stream = (origin: V3): SessionLayerRecord => rec('preview-1', origin, A_SO);
  const live = [{ ...evidence('new-b', B), contentFingerprint: 'fp-b' }];
  const local = (base: V3): V3 => [AT[0] - base[0], AT[1] - base[1], AT[2] - base[2]];

  it.each<[string, V3]>([['another origin', [500_110, 4_000_010, 55]], ['one origin', B_SO]])('keeps the work of both in place on the one open layer, read from %s', (_what, origin) => {
    for (const layers of [[stream(origin), rec('old-b', B_SO, B_SO)], [rec('old-b', B_SO, B_SO), stream(origin)]]) {
      const s = {
        origin: A_SO, upAxis: 'z', views: [], annotations: [], projectFrame: { projectOrigin: A_SO, layers },
        measurements: [
          { id: 'layer', kind: 'distance', points: [local(B_SO)], owner: { layerId: 'old-b', frame: 'project' } },
          { id: 'stream', kind: 'distance', points: [local(A_SO)], owner: { layerId: 'preview-1', frame: 'project' } },
        ],
      } as unknown as InspectionSession;
      const mapping = mapSessionLayers(s.projectFrame!, live);
      const work = remapSessionLayerIds(alignStreamRecords(s, mapping, live), mapping, new Set(['new-b']));
      const moved = rebaseSessionGeometry(work, B_SO, { layerOrigin: () => B_SO }).measurements;
      expect(moved.map((m) => [m.id, m.points[0]])).toEqual([['layer', local(B_SO)], ['stream', local(B_SO)]]);
    }
  });
});

describe('held work written into another frame', () => {
  const rec = (id: string, s: Scan, P: V3, placed: boolean): SessionLayerRecord => ({
    layerId: id, sourceFingerprint: keyOf(s), sourceName: s.name, sourceOrigin: s.so,
    sourceToProject: placed ? [s.so[0] - P[0], s.so[1] - P[1], 0] : [0, 0, 0], upAxis: 'z',
  });

  it('keeps every world coordinate when the project origin changes', () => {
    const P1 = projectOriginOf([A, B]);
    const held = { upAxis: 'z' as const, projectOrigin: P1, layers: [rec('old-a', A, P1, true)], measurements: [takenOn('m', 'old-a', recordBase(rec('old-a', A, P1, true)) as V3, ON_A)], annotations: [] };
    const target: SessionProjectFrame = { projectOrigin: B_SO, layers: [rec('live-b', B, B_SO, false)] };
    const out = carryHeldSessionWork(target, held);
    const r = out.frame.layers.find((l) => l.layerId === 'old-a')!;
    const base = recordBase(r);
    expect(out.measurements[0]!.points.map((p) => p.map((c, k) => c + base[k]!))).toEqual(ON_A);
    // The written frame is one this app reads back.
    expect(() => sessionModule.serializeSession({ upAxis: 'z', origin: B_SO, unitSystem: 'metric', views: [], measurements: out.measurements, annotations: [], projectFrame: out.frame } as never)).not.toThrow();
  });

  it('writes held work under the open layer that carries its source, without a second record', () => {
    const P1 = projectOriginOf([A, B]);
    const held = { upAxis: 'z' as const, projectOrigin: P1, layers: [rec('old-a', A, P1, true)], measurements: [takenOn('m', 'old-a', recordBase(rec('old-a', A, P1, true)) as V3, ON_A, ['old-a'])], annotations: [] };
    const target: SessionProjectFrame = { projectOrigin: P1, layers: [rec('live-a', A, P1, true), rec('live-b', B, P1, true)] };
    const out = carryHeldSessionWork(target, held);
    expect(out.frame.layers.map((l) => l.layerId)).toEqual(['live-a', 'live-b']);
    expect(out.measurements[0]!.owner!.layerId).toBe('live-a');
    expect(out.measurements[0]!.pickLayers).toEqual(['live-a']);
  });

  it('states restored work the way a scene with no project frame holds it', () => {
    const m = takenOn('m', 'live-b', [500_000, 4_000_000, 50], ON_B);
    const out = normalizeRestoredOwners([m], [], () => 'layer', 'z', {
      liveIds: new Set(['live-b']), hasProjectFrame: false, layerOrigin: () => B_SO, exportOrigin: B_SO, sourceOrigin: () => B_SO,
    });
    // 'layer': the rebase already put it local to B's origin; only the owner is restated.
    expect(out.measurements[0]!.owner).toEqual({ layerId: 'live-b', frame: 'source-local' });
    expect(out.measurements[0]!.points).toEqual(m.points);
  });
});

describe('save → fresh page → import → save → import', () => {
  it('both scans reopened, in either order: counts, owners and coordinates are stable', async () => {
    const saved = firstSave();
    for (const order of [[A, B], [B, A], [A, B]] as const) {
      const p = new Page(order);
      expect(await p.import(saved)).toBe(true);
      expect(p.measurements).toHaveLength(2);
      for (const m of p.measurements) expect(p.ids).toContain(m.owner!.layerId);
      expect(p.toasts.join(' ')).not.toMatch(/not restored|waiting/);
      const again = p.save();
      expect(again.measurements).toHaveLength(2);
      expect(fileWorld(again)).toEqual(fileWorld(saved));
      expect(fileWorld(again)).toEqual({ mA: ON_A, mB: ON_B });
    }
  });

  it('anchor closed and only the survivor reopened: its work reattaches and survives two more cycles', async () => {
    let file = firstSave();
    // The file is reduced to B's work, as after A is closed and the session saved.
    file = { ...file, measurements: file.measurements.filter((m) => m.id === 'mB') };
    for (let cycle = 0; cycle < 3; cycle++) {
      const p = new Page([B]);
      expect(await p.import(file)).toBe(true);
      expect(p.measurements).toHaveLength(1);
      expect(p.measurements[0]!.owner!.layerId).toBe(p.ids[0]);
      // The open layer owns it, so outputs and the next save keep it.
      const view = { layers: [{ viewerId: 'cloud_0', stableId: p.ids[0]!, name: B.name }], activeViewerId: 'cloud_0' };
      expect(ownershipOf(p.measurements[0]!, view).kind).toBe('own');
      expect(p.world()).toEqual({ mB: ON_B });
      file = p.save();
      expect(file.measurements).toHaveLength(1);
      expect(fileWorld(file)).toEqual({ mB: ON_B });
    }
  });

  it('a scan that is not reopened keeps its work through a re-save and gets it back when reopened', async () => {
    const saved = firstSave();
    const partial = new Page([B]);
    await partial.import(saved);
    expect(partial.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(partial.toasts.join(' ')).toMatch(/1 item is waiting for its scan \(“geom-a\.las”\): open it to place it\. Saving/);
    // Not in the scene, so no output can take it; it is still in the session.
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    const resaved = partial.save();
    expect(resaved.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(fileWorld(resaved)).toEqual({ mA: ON_A, mB: ON_B });

    clearPendingSessionRestore();
    const both = new Page([A, B]);
    await both.import(resaved);
    expect(both.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(heldSessionWork()).toBeNull();
    expect(fileWorld(both.save())).toEqual({ mA: ON_A, mB: ON_B });
  });

  it('work held for another scan stays held when the open scan closes, and is placed when its own opens', async () => {
    const saved = firstSave();
    const only = new Page([B]);
    await only.import(saved);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    clearPendingSessionRestore(true);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    const next = new Page([A]);
    expect(await restoreHeldSessionWork(next.importDeps(), next.ids[0]!)).toBe(1);
    expect(next.world()).toEqual({ mA: ON_A });
    expect(heldSessionWork()).toBeNull();
  });

  it('asks before an import replaces held work, and names what waits; the same session asks nothing', async () => {
    const saved = firstSave();
    const p = new Page([B]);
    await p.import(saved);
    p.measurements = [];
    const other = JSON.parse(JSON.stringify(saved)) as typeof saved;
    other.measurements = other.measurements.filter((m) => m.id === 'mB');
    const asked: ReplaceRequest[] = [];
    const run = (doc: unknown): Promise<boolean> =>
      importSession(new File([JSON.stringify(doc)], 'next.olvsession'), {}, { ...p.importDeps(), confirmReplace: async (req) => { asked.push(req); return 'cancel'; } });
    expect(await run(other)).toBe(false);
    expect(asked[0]!.held).toEqual({ measurements: 1, annotations: 0, views: 0, names: ['geom-a.las'] });
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    await run(saved);
    expect(asked[1]!.held).toBeNull();
  });

  it('two scans with one key and no content evidence: the work is held as ambiguous, never bound to the active one', async () => {
    const saved = firstSave();
    const p = new Page([A, A, B]);
    await p.import(saved);
    expect(p.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(p.toasts.join(' ')).toMatch(/1 item names a scan that more than one open scan matches/);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
  });

  it('reports what was applied: the evidence line counts only restored measurements', async () => {
    const saved = firstSave();
    const trusted = { ...saved, measurements: saved.measurements.map((m) => ({ ...m, trust: { grade: 'supported' } as never })) };
    const p = new Page([B]);
    await p.import(trusted);
    const toast = p.toasts.join(' ');
    expect(toast).not.toMatch(/2 measurements/);
    expect(toast).toMatch(/waiting for its scan/);
  });

  it('names the actual reason when the file has a project frame but no record for a layer', async () => {
    const saved = firstSave();
    const orphan = { ...saved, measurements: [...saved.measurements, { ...saved.measurements[1]!, id: 'mX', owner: { layerId: 'nowhere', frame: 'project' as const }, pickLayers: undefined }] };
    const p = new Page([A, B]);
    await p.import(orphan as InspectionSession);
    const toast = p.toasts.join(' ');
    expect(toast).toMatch(/1 item was not restored: the session’s project frame has no record of the scan/);
    expect(toast).not.toMatch(/does not record the multi-scan project frame/);
  });
});

describe('notes in a session saved with two scans open', () => {
  const note = (id: string, owner?: string): Annotation => ({
    id, title: id, type: 'note', createdAt: 0, updatedAt: 0, localPosition: { x: 1, y: 2, z: 3 },
    ...(owner ? { owner: { layerId: owner, frame: 'project' as const } } : {}),
  });

  it('keep the scan they were placed on, and a note with no recorded scan is not given to the selected one', async () => {
    const p = new Page([A, B]);
    p.annotations = [note('nA', p.ids[0]!), note('nB', p.ids[1]!), note('nUnowned')];
    const saved = p.save();
    for (const order of [[A, B], [B, A]] as const) {
      const q = new Page(order);
      expect(await q.import(saved)).toBe(true);
      const byId = new Map(q.annotations.map((a) => [a.id, a]));
      expect(byId.get('nA')!.owner?.layerId).toBe(q.ids[order.indexOf(A)]);
      expect(byId.get('nB')!.owner?.layerId).toBe(q.ids[order.indexOf(B)]);
      expect(byId.get('nUnowned')!.owner).toBeUndefined();
      const again = q.save();
      expect(again.annotations.find((a) => a.id === 'nUnowned')!.owner).toBeUndefined();
    }
  });
});

describe('density reload hands the layer identity and its work to the replacement', () => {
  const facts = { fileName: 'same.las', sourcePoints: 10000, width: 10, depth: 10, height: 10, origin: [500000, 4000000, 0] as const, epsg: 32613 };
  const make = (): PointCloud => new PointCloud({ positions: new Float32Array([0, 0, 0, 10, 10, 10]), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'same.las' });

  function world(handOver: boolean) {
    let serial = 0;
    const ids = createLayerIdentityService({ generateId: () => `stable-${++serial}` });
    const clouds = new Map([['old', make()]]);
    const oldId = ids.bindOnLoad('old', facts, 'same.las', [])!.layerId;
    const measurements: Measurement[] = [{ id: 'before', kind: 'distance', name: 'd', points: [], owner: { layerId: oldId, frame: 'source-local' } } as Measurement];
    const file = new File([new Uint8Array(4)], 'same.las');
    const files = new Map([['old', file]]);
    let active = 'old';
    const hooks = exportLayerHooks({
      scans: { get activeId() { return active; }, setActive: (id) => { active = id; } },
      viewer: () => ({ getCloud: (id) => clouds.get(id), classificationEpoch: () => 0, classCodeChanges: () => 0, clouds: () => [...clouds.keys()] }),
      sourceFiles: files, reduced: new Map(), notify: () => {},
      reopen: async (f) => {
        const prior = [...clouds.keys()];
        clouds.set('new', make());
        files.set('new', f);
        const freshId = ids.bindOnLoad('new', facts, 'same.las', prior)!.layerId;
        active = 'new';
        // Work taken on the copy while it loaded, stamped with the copy's own id.
        measurements.push({ id: 'during', kind: 'distance', name: 'd', points: [], owner: { layerId: freshId, frame: 'project' }, pickLayers: [freshId] } as Measurement);
      },
      removeLayer: (id) => { clouds.delete(id); files.delete(id); },
      ...(handOver ? {
        handOver: (from: string, to: string) => {
          const r = ids.handOver(from, to);
          if (!r) return false;
          relabelWorkLayer(measurements, r.released, r.kept);
          return true;
        },
      } : {}),
    });
    return { ids, hooks, clouds, measurements, oldId };
  }

  it('without a hand-over the original work is left naming a closed layer (the defect)', async () => {
    const w = world(false);
    await w.hooks.reloadLayer!('old', 10000);
    const view = { layers: [{ viewerId: 'new', stableId: w.ids.stableIdFor('new'), name: 'same.las' }], activeViewerId: 'new' };
    expect(ownershipOf(w.measurements[0]!, view).kind).toBe('closed');
  });

  it('the replacement keeps the original id, and work from before and during the reload is kept by a save', async () => {
    const w = world(true);
    await w.hooks.reloadLayer!('old', 10000);
    expect([...w.clouds.keys()]).toEqual(['new']);
    expect(w.ids.stableIdFor('new')).toBe(w.oldId);
    const view = { layers: [{ viewerId: 'new', stableId: w.ids.stableIdFor('new'), name: 'same.las' }], activeViewerId: 'new' };
    for (const m of w.measurements) expect(ownershipOf(m, view).kind).toBe('own');
    expect(w.measurements[1]!.pickLayers).toEqual([w.oldId]);
    expect(partitionSessionWork(w.measurements, view).keep).toHaveLength(2);
  });

  it('a session saved after the reload maps onto the same file opened in a fresh page', async () => {
    const w = world(true);
    await w.hooks.reloadLayer!('old', 10000);
    const rec = w.ids.recordFor('new')!;
    expect(rec.layerId).toBe(w.oldId);
    const frame: SessionProjectFrame = {
      projectOrigin: [500000, 4000000, 0],
      layers: [{ layerId: rec.layerId, sourceFingerprint: rec.fingerprint, sourceName: 'same.las', sourceOrigin: [500000, 4000000, 0], sourceToProject: [0, 0, 0], upAxis: 'z' }],
    };
    // A fresh page mints its own id for the same file.
    const fresh = createLayerIdentityService({ generateId: () => 'fresh-page' }).bindOnLoad('v', facts, 'same.las', [])!;
    const m = mapSessionLayers(frame, [{ layerId: fresh.layerId, fingerprint: fresh.fingerprint, sourceOrigin: [500000, 4000000, 0], upAxis: 'z', epsg: 32613 }]);
    expect(m.byId.get(w.oldId)).toEqual({ kind: 'resolved', liveId: 'fresh-page' });
  });

  it('refuses the replacement, keeping the original, when the copy is not the same source', async () => {
    const w = world(true);
    const reopen = w.hooks.reloadLayer!;
    // A copy at another origin is not the same source.
    w.clouds.set('old', new PointCloud({ positions: new Float32Array([0, 0, 0, 10, 10, 10]), origin: [1, 2, 3], sourceFormat: 'las', name: 'same.las' }));
    await reopen('old', 10000);
    expect([...w.clouds.keys()]).toEqual(['old']);
    expect(w.ids.stableIdFor('old')).toBe(w.oldId);
  });
});

// A third scan of the survey, and a scan below all of them, which keeps the
// second page's project origin fixed while scans are opened into it.
const C: Scan = { name: 'geom-c.las', points: 777, span: [5, 5, 1], so: [500_050, 4_000_100, 60] };
const D: Scan = { name: 'geom-d.las', points: 4242, span: [8, 8, 2], so: [499_000, 3_999_000, 0] };
const ON_C: V3[] = [[500_051, 4_000_101, 60], [500_053, 4_000_104, 61]];

/** Page 1: A, B and C open; one measurement on each of A and B, one across A and C, one annotation on A. */
function threeScanSave(): InspectionSession {
  const p = new Page([A, B, C]);
  const [a, b, c] = p.ids as [string, string, string];
  p.measurements = [
    takenOn('mA', a, p.layerOrigin(a)!, ON_A, [a]),
    takenOn('mB', b, p.layerOrigin(b)!, ON_B, [b]),
    takenOn('mAC', a, p.layerOrigin(a)!, [ON_A[0]!, ON_C[0]!], [a, c]),
  ];
  const la = p.layerOrigin(a)!;
  p.annotations = [{
    id: 'nA', text: 'crack', localPosition: { x: 500_005 - la[0], y: 4_000_003 - la[1], z: 100 - la[2] },
    owner: { layerId: a, frame: 'project' },
  } as unknown as Annotation];
  return p.save();
}

describe('held work is restored when its scan opens later in the same page', () => {
  it('opening the missing scan restores its work in place, empties the held store and says so', async () => {
    const saved = threeScanSave();
    const p = new Page([B, D]);
    expect(await p.import(saved)).toBe(true);
    expect(p.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(heldSessionWork()?.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mAC']);

    const a = p.open(A);
    expect(await restoreHeldSessionWork(p.importDeps(), a)).toBe(2);
    expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(p.annotations.map((n) => n.id)).toEqual(['nA']);
    expect(p.measurements.find((m) => m.id === 'mA')!.owner!.layerId).toBe(a);
    expect(p.world().mA).toEqual(ON_A);
    expect(p.toasts.at(-1)).toBe('Restored 1 measurement and 1 annotation from the session onto “geom-a.las”. 1 item is still waiting for another scan.');
    // The item that also names C still waits for C.
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mAC']);
    expect(heldSessionWork()?.annotations).toEqual([]);

    const c = p.open(C);
    expect(await restoreHeldSessionWork(p.importDeps(), c)).toBe(1);
    expect(p.toasts.at(-1)).toBe('Restored 1 measurement and 0 annotations from the session onto “geom-c.las”.');
    expect(heldSessionWork()).toBeNull();
    expect(p.world().mAC).toEqual([ON_A[0], ON_C[0]]);

    // Saved and read back in a fresh page, every coordinate is where it was.
    const again = p.save();
    expect(fileWorld(again)).toEqual({ mA: ON_A, mB: ON_B, mAC: [ON_A[0], ON_C[0]] });
  });

  it('opening an unrelated scan leaves the held work alone and says nothing', async () => {
    const saved = threeScanSave();
    const p = new Page([B, D]);
    await p.import(saved);
    const before = p.toasts.length;
    const e = p.open({ ...D, name: 'other.las', so: [499_500, 3_999_500, 10] });
    expect(await restoreHeldSessionWork(p.importDeps(), e)).toBe(0);
    expect(p.toasts.length).toBe(before);
    expect(heldSessionWork()?.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mAC']);
  });

  it('a second copy of a source already open is ambiguous: the work stays held', async () => {
    const saved = threeScanSave();
    const p = new Page([B, D]);
    await p.import(saved);
    p.open(A);
    const second = p.open(A);
    expect(await restoreHeldSessionWork(p.importDeps(), second)).toBe(0);
    expect(p.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(heldSessionWork()?.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mAC']);
  });

  it('a layer with no identity, or no held work, restores nothing', async () => {
    const p = new Page([B, D]);
    expect(await restoreHeldSessionWork(p.importDeps(), null)).toBe(0);
    expect(await restoreHeldSessionWork(p.importDeps(), p.ids[0]!)).toBe(0);
  });
});

describe('the whole-file source check on several scans', () => {
  const DIGEST = { a: 'a'.repeat(64), b: 'b'.repeat(64), other: 'c'.repeat(64) };
  /** The saved file with a digest on each record, and deps whose open files digest as given. */
  const withRecords = (s: InspectionSession): InspectionSession => ({
    ...s,
    projectFrame: {
      ...s.projectFrame!,
      layers: s.projectFrame!.layers.map((l) => ({ ...l, sha256: l.sourceName === A.name ? DIGEST.a : l.sourceName === B.name ? DIGEST.b : undefined })),
    },
  });
  const checked = (p: Page, digests: Record<string, string | null>, answer: boolean) => {
    const confirm = vi.fn(async () => answer);
    const digest = vi.fn(async (id: string | null) => ({ sha256: digests[id ?? ''] ?? null, note: 'not computed' }));
    const deps: SessionIoDeps = {
      ...p.importDeps(),
      sourceIdentity: { digest, hashForSave: async () => null, confirm },
    };
    return { deps, confirm, digest };
  };
  const run = (s: InspectionSession, deps: SessionIoDeps): Promise<boolean> => {
    const text = JSON.stringify(s);
    return importSession({ text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File, {}, deps);
  };

  it('restores directly when every file matches', async () => {
    const p = new Page([A, B, C]);
    const [a, b, c] = p.ids as [string, string, string];
    const saved = withRecords(threeScanSave());
    const { deps, confirm } = checked(p, { [a]: DIGEST.a, [b]: DIGEST.b, [c]: DIGEST.other }, false);
    // C carries no saved digest, so only the item that names it is asked about.
    expect(await run(saved, deps)).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect((confirm.mock.calls[0] as unknown as [{ items: Array<{ id: string }> }])[0].items.map((x) => x.id)).toEqual(['mAC']);
    const noC = { ...saved, measurements: saved.measurements.filter((m) => m.id !== 'mAC') };
    expect(await run(noC, deps)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(p.measurements.every((m) => !m.sourceRecord)).toBe(true);
  });

  it('labels only the work of the revised layer when reapplied', async () => {
    const p = new Page([A, B, C]);
    const [a, b] = p.ids as [string, string, string];
    const saved = withRecords(threeScanSave());
    const { deps, confirm } = checked(p, { [a]: DIGEST.other, [b]: DIGEST.b }, true);
    expect(await run({ ...saved, measurements: saved.measurements.filter((m) => m.id !== 'mAC') }, deps)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(p.measurements.find((m) => m.id === 'mA')!.sourceRecord).toMatchObject({ basis: 'differs', sha256: DIGEST.a, elevation: ON_A[0]![2] });
    expect(p.measurements.find((m) => m.id === 'mB')!.sourceRecord).toBeUndefined();
    expect(p.annotations[0]!.sourceRecord).toMatchObject({ basis: 'differs', sha256: DIGEST.a });
    expect(p.world().mA).toEqual(ON_A);
  });

  // Saved with B active, reopened with A active: the summary scan is not the
  // active one, so the frame alone places the work.
  it('checks every file when another layer is active, and restores directly when they match', async () => {
    const p = new Page([B, A]);
    const [b, a] = p.ids as [string, string];
    const { deps, confirm, digest } = checked(p, { [a]: DIGEST.a, [b]: DIGEST.b }, false);
    expect(await run(withRecords(firstSave()), deps)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    // Each open file is hashed for the layer match and again for the source check.
    expect(digest.mock.calls.map(([id]) => id).sort()).toEqual([a, a, b, b].sort());
    expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(p.measurements.every((m) => !m.sourceRecord)).toBe(true);
  });

  it('asks before reapplying when another layer is active and one file has changed', async () => {
    const p = new Page([B, A]);
    const [b, a] = p.ids as [string, string];
    const declined = checked(p, { [a]: DIGEST.other, [b]: DIGEST.b }, false);
    expect(await run(withRecords(firstSave()), declined.deps)).toBe(false);
    expect(declined.confirm).toHaveBeenCalledTimes(1);
    expect(p.measurements).toEqual([]);
    const accepted = checked(p, { [a]: DIGEST.other, [b]: DIGEST.b }, true);
    expect(await run(withRecords(firstSave()), accepted.deps)).toBe(true);
    expect(p.measurements.find((m) => m.id === 'mA')!.sourceRecord).toMatchObject({ basis: 'differs', sha256: DIGEST.a });
    expect(p.measurements.find((m) => m.id === 'mB')!.sourceRecord).toBeUndefined();
    expect(p.world().mA).toEqual(ON_A);
  });

  it('a declined restore changes nothing', async () => {
    const p = new Page([A, B, C]);
    const { deps } = checked(p, {}, false);
    expect(await run(withRecords(threeScanSave()), deps)).toBe(false);
    expect(p.measurements).toEqual([]);
    expect(p.annotations).toEqual([]);
  });

  it('held work stays held when its revised scan opens and the question is declined', async () => {
    const saved = withRecords(threeScanSave());
    const p = new Page([B, D]);
    const first = checked(p, { [p.ids[0]!]: DIGEST.b }, false);
    expect(await run(saved, first.deps)).toBe(true);
    const a = p.open(A);
    const declined = checked(p, { [a]: DIGEST.other }, false);
    expect(await restoreHeldSessionWork(declined.deps, a)).toBe(0);
    expect(declined.confirm).toHaveBeenCalledTimes(1);
    expect(heldSessionWork()?.annotations.map((n) => n.id)).toEqual(['nA']);
    const accepted = checked(p, { [a]: DIGEST.other }, true);
    expect(await restoreHeldSessionWork(accepted.deps, a)).toBe(2);
    expect(p.annotations.find((n) => n.id === 'nA')!.sourceRecord).toMatchObject({ basis: 'differs', sha256: DIGEST.a });
  });

  it('asks about held work as an open restore question, so an import cannot stack another over it', async () => {
    const saved = withRecords(threeScanSave());
    const p = new Page([B, D]);
    expect(await run(saved, checked(p, { [p.ids[0]!]: DIGEST.b }, false).deps)).toBe(true);
    const a = p.open(A);
    const asked = checked(p, { [a]: DIGEST.other }, true);
    let openWhileAsked = false;
    asked.confirm.mockImplementation(async () => { openWhileAsked = sessionRestoreQuestionOpen(); return true; });
    expect(await restoreHeldSessionWork(asked.deps, a)).toBe(2);
    expect(openWhileAsked).toBe(true);
    expect(sessionRestoreQuestionOpen()).toBe(false);
  });

  it('places nothing when a session import placed its work while the question was open', async () => {
    const saved = withRecords(threeScanSave());
    const p = new Page([B, D]);
    expect(await run(saved, checked(p, { [p.ids[0]!]: DIGEST.b }, false).deps)).toBe(true);
    const a = p.open(A);
    const asked = checked(p, { [a]: DIGEST.other }, true);
    asked.confirm.mockImplementation(async () => { markSessionWorkPlaced(); return true; });
    expect(await restoreHeldSessionWork(asked.deps, a)).toBe(0);
    expect(p.annotations.find((n) => n.id === 'nA')).toBeUndefined();
  });

  describe('when every file matches, so nothing is asked, and the page changes while the files are read', () => {
    /** A page where A has just opened with its work held, and `during` runs as A's file is read for the source check. */
    const readingA = async (during: (p: Page, a: string) => void) => {
      const saved = withRecords(threeScanSave());
      const p = new Page([B, D]);
      expect(await run(saved, checked(p, { [p.ids[0]!]: DIGEST.b }, false).deps)).toBe(true);
      const a = p.open(A);
      const { deps, digest, confirm } = checked(p, { [a]: DIGEST.a, [p.ids[0]!]: DIGEST.b }, false);
      let reads = 0;
      digest.mockImplementation(async (id) => {
        // A's file is read twice: to match the layer, then for the source check.
        if (id === a && ++reads === 2) during(p, a);
        return { sha256: id === a ? DIGEST.a : DIGEST.b, note: '' };
      });
      const restored = await restoreHeldSessionWork(deps, a);
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(confirm).not.toHaveBeenCalled();
      return { p, restored };
    };

    it('places the work where the scan is, when another scan opened meanwhile moves the project origin', async () => {
      const { p, restored } = await readingA((page) => { page.open({ ...D, name: 'late.las', so: [498_000, 3_998_000, 10] }); });
      expect(restored).toBe(2);
      expect(p.world().mA).toEqual(ON_A);
    });

    it('places nothing when the scan was closed meanwhile, and the work stays held', async () => {
      const { p, restored } = await readingA((page) => { page.scans.pop(); page.ids.pop(); });
      expect(restored).toBe(0);
      expect(p.measurements.map((m) => m.id)).toEqual(['mB']);
      expect(heldSessionWork()?.annotations.map((n) => n.id)).toEqual(['nA']);
    });

    it('places nothing when a session import placed its work meanwhile', async () => {
      const { p, restored } = await readingA(() => { markSessionWorkPlaced(); });
      expect(restored).toBe(0);
      expect(p.annotations.find((n) => n.id === 'nA')).toBeUndefined();
    });
  });
});

describe('a session refused on another scan, offered to each scan that opens', () => {
  const DIGEST = { a: 'a'.repeat(64), b: 'b'.repeat(64) };
  afterEach(() => replaceWaitingSessions());
  /** Page 1's file with a digest on each record: A and B open, B active. */
  const savedWithDigests = (): InspectionSession => {
    const s = firstSave();
    return { ...s, projectFrame: { ...s.projectFrame!, layers: s.projectFrame!.layers.map((l) => ({ ...l, sha256: l.sourceName === A.name ? DIGEST.a : DIGEST.b })) } };
  };
  /** A page with D open, the file dropped on it and refused, and a digest that can be held. */
  async function refusedOnD() {
    const p = new Page([D]);
    let hold: Promise<void> | null = null;
    const digests = new Map<string, string>();
    const digest = vi.fn(async (id: string | null) => {
      if (hold) { const h = hold; hold = null; await h; }
      return { sha256: digests.get(id ?? '') ?? null, note: 'not computed' };
    });
    const deps: SessionIoDeps = { ...p.importDeps(), sourceIdentity: { digest, hashForSave: async () => null, confirm: vi.fn(async () => true) } };
    const text = JSON.stringify(savedWithDigests());
    const file = { text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File;
    expect(await importSession(file, {}, deps)).toBe(false);
    expect(p.toasts.at(-1)).toMatch(/It will be applied when “geom-b\.las” opens\.$/);
    p.toasts.length = 0;
    digest.mockClear();
    return {
      p, digest,
      open: (s: Scan): string => { const id = p.open(s); digests.set(id, s === A ? DIGEST.a : s === B ? DIGEST.b : 'c'.repeat(64)); return id; },
      holdNextDigest: (): (() => void) => { let release!: () => void; hold = new Promise<void>((r) => { release = r; }); return release; },
      offer: () => offerSessionAwaitingScan((f, o) => importSession(f, o, deps)),
    };
  }

  it('hashes no open file until its frame or its summary matches an open scan', async () => {
    const t = await refusedOnD();
    t.open(C);
    expect(await t.offer()).toBe(false);
    expect(t.digest).not.toHaveBeenCalled();
    expect(t.p.toasts).toEqual([]);
    t.open(A);
    expect(await t.offer()).toBe(true);
    expect(t.digest).toHaveBeenCalled();
    expect(t.p.measurements.map((m) => m.id)).toEqual(['mA']);
  });

  // Two scans dropped together: the first takes the offer and is hashed while the second opens.
  it('is kept when the active scan changes while its files are hashed, and applies once its scans are open', async () => {
    const t = await refusedOnD();
    t.open(A);
    const release = t.holdNextDigest();
    const first = t.offer()!;
    await vi.waitFor(() => expect(t.digest).toHaveBeenCalledTimes(1));
    t.open(B);
    const next = t.offer();
    release();
    expect(await first).toBe(false);
    expect(await next).toBe(true);
    expect(t.p.toasts.join(' ')).not.toMatch(/active scan changed/);
    expect(t.p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(t.p.world()).toEqual({ mA: ON_A, mB: ON_B });
  });
});

describe('a session with no project frame that names several scans', () => {
  const X_WORLD: V3[] = [[500_102, 4_000_002, 51], [500_103, 4_000_003, 51]];
  /** A one-scan file over B whose work names B and a second, unrecorded scan. */
  function framelessFile(): InspectionSession {
    const base = new Page([B]).save();
    expect(base.projectFrame).toBeUndefined();
    const local = (w: V3[]): number[][] => w.map((q) => q.map((c, k) => c - base.origin[k]!));
    return {
      ...base,
      layerId: 'saved-b',
      measurements: [
        { id: 'mB', kind: 'distance', name: 'mB', points: local(ON_B), owner: { layerId: 'saved-b', frame: 'source-local' } },
        { id: 'mX', kind: 'distance', name: 'mX', points: local(X_WORLD), owner: { layerId: 'saved-x', frame: 'source-local' } },
      ] as Measurement[],
    };
  }

  it('is held with its owner ids and disclosed, not reported as not restored', async () => {
    const p = new Page([B]);
    expect(await p.import(framelessFile())).toBe(true);
    expect(p.measurements).toEqual([]);
    const toast = p.toasts.join(' ');
    expect(toast).not.toMatch(/not restored/);
    expect(toast).toMatch(/2 items name several scans and the session records no project frame to tell them apart, so they were not placed\. Saving the session keeps them\./);
    const held = heldSessionWork()!;
    expect(held.measurements.map((m) => m.owner!.layerId)).toEqual(['saved-b', 'saved-x']);
    expect(held.layers.map((l) => l.layerId)).toEqual(['saved-b', 'saved-x']);
  });

  it('a save writes it back in place, and a fresh page restores what it can establish and holds the rest', async () => {
    const p = new Page([B]);
    await p.import(framelessFile());
    const resaved = p.save();
    expect(resaved.measurements.map((m) => m.id).sort()).toEqual(['mB', 'mX']);
    expect(fileWorld(resaved)).toEqual({ mB: ON_B, mX: X_WORLD });

    clearPendingSessionRestore();
    const fresh = new Page([B]);
    await fresh.import(resaved);
    // The file's own scan is identified by its summary facts; the other id has no evidence at all.
    expect(fresh.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(fresh.world().mB).toEqual(ON_B);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mX']);
    expect(fileWorld(fresh.save())).toEqual({ mB: ON_B, mX: X_WORLD });
  });

  it('work the file marks as project-frame is still reported as not restored', async () => {
    const f = framelessFile();
    f.measurements[1] = { ...f.measurements[1]!, owner: { layerId: 'saved-x', frame: 'project' } };
    const p = new Page([B]);
    await p.import(f);
    expect(p.toasts.join(' ')).toMatch(/1 item was not restored: the session names several scans but records no project frame/);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mB']);
  });
});

describe('layer groups in a session read in a fresh page', () => {
  it('name the open layers, not the ids the saving page minted', async () => {
    const saved = firstSave();
    const file = { ...saved, layerGroups: [{ id: 'g', name: 'Survey', memberIds: [saved.projectFrame!.layers.find((l) => l.sourceName === A.name)!.layerId] }] };
    const p = new Page([B, A]);
    await p.import(file);
    expect(p.groups).toEqual([{ id: 'g', name: 'Survey', memberIds: [p.ids[1]] }]);
  });
});

// --- held work kept across a page reload, and offered to a streamed scan -----

import { heldWorkFromSession, heldWorkToJson } from '../src/app/heldWorkDoc';
import { restoreHeldWorkOntoStream, restoreStoredHeldWork, storedHeldWorkMatchesOpen, streamRecordsFor } from '../src/app/heldWorkRestore';
import type { SourceCheck } from '../src/io/sessionSourceIdentity';
import { holdSessionWork } from '../src/app/pendingSessionRestore';

/** The held work of a page that imported the three-scan save with only B and D open, as stored text. */
async function storedHeldCopy(): Promise<string> {
  const p = new Page([B, D]);
  await p.import(threeScanSave());
  const json = heldWorkToJson(heldSessionWork()!);
  // The page is reloaded: nothing is held in memory any more.
  clearPendingSessionRestore();
  return json;
}

describe('held work stored as a session document', () => {
  it('reads back through the session parser as the same work', async () => {
    const p = new Page([B, D]);
    await p.import(threeScanSave());
    const held = heldSessionWork()!;
    expect(heldWorkFromSession(parseSession(heldWorkToJson(held)))).toEqual(JSON.parse(JSON.stringify(held)));
  });

  it('a document with no project frame or no items carries no held work', () => {
    const p = new Page([A]);
    expect(heldWorkFromSession(p.save())).toBeNull();
  });
});

describe('a stored copy of held work after a page reload', () => {
  it('is not placed by a scan opening: only the restore places it, in place, and the rest moves to the page', async () => {
    const json = await storedHeldCopy();
    const p = new Page([B, D]);
    p.measurements = [];
    expect(await storedHeldWorkMatchesOpen(json, p.importDeps())).toBe(false);
    // C alone is named only by an item that also needs A, so C opening offers nothing.
    const withC = new Page([B, D, C]);
    expect(await storedHeldWorkMatchesOpen(json, withC.importDeps())).toBe(false);
    const a = p.open(A);
    // The open alone restores nothing: the page holds no work.
    expect(await restoreHeldSessionWork(p.importDeps(), a)).toBe(0);
    expect(p.measurements).toEqual([]);
    expect(await storedHeldWorkMatchesOpen(json, p.importDeps())).toBe(true);

    const out = await restoreStoredHeldWork(json, p.importDeps());
    expect(out).toEqual({ placed: 2, rest: null });
    expect(p.measurements.map((m) => m.id)).toEqual(['mA']);
    expect(p.annotations.map((n) => n.id)).toEqual(['nA']);
    expect(p.world().mA).toEqual(ON_A);
    // The item that also names C is the page's held work now, so a save writes it and C opening places it.
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mAC']);
    const c = p.open(C);
    expect(await restoreHeldSessionWork(p.importDeps(), c)).toBe(1);
    expect(p.world().mAC).toEqual([ON_A[0], ON_C[0]]);
  });

  it('leaves work the page already holds alone and returns what is left as a document', async () => {
    const json = await storedHeldCopy();
    // This page holds other work, for a scan called elsewhere.las.
    const mine = {
      upAxis: 'z' as const, projectOrigin: D.so,
      layers: [{ layerId: 'else', sourceFingerprint: keyOf({ ...D, name: 'elsewhere.las' }), sourceName: 'elsewhere.las', sourceOrigin: D.so, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const }],
      measurements: [takenOn('mE', 'else', D.so, [[499_001, 3_999_001, 0]])], annotations: [],
    };
    holdSessionWork(mine);
    const p = new Page([B, D]);
    p.open(A);
    const out = await restoreStoredHeldWork(json, p.importDeps());
    expect(out.placed).toBe(2);
    expect(heldSessionWork()).toBe(mine);
    expect(heldWorkFromSession(parseSession(out.rest!))!.measurements.map((m) => m.id)).toEqual(['mAC']);
  });

  it('places nothing on scans it does not name, says so, and keeps the copy', async () => {
    const json = await storedHeldCopy();
    const p = new Page([B, D]);
    const out = await restoreStoredHeldWork(json, p.importDeps());
    expect(out).toEqual({ placed: 0, rest: json });
    expect(p.toasts.at(-1)).toBe('No session work was placed on the open scan. It stays saved in this browser.');
    expect(heldSessionWork()).toBeNull();
  });

  it('asks before placing on a file whose SHA-256 differs, and a refusal keeps the copy', async () => {
    const json = await storedHeldCopy();
    const p = new Page([B, D]);
    p.open(A);
    const asked: SourceCheck[][] = [];
    let answer = false;
    const deps = (): SessionIoDeps => ({
      ...p.importDeps(),
      sourceIdentity: {
        digest: async () => ({ sha256: null, note: 'not computed' }),
        hashForSave: async () => null,
        confirm: async (req) => { asked.push([...req.checks]); return answer; },
      },
    });
    expect(await restoreStoredHeldWork(json, deps())).toEqual({ placed: 0, rest: json });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.every((c) => c.verdict === 'unconfirmed')).toBe(true);
    expect(p.measurements).toEqual([]);
    answer = true;
    expect((await restoreStoredHeldWork(json, deps())).placed).toBe(2);
    expect(p.measurements.find((m) => m.id === 'mA')!.sourceRecord).toMatchObject({ basis: 'unconfirmed', fileName: 'geom-a.las' });
  });

  it('a copy that does not read as a session is kept and places nothing', async () => {
    const p = new Page([A]);
    expect(await restoreStoredHeldWork('{"not":"a session"}', p.importDeps())).toEqual({ placed: 0, rest: '{"not":"a session"}' });
    expect(await storedHeldWorkMatchesOpen('nonsense', p.importDeps())).toBe(false);
  });
});

/** A page with one streamed scan open and no static layer. */
function streamPage(s: Scan, over: { kind?: string; name?: string; points?: number | null; span?: V3; sha?: string | null; epsg?: number } = {}) {
  const p = new Page([]);
  // The stream's scene origin: where its local bounds start.
  const origin: V3 = [s.so[0] - 2, s.so[1] - 3, s.so[2]];
  const span = over.span ?? s.span;
  const stream = {
    kind: over.kind ?? 'copc',
    name: over.name ?? s.name,
    sourcePointCount: over.points === undefined ? s.points : over.points,
    dataBounds: () => [2, 3, 0, 2 + span[0], 3 + span[1], span[2]] as const,
    crs: () => ({ ...UTM13, epsg: over.epsg ?? 32613 }),
  };
  const asked: SourceCheck[][] = [];
  const state = { answer: true, statics: 0 };
  const deps = (): SessionIoDeps => {
    const base = p.importDeps();
    const viewer = base.getViewer() as unknown as Record<string, unknown>;
    return {
      ...base,
      getViewer: () => ({ ...viewer, clouds: () => Array.from({ length: state.statics }, (_, i) => `cloud_${i}`), hasStreamingCloud: true, streamingCloud: stream }) as never,
      getActiveScanId: () => 'stream',
      getActiveLayerId: () => null,
      getActiveCloud: () => null,
      exportOrigin: () => origin,
      layerOrigin: () => null,
      projectOrigin: () => null,
      liveLayers: () => [],
      sourceIdentity: {
        digest: async () => ({ sha256: over.sha ?? null, note: over.sha ? null : 'not available for streamed sources', name: stream.name }),
        hashForSave: async () => null,
        confirm: async (req) => { asked.push([...req.checks]); return state.answer; },
      },
    };
  };
  /** World points of a placed measurement: stream work is local to the stream's scene origin. */
  const world = (id: string): number[][] => p.measurements.find((m) => m.id === id)!.points.map((q) => q.map((c, k) => c + origin[k]!));
  return { p, deps, asked, state, world, origin };
}

/** The page holds the three-scan save's work on A (mA, mAC, nA), imported with only B and D open. */
async function holdWorkOnA(): Promise<void> {
  const p = new Page([B, D]);
  await p.import(threeScanSave());
}

describe('held work and a streamed COPC or EPT scan', () => {
  it('is offered to the stream: asked first, then placed where it was with its original source recorded', async () => {
    await holdWorkOnA();
    const s = streamPage(A);
    expect(await restoreHeldWorkOntoStream(s.deps())).toBe(2);
    // No whole-file SHA-256 on either side: the question was asked before anything was placed.
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]![0]).toMatchObject({ verdict: 'unconfirmed', savedName: 'geom-a.las', openName: 'geom-a.las' });
    expect(s.p.measurements.map((m) => m.id)).toEqual(['mA']);
    expect(s.world('mA')).toEqual(ON_A);
    // Work on a stream has no owning layer; each item keeps where it came from.
    expect(s.p.measurements[0]!.owner).toBeUndefined();
    expect(s.p.measurements[0]!.pickLayers).toBeUndefined();
    expect(s.p.measurements[0]!.sourceRecord).toMatchObject({ basis: 'unconfirmed', fileName: 'geom-a.las' });
    expect(s.p.annotations.map((n) => n.id)).toEqual(['nA']);
    expect(s.p.annotations[0]!.owner).toBeUndefined();
    const at = s.p.annotations[0]!.localPosition;
    expect([at.x + s.origin[0], at.y + s.origin[1], at.z + s.origin[2]]).toEqual([500_005, 4_000_003, 100]);
    expect(s.p.toasts.at(-1)).toBe(
      'Restored 1 measurement and 1 annotation from the session onto the streamed scan “geom-a.las”. '
        + 'Its source is not confirmed as the same file, so each item records its original source. 1 item is still waiting for another scan.',
    );
    // The item that also names C cannot be placed on one stream.
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mAC']);
  });

  it('a refusal at the question places nothing and keeps the work held', async () => {
    await holdWorkOnA();
    const s = streamPage(A);
    s.state.answer = false;
    expect(await restoreHeldWorkOntoStream(s.deps())).toBe(0);
    expect(s.asked).toHaveLength(1);
    expect(s.p.measurements).toEqual([]);
    expect(heldSessionWork()?.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mAC']);
  });

  it('does not ask when the stream is a local file whose SHA-256 equals the recorded one', async () => {
    await holdWorkOnA();
    const sha = 'ab'.repeat(32);
    const held = heldSessionWork()!;
    // The session recorded the whole-file digest of A.
    const withSha = { ...held, layers: held.layers.map((l) => (l.sourceName === A.name ? { ...l, sha256: sha } : l)) };
    const s = streamPage(A, { sha });
    const slot = { work: withSha as typeof held | null, get() { return this.work; }, set(w: typeof held | null) { this.work = w; } };
    expect(await restoreHeldWorkOntoStream(s.deps(), slot)).toBe(2);
    expect(s.asked).toEqual([]);
    expect(s.p.measurements[0]!.sourceRecord).toBeUndefined();
    expect(s.world('mA')).toEqual(ON_A);
  });

  const noMatch: Array<[string, Parameters<typeof streamPage>[1]]> = [
    ['another file name', { name: 'other.copc.laz' }],
    ['a point count more than 0.5 % apart', { points: Math.round(A.points * 1.02) }],
    ['no declared point count', { points: null }],
    ['extents more than 1 % apart', { span: [A.span[0] * 1.03, A.span[1], A.span[2]] }],
    ['another EPSG code', { epsg: 32614 }],
    ['a 3D Tiles stream', { kind: '3dtiles' }],
    ['an out-of-core tile store', { kind: 'tiles' }],
  ];
  for (const [name, over] of noMatch) {
    it(`leaves the work held, without a question, for ${name}`, async () => {
      await holdWorkOnA();
      const s = streamPage(A, over);
      expect(await restoreHeldWorkOntoStream(s.deps())).toBe(0);
      expect(s.asked).toEqual([]);
      expect(s.p.toasts).toEqual([]);
      expect(heldSessionWork()?.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mAC']);
    });
  }

  it('leaves the work held for a stream somewhere else, or with a static layer open beside it', async () => {
    await holdWorkOnA();
    const far = streamPage({ ...A, so: [A.so[0] + 5000, A.so[1], A.so[2]] });
    expect(await restoreHeldWorkOntoStream(far.deps())).toBe(0);
    const beside = streamPage(A);
    beside.state.statics = 1;
    expect(await restoreHeldWorkOntoStream(beside.deps())).toBe(0);
    expect(far.asked.length + beside.asked.length).toBe(0);
  });

  it('places nothing with no way to ask about the source, and nothing when no work is held', async () => {
    const s = streamPage(A);
    expect(await restoreHeldWorkOntoStream(s.deps())).toBe(0);
    await holdWorkOnA();
    expect(await restoreHeldWorkOntoStream({ ...s.deps(), sourceIdentity: undefined })).toBe(0);
    expect(s.p.measurements).toEqual([]);
  });

  it('a stored copy is matched to the stream and restored through the same question', async () => {
    const json = await storedHeldCopy();
    const s = streamPage(A);
    expect(await storedHeldWorkMatchesOpen(json, s.deps())).toBe(true);
    expect(await storedHeldWorkMatchesOpen(json, streamPage(A, { name: 'other.copc.laz' }).deps())).toBe(false);
    const out = await restoreStoredHeldWork(json, s.deps());
    expect(out.placed).toBe(2);
    expect(s.asked).toHaveLength(1);
    expect(s.world('mA')).toEqual(ON_A);
  });

  it('two held records answering one stream is no match', () => {
    const rec = (id: string): SessionLayerRecord => ({ layerId: id, sourceFingerprint: keyOf(A), sourceName: A.name, sourceOrigin: A.so, sourceToProject: [0, 0, 0], upAxis: 'z' });
    const stream = { kind: 'copc', name: A.name, sourcePointCount: A.points, dataBounds: () => [0, 0, 0, ...A.span] as never, crs: () => ({ name: 'UTM 13N', epsg: 32613 }) };
    const held = { upAxis: 'z' as const, projectOrigin: A.so, layers: [rec('one')], measurements: [], annotations: [] };
    expect(streamRecordsFor(held, stream, A.so, matchSessionToScan).map((l) => l.layerId)).toEqual(['one']);
    expect(streamRecordsFor({ ...held, layers: [rec('one'), rec('two')] }, stream, A.so, matchSessionToScan)).toEqual([]);
    expect(streamRecordsFor({ ...held, upAxis: 'y' }, stream, A.so, matchSessionToScan)).toEqual([]);
  });
});

describe('a renamed source file in a session with several scans', () => {
  const SHA = { a: 'd'.repeat(64), b: 'e'.repeat(64) };
  const renamedA: Scan = { ...A, name: 'renamed-a.las' };
  const renamedB: Scan = { ...B, name: 'renamed-b.las' };
  /** The digest of a scan's bytes: a renamed copy has the bytes, and so the digest, of the original. */
  const shaOf = (s: Scan): string | undefined => (s.points === A.points ? SHA.a : s.points === B.points ? SHA.b : undefined);
  const recordsOf = (layers: Array<[string, Scan, string?]>): SessionProjectFrame => ({
    projectOrigin: A_SO,
    layers: layers.map(([id, s, sha]) => ({
      layerId: id, sourceFingerprint: keyOf(s), sourceName: s.name, sourceOrigin: s.so, sourceToProject: [0, 0, 0], upAxis: 'z',
      ...(sha ? { sha256: sha } : {}),
    })),
  });
  const hashed = (id: string, s: Scan, sha = shaOf(s)): LiveLayerEvidence => ({ ...evidence(id, s), ...(sha ? { sha256: sha } : {}) });
  /** A saved file whose records carry each file's SHA-256, as a save that hashed its sources writes them. */
  const stamped = (s: InspectionSession, scans: readonly Scan[]): InspectionSession => ({
    ...s,
    projectFrame: {
      ...s.projectFrame!,
      layers: s.projectFrame!.layers.map((l) => {
        const scan = scans.find((x) => x.name === l.sourceName);
        const sha = scan ? shaOf(scan) : undefined;
        return sha ? { ...l, sha256: sha } : l;
      }),
    },
  });
  const hashedDeps = (p: Page): SessionIoDeps => ({
    ...p.importDeps(),
    sourceIdentity: {
      digest: async (id: string | null) => {
        const i = id ? p.ids.indexOf(id) : p.activeIndex;
        return { sha256: (i >= 0 ? shaOf(p.scans[i]!) : undefined) ?? null, note: 'not computed' };
      },
      hashForSave: async () => null,
      confirm: async () => false,
    },
  });
  const importHashed = (p: Page, s: InspectionSession): Promise<boolean> => {
    const text = JSON.stringify(s);
    return importSession({ text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File, {}, hashedDeps(p));
  };

  it('matches the renamed file by its digest and frame, in either direction', () => {
    const f = recordsOf([['old-a', A, SHA.a], ['old-b', B, SHA.b]]);
    const ra = mapSessionLayers(f, [hashed('new-a', renamedA), hashed('new-b', B)]);
    expect(ra.byId.get('old-a')).toEqual({ kind: 'resolved', liveId: 'new-a' });
    expect(ra.byId.get('old-b')).toEqual({ kind: 'resolved', liveId: 'new-b' });
    const rb = mapSessionLayers(f, [hashed('new-b', renamedB), hashed('new-a', A)]);
    expect(rb.byId.get('old-a')).toEqual({ kind: 'resolved', liveId: 'new-a' });
    expect(rb.byId.get('old-b')).toEqual({ kind: 'resolved', liveId: 'new-b' });
  });

  it('keeps the unchanged pair and a single renamed layer resolved', () => {
    const f = recordsOf([['old-a', A, SHA.a], ['old-b', B, SHA.b]]);
    const same = mapSessionLayers(f, [hashed('new-a', A), hashed('new-b', B)]);
    expect([...same.byId.values()]).toEqual([{ kind: 'resolved', liveId: 'new-a' }, { kind: 'resolved', liveId: 'new-b' }]);
    const one = mapSessionLayers(recordsOf([['old-a', A, SHA.a]]), [hashed('new-a', renamedA)]);
    expect(one.byId.get('old-a')).toEqual({ kind: 'resolved', liveId: 'new-a' });
  });

  it('is the first copy given when the same bytes are open twice under other names', () => {
    const f = recordsOf([['old-a', A, SHA.a], ['old-b', B, SHA.b]]);
    const [n1, n2] = [hashed('n1', renamedA), hashed('n2', { ...A, name: 'copy-a.las' })];
    for (const [first, second] of [[n1, n2], [n2, n1]] as const) {
      const m = mapSessionLayers(f, [first, second, hashed('new-b', B)]);
      expect(m.byId.get('old-a')).toEqual({ kind: 'resolved', liveId: first.layerId });
      expect(m.byId.get('old-b')).toEqual({ kind: 'resolved', liveId: 'new-b' });
    }
  });

  it('gives each record of one file its own open copy, by layer id first, and none to a third record', () => {
    const f = recordsOf([['old-1', A, SHA.a], ['n1', A, SHA.a]]);
    const m = mapSessionLayers(f, [hashed('n1', A), hashed('n2', A)]);
    expect(m.byId.get('n1')).toEqual({ kind: 'resolved', liveId: 'n1' });
    expect(m.byId.get('old-1')).toEqual({ kind: 'resolved', liveId: 'n2' });
    const three = mapSessionLayers(recordsOf([['x', A, SHA.a], ['y', A, SHA.a], ['z', A, SHA.a]]), [hashed('n1', A), hashed('n2', A)]);
    expect([...three.byId.values()].map((v) => (v.kind === 'resolved' ? v.liveId : v.kind))).toEqual(['n1', 'n2', 'ambiguous']);
  });

  it('is ambiguous when two matching scans have other whole-file digests, or none and no sampled content', () => {
    const f = recordsOf([['old-a', A]]);
    const sampled = `olvsrc1-file:${'1'.repeat(64)}`;
    const two = (a: object, b: object) => mapSessionLayers(f, [{ ...evidence('n1', A), ...a }, { ...evidence('n2', A), ...b }]).byId.get('old-a');
    expect(two({}, {})).toEqual({ kind: 'ambiguous' });
    expect(two({ contentFingerprint: sampled }, {})).toEqual({ kind: 'ambiguous' });
    expect(two({ contentFingerprint: sampled, sha256: SHA.a }, { contentFingerprint: sampled, sha256: SHA.b })).toEqual({ kind: 'ambiguous' });
    expect(two({ contentFingerprint: sampled }, { contentFingerprint: sampled })).toEqual({ kind: 'resolved', liveId: 'n1' });
    // One of three has no digest: the other two still differ, in any order.
    const three = [{}, { sha256: SHA.a }, { sha256: SHA.b }].map((x, i) => ({ ...evidence(`n${i}`, A), contentFingerprint: sampled, ...x }));
    for (const order of [[0, 1, 2], [1, 0, 2], [1, 2, 0]]) expect(mapSessionLayers(f, order.map((i) => three[i]!)).byId.get('old-a')).toEqual({ kind: 'ambiguous' });
  });

  it('is ambiguous when two saved records with one digest claim one renamed layer', () => {
    const f = recordsOf([['old-1', A, SHA.a], ['old-2', { ...A, name: 'twin.las' }, SHA.a]]);
    const m = mapSessionLayers(f, [hashed('n1', renamedA)]);
    expect(m.byId.get('old-1')).toEqual({ kind: 'ambiguous' });
    expect(m.byId.get('old-2')).toEqual({ kind: 'ambiguous' });
  });

  it('does not take a layer already matched by name and content for a second record with its digest', () => {
    const f = recordsOf([['old-1', A, SHA.a], ['old-2', { ...A, name: 'twin.las' }, SHA.a]]);
    const m = mapSessionLayers(f, [hashed('n1', A)]);
    expect(m.byId.get('old-1')).toEqual({ kind: 'resolved', liveId: 'n1' });
    expect(m.byId.get('old-2')).toEqual({ kind: 'missing' });
  });

  it('does not match an equal digest at another origin or in another EPSG', () => {
    const f = recordsOf([['old-a', A, SHA.a]]);
    expect(mapSessionLayers(f, [{ ...hashed('n', renamedA), sourceOrigin: [1, 2, 3] }]).byId.get('old-a')).toEqual({ kind: 'missing' });
    expect(mapSessionLayers(f, [{ ...hashed('n', renamedA), upAxis: 'y' }]).byId.get('old-a')).toEqual({ kind: 'missing' });
    const withCrs: SessionProjectFrame = { ...f, layers: [{ ...f.layers[0]!, crs: { kind: 'projected', name: 'x', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never }] };
    expect(mapSessionLayers(withCrs, [hashed('n', renamedA)]).byId.get('old-a')).toEqual({ kind: 'missing' });
    const otherContent = { ...f, layers: [{ ...f.layers[0]!, contentFingerprint: `olvsrc1-file:${'1'.repeat(64)}` }] };
    expect(mapSessionLayers(otherContent, [{ ...hashed('n', renamedA), contentFingerprint: `olvsrc1-file:${'2'.repeat(64)}` }]).byId.get('old-a')).toEqual({ kind: 'missing' });
  });

  it('leaves a renamed layer with no digest on either side missing, as before', () => {
    const noSaved = recordsOf([['old-a', A], ['old-b', B, SHA.b]]);
    expect(mapSessionLayers(noSaved, [hashed('n', renamedA), hashed('nb', B)]).byId.get('old-a')).toEqual({ kind: 'missing' });
    const noLive = recordsOf([['old-a', A, SHA.a], ['old-b', B, SHA.b]]);
    expect(mapSessionLayers(noLive, [evidence('n', renamedA), hashed('nb', B)]).byId.get('old-a')).toEqual({ kind: 'missing' });
  });

  it('restores both measurements with either file renamed, and a re-save records the current names once', async () => {
    const saved = stamped(firstSave(), [A, B]);
    for (const scans of [[renamedA, B], [A, renamedB], [A, B]] as const) {
      clearPendingSessionRestore();
      const p = new Page(scans);
      expect(await importHashed(p, saved)).toBe(true);
      expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
      for (const m of p.measurements) expect(p.ids).toContain(m.owner!.layerId);
      expect(p.world()).toEqual({ mA: ON_A, mB: ON_B });
      expect(p.toasts.join(' ')).not.toMatch(/not restored|waiting|more than one open scan/);
      expect(heldSessionWork()).toBeNull();
      const again = p.save();
      expect(fileWorld(again)).toEqual({ mA: ON_A, mB: ON_B });
      expect(again.projectFrame!.layers.map((l) => l.sourceName).sort()).toEqual(scans.map((s) => s.name).sort());

      // The re-saved file opens again over the original names.
      clearPendingSessionRestore();
      const back = new Page([A, B]);
      expect(await importHashed(back, stamped(again, scans))).toBe(true);
      expect(back.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
      expect(back.world()).toEqual({ mA: ON_A, mB: ON_B });
    }
  });

  it('puts the work on the copy opened first when the renamed bytes are open twice', async () => {
    const saved = stamped(firstSave(), [A, B]);
    const p = new Page([renamedA, { ...A, name: 'copy-a.las' }, B]);
    await importHashed(p, saved);
    expect(p.measurements.map((m) => [m.id, m.owner!.layerId])).toEqual([['mA', p.ids[0]], ['mB', p.ids[2]]]);
    expect(p.world()).toEqual({ mA: ON_A, mB: ON_B });
    expect(p.toasts.join(' ')).not.toMatch(/more than one open scan matches/);
    expect(heldSessionWork()).toBeNull();
  });

  it('held work is restored when its renamed file opens later in the same page', async () => {
    const saved = stamped(firstSave(), [A, B]);
    const p = new Page([B]);
    await importHashed(p, saved);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    const a = p.open(renamedA);
    expect(await restoreHeldSessionWork(hashedDeps(p), a)).toBe(1);
    expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(p.measurements.find((m) => m.id === 'mA')!.owner!.layerId).toBe(a);
    expect(p.world().mA).toEqual(ON_A);
    expect(heldSessionWork()).toBeNull();
  });

  it('single-scan control: a renamed lone file restores its measurement', async () => {
    const one = new Page([A]);
    one.measurements = [{ ...takenOn('mA', one.ids[0]!, one.layerOrigin(one.ids[0]!)!, ON_A), owner: { layerId: one.ids[0]!, frame: 'source-local' } } as Measurement];
    const saved = one.save();
    expect(saved.projectFrame).toBeUndefined();
    const p = new Page([renamedA]);
    expect(await importHashed(p, { ...saved, scanSummary: { ...saved.scanSummary!, sha256: SHA.a } })).toBe(true);
    expect(p.measurements.map((m) => m.id)).toEqual(['mA']);
    expect(p.world()).toEqual({ mA: ON_A });
  });
});

describe('every scan of a session renamed', () => {
  const SHA = { a: '7'.repeat(64), b: '8'.repeat(64), changed: '9'.repeat(64), other: '6'.repeat(64) };
  const renamedA: Scan = { ...A, name: 'site-a.las' };
  const renamedB: Scan = { ...B, name: 'site-b.las' };
  /** A, renamed and with other bytes: same frame and facts, another digest. */
  const changedA: Scan = { ...A, name: 'site-a-v2.las' };
  afterEach(() => replaceWaitingSessions());
  const saved = (): InspectionSession => {
    const s = firstSave();
    return { ...s, projectFrame: { ...s.projectFrame!, layers: s.projectFrame!.layers.map((l) => ({ ...l, sha256: l.sourceName === A.name ? SHA.a : SHA.b })) } };
  };
  /** A page whose open files digest by their bytes, with a spy on every hash. */
  const hashing = (scans: readonly Scan[]) => {
    const p = new Page(scans);
    const shaOf = (s: Scan): string => (s === changedA ? SHA.changed : s.points === A.points ? SHA.a : s.points === B.points ? SHA.b : SHA.other);
    const digest = vi.fn(async (id: string | null) => {
      const i = id ? p.ids.indexOf(id) : p.activeIndex;
      return { sha256: i >= 0 ? shaOf(p.scans[i]!) : null, note: 'not computed' };
    });
    const deps: SessionIoDeps = { ...p.importDeps(), sourceIdentity: { digest, hashForSave: async () => null, confirm: vi.fn(async () => false) } };
    return { p, digest, deps };
  };
  const fileOf = (s: InspectionSession): File => {
    const text = JSON.stringify(s);
    return { text: async () => text, size: text.length, name: 's.olvsession' } as unknown as File;
  };
  const hashedIds = (digest: ReturnType<typeof vi.fn>): Array<string | null> => digest.mock.calls.map(([id]) => id as string | null);

  it('restores both measurements, and never hashes an open scan in another frame', async () => {
    const { p, digest, deps } = hashing([renamedA, renamedB, D]);
    expect(await importSession(fileOf(saved()), {}, deps)).toBe(true);
    expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(p.world()).toEqual({ mA: ON_A, mB: ON_B });
    expect(heldSessionWork()).toBeNull();
    expect(hashedIds(digest)).not.toContain(p.ids[2]);
    expect(hashedIds(digest)).not.toContain(null);
    expect(new Set(hashedIds(digest))).toEqual(new Set([p.ids[0], p.ids[1]]));
  });

  it('a session waiting for its scans is restored when both renamed files open', async () => {
    const { p, digest, deps } = hashing([D]);
    const offer = () => offerSessionAwaitingScan((f, o) => importSession(f, o, deps));
    expect(await importSession(fileOf(saved()), {}, deps)).toBe(false);
    digest.mockClear();
    p.toasts.length = 0;
    p.open(renamedA);
    p.open(renamedB);
    expect(await offer()).toBe(true);
    expect(p.measurements.map((m) => m.id).sort()).toEqual(['mA', 'mB']);
    expect(p.world()).toEqual({ mA: ON_A, mB: ON_B });
    expect(hashedIds(digest)).not.toContain(p.ids[0]);
    expect(hashedIds(digest)).not.toContain(null);
  });

  it('a waiting session is not offered to, or hashed by, a scan in another frame', async () => {
    const { p, digest, deps } = hashing([D]);
    expect(await importSession(fileOf(saved()), {}, deps)).toBe(false);
    digest.mockClear();
    p.toasts.length = 0;
    p.open(C);
    expect(await offerSessionAwaitingScan((f, o) => importSession(f, o, deps))).toBe(false);
    expect(digest).not.toHaveBeenCalled();
    expect(p.toasts).toEqual([]);
  });

  it('keeps the work of a renamed file whose bytes changed held', async () => {
    const { p, deps } = hashing([changedA, renamedB]);
    expect(await importSession(fileOf(saved()), {}, deps)).toBe(true);
    expect(p.measurements.map((m) => m.id)).toEqual(['mB']);
    expect(p.world()).toEqual({ mB: ON_B });
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['mA']);
    expect(p.toasts.join(' ')).toMatch(/1 item is waiting for its scan \(“geom-a\.las”\)/);
  });

  it('puts the work on the first of two renamed copies of one file', async () => {
    const { p, deps } = hashing([renamedA, { ...A, name: 'site-a-copy.las' }, renamedB]);
    await importSession(fileOf(saved()), {}, deps);
    expect(p.measurements.map((m) => [m.id, m.owner!.layerId])).toEqual([['mA', p.ids[0]], ['mB', p.ids[2]]]);
    expect(p.world()).toEqual({ mA: ON_A, mB: ON_B });
    expect(heldSessionWork()).toBeNull();
  });
});
