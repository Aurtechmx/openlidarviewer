/**
 * heldWorkRestore.ts: two more ways held session work reaches its scan.
 * Loaded lazily.
 *
 * Held work (`pendingSessionRestore.ts`) is work a session import could not
 * place because its scan was not open. `restoreHeldSessionWork` in
 * `sessionIo.ts` places it when that scan opens as a static layer. This module
 * adds:
 *
 *   - A streamed COPC or EPT scan, and, for work placed on its preview, a large
 *     LAS or LAZ streamed from its index, alone or beside static layers. A
 *     stream has no layer identity and, when it is remote, no whole-file
 *     SHA-256, so the exact match the static path makes is not available. The
 *     stream is matched to the held records on the facts both sides state (file
 *     name, point count, extents, EPSG code, a sampled fingerprint of the same
 *     kind, and position), and the work is placed only after the source question
 *     the session import asks, unless a whole-file SHA-256 of a local stream
 *     equals the recorded one.
 *   - A copy of held work the recovery journal kept across a page reload. It
 *     is read back through the session parser and restored through the same
 *     two paths, out of its own slot, so it never replaces work this page
 *     holds.
 */
import { layerFirst, offerHeldColours, plural, openScanOf, placeHeldViews, restoreHeldSessionWork, restoreHeldViews, restoredSentence, PAGE_HELD_WORK, type HeldWorkSlot, type OpenScan, type SessionIoDeps, type SessionModule } from './sessionIo';
import { scanFactsFromStreaming, type StreamingScanSource } from './sessionScanFacts';
import { askForSessionRestore, heldSessionWork, holdSessionWork, sessionRestoreOvertaken, sessionRestoreSince } from './pendingSessionRestore';
import { heldWorkFromSession, heldWorkToJson } from './heldWorkDoc';
import { sessionUpAxisNote } from './sessionUpAxisNote';
import { loadSessionOwnership, loadSessionSourceGate } from '../lazyChunks';
import { checkFor, checkSource } from '../io/sessionSourceIdentity';
import { heldViewLayers, recordBase, shiftAnnotation, shiftMeasurement, type HeldSessionWork, type SessionLayerRecord } from '../io/sessionFrame';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import { openStreamScan } from './sessionViewFrame';
import { ownByStream } from './measurementOwnership';
import { factsOfFingerprintKey } from '../model/layerFingerprintKey';
import type { SessionScanSummary } from '../io/session';
import type { Measurement } from '../render/measure/types';
import type { Annotation } from '../render/annotate/types';

type Vec3 = readonly [number, number, number];
type Stream = StreamingScanSource & { readonly kind?: string };

/** The file name and declared point count of a fingerprint key, joined. */
const nameAndCount = (key: string): string => key.split('\0').slice(0, 3).join('\0');

/** Every layer an item names, as owner or pick layer. */
const namedLayers = (x: Measurement | Annotation): string[] =>
  [x.owner?.layerId, ...('pickLayers' in x ? x.pickLayers ?? [] : [])].filter((id): id is string => !!id);

/**
 * The held record a stream answers to, or none. A LAS or LAZ streamed from its
 * index answers only to work placed on that file's preview or index, and to
 * every record of it: each states its own origin.
 *
 * A record answers when its fingerprint states a file name, a point count and
 * extents, the stream states a point count too, the session scan match calls
 * the two a strong match (same name, extents within 1 %, point count within
 * 0.5 %, no differing EPSG code, no differing fingerprint of the same kind),
 * both are Z-up, and the record's file origin lies within one scan span of the
 * stream's extent. `origin` is the origin the stream's bounds are local to.
 * A record of work on a large LAS or LAZ also answers when the open stream is
 * of a file with the same name, declared point count and sampled content
 * fingerprint: the record states the count the header declares and the extents
 * of a sample, and a finished index those of the points it could read. The
 * record of a Z-up sample opened as a layer answers on the same three facts.
 * For a COPC or EPT stream, two records answering is no answer.
 */
export function streamRecordsFor(
  held: HeldSessionWork,
  stream: Stream,
  origin: Vec3,
  match: SessionModule['matchSessionToScan'],
): readonly SessionLayerRecord[] {
  if (stream.kind !== 'copc' && stream.kind !== 'ept' && stream.kind !== 'tiles') return [];
  const facts = scanFactsFromStreaming(stream);
  if (!facts.fileName || !Number.isFinite(facts.sourcePoints)) return [];
  const b = stream.dataBounds();
  const file = streamRecordOf(stream);
  const reach = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
  const sameFile = (r: SessionLayerRecord): boolean => !!file?.contentFingerprint && file.contentFingerprint === r.contentFingerprint
    && nameAndCount(file.sourceFingerprint) === nameAndCount(r.sourceFingerprint) && (isPreviewRecord(r.layerId) || (r.upAxis === 'z' && held.upAxis === 'z'));
  const fits = held.layers.filter((r) => {
    const saved = factsOfFingerprintKey(r.sourceFingerprint);
    const placedOnStream = isPreviewRecord(r.layerId);
    if (sameFile(r)) return true;
    // Such a record states its own axis and frame, whatever work it is held beside.
    if (!placedOnStream && (stream.kind === 'tiles' || held.upAxis !== 'z')) return false;
    if (!saved || r.upAxis !== 'z' || saved.fileName === '' || saved.sourcePoints === undefined) return false;
    if (saved.width === undefined || saved.depth === undefined || saved.height === undefined) return false;
    const near = [0, 1, 2].every((k) => r.sourceOrigin[k]! >= origin[k]! + b[k]! - reach && r.sourceOrigin[k]! <= origin[k]! + b[k + 3]! + reach);
    if (!near) return false;
    const summary = { ...saved, ...(r.contentFingerprint ? { contentFingerprint: r.contentFingerprint } : {}) } as SessionScanSummary;
    return match(summary, facts).verdict === 'strong';
  });
  return fits.length === 1 ? fits : fits.filter((r) => isPreviewRecord(r.layerId) || sameFile(r));
}

/**
 * Restore held work onto the streamed scan that is open.
 *
 * Only items that name the matched record and no other, and beside static
 * layers only on a large LAS or LAZ streamed from disk. Each is moved from the
 * origin it was recorded against to the stream's scene origin, so its world
 * position is unchanged. Alone it is placed with no owner, as work measured on
 * a stream is; beside static layers it names the stream's record. Unless
 * the whole-file SHA-256 of a local stream equals the recorded one, the source
 * question is asked first and each item keeps a record of its original source. Returns how many items
 * were placed; the rest stay held.
 */
export async function restoreHeldWorkOntoStream(deps: SessionIoDeps, slot: HeldWorkSlot = PAGE_HELD_WORK): Promise<number> {
  if (slot === PAGE_HELD_WORK) await offerHeldColours(deps, null);
  const held = slot.get();
  const identity = deps.sourceIdentity;
  // With no way to ask about the source, nothing is placed on a stream.
  if (!held || !identity) return 0;
  const since = sessionRestoreSince();
  const [{ matchSessionToScan }] = await Promise.all([deps.loadSession(), deps.viewerReady]);
  const viewer = deps.getViewer();
  const stream = viewer.streamingCloud as (Stream & object) | null;
  const beside = viewer.clouds().length > 0;
  const own = beside ? streamRecordOf(stream) : null;
  const current = (): boolean => slot.get() === held && deps.getViewer().streamingCloud === stream && (viewer.clouds().length > 0) === beside;
  if (!stream || !current() || (beside && !own)) return 0;
  const o = own?.sourceOrigin ?? deps.exportOrigin();
  const origin: Vec3 = [o[0], o[1], o[2]];
  const records = streamRecordsFor(held, stream, origin, matchSessionToScan);
  const [record] = records;
  if (!record) return 0;
  const recordOf = (id: string | undefined): SessionLayerRecord | undefined => records.find((r) => r.layerId === id);
  const taken = new Set([...viewer.measure.getMeasurements().map((m) => m.id), ...viewer.annotate.getAnnotations().map((a) => a.id)]);
  const onStream = (x: Measurement | Annotation): boolean => {
    const names = namedLayers(x);
    return !taken.has(x.id) && names.length > 0 && names.every((id) => recordOf(id));
  };
  // The origin an item's stored coordinates are local to, as the save reads them.
  const shiftOf = (x: Measurement | Annotation): Vec3 => {
    const mine = recordOf(namedLayers(x)[0])!;
    const from = !x.owner ? held.projectOrigin : x.owner.frame === 'project' ? recordBase(mine) : mine.sourceOrigin;
    return [from[0] - origin[0], from[1] - origin[1], from[2] - origin[2]];
  };
  let measurements = held.measurements.filter(onStream).map((m): Measurement => {
    const { owner: _owner, pickLayers: _picks, ...rest } = shiftMeasurement(m, shiftOf(m), 'z');
    return rest;
  });
  let annotations = held.annotations.filter(onStream).map((a): Annotation => {
    const { owner: _owner, ...rest } = shiftAnnotation(a, shiftOf(a));
    return rest;
  });
  const live = beside && held.views?.some((v) => v.view.clipLayerId) ? layerFirst(deps.liveLayers?.() ?? [], deps.getActiveLayerId()) : [];
  const mapping = live.length > 0 ? (await loadSessionOwnership()).mapSessionLayers({ projectOrigin: held.projectOrigin, layers: held.layers }, live) : null;
  if (!current()) return 0;
  const scanOf = (id: string): OpenScan | null => (recordOf(id) ? { origin, scan: openStreamScan(viewer.streamingCloud) ?? undefined } : openScanOf(deps, held, mapping, id));
  const heldViews = placeHeldViews(held, records, scanOf).length;
  const restored = measurements.length + annotations.length + heldViews;
  if (restored === 0) return 0;
  const checks = [checkSource(null, { name: record.sourceName, sha256: records.every((r) => r.sha256 === record.sha256) ? record.sha256 : undefined }, await identity.digest(null))];
  if (!current()) return 0;
  const items = [...measurements, ...annotations].filter((x) => checkFor(x, checks) !== null);
  if (items.length > 0) {
    const originOf = (): Vec3 => origin;
    // Asked as an automatic restore's question, so a user import waits for it rather than asking over it.
    const ok = await askForSessionRestore(since, () => identity.confirm({ checks, items, originOf, upAxis: 'z' }));
    // Declined, overtaken, or the scene moved on meanwhile: the work stays held.
    if (!ok || sessionRestoreOvertaken(since) || !current()) return 0;
    const { labelWork } = await loadSessionSourceGate();
    measurements = labelWork(measurements, checks, originOf, 'z');
    annotations = labelWork(annotations, checks, originOf, 'z');
  }
  if (own) ownByStream([...measurements, ...annotations], own.layerId);
  let recut = { recut: 0, withheld: 0 };
  if (measurements.length > 0) {
    viewer.measure.loadMeasurements([...viewer.measure.getMeasurements(), ...measurements]);
    recut = viewer.measure.recutDerived?.() ?? recut;
  }
  if (annotations.length > 0) viewer.annotate.loadAnnotations([...viewer.annotate.getAnnotations(), ...annotations]);
  const done = new Set([...measurements.map((m) => m.id), ...annotations.map((a) => a.id)]);
  const rest = { measurements: held.measurements.filter((m) => !done.has(m.id)), annotations: held.annotations.filter((a) => !done.has(a.id)) };
  const views = restoreHeldViews(deps, held, records, scanOf);
  const named = new Set([...[...rest.measurements, ...rest.annotations].flatMap(namedLayers), ...views.rest.flatMap(heldViewLayers)]);
  slot.set({ ...held, layers: held.layers.filter((l) => named.has(l.layerId)), ...rest, views: views.rest.length > 0 ? views.rest : undefined });
  deps.refreshMeasurePanel();
  deps.refreshAnnotationPanel();
  const left = rest.measurements.length + rest.annotations.length + views.rest.length;
  deps.showToast(
    restoredSentence(records, { measurements: measurements.length, annotations: annotations.length, views: views.count }, `the streamed scan “${record.sourceName || stream.name}”`)
      + (items.length > 0 ? ' Its source is not confirmed as the same file, so each item records its original source.' : '')
      + (left > 0 ? ` ${plural(left, 'item')} ${left === 1 ? 'is' : 'are'} still waiting for another scan.` : '')
      + sessionUpAxisNote({ recorded: undefined, formatAxis: 'z', live: null, recut }),
  );
  return restored;
}

/** The held work a stored document carries, or null when it does not read as one. */
async function storedHeldWork(json: string, deps: SessionIoDeps): Promise<HeldSessionWork | null> {
  try {
    return heldWorkFromSession((await deps.loadSession()).parseSession(json));
  } catch {
    return null;
  }
}

const STREAM = Symbol('stream');

/** The open scans this held work could be placed on now: static layer ids, and the stream. */
async function targetsOf(held: HeldSessionWork, deps: SessionIoDeps): Promise<Array<string | typeof STREAM>> {
  await deps.viewerReady;
  const viewer = deps.getViewer();
  const out: Array<string | typeof STREAM> = [];
  const live = layerFirst(deps.liveLayers?.() ?? [], deps.getActiveLayerId());
  if (live.length > 0) {
    const own = await loadSessionOwnership();
    const mapping = own.mapSessionLayers({ projectOrigin: held.projectOrigin, layers: held.layers }, live);
    const liveOf = (id: string): string | null => {
      const m = mapping.byId.get(id);
      return m?.kind === 'resolved' ? m.liveId : null;
    };
    // An item is placed only when every layer it names is open, so a scan counts only for such an item.
    for (const x of [...held.measurements, ...held.annotations]) {
      const ids = namedLayers(x).map(liveOf);
      if (ids.length === 0 || ids.includes(null)) continue;
      for (const id of ids) if (id && !out.includes(id)) out.push(id);
    }
    for (const v of held.views ?? []) {
      // A clip box or a camera on a streamed scan is placed through that stream.
      if (heldViewLayers(v).some((id) => !liveOf(id) && !(isPreviewRecord(id) && v.view.clipLayerId))) continue;
      for (const id of heldViewLayers(v).map(liveOf)) if (id && !out.includes(id)) out.push(id);
    }
  }
  const stream = viewer.streamingCloud as Stream | null;
  const own = viewer.clouds().length > 0 ? streamRecordOf(stream) : null;
  if (stream && (viewer.clouds().length === 0 || own) && deps.sourceIdentity) {
    const { matchSessionToScan } = await deps.loadSession();
    if (streamRecordsFor(held, stream, own?.sourceOrigin ?? deps.exportOrigin(), matchSessionToScan).length > 0) out.push(STREAM);
  }
  return out;
}

/** Whether a stored copy of held work names a scan that is open now. */
export async function storedHeldWorkMatchesOpen(json: string, deps: SessionIoDeps): Promise<boolean> {
  const held = await storedHeldWork(json, deps);
  return !!held && (await targetsOf(held, deps)).length > 0;
}

/**
 * Restore a stored copy of held work onto the open scans it names, through the
 * same checks as work held in this page. `rest` is the document of what is
 * still held, or null when nothing is: either all of it was placed, or this
 * page held no work of its own and took the remainder over, so the next
 * session save writes it and its scan opening places it.
 */
export async function restoreStoredHeldWork(json: string, deps: SessionIoDeps): Promise<{ readonly placed: number; readonly rest: string | null }> {
  let work = await storedHeldWork(json, deps);
  if (!work) return { placed: 0, rest: json };
  const slot: HeldWorkSlot = {
    get: () => work,
    set: (next) => { work = next && next.measurements.length + next.annotations.length + (next.views?.length ?? 0) > 0 ? next : null; },
  };
  let placed = 0;
  for (const target of await targetsOf(work, deps)) {
    if (!work) break;
    placed += target === STREAM ? await restoreHeldWorkOntoStream(deps, slot) : await restoreHeldSessionWork(deps, target, slot);
  }
  if (placed === 0) {
    deps.showToast('No session work was placed on the open scan. It stays saved in this browser.');
    return { placed, rest: json };
  }
  if (work && !heldSessionWork()) {
    holdSessionWork(work);
    work = null;
  }
  return { placed, rest: work ? heldWorkToJson(work) : null };
}
