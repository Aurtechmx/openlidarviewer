/**
 * measurementOwnership.ts
 *
 * Which scan a measurement belongs to, decided once for every scan-specific
 * output (the PDF report, the site KML, the findings ledger and its report).
 *
 * The release rule: when an artifact's owner, frame or permission cannot be
 * resolved, the result is WITHHELD. A scan-specific output never borrows the
 * active scan's units, frame, permissions or dataset identity for a
 * measurement taken on another scan, on a scan that is no longer open, or on a
 * scan more than one open layer claims. Each withheld measurement is counted
 * and the output states why.
 *
 * Pure: no DOM, no viewer. The app hands over the open layers and the active
 * viewer id.
 */

import type { Measurement } from '../render/measure/types';
import type { StoredView } from './appContext';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';

/**
 * The owner given to work left behind when its scan was replaced. It names no
 * open layer, so every consumer treats the work as taken on a scan that is no
 * longer open.
 */
export const RETIRED_SCAN_OWNER = 'retired-scan';

/** One open layer, as ownership reads it. */
export interface OwnershipLayer {
  readonly viewerId: string;
  /** Stable layer id (`model/layerIdentity`), or null when none was bound. */
  readonly stableId: string | null;
  /** Display name: the file name. */
  readonly name: string;
  /**
   * True for a large LAS or LAZ streamed from disk. It is never the active
   * scan while a static layer is open, and work on it names its record then.
   */
  readonly stream?: boolean;
}

/** The open layers and the scan the output describes. */
export interface OwnershipView {
  readonly layers: readonly OwnershipLayer[];
  /** Viewer id of the scan the output describes (the active scan), or null. */
  readonly activeViewerId: string | null;
}

/** Why a measurement does not belong to the scan an output describes. */
export type OwnershipVerdict =
  | { readonly kind: 'own' }
  /** Taken on another open scan. */
  | { readonly kind: 'other'; readonly names: readonly string[]; readonly stream?: boolean }
  /** Picked across several open scans, all of them named: it is on no one scan, whichever is active. */
  | { readonly kind: 'across'; readonly names: readonly string[]; readonly stream?: boolean }
  /** Names a scan that is not open. */
  | { readonly kind: 'closed' }
  /** Names a scan more than one open layer carries. */
  | { readonly kind: 'ambiguous' }
  /** Records no scan while several are open. */
  | { readonly kind: 'unrecorded' };

/** What ownership reads off a measurement or an annotation. */
export type OwnedItem = Pick<Measurement, 'owner' | 'pickLayers'>;

/** The layer ids a measurement names: its pick record, else its owner. */
export function ownerIdsOf(m: OwnedItem): readonly string[] {
  if (m.pickLayers && m.pickLayers.length > 0) return m.pickLayers;
  return m.owner?.layerId ? [m.owner.layerId] : [];
}

/**
 * The verdict for one measurement. A measurement that records no scan belongs
 * to the active scan only when that scan is the only candidate (it is the one
 * open layer, or a streamed scan with no static layer open); otherwise its
 * owner is unresolved and it is withheld.
 */
export function ownershipOf(m: OwnedItem, view: OwnershipView): OwnershipVerdict {
  const ids = ownerIdsOf(m);
  const statics = view.layers.filter((l) => !l.stream);
  if (ids.length === 0) {
    const sole = statics.length === 0 || (statics.length === 1 && statics[0]!.viewerId === view.activeViewerId);
    return sole ? { kind: 'own' } : { kind: 'unrecorded' };
  }
  const matches = ids.map((id) => view.layers.filter((l) => l.stableId === id));
  if (matches.some((x) => x.length === 0)) return { kind: 'closed' };
  if (matches.some((x) => x.length > 1)) return { kind: 'ambiguous' };
  const owners = [...new Set(matches.map((x) => x[0]!))];
  if (statics.length === 0) return { kind: 'own' };
  if (owners.length === 1 && owners[0]!.viewerId === view.activeViewerId) return { kind: 'own' };
  const names = owners.map((l) => l.name).sort((a, b) => a.localeCompare(b));
  return { kind: owners.length > 1 ? 'across' : 'other', names, ...(owners.some((l) => l.stream) ? { stream: true } : {}) };
}

/** How many of `items` are on a scan that is not open while another is. No session holds them. */
export function itemsOnClosedScans(items: readonly OwnedItem[], view: OwnershipView): number {
  return view.layers.length === 0 ? 0 : items.filter((i) => ownershipOf(i, view).kind === 'closed').length;
}

/** The measurements an output for the active scan may hold, and the sentence for the rest. */
export interface OwnedMeasurements<M extends OwnedItem> {
  readonly own: M[];
  /** How many were left out. */
  readonly withheldCount: number;
  /** Why they were left out, or null when none was. */
  readonly withheld: string | null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** `a.las, b.las and c.las`. Scans that share a file name are counted, after the others: `b.las and 2 scans named a.las`. */
function listed(names: readonly string[]): string {
  const times = new Map<string, number>();
  for (const name of names) times.set(name, (times.get(name) ?? 0) + 1);
  const parts = [...times].sort(([, a], [, b]) => a - b).map(([name, n]) => (n > 1 ? `${n} scans named ${name}` : name));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join();
}

/** How the withheld sentence names the work: its noun and the verb for making it. */
interface WorkNoun {
  readonly one: string;
  readonly many: string;
  readonly made: string;
}

const MEASUREMENT: WorkNoun = { one: 'measurement', many: 'measurements', made: 'taken' };
const ANNOTATION: WorkNoun = { one: 'annotation', many: 'annotations', made: 'placed' };

function workOwnedByActive<T extends OwnedItem>(items: readonly T[], view: OwnershipView, noun: WorkNoun, fileFormats?: () => readonly string[]): OwnedMeasurements<T> {
  const own: T[] = [];
  const other = new Map<string, number>();
  const onStream = new Map<string, number>();
  const across = new Map<string, number>();
  const acrossStream = new Map<string, number>();
  let closed = 0;
  let ambiguous = 0;
  let unrecorded = 0;
  for (const m of items) {
    const v = ownershipOf(m, view);
    if (v.kind === 'own') own.push(m);
    else if (v.kind === 'other' || v.kind === 'across') {
      const key = listed(v.names);
      const group = v.kind === 'across' ? (v.stream ? acrossStream : across) : v.stream ? onStream : other;
      group.set(key, (group.get(key) ?? 0) + 1);
    } else if (v.kind === 'closed') closed++;
    else if (v.kind === 'ambiguous') ambiguous++;
    else unrecorded++;
  }
  const withheldCount = items.length - own.length;
  if (withheldCount === 0) return { own, withheldCount, withheld: null };
  // One reason reads without an inner count; several are each counted.
  const counted: Array<[number, string]> = [];
  for (const [names, n] of other) counted.push([n, `${noun.made} on ${names}; make that scan active to report ${n === 1 ? 'it' : 'them'} in its own units and frame`]);
  for (const [names, n] of onStream) counted.push([n, `${noun.made} on ${names}, which is streamed beside other scans; close the other scans to report ${n === 1 ? 'it' : 'them'} in its own units and frame`]);
  for (const [names, n] of acrossStream) counted.push([n, `picked across ${names}, which are not placed in one frame; measure on one scan`]);
  if (closed > 0) counted.push([closed, `${noun.made} on a scan that is no longer open, so the units and frame cannot be resolved`]);
  if (ambiguous > 0) counted.push([ambiguous, 'naming a scan that more than one open scan matches']);
  if (unrecorded > 0) counted.push([unrecorded, `with no record of the scan they were ${noun.made} on while several scans are open`]);
  // Work across scans comes last, so the files that can hold it are named right after it.
  const spans = [...across];
  spans.forEach(([names, n], i) => counted.push([n, `picked across ${names}${i === spans.length - 1 ? '; a report covers one scan' : ''}`]));
  const formats = spans.length > 0 ? fileFormats?.() ?? [] : [];
  const held = spans.reduce((sum, [, n]) => sum + n, 0) === 1 ? 'it' : 'them';
  const parts = counted.length === 1 ? [counted[0]![1]] : counted.map(([n, why]) => `${n} ${why}`);
  return {
    own,
    withheldCount,
    withheld: `${plural(withheldCount, noun.one, noun.many)} withheld: ${parts.join('; ')}.${formats.length > 0 ? ` Export ${held} as ${formats.join(' or ')}.` : ''}`,
  };
}

/**
 * Split `measurements` into those the active scan owns and the withheld rest,
 * with one sentence naming each reason.
 */
export function measurementsOwnedByActive<M extends Measurement>(
  measurements: readonly M[],
  view: OwnershipView,
  /** The measurement files that can hold the placed measurements, named for work picked across scans. */
  fileFormats?: () => readonly string[],
): OwnedMeasurements<M> {
  return workOwnedByActive(measurements, view, MEASUREMENT, fileFormats);
}

/**
 * The same split for annotations. Ownership is the stable layer id in
 * `owner`; the display-name `layerId` is a label and is never consulted.
 */
export function annotationsOwnedByActive<A extends OwnedItem>(
  annotations: readonly A[],
  view: OwnershipView,
): OwnedMeasurements<A> {
  return workOwnedByActive(annotations, view, ANNOTATION);
}

/** The open stream as an ownership layer: one entry for a large LAS or LAZ streamed from disk, else none. */
export function streamLayersOf(stream: object | null | undefined): OwnershipLayer[] {
  const record = streamRecordOf(stream);
  return record ? [{ viewerId: (stream as { readonly id?: string }).id ?? record.layerId, stableId: record.layerId, name: record.sourceName, stream: true }] : [];
}

/** The ownership view of a viewer: its open layers, its stream and the active scan. */
export function ownershipViewOf(
  view: { clouds(): readonly string[]; getCloud(id: string): { readonly name: string } | undefined; readonly streamingCloud?: object | null },
  stableIdFor: (viewerId: string) => string | null,
  activeViewerId: string | null,
): OwnershipView {
  const layers: OwnershipLayer[] = [];
  for (const id of view.clouds()) {
    const c = view.getCloud(id);
    if (c) layers.push({ viewerId: id, stableId: stableIdFor(id), name: c.name });
  }
  return { layers: [...layers, ...streamLayersOf(view.streamingCloud)], activeViewerId };
}

/**
 * Whether the scan a point was picked on is open: a static layer or the stream
 * on screen. The preview of a large LAS or LAZ and its finished index are two
 * sources of one scan, which one record names.
 */
export function pickedScanIsOpen(viewer: { clouds(): readonly string[]; getCloud(id: string): unknown; readonly streamingCloud?: unknown }, picked: unknown): boolean {
  const stream = viewer.streamingCloud;
  if (picked === stream) return true;
  const record = streamRecordOf(picked)?.layerId;
  return record !== undefined ? record === streamRecordOf(stream)?.layerId : viewer.clouds().some((id) => viewer.getCloud(id) === picked);
}

/**
 * Split saved work into what a session of the active scan may hold and what it
 * must leave out. Work whose scan is no longer open, or that more than one open
 * layer claims, has no frame to be written in, so it is left out and counted.
 * Work on another open layer keeps its own recorded owner and is kept.
 */
export function partitionSessionWork<T extends OwnedItem>(
  items: readonly T[],
  view: OwnershipView,
): { readonly keep: T[]; readonly leftOut: number } {
  const keep = items.filter((i) => {
    const kind = ownershipOf(i, view).kind;
    return kind !== 'closed' && kind !== 'ambiguous';
  });
  return { keep, leftOut: items.length - keep.length };
}

/**
 * The record id of the scan `picked`, a layer or the stream; with none given, of
 * the one scan that is open. Null when it has none, or when several are open.
 */
export function pickedScanId(
  viewer: { clouds(): readonly string[]; getCloud(id: string): unknown; readonly streamingCloud?: unknown },
  stableIdFor: (viewerId: string) => string | null,
  picked?: unknown,
): string | null {
  const ids = viewer.clouds();
  const stream = viewer.streamingCloud;
  const sole = ids.length === 0 ? stream : ids.length === 1 && !stream ? viewer.getCloud(ids[0]!) : null;
  const scan = picked ?? sole;
  const id = scan ? ids.find((i) => viewer.getCloud(i) === scan) : undefined;
  return streamRecordOf(scan)?.layerId ?? (id !== undefined ? stableIdFor(id) : null);
}

/** Work whose owner and pick record can be renamed in place. */
export interface RelabelableWork {
  owner?: { readonly layerId?: string; readonly frame: 'source-local' | 'project'; readonly inferred?: boolean };
  pickLayers?: string[];
  /** The scans each point of a shape being drawn is on (`render/measure/openShape.ts`). */
  pointScans?: Array<{ readonly ids: readonly string[]; readonly named: boolean }>;
  /** A profile's record of the sources it was sampled from. */
  profileProvenance?: { readonly sources: ReadonlyArray<{ readonly layerId: string }> };
}

/**
 * Move work from one stable layer id to another, in place: owners and pick
 * records naming `from` name `to` afterwards. Returns how many items changed.
 * Used when a layer hands its identity to the same source reopened in its
 * place, so work taken on the replacement before the hand-over is not left
 * naming an id no layer holds.
 */
export function relabelWorkLayer(items: readonly RelabelableWork[], from: string, to: string): number {
  let n = 0;
  for (const item of items) {
    let changed = false;
    if (item.owner?.layerId === from) {
      item.owner = { ...item.owner, layerId: to };
      changed = true;
    }
    if (item.pickLayers?.includes(from)) {
      const next = item.pickLayers.map((id) => (id === from ? to : id));
      item.pickLayers = [...new Set(next)];
      changed = true;
    }
    if (item.pointScans?.some((s) => s.ids.includes(from))) {
      item.pointScans = item.pointScans.map((s) => ({ ...s, ids: [...new Set(s.ids.map((id) => (id === from ? to : id)))] }));
      changed = true;
    }
    const prov = item.profileProvenance;
    if (prov?.sources.some((s) => s.layerId === from)) {
      item.profileProvenance = { ...prov, sources: prov.sources.map((s) => (s.layerId === from ? { ...s, layerId: to } : s)) };
      changed = true;
    }
    if (changed) n++;
  }
  return n;
}

/**
 * Hand the identity of a reloaded layer to its replacement and move any work
 * stamped with the replacement's own id onto the kept one. `rows` (the Layers
 * panel) moves the replacement into the original's group and records the kept
 * stable id on its row. A saved view made on the replacement names the kept id
 * too. False when the identity service refuses (no identity, or not the same
 * source).
 */
export function handOverLayerWork(
  identity: { handOver(from: string, to: string): { readonly kept: string; readonly released: string } | null },
  /** `heldWork` is the shape being drawn and the work an undo brings back. */
  stores: { readonly measure: { getMeasurements(): RelabelableWork[]; heldWork?(): RelabelableWork[] }; readonly annotate: { getAnnotations(): RelabelableWork[]; heldWork?(): RelabelableWork[] } } | null | undefined,
  fromViewerId: string,
  toViewerId: string,
  rows?: { handOverLayer(from: string, to: string, stableId: string | null): void } | null,
  views: readonly StoredView[] = [],
  /** Runs once the identity is handed over, before work made on the replacement (`released`) takes the kept id. */
  moveWork?: (ids: { readonly kept: string; readonly released: string }) => void,
): boolean {
  const ids = identity.handOver(fromViewerId, toViewerId);
  if (!ids) return false;
  moveWork?.(ids);
  // The Layers panel keys groups and cached stable ids by viewer id.
  rows?.handOverLayer(fromViewerId, toViewerId, ids.kept);
  for (const v of views) {
    if (v.scan?.layerId === ids.released) v.scan = { ...v.scan, layerId: ids.kept };
    if (v.clipScans) v.clipScans = v.clipScans.map((s) => (s.layerId === ids.released ? { ...s, layerId: ids.kept } : s));
  }
  if (stores && ids.released !== ids.kept) {
    relabelWorkLayer([...stores.measure.getMeasurements(), ...(stores.measure.heldWork?.() ?? [])], ids.released, ids.kept);
    relabelWorkLayer([...stores.annotate.getAnnotations(), ...(stores.annotate.heldWork?.() ?? [])], ids.released, ids.kept);
  }
  return true;
}

/** Mark work as placed on the stream whose record is `streamId`. Only a measurement keeps a pick record. */
export function ownByStream(items: readonly RelabelableWork[], streamId: string): void {
  for (const x of items) {
    x.owner = { layerId: streamId, frame: 'source-local' };
    if (!('localPosition' in x)) x.pickLayers = [streamId];
  }
}

/**
 * Take the marks naming `streamId` off work once that stream is the only scan
 * open, where work on a stream names no layer.
 */
export function releaseStreamMarks(items: readonly RelabelableWork[], streamId: string | undefined): void {
  for (const x of items) {
    const ids = ownerIdsOf(x as OwnedItem);
    if (ids.length === 0 || ids.some((id) => id !== streamId)) continue;
    delete x.owner;
    delete x.pickLayers;
  }
}

/**
 * The last static layer beside a stream was removed: the stream's work is the
 * work of the one open scan. Work on a preview keeps its marks, which it is
 * followed by when the preview ends.
 */
export function releaseOpenStreamMarks(viewer: {
  readonly streamingCloud: object | null;
  readonly measure: { getMeasurements(): RelabelableWork[] };
  readonly annotate: { getAnnotations(): RelabelableWork[] };
}): void {
  if (isPreviewRecord((viewer.streamingCloud as { readonly id?: string } | null)?.id ?? '')) return;
  const id = streamRecordOf(viewer.streamingCloud)?.layerId;
  releaseStreamMarks(viewer.measure.getMeasurements(), id);
  releaseStreamMarks(viewer.annotate.getAnnotations(), id);
}
