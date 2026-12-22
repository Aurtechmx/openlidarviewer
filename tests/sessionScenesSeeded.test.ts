/**
 * sessionScenesSeeded.test.ts: seeded sequences of opening, closing, saving and
 * importing, over the real open, save, import and held-work code.
 *
 * After each step every measurement, note and saved view is at its survey
 * position on its own scan, or held for it, or a message said it was left out.
 * After an import the camera and the clip box are too.
 *
 * SESSION_SEEDS="start:count" runs other seeds.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { StoredView } from '../src/app/appContext';
import { importSession as runImport } from '../src/app/sessionIo';
import { restoreStoredHeldWork } from '../src/app/heldWorkRestore';
import { heldWorkToJson } from '../src/app/heldWorkDoc';
import { heldSessionWork } from '../src/app/pendingSessionRestore';
import { ownerIdsOf, type OwnedItem } from '../src/app/measurementOwnership';
import { streamRecordOf } from '../src/io/previewRecord';
import { recordBase, type SessionLayerRecord } from '../src/io/sessionFrame';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';
import {
  add, app, BYTES, NAME, OTHER, pickMarks, quota, reset, SECOND, sessionFile, settled, sub, useSessionScenes,
  type App, type Doc, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const POOL: StaticLayer[] = [OTHER, { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] }, { id: 's4', name: 'far.las', origin: [402500, 5203000, 30] }];
const BIG = [{ name: NAME, bytes: BYTES }, { name: 'second.las', bytes: SECOND }];
const SAMPLE_ORIGINS: Array<V3 | undefined> = [undefined, [399990, 5199990, 50]];

/** A pinned pseudo-random source in [0, 1) (mulberry32). */
function randomOf(seed: number): () => number {
  let s = seed * 7919;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Truth { readonly key: string; readonly scan: string; readonly at: V3 }
interface Found { readonly key: string; readonly scan: string | null; readonly at: readonly number[]; readonly where: 'scene' | 'held'; readonly names?: readonly (string | null)[] }

const NEAR = 1e-4;
const same = (a: readonly number[], b: readonly number[]): boolean => a.every((c, i) => Math.abs(c - b[i]!) < NEAR);
/** A saved view may be renamed, so the offset from its target to its camera is its key. */
const viewKey = (target: readonly number[], position: readonly number[]): string => `v${Math.round((position[0]! - target[0]!) * 1000)}`;

async function run(seed: number): Promise<string[]> {
  const random = randomOf(seed);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const flags: string[] = [];
  const steps: string[] = [];
  let truth = new Map<string, Truth>();
  let serial = 0;
  let a!: App;
  // The scan and the scene origin of each record id met on this page.
  let bases = new Map<string, { name: string; at: V3 }>();
  // Work waits with nothing open or for a refused file, so an item may be absent.
  let loose = false;
  let asked = false;
  // The work of a refused file, which goes in when its scan opens.
  let awaited = new Map<string, Truth>();
  let said = 0;

  const flag = (what: string): void => { flags.push(`seed ${seed}: ${what} [${steps.join(', ')}]`); };
  const streamOf = (): { name: string; renderOrigin: V3 } | null => a.viewer.streamingCloud as never;
  const nameOf = (id: string): string => a.clouds.get(id)!.name;
  const openNames = (): string[] => [...a.viewer.clouds().map(nameOf), ...(streamOf() ? [streamOf()!.name] : [])];
  const layerBase = (id: string): V3 => [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
  const noteBases = (): void => {
    for (const id of a.viewer.clouds()) bases.set(a.identity.stableIdFor(id)!, { name: nameOf(id), at: layerBase(id) });
    const r = streamRecordOf(a.viewer.streamingCloud);
    if (r) bases.set(r.layerId, { name: r.sourceName, at: [...r.sourceOrigin] });
  };
  // One file, one origin: its sample is drawn from the same one on every page.
  const sampleOrigin = pick(SAMPLE_ORIGINS);
  const freshPage = async (): Promise<void> => {
    reset();
    a = await app({ statics: [], sampleOrigin });
    // The replace question says what it discards, and every sequence answers yes.
    a.io.confirmReplace = async () => { asked = true; loose = true; return 'replace'; };
    bases = new Map();
    said = 0;
  };

  const found = (): Found[] => {
    const out: Found[] = [];
    const sole = (): { name: string; at: V3 } | null => {
      const [one, two] = a.viewer.clouds();
      if (one && !two) return { name: nameOf(one), at: layerBase(one) };
      return !one && streamOf() ? { name: streamOf()!.name, at: streamOf()!.renderOrigin } : null;
    };
    const scene = (key: string, x: OwnedItem, p: readonly number[]): void => {
      const [id] = ownerIdsOf(x);
      const b = id ? bases.get(id) : sole();
      // A note that names no scan among several layers is drawn from the origin they share.
      const shared = b ?? { name: null, at: a.active() ? layerBase(a.active()!) : [0, 0, 0] as V3 };
      out.push({ key, scan: shared.name, at: add(p, shared.at), where: 'scene' });
    };
    const spot = (n: Annotation): V3 => [n.localPosition.x, n.localPosition.y, n.localPosition.z];
    for (const m of a.work.measure.getMeasurements()) scene(m.id, m, m.points[0]!);
    for (const n of a.work.annotate.getAnnotations()) scene(n.id, n, spot(n));
    for (const v of a.views()) {
      const key = viewKey(v.pose.target, v.pose.position);
      if (!v.scan) { out.push({ key, scan: null, at: v.pose.target, where: 'scene' }); continue; }
      const base = recordBase(v.scan);
      const live = bases.get(v.scan.layerId);
      if (live && openNames().includes(live.name) && !same(live.at, base)) flag(`the record of ${key} is drawn from ${base.join(',')}, and its scan from ${live.at.join(',')}`);
      if (v.state?.clip && !same(v.state.clip.box.min, v.pose.target)) flag(`the clip box of ${key} left its view`);
      out.push({ key, scan: v.scan.sourceName, at: add(v.pose.target, base), where: 'scene' });
    }
    const h = heldSessionWork();
    const record = (id: string | undefined): SessionLayerRecord | undefined => h?.layers.find((l) => l.layerId === id);
    const held = (key: string, x: OwnedItem, p: readonly number[]): void => {
      const r = record(ownerIdsOf(x)[0]);
      const at = !r ? h!.projectOrigin : x.owner?.frame === 'source-local' ? r.sourceOrigin : recordBase(r);
      const names = [x.owner?.layerId, ...(x.pickLayers ?? [])].filter((id) => id !== undefined).map((id) => record(id)?.sourceName ?? null);
      out.push({ key, scan: r?.sourceName ?? null, at: add(p, at), where: 'held', names });
    };
    for (const m of h?.measurements ?? []) held(m.id, m, m.points[0]!);
    for (const n of h?.annotations ?? []) held(n.id, n, spot(n));
    for (const { layerId, view } of h?.views ?? []) {
      const r = record(layerId)!;
      if (view.clip && !same(view.clip.box.min, view.camera.target)) flag('a held clip box left its view');
      out.push({ key: viewKey(view.camera.target, view.camera.position), scan: r.sourceName, at: add(view.camera.target, r.sourceOrigin), where: 'held' });
    }
    return out;
  };

  const check = (step: string): void => {
    steps.push(step);
    noteBases();
    const toasts = a.toasts.slice(said);
    said = a.toasts.length;
    if (a.errors.length > 0) flag(`error: ${a.errors.splice(0).join(' | ')}`);
    const open = openNames();
    for (const t of toasts) {
      for (const m of t.matchAll(/(?:waits?|waiting) for (?:its scan|their scans)?[ (]*“([^”]+)”/g)) if (open.includes(m[1]!)) flag(`asks for ${m[1]}, which is open: ${t}`);
    }
    const seen = new Map<string, Found[]>();
    for (const f of found()) seen.set(f.key, [...(seen.get(f.key) ?? []), f]);
    for (const [k, t] of awaited) if (seen.has(k) && !truth.has(k)) truth.set(k, t);
    if (open.length === 0) {
      // Imported work waits here in the frame of its file, and goes on its scan when that opens.
      for (const [k, at] of seen) {
        const t = truth.get(k);
        if (at.length > 1) flag(`${k} is there ${at.length} times: ${at.map((f) => f.where).join(', ')}`);
        for (const f of at) if (t && f.scan !== null && (f.scan !== t.scan || !same(f.at, t.at))) flag(`${k} of ${t.scan} is ${f.where} on ${f.scan} at ${f.at.join(',')}, not ${t.at.join(',')}`);
      }
      if (step.startsWith('import')) loose = true;
      return;
    }
    const missing: string[] = [];
    for (const t of truth.values()) {
      const at = seen.get(t.key) ?? [];
      if (at.length === 0) { missing.push(t.key); continue; }
      if (at.length > 1) flag(`${t.key} is there ${at.length} times: ${at.map((f) => f.where).join(', ')}`);
      for (const f of at) {
        if (f.scan !== t.scan && !(f.scan === null && f.where === 'scene' && t.key.startsWith('a'))) flag(`${t.key} of ${t.scan} is ${f.where} on ${f.scan}`);
        if (!same(f.at, t.at)) flag(`${t.key} of ${t.scan} is ${f.where} at ${f.at.join(',')}, not ${t.at.join(',')}`);
        // An item is placed once every scan it names is open: the one it is on, and the one that was active.
        if (f.where === 'held' && (f.names ?? [t.scan]).every((n) => n !== null && open.includes(n))) flag(`${t.key} is held for ${t.scan}, which is open: ${toasts.join(' | ')}`);
      }
    }
    for (const k of seen.keys()) if (!truth.has(k)) flag(`${k} is not a known item`);
    if (missing.length > 0 && !loose) {
      const counted = toasts.reduce((n, t) => n + [...t.matchAll(/(\d+) [^.]*?(?:left out|not restored)/g)].reduce((c, m) => c + Number(m[1]), 0), 0);
      if (counted < missing.length) flag(`${missing.join(', ')} gone without a message: ${toasts.join(' | ')}`);
      for (const k of missing) truth.delete(k);
    }
    if (missing.length === 0) loose = false;
  };

  const around = (o: V3): V3 => [o[0] + 10 + random() * 200, o[1] + 10 + random() * 200, o[2] + 1 + random() * 3];
  /** Place an item on an open scan: a view on the one views are made on, other work on any. */
  const placeOne = (): void => {
    const stream = streamOf();
    const ids = a.viewer.clouds();
    const viewOf = stream ? null : a.active();
    const kind = pick(['m', 'a', 'v', 'v'] as const);
    const on = kind === 'v' ? viewOf : pick([...(stream ? [null] : []), ...ids]);
    if (!stream && on === null) return;
    const cloud = on === null ? stream : a.clouds.get(on);
    const o = on === null ? stream!.renderOrigin : layerBase(on);
    const at = around(on === null ? stream!.renderOrigin : a.clouds.get(on)!.sourceOrigin as V3);
    const p = sub(at, o);
    const scan = on === null ? stream!.name : nameOf(on);
    const key = `${kind}${++serial}`;
    if (kind === 'm') a.work.measure.getMeasurements().push({ id: key, kind: 'distance', name: 'D', closed: false, points: [p, add(p, [1, 1, 0])], ...pickMarks(a, cloud) } as Measurement);
    else if (kind === 'a') {
      const id = a.work.annotate.layerOf(cloud);
      const owner = id ? { layerId: id, frame: on === null ? 'source-local' as const : 'project' as const } : a.work.ownerOf();
      a.work.annotate.getAnnotations().push({ id: key, title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: p[0], y: p[1], z: p[2] }, worldPosition: { x: at[0], y: at[1], z: at[2] }, ...(owner ? { owner } : {}) } as unknown as Annotation);
    } else {
      const eye = add(p, [serial, 5, 9]);
      a.bookmarks.add({ pose: { target: p, position: eye } as StoredView['pose'], state: { clip: { box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true } } });
      truth.set(viewKey(p, eye), { key: viewKey(p, eye), scan, at });
      return;
    }
    truth.set(key, { key, scan, at });
  };
  const placeSome = (): void => { for (let i = Math.floor(random() * 3); i >= 0; i--) placeOne(); };

  let camera: Truth | null = null;
  const save = (): Doc | null => {
    if (openNames().length === 0 && !heldSessionWork()) return null;
    const active = a.active();
    camera = null;
    a.live.state = {};
    if (openNames().length > 0) {
      const o = streamOf()?.renderOrigin ?? layerBase(active!);
      const at = around(o);
      const p = sub(at, o);
      camera = { key: 'camera', scan: streamOf()?.name ?? nameOf(active!), at };
      a.live.state = { camera: { target: p, position: add(p, [1, 1, 1]) } as never, clip: { box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true } };
    }
    noteBases();
    // Work of a scan that is closed has no frame in the file, and the save says so.
    const before = a.toasts.length;
    const doc = a.save();
    const inFile = new Set([...doc.measurements.map((m) => m.id), ...doc.annotations.map((n) => n.id), ...doc.views.map((v) => viewKey(v.camera.target, v.camera.position))]);
    const lost = [...truth.keys()].filter((k) => !inFile.has(k));
    const counted = a.toasts.slice(before).reduce((n, t) => n + Number(/withheld: (\d+)/.exec(t)?.[1] ?? 0), 0);
    if (!loose && counted !== lost.length) flag(`the file leaves out ${lost.join(', ') || 'nothing'}, and the notice counts ${counted}: ${a.toasts.slice(before).join(' | ')}`);
    savedTruth = new Map([...truth].filter(([k]) => inFile.has(k)));
    return doc;
  };
  let savedTruth = new Map<string, Truth>();

  /** Close everything when a scan would replace a stream shown alone: the app asks about its work first. */
  const makeRoom = (): void => {
    if (!streamOf() || a.viewer.clouds().length > 0) return;
    closeAll();
  };
  const closeAll = (): void => {
    a.closeScan();
    const kept = new Set(found().map((f) => f.key));
    truth = new Map([...truth].filter(([k]) => kept.has(k)));
    loose = false;
  };
  const openStatic = async (): Promise<string | null> => {
    const s = pick(POOL);
    if (openNames().includes(s.name)) return null;
    makeRoom();
    await a.openStatic(s);
    await settled();
    return `open ${s.name}`;
  };
  const openStream = async (work: boolean): Promise<string | null> => {
    const f = pick(BIG);
    if (openNames().includes(f.name)) return null;
    makeRoom();
    const end = pick(['finish', 'finish', 'sample', 'cancel'] as const);
    await a.open(() => {
      if (work) placeSome();
      if (work && random() < 0.2) keepDoc(save());
      if (end === 'sample') return quota();
      if (end === 'cancel') a.cancel();
    }, f.bytes, f.name);
    await settled();
    return `open ${f.name} (${end})`;
  };
  let file: { doc: Doc; truth: Map<string, Truth>; camera: Truth | null } | null = null;
  const keepDoc = (doc: Doc | null): void => { if (doc) file = { doc, truth: savedTruth, camera }; };

  const importFile = async (): Promise<void> => {
    const f = file!;
    const heldBefore = new Map([...truth].filter(([k]) => found().some((x) => x.key === k && x.where === 'held')));
    // The replace question names the work it discards. A file that places nothing asks nothing.
    const inScene = new Map([...truth].filter(([k]) => found().some((x) => x.key === k && x.where === 'scene')));
    asked = false;
    a.live.applied = null;
    const ok = await runImport(sessionFile(f.doc), {}, a.io);
    await settled();
    if (!ok) {
      if (a.toasts.length === said && a.errors.length === 0) flag('refused without a message');
      steps.push('import refused');
      loose = true;
      awaited = f.truth;
      return;
    }
    awaited = openNames().length > 0 ? new Map() : f.truth;
    loose = false;
    const kept = new Set(found().map((x) => x.key));
    const dropped = [...inScene.keys()].filter((k) => !kept.has(k));
    if (dropped.length > 0 && !asked) flag(`the import discarded ${dropped.join(', ')} without asking`);
    truth = new Map([...[...heldBefore, ...inScene].filter(([k]) => kept.has(k)), ...f.truth]);
    const text = a.toasts.slice(said).join(' | ');
    const open = openNames();
    if (open.length > 0 && f.camera) {
      const saved = f.camera;
      const c = a.live.applied as { camera?: { target: V3 }; clip?: { box: { min: V3 } } } | null;
      const mine = streamOf()?.name === saved.scan ? streamOf()!.renderOrigin : null;
      const id = a.viewer.clouds().find((i) => nameOf(i) === saved.scan);
      const o = mine ?? (id ? layerBase(id) : null);
      const name = saved.scan;
      if (!c?.camera || !c.clip) {
        if (o) flag(`the camera of ${name} was not applied, and it is open: ${text}`);
        else if (!text.includes(`those of “${name}”`)) flag(`the camera of ${name} was not applied, without a message: ${text}`);
      } else {
        // Static layers are drawn from one origin, so a camera of a closed one keeps its survey position.
        const at = o ?? layerBase(a.active()!);
        if (!same(add(c.camera.target, at), saved.at)) flag(`the camera of ${name} is at ${add(c.camera.target, at).join(',')}, not ${saved.at.join(',')}`);
        if (!same(add(c.clip.box.min, at), saved.at)) flag(`the clip box of ${name} is at ${add(c.clip.box.min, at).join(',')}, not ${saved.at.join(',')}`);
      }
    }
    check(`import into ${open.join('+') || 'nothing'}`);
  };

  await freshPage();
  for (let round = 0; round < 3; round++) {
    for (let i = 2 + Math.floor(random() * 4); i > 0; i--) {
      if (flags.length > 0) return flags.slice(0, 2);
      const r = random();
      const step = r < 0.4 ? await openStatic()
        : r < 0.65 ? await openStream(true)
          : r < 0.75 && a.viewer.clouds().length > 1 ? (() => { const id = pick(a.viewer.clouds()); const n = nameOf(id); noteBases(); a.removeStatic(id); return `close ${n}`; })()
            : r < 0.85 && a.viewer.clouds().length > 0 ? (() => { const id = pick(a.viewer.clouds()); a.deps.scans.setActive(id); return `activate ${nameOf(id)}`; })()
              : null;
      if (step) check(step);
      if (openNames().length > 0 && random() < 0.7) { placeSome(); check('place'); }
    }
    keepDoc(save());
    if (!file) continue;
    steps.push('save');
    const copy = heldSessionWork() && random() < 0.4 ? heldWorkToJson(heldSessionWork()!) : null;
    const copied = new Map([...truth].filter(([k]) => found().some((x) => x.key === k && x.where === 'held')));
    if (random() < 0.75) {
      await freshPage();
      steps.push('new page');
      truth = new Map();
      awaited = new Map();
      loose = false;
    } else if (random() < 0.5) { closeAll(); steps.push('close all'); }
    for (let i = Math.floor(random() * 4); i > 0; i--) { const s = random() < 0.6 ? await openStatic() : await openStream(false); if (s) check(s); }
    if (copy && openNames().length > 0 && truth.size === 0) {
      const { placed, rest } = await restoreStoredHeldWork(copy, a.io);
      await settled();
      if (placed > 0) {
        truth = copied;
        loose = rest !== null;
        check('restore the kept copy');
        keepDoc(save());
        steps.push('save');
      }
    }
    if (random() < 0.85) await importFile();
  }
  return flags;
}

const [start, count] = (process.env.SESSION_SEEDS ?? '1:25').split(':').map(Number) as [number, number];

describe('seeded sequences of opening, saving and importing', () => {
  it.each(Array.from({ length: count }, (_, i) => start + i))('seed %i keeps every item on its scan or says why not', async (seed) => {
    expect(await run(seed)).toEqual([]);
  }, 20_000);
});
