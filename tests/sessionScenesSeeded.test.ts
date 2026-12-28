/**
 * sessionScenesSeeded.test.ts: seeded sequences of opening, closing, saving and
 * importing, over the real open, save, import and held-work code.
 *
 * After each step every measurement, note and saved view is at its survey
 * position on its own scan, or held for it, or a message said it was left out.
 * After an import the camera and the clip box are too. Each seed gives the
 * files their coordinate systems: one shared, one with no vertical part, none,
 * or a mix, so layers share a frame, share it in X and Y, or share none. A
 * layer may be read again at a higher density, and the user may pick or clear
 * the coordinate system of a layer that has work. A new page may hold no picks, so
 * a session that carries one can meet the scan without it. A session is imported
 * with nothing open, beside its scan or another, and on the preview of a scan
 * that is opening. A refusal has to be true. Some files are imported in the
 * form OLV 0.7.2 writes, which names the scan of no view and not of all work.
 *
 * Each file has its own content, and two files share a name. A layer may be
 * closed and opened again, at another density or streamed. Its checksum becomes
 * known at some later step or never; a picked coordinate system is stored under
 * it, and applies when the file opens again and its checksum is known. Half of
 * the seeds keep the store for a new page. A coordinate system may be picked
 * while a scan is streamed.
 *
 * The camera and the clip box are set at some steps, on the streamed scan or the
 * active layer. After each later step they are at that place on that scan,
 * whichever scan is active, picked, closed or opened again. The clip box is also
 * made from a box measured on a layer that need not be active. A saved view is
 * made of the camera and the clip box on screen, each on its own scan, and
 * restored later. Half of the saved files hold the camera and the clip box on
 * screen, and an import puts each on its own scan or says why not.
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
import { heldSessionWork, sessionSaveRefusal } from '../src/app/pendingSessionRestore';
import { ownerIdsOf, type OwnedItem } from '../src/app/measurementOwnership';
import { streamRecordOf } from '../src/io/previewRecord';
import { recordBase, type SessionLayerRecord } from '../src/io/sessionFrame';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';
import {
  add, app, BYTES, NAME, OTHER, pickMarks, pickStore, quota, reset, SECOND, sessionFile, settled, sub, useSessionScenes,
  type App, type Doc, type LayerCrs, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const POOL: StaticLayer[] = [OTHER, { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] }, { id: 's4', name: 'far.las', origin: [402500, 5203000, 30] }];
/** Another file with the name of `third.las`. */
const TWIN: StaticLayer = { id: 's5', name: 'third.las', origin: [400600, 5199700, 20] };
POOL.push(TWIN);
/** What a scan is called here: its file name, and `#2` after it for the second file of a shared name. */
const calledOf = (name: string, origin: readonly number[]): string => (name === TWIN.name && same(origin, TWIN.origin) ? `${name}#2` : name);
/** The file name a message prints. */
const printed = (scan: string): string => scan.replace(/#2$/, '');
const BIG = [{ name: NAME, bytes: BYTES }, { name: 'second.las', bytes: SECOND }];
const SAMPLE_ORIGINS: Array<V3 | undefined> = [undefined, [399990, 5199990, 50]];

/** The coordinate systems of the files of one seed: every file one of these. */
const CRS_SETS: LayerCrs[][] = [['shared'], ['flat'], ['none'], ['shared', 'flat', 'other', 'none'], ['flat', 'none']];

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

/** A place on a scan. */
interface Spot { readonly scan: string; readonly at: V3 }
/** An item: its scan and its survey position. `unsaid`: its file does not name the scan. `box`: the place of the clip box of a view, when it is another. */
interface Truth { readonly key: string; readonly scan: string; readonly at: V3; readonly unsaid?: boolean; readonly box?: Spot }
interface Found { readonly key: string; readonly scan: string | null; readonly at: readonly number[]; readonly where: 'scene' | 'held'; readonly names?: readonly (string | null)[]; readonly local?: readonly number[]; readonly box?: { readonly scan: string | null; readonly at: readonly number[] } | null }

const NEAR = 1e-4;
const same = (a: readonly number[], b: readonly number[]): boolean => a.every((c, i) => Math.abs(c - b[i]!) < NEAR);
/** A saved view may be renamed, so the offset from its target to its camera is its key. */
const viewKey = (target: readonly number[], position: readonly number[]): string => `v${Math.round((position[0]! - target[0]!) * 1000)}`;

async function run(seed: number): Promise<string[]> {
  const random = randomOf(seed);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  /** Its own source, for the steps that set the camera and the clip box. */
  const aim = randomOf(seed + 1_000_000);
  /** Its own source, for the steps with the clip box of a measurement and the saved views on screen. */
  const views = randomOf(seed + 2_000_000);
  const flags: string[] = [];
  const steps: string[] = [];
  let truth = new Map<string, Truth>();
  let serial = 0;
  let a!: App;
  // The scan and the scene origin of each record id met on this page.
  let bases = new Map<string, { name: string; at: V3; source?: V3 }>();
  // Work waits with nothing open or for a refused file, so an item may be absent.
  let loose = false;
  let asked = false;
  // The work of a refused file, which goes in when its scan opens.
  let awaited = new Map<string, Truth>();
  let said = 0;

  const flag = (what: string): void => { flags.push(`seed ${seed}: ${what} [${steps.join(', ')}]`); };
  const streamOf = (): { name: string; renderOrigin: V3 } | null => a.viewer.streamingCloud as never;
  const nameOf = (id: string): string => calledOf(a.clouds.get(id)!.name, a.clouds.get(id)!.sourceOrigin);
  /** The names whose every file is open. A message about any other of them can mean the one that is not. */
  const openPrinted = (): string[] => openNames().filter((n) => printed(n) !== TWIN.name || (openNames().includes(TWIN.name) && openNames().includes(`${TWIN.name}#2`))).map(printed);
  const openNames = (): string[] => [...a.viewer.clouds().map(nameOf), ...(streamOf() ? [streamOf()!.name] : [])];
  const layerBase = (id: string): V3 => [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
  const noteBases = (): void => {
    for (const id of a.viewer.clouds()) bases.set(a.identity.stableIdFor(id)!, { name: nameOf(id), at: layerBase(id) });
    const r = streamRecordOf(a.viewer.streamingCloud);
    if (r) bases.set(r.layerId, { name: calledOf(r.sourceName, r.sourceOrigin), at: [...r.sourceOrigin] });
  };
  // One file, one origin: its sample is drawn from the same one on every page.
  const sampleOrigin = pick(SAMPLE_ORIGINS);
  const crsSet = pick(CRS_SETS);
  const crsOf = new Map([...POOL.map((l) => calledOf(l.name, l.origin)), NAME].map((n) => [n, pick(crsSet)]));
  steps.push([...crsOf].map(([n, c]) => `${n} ${c}`).join(' '));
  let picks = pickStore();
  const keepsPicks = random() < 0.5;
  /** Open files whose checksum is not known, and those closed before it was. */
  let unhashed: object[] = [];
  const freshPage = async (): Promise<void> => {
    reset();
    if (!keepsPicks) picks = pickStore();
    unhashed = [];
    a = await app({ statics: [], sampleOrigin, sampleCrs: crsOf.get(NAME), picks });
    // The replace question says what it discards, and every sequence answers yes.
    a.io.confirmReplace = async () => { asked = true; loose = true; return 'replace'; };
    bases = new Map();
    said = 0;
    onScene = { camera: null, clip: null };
    waitingScenes = [];
    applied = null;
  };
  /** Where the camera and the clip box on screen were last set. */
  let onScene: { camera: Spot | null; clip: Spot | null } = { camera: null, clip: null };
  /** How often the camera was set, so each place it looks from has its own key. */
  let looks = 0;
  /** Set the camera, the clip box or both on the streamed scan, else on the active layer. */
  const setScene = (camera: boolean, clip: boolean, random = aim): void => {
    const stream = streamOf();
    const id = a.active();
    if (!stream && id === null) return;
    const file = stream?.renderOrigin ?? a.clouds.get(id!)!.sourceOrigin;
    const at: V3 = [file[0] + 10 + random() * 200, file[1] + 10 + random() * 200, file[2] + 1 + random() * 3];
    const p = sub(at, stream?.renderOrigin ?? layerBase(id!));
    const truth = { scan: stream?.name ?? nameOf(id!), at };
    if (camera) { a.viewer.applyCameraPose({ target: p, position: add(p, [500 + ++looks, 1, 1]) }); onScene.camera = truth; }
    if (clip) { a.viewer.setClip({ box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true }); onScene.clip = truth; }
  };
  /** Where the camera and the clip box of a file are. */
  interface Scene { readonly camera: Spot; readonly clip: Spot }
  /** Where the camera and the clip box of each file that waits for its scan were, and what was last applied. */
  let waitingScenes: Scene[] = [];
  let applied: unknown = null;
  const drawnFrom = (scan: string): V3 | null => {
    const id = a.viewer.clouds().find((i) => nameOf(i) === scan);
    return streamOf()?.name === scan ? streamOf()!.renderOrigin : id ? layerBase(id) : null;
  };
  /** The one of `places` that the scene point `p` is, on its own scan, else on an open one drawn from the origin its closed scan had. */
  const placeOnOpen = (p: readonly number[], places: readonly Spot[]): Spot | null => {
    for (const { scan, at } of places) {
      const on = [scan, ...openNames()].find((n) => { const o = drawnFrom(n); return o && same(add(p, o), at); });
      if (on) return { scan: on, at };
    }
    return null;
  };
  const checkScene = (): void => {
    const box = a.viewer.getClip()?.box.min;
    if (!box) onScene.clip = null;
    if (a.live.applied !== applied) {
      applied = a.live.applied;
      // A session that waited was applied as its scan opened.
      for (const [part, p, on] of [['camera', a.live.applied?.camera?.target, a.viewer.pose.target], ['clip', a.live.applied?.clip?.box.min, box]] as const) {
        if (!p || !on || openNames().length === 0) continue;
        const at = placeOnOpen(on, waitingScenes.map((w) => w[part]));
        if (at) onScene = { ...onScene, [part]: at };
        else flag(`the ${part} of a waiting session is at none of its places: ${waitingScenes.map((w) => `${w[part].scan} ${w[part].at.join(',')}`).join(' | ')}`);
      }
    }
    for (const [what, t, p] of [['camera', onScene.camera, a.viewer.pose.target], ['clip box', onScene.clip, box]] as const) {
      if (!t || !p) continue;
      const o = drawnFrom(t.scan);
      if (o && !same(add(p, o), t.at)) flag(`the ${what} on screen is at ${add(p, o).join(',')} on ${t.scan}, not ${t.at.join(',')}`);
    }
  };

  /** Use a box measured on a layer as the clip box, whichever layer is active. The camera goes on the box. */
  const boxAsClip = (): string | null => {
    const ids = a.viewer.clouds();
    if (ids.length === 0) return null;
    const id = ids[Math.floor(views() * ids.length)]!;
    const file = a.clouds.get(id)!.sourceOrigin;
    const at: V3 = [file[0] + 10 + views() * 200, file[1] + 10 + views() * 200, file[2] + 1 + views() * 3];
    const p = sub(at, layerBase(id));
    const owner = a.work.ownerOf();
    const list = a.work.measure.getMeasurements();
    list.push({ id: 'box', kind: 'box', name: 'B', closed: false, points: [p, add(p, [9, 9, 3])], ...(owner ? { owner } : {}), pickLayers: [a.identity.stableIdFor(id)!] } as Measurement);
    const used = a.useBox('box');
    list.splice(list.findIndex((m) => m.id === 'box'), 1);
    if (!used) return null;
    onScene = { camera: { scan: nameOf(id), at }, clip: { scan: nameOf(id), at } };
    return `use a box on ${nameOf(id)} as the clip`;
  };
  /** Save the camera and the clip box on screen as a view. */
  const saveOnScreen = (): string | null => {
    const { camera, clip } = onScene;
    if (!camera || !clip || !drawnFrom(camera.scan) || !drawnFrom(clip.scan)) return null;
    const key = viewKey(a.viewer.pose.target, a.viewer.pose.position);
    if (truth.has(key) || awaited.has(key) || found().some((f) => f.key === key)) return null;
    a.saveView();
    truth.set(key, { key, ...camera, box: clip });
    return `save a view on ${camera.scan} with its clip box on ${clip.scan}`;
  };
  /** Restore a saved view. */
  const restoreOne = (): string | null => {
    const list = a.views();
    if (list.length === 0) return null;
    const i = Math.floor(views() * list.length);
    const v = list[i]!;
    const t = truth.get(viewKey(v.pose.target, v.pose.position));
    if (!t || t.unsaid || !v.scan || !v.state?.clip) return null;
    // A view on a scan that is not open moves nothing beside other scans, and a message names that scan.
    if (a.restoreView(i) === false) {
      if ([t.scan, (t.box ?? t).scan].every((n) => openNames().includes(n))) flag(`the view on ${t.scan} is refused, and its scans are open`);
      return `no view on ${t.scan}`;
    }
    onScene = { camera: { scan: t.scan, at: t.at }, clip: t.box ?? { scan: t.scan, at: t.at } };
    return `restore the view on ${t.scan}`;
  };
  const viewStep = (): string | null => { const r = views(); return r < 0.4 ? saveOnScreen() : r < 0.75 ? restoreOne() : boxAsClip(); };

  /** A streamed scan is opening. */
  let opening = false;
  /** The record ids of the open scans. */
  const openIds = (): string[] => [...a.viewer.clouds().map((id) => a.identity.stableIdFor(id)!), ...[streamRecordOf(a.viewer.streamingCloud)?.layerId].filter((id) => id !== undefined)];
  const found = (): Found[] => {
    const out: Found[] = [];
    const sole = (): { name: string; at: V3 } | null => {
      const [one, two] = a.viewer.clouds();
      if (one && !two) return { name: nameOf(one), at: layerBase(one) };
      return !one && streamOf() ? { name: streamOf()!.name, at: streamOf()!.renderOrigin } : null;
    };
    const scene = (key: string, x: OwnedItem, p: readonly number[]): void => {
      const [id] = ownerIdsOf(x);
      const known = id ? bases.get(id) : undefined;
      // Work imported with nothing open waits for the scan that is opening until it has opened.
      const on = opening && known?.source ? undefined : known?.name;
      if (on && openNames().includes(on) && !openIds().includes(id!)) flag(`${key} names a closed record of ${on}, which is open`);
      const b = id ? bases.get(id) : sole();
      // A note that names no scan among several layers is drawn from the origin they share.
      const shared: { name: string | null; at: V3; source?: V3 } = b ?? { name: null, at: a.active() ? layerBase(a.active()!) : [0, 0, 0] as V3 };
      const from = shared.source && x.owner?.frame === 'source-local' ? shared.source : shared.at;
      out.push({ key, scan: shared.name, at: add(p, from), where: 'scene', local: p });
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
      const [on] = v.clipScans ?? [v.scan];
      const box = v.state?.clip && on ? { scan: calledOf(on.sourceName, on.sourceOrigin), at: add(v.state.clip.box.min, recordBase(on)) } : null;
      const drawn = on && bases.get(on.layerId);
      if (drawn && openNames().includes(drawn.name) && !same(drawn.at, recordBase(on))) flag(`the record of the clip box of ${key} is drawn from ${recordBase(on).join(',')}, and its scan from ${drawn.at.join(',')}`);
      out.push({ key, scan: calledOf(v.scan.sourceName, v.scan.sourceOrigin), at: add(v.pose.target, base), where: 'scene', box });
    }
    const h = heldSessionWork();
    const record = (id: string | undefined): SessionLayerRecord | undefined => h?.layers.find((l) => l.layerId === id);
    const held = (key: string, x: OwnedItem, p: readonly number[]): void => {
      const r = record(ownerIdsOf(x)[0]);
      const at = !r ? h!.projectOrigin : x.owner?.frame === 'source-local' ? r.sourceOrigin : recordBase(r);
      const calledBy = (l: SessionLayerRecord | undefined): string | null => (l ? calledOf(l.sourceName, l.sourceOrigin) : null);
      const names = [x.owner?.layerId, ...(x.pickLayers ?? [])].filter((id) => id !== undefined).map((id) => calledBy(record(id)));
      out.push({ key, scan: calledBy(r), at: add(p, at), where: 'held', names });
    };
    for (const m of h?.measurements ?? []) held(m.id, m, m.points[0]!);
    for (const n of h?.annotations ?? []) held(n.id, n, spot(n));
    for (const { layerId, view } of h?.views ?? []) {
      const r = record(layerId)!;
      const on = record(view.clipLayerId ?? layerId);
      if (!on) flag('a held view names no record of the scan of its clip box');
      const box = view.clip && on ? { scan: calledOf(on.sourceName, on.sourceOrigin), at: add(view.clip.box.min, on.sourceOrigin) } : null;
      const scan = calledOf(r.sourceName, r.sourceOrigin);
      out.push({ key: viewKey(view.camera.target, view.camera.position), scan, at: add(view.camera.target, r.sourceOrigin), where: 'held', box, names: [scan, ...(box ? [box.scan] : [])] });
    }
    return out;
  };

  /** A message asks for no scan that is open, and to activate none that is active. */
  const trueMessages = (toasts: readonly string[]): void => {
    const open = openPrinted();
    for (const t of toasts) {
      for (const m of t.matchAll(/“([^”]+)” is open but is not the active scan/g)) if (!open.includes(m[1]!) || (a.active() !== null && printed(nameOf(a.active()!)) === m[1])) flag(`asks to activate ${m[1]}: ${t}`);
      for (const m of t.matchAll(/when (?:its own )?“([^”]+)” opens/g)) if (open.includes(m[1]!)) flag(`waits for ${m[1]}, which is open: ${t}`);
      for (const m of t.matchAll(/(?:waits?|waiting) for (?:its scan|their scans)?[ (]*“([^”]+)”/g)) if (open.includes(m[1]!)) flag(`asks for ${m[1]}, which is open: ${t}`);
    }
  };

  const met = new WeakSet<object>();
  const check = (step: string): void => {
    steps.push(step);
    noteBases();
    for (const c of [...a.viewer.clouds().map((id) => a.clouds.get(id)!), a.viewer.streamingCloud as object | null]) if (c && !met.has(c)) { met.add(c); unhashed.push(c); }
    const toasts = a.toasts.slice(said);
    said = a.toasts.length;
    if (a.errors.length > 0) flag(`error: ${a.errors.splice(0).join(' | ')}`);
    trueMessages(toasts);
    checkScene();
    const open = openNames();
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
        // Read as work of the active layer, and still where it was drawn on its own scan.
        const { local } = f;
        if (t.unsaid && f.where === 'scene' && local && [...bases.values()].some((b) => b.name === t.scan && same(add(local, b.at), t.at))) continue;
        if (f.scan !== t.scan && !(f.scan === null && f.where === 'scene' && t.key.startsWith('a'))) flag(`${t.key} of ${t.scan} is ${f.where} on ${f.scan}`);
        if (!same(f.at, t.at)) flag(`${t.key} of ${t.scan} is ${f.where} at ${f.at.join(',')}, not ${t.at.join(',')}`);
        const box = t.box ?? t;
        if (f.box === null) flag(`the clip box of ${t.key} is gone: ${toasts.join(' | ')}`);
        else if (f.box && (f.box.scan !== box.scan || !same(f.box.at, box.at))) flag(`the clip box of ${t.key} is ${f.where} on ${f.box.scan} at ${f.box.at.join(',')}, not on ${box.scan} at ${box.at.join(',')}`);
        // An item is placed once every scan it names is open: the one it is on, and the one that was active.
        if (f.where === 'held' && (f.names ?? [t.scan]).every((n) => n !== null && open.includes(n))) flag(`${t.key} is held for ${t.scan}, which is open: ${toasts.join(' | ')}`);
      }
    }
    for (const k of seen.keys()) if (!truth.has(k)) flag(`${k} is not a known item`);
    if (missing.length > 0 && !loose) {
      const counted = toasts.flatMap((t) => [...t.matchAll(/\d+ [^.]*?(?:left out|not restored)/g)]).flatMap((m) => [...m[0].matchAll(/(\d+) (?:item|measurement|annotation|saved view)/g)]).reduce((n, m) => n + Number(m[1]), 0);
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
      a.work.annotate.getAnnotations().push({ id: key, title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, layerId: printed(scan), localPosition: { x: p[0], y: p[1], z: p[2] }, worldPosition: { x: at[0], y: at[1], z: at[2] }, ...(owner ? { owner } : {}) } as unknown as Annotation);
    } else {
      const eye = add(p, [serial, 5, 9]);
      a.bookmarks.add({ pose: { target: p, position: eye } as StoredView['pose'], state: { clip: { box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true } } });
      truth.set(viewKey(p, eye), { key: viewKey(p, eye), scan, at });
      return;
    }
    truth.set(key, { key, scan, at });
  };
  const placeSome = (): void => { for (let i = Math.floor(random() * 3); i >= 0; i--) placeOne(); };

  let camera: Scene | null = null;
  const save = (): Doc | null => {
    if (sessionSaveRefusal({ hasScan: openNames().length > 0, heldWork: heldSessionWork() !== null, savedViews: a.views().length }) !== null) return null;
    const active = a.active();
    camera = null;
    a.live.state = {};
    if (openNames().length > 0) {
      const o = streamOf()?.renderOrigin ?? layerBase(active!);
      const at = around(o);
      const p = sub(at, o);
      const summary: Spot = { scan: streamOf()?.name ?? nameOf(active!), at };
      camera = { camera: summary, clip: summary };
      a.live.state = { camera: { target: p, position: add(p, [1, 1, 1]) } as never, clip: { box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true } };
    }
    noteBases();
    // Work of a scan that is closed has no frame in the file, and the save says so.
    const before = a.toasts.length;
    const { camera: look, clip: box } = onScene;
    const onScreen = views() < 0.5 && look && box && a.viewer.getClip() && drawnFrom(look.scan) && drawnFrom(box.scan);
    if (onScreen) camera = { camera: look, clip: box };
    const doc = a.save(!!onScreen);
    const inFile = new Set([...doc.measurements.map((m) => m.id), ...doc.annotations.map((n) => n.id), ...doc.views.map((v) => viewKey(v.camera.target, v.camera.position))]);
    const lost = [...truth.keys()].filter((k) => !inFile.has(k));
    const counted = a.toasts.slice(before).reduce((n, t) => n + Number(/withheld: (\d+)/.exec(t)?.[1] ?? 0), 0);
    if (!loose && counted !== lost.length) flag(`the file leaves out ${lost.join(', ') || 'nothing'}, and the notice counts ${counted}: ${a.toasts.slice(before).join(' | ')}`);
    savedTruth = new Map([...truth].filter(([k]) => inFile.has(k)));
    checkFile(doc);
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
    onScene = { camera: null, clip: null };
  };
  const openStatic = async (): Promise<string | null> => {
    const s = pick(POOL);
    return openFile(s);
  };
  const openFile = async (s: StaticLayer): Promise<string | null> => {
    const scan = calledOf(s.name, s.origin);
    if (openNames().includes(scan)) return null;
    makeRoom();
    const dense = random() < 0.25;
    await a.openStatic({ ...s, id: `${s.id}.${++opened}`, crs: crsOf.get(scan), dense });
    await settled();
    return `open ${scan}${dense ? ' (dense)' : ''}`;
  };
  let opened = 0;
  /** Close a layer and open its file again, streamed when it was a sample of a large file. Half of the time its coordinate system is picked and it gets work first. */
  const reopenStatic = async (): Promise<string | null> => {
    const ids = a.viewer.clouds();
    if (ids.length === 0 || (ids.length < 2 && !streamOf())) return null;
    const id = pick(ids);
    const name = nameOf(id);
    if (random() < 0.5) {
      a.deps.scans.setActive(id);
      check(pickCrs() ?? 'no pick');
      placeSome();
      check('place');
      if (random() < 0.7) check(await hash(a.clouds.get(id)) ?? `the checksum of ${name} was known`);
    }
    check(close(id));
    if (random() < 0.5) { const known = await hash(); if (known) check(known); }
    const s = POOL.find((l) => calledOf(l.name, l.origin) === name);
    return s ? openFile(s) : openStream(true, BIG.find((f) => f.name === name));
  };
  const close = (id: string): string => {
    const name = nameOf(id);
    noteBases();
    a.removeStatic(id);
    return `close ${name}`;
  };
  /** The checksum of one file becomes known. */
  const hash = async (of?: object): Promise<string | null> => {
    const at = of ? unhashed.indexOf(of) : Math.floor(random() * unhashed.length);
    const [cloud] = at < 0 ? [] : unhashed.splice(at, 1);
    if (!cloud) return null;
    await a.checksum(cloud);
    return `checksum of ${(cloud as { name: string }).name}`;
  };
  const reloadStatic = async (): Promise<string | null> => {
    const id = a.viewer.clouds().find((i) => POOL.some((l) => l.name === nameOf(i)) && a.clouds.get(i)!.pointCount < 9000);
    if (id === undefined) return null;
    const name = nameOf(id);
    await a.reload(id, () => { if (random() < 0.4) placeSome(); });
    await settled();
    return `reload ${name}`;
  };
  /** Pick or clear the coordinate system of the active layer. The camera and the clip box stay on the scan they were set on. */
  const pickCrs = (): string | null => {
    const id = a.active();
    const stream = streamOf();
    if (id === null && !stream) return null;
    if (random() < 0.5) setScene(true, true, random);
    const code = pick([32633, 32633, 32634, null]);
    if (code === null) a.pickCrs(null, 'detected'); else a.pickCrs(code);
    checkScene();
    return `pick ${code ?? 'the declared system'} ${stream ? 'beside the stream' : `for ${nameOf(id!)}`}`;
  };
  const openStream = async (work: boolean, f = pick(BIG)): Promise<string | null> => {
    if (openNames().includes(f.name)) return null;
    makeRoom();
    const end = pick(['finish', 'finish', 'sample', 'cancel'] as const);
    opening = true;
    await a.open(async () => {
      if (work) placeSome();
      if (work && views() < 0.5) { setScene(views() < 0.5, views() < 0.5, views); const seen = viewStep(); if (seen) steps.push(`preview: ${seen}`); }
      if (work && random() < 0.2) keepDoc(save());
      if (file && random() < 0.25) { steps.push(`preview of ${f.name}`); if (await importFile()) older = true; }
      if (end === 'sample') return quota();
      if (end === 'cancel') a.cancel();
    }, f.bytes, f.name);
    opening = false;
    await settled();
    return `open ${f.name} (${end})`;
  };
  // Work of an older file may read as another scan's, so the sequence ends there.
  let older = false;
  let file: { doc: Doc; truth: Map<string, Truth>; camera: Scene | null } | null = null;
  const keepDoc = (doc: Doc | null): void => { if (doc) file = { doc, truth: savedTruth, camera }; };

  /** Every item of the file is at its survey position on the record it names, or on the one scan of a file with no record. */
  const checkFile = (doc: Doc): void => {
    const at = (key: string, id: string | undefined, local: boolean, p: readonly number[]): void => {
      const t = truth.get(key);
      if (!t) return;
      const rec = doc.projectFrame?.layers.find((l) => l.layerId === id);
      if (doc.projectFrame && !rec && !key.startsWith('a')) flag(`the file does not name the scan of ${key}`);
      const from = rec ? local ? rec.sourceOrigin : recordBase(rec) : doc.origin;
      if (rec && calledOf(rec.sourceName, rec.sourceOrigin) !== t.scan) flag(`${key} of ${t.scan} is saved on ${rec.sourceName}`);
      if (!same(add(p, from), t.at)) flag(`${key} of ${t.scan} is saved at ${add(p, from).join(',')}, not ${t.at.join(',')}`);
    };
    for (const m of doc.measurements) at(m.id, m.owner?.layerId, m.owner?.frame === 'source-local', m.points[0]!);
    for (const n of doc.annotations) at(n.id, n.owner?.layerId, n.owner?.frame === 'source-local', [n.localPosition.x, n.localPosition.y, n.localPosition.z]);
    const summary = doc.projectFrame?.layers.find((l) => l.sourceName === doc.scanSummary?.fileName && l.layerId.startsWith('preview-'));
    for (const v of doc.views) {
      const key = viewKey(v.camera.target, v.camera.position);
      if (v.layerId || !summary) at(key, v.layerId, false, v.camera.target);
      else at(key, summary.layerId, true, v.camera.target);
      const t = truth.get(key);
      const rec = doc.projectFrame?.layers.find((l) => l.layerId === v.clipLayerId);
      if (!t?.box || t.box.scan === t.scan) continue;
      if (!v.clip) flag(`the clip box of ${key} is not in the file`);
      else if (!rec || calledOf(rec.sourceName, rec.sourceOrigin) !== t.box.scan || !same(add(v.clip.box.min, recordBase(rec)), t.box.at)) flag(`the clip box of ${key} is saved on ${rec?.sourceName}, not at ${t.box.at.join(',')} on ${t.box.scan}`);
    }
  };

  /** The file as OLV 0.7.2 writes it: no record and no origin of the streamed scan, and no scan named by its work. Null when no scan was streamed beside layers of one frame. */
  const olderForm = (f: NonNullable<typeof file>): typeof file => {
    const { doc } = f;
    const layers = doc.projectFrame?.layers ?? [];
    const statics = layers.filter((l) => !l.layerId.startsWith('preview-'));
    const stream = layers.find((l) => l.layerId.startsWith('preview-') && l.sourceName === doc.scanSummary?.fileName);
    if (doc.cameraLayerId || doc.clipLayerId || !doc.scanSummary?.streamOrigin || !stream || statics.length === 0 || statics.some((l) => !same(recordBase(l), recordBase(statics[0]!)))) return null;
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary;
    const alone = statics.length === 1;
    const said = new Map(f.truth);
    const bare = <T extends { readonly id: string } & OwnedItem>(x: T, note: boolean): T[] => {
      const id = x.owner?.layerId;
      const onStream = id === stream.layerId;
      if (id?.startsWith('preview-') && !onStream) { said.delete(x.id); return []; }
      if (!onStream && (!alone || random() < 0.5)) return [x];
      const { owner: _w, pickLayers: _p, ...rest } = x;
      const t = said.get(x.id);
      if (t && !note) said.set(x.id, { ...t, unsaid: true });
      return [{ ...rest, ...(alone ? {} : { owner: { layerId: statics[0]!.layerId, frame: 'project' as const } }) } as T];
    };
    for (const v of doc.views) if (v.layerId || v.clipLayerId) said.delete(viewKey(v.camera.target, v.camera.position));
    const older = {
      ...doc, scanSummary, projectFrame: { ...doc.projectFrame!, layers: statics }, views: doc.views.filter((v) => !v.layerId && !v.clipLayerId),
      measurements: doc.measurements.flatMap((m) => bare(m, false)), annotations: doc.annotations.flatMap((n) => bare(n, true)),
    } as unknown as Doc;
    return { doc: older, truth: said, camera: f.camera };
  };

  /** Import the file; true when it was in the older form, whose work may read as another scan's from here. */
  const importFile = async (): Promise<boolean> => {
    const older = random() < 0.3 ? olderForm(file!) : null;
    if (older) steps.push('older form');
    const f = older ?? file!;
    const heldBefore = new Map([...truth].filter(([k]) => found().some((x) => x.key === k && x.where === 'held')));
    // The replace question names the work it discards. A file that places nothing asks nothing.
    const inScene = new Map([...truth].filter(([k]) => found().some((x) => x.key === k && x.where === 'scene')));
    asked = false;
    a.live.applied = null;
    applied = null;
    const ok = await runImport(sessionFile(f.doc), {}, a.io);
    if (f.camera && (!ok || openNames().length === 0)) waitingScenes.push(f.camera);
    await settled();
    if (!ok) {
      if (a.toasts.length === said && a.errors.length === 0) flag('refused without a message');
      steps.push('import refused');
      trueMessages(a.toasts.slice(said));
      const own = f.camera && a.toasts.slice(said).find((t) => t.includes('conflicts with this scan'));
      if (own && f.camera && [f.camera.camera, f.camera.clip].every((t) => openNames().includes(t.scan))) flag(`refused beside ${f.camera.camera.scan}, its own scan: ${own}`);
      said = a.toasts.length;
      loose = true;
      // One session waits: this one when it is kept, else the one that waited before.
      awaited = new Map([...awaited, ...f.truth]);
      return older !== null;
    }
    awaited = openNames().length > 0 ? new Map() : f.truth;
    // With no scan open, the work stays in the frame of its file.
    if (openNames().length === 0) bases = new Map((f.doc.projectFrame?.layers ?? []).map((l) => [l.layerId, { name: calledOf(l.sourceName, l.sourceOrigin), at: [...recordBase(l)] as V3, source: [...l.sourceOrigin] as V3 }]));
    loose = false;
    noteBases();
    const kept = new Set(found().map((x) => x.key));
    const dropped = [...inScene.keys()].filter((k) => !kept.has(k));
    if (dropped.length > 0 && !asked) flag(`the import discarded ${dropped.join(', ')} without asking`);
    truth = new Map([...[...heldBefore, ...inScene].filter(([k]) => kept.has(k)), ...f.truth]);
    const text = a.toasts.slice(said).join(' | ');
    const open = openNames();
    if (open.length > 0 && f.camera) {
      const c = a.live.applied as { camera?: { target: V3 }; clip?: { box: { min: V3 } } } | null;
      const on: { camera: Spot | null; clip: Spot | null } = { ...onScene };
      for (const [part, word, p] of [['camera', 'camera', c?.camera?.target], ['clip', 'clip box', c?.clip?.box.min]] as const) {
        const t = f.camera[part];
        const o = drawnFrom(t.scan);
        if (!p) {
          const said = new RegExp(`Its [^.]*${word}[^.]* of “${printed(t.scan).replace('.', '\\.')}”, so (?:it was|they were) not applied`).test(text) || text.includes('Its view and coordinate system are those of');
          if (o && !(older && streamOf()?.name !== t.scan)) flag(`the ${word} of ${t.scan} was not applied, and it is open: ${text}`);
          else if (!said) flag(`the ${word} of ${t.scan} was not applied, without a message: ${text}`);
          continue;
        }
        // On a layer drawn from the origin its closed scan had, it is at the same place.
        const scan = o ? t.scan : placeOnOpen(p, [t])?.scan;
        if (scan === undefined) { flag(`the ${word} of ${t.scan} was applied, and it is not open`); return true; }
        on[part] = { scan, at: t.at };
        applied = a.live.applied;
        if (!same(add(p, drawnFrom(scan)!), t.at)) flag(`the ${word} of ${t.scan} is at ${add(p, drawnFrom(scan)!).join(',')}, not ${t.at.join(',')}`);
      }
      onScene = on;
    }
    // With no scan open, the work of an older file waits as its numbers stand.
    if (older && open.length === 0) return true;
    check(`import into ${open.join('+') || 'nothing'}`);
    return older !== null;
  };

  await freshPage();
  for (let round = 0; round < 3; round++) {
    for (let i = 2 + Math.floor(random() * 4); i > 0; i--) {
      if (flags.length > 0 || older) return flags.slice(0, 2);
      const r = random();
      const step = r < 0.4 ? await openStatic()
        : r < 0.65 ? await openStream(true)
          : r < 0.68 && a.viewer.clouds().length + (streamOf() ? 1 : 0) > 1 ? close(pick(a.viewer.clouds()))
            : r < 0.8 ? await reopenStatic()
              : r < 0.85 && a.viewer.clouds().length > 0 ? (() => { const id = pick(a.viewer.clouds()); a.deps.scans.setActive(id); return `activate ${nameOf(id)}`; })()
                : r < 0.9 ? await reloadStatic() : pickCrs();
      if (step) check(step);
      if (aim() < 0.4) { const both = aim(); setScene(both < 0.7, both > 0.3); }
      if (views() < 0.6) { const seen = viewStep(); if (seen) check(seen); }
      if (random() < 0.4) { const known = await hash(); if (known) check(known); }
      if (openNames().length > 0 && random() < 0.7) { placeSome(); check('place'); }
    }
    if (older) break;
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
    if (older) break;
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
    if (random() < 0.85 && await importFile()) break;
  }
  return flags;
}

const [start, count] = (process.env.SESSION_SEEDS ?? '1:25').split(':').map(Number) as [number, number];
/** Run by default too: a view held for a sample drawn from another origin, a view restored before its scan opens or beside another scan, a camera on a closed layer that shares a frame or on a file open as a stream, and a view an import brings back while it is listed or held, its clip box on another scan. */
const MORE = process.env.SESSION_SEEDS ? [] : [67, 97, 254, 294, 349, 351, 364, 374, 382, 392, 407, 432];

describe('seeded sequences of opening, saving and importing', () => {
  it.each([...Array.from({ length: count }, (_, i) => start + i), ...MORE])('seed %i keeps every item on its scan or says why not', async (seed) => {
    expect(await run(seed)).toEqual([]);
  }, 20_000);
});
