/**
 * sessionOwnership.ts: attributing saved work that arrived without an owner.
 *
 * A session written before v8 has no ownership at all: it describes one scan,
 * one origin, and one flat list of measurements and annotations. Such a file
 * must still import with everything intact, which means its work has to be
 * attributed to a layer, and the honest way to do that is to assign the anchor
 * (or only) layer and MARK the assignment as inferred, so nothing downstream
 * mistakes a migration's best reading for something the author stated.
 *
 * The rules, in order:
 *   • work that already declares an owner is left exactly as declared;
 *   • work without one is assigned the anchor layer, `inferred: true`;
 *   • when no anchor can be established, the work is left unattributed rather
 *     than given an owner that was invented.
 *
 * The anchor is never taken from a filename or a display label. It comes from
 * the id of the layer actually loaded, from the project frame's anchor record,
 * or from the session's own stored `layerId`, all of which are stable ids.
 *
 * Pure: no DOM, no viewer. Unit-tested in Node.
 */

import type { InspectionSession, SessionLayerGroup } from './session';
import { isPreviewRecord } from './previewRecord';
import { frameAnchorLayerId, frameLayer, recordBase, recordedAtZero, sameKey, shiftAnnotation, shiftMeasurement, type SessionLayerRecord, type SessionLayerSource, type SessionProjectFrame } from './sessionFrame';
import { fingerprintKey, nameAndCount } from '../model/layerFingerprintKey';
import { sessionContentsDiffer } from './sourceFingerprint';
import { sourceLocalOwnership, type WorkOwnership } from '../model/workOwnership';
import type { Measurement } from '../render/measure/types';
import type { Annotation } from '../render/annotate/types';

export interface SessionOwnershipOptions {
  /**
   * The stable id of the layer this session is being restored onto, when the
   * caller knows it. Resolved from the loaded scan's SOURCE FACTS (point count,
   * extents, CRS) through the layer-identity registry, never from its
   * filename, which collides between different scans.
   */
  readonly loadedLayerId?: string;
}

export interface SessionOwnershipMigration {
  /** Measurements with ownership filled in where it was missing. */
  readonly measurements: Measurement[];
  /** Annotations with ownership filled in where it was missing. */
  readonly annotations: Annotation[];
  /** The layer legacy work was attributed to, or null when none could be established. */
  readonly anchorLayerId: string | null;
  readonly inferredMeasurementIds: readonly string[];
  readonly inferredAnnotationIds: readonly string[];
  /** Items left with no owner because no anchor could be established. */
  readonly unattributed: number;
}

/**
 * The layer a session's unowned work belongs to, or null when that cannot be
 * established.
 *
 * Precedence, strongest evidence first: the layer the session is being restored
 * onto (the caller resolved it from source facts), then the frame's own anchor
 * record, then the session's stored layer id. A candidate that a declared frame
 * does not contain is rejected at each step. Attributing work to a layer the
 * file's own frame has never heard of would write a session that cannot be read
 * back.
 */
export function resolveSessionAnchorLayerId(
  session: InspectionSession,
  loadedLayerId?: string,
): string | null {
  const frame = session.projectFrame;
  const known = (id: string | undefined | null): string | null => {
    if (typeof id !== 'string' || id.length === 0) return null;
    if (frame && !frameLayer(frame, id)) return null;
    return id;
  };
  return known(loadedLayerId)
    ?? (frame ? frameAnchorLayerId(frame) : null)
    ?? known(session.layerId)
    ?? null;
}

/**
 * Attribute a session's work, filling in ownership only where the file states
 * none. Never moves geometry: an owner is a statement about which frame the
 * stored coordinates are already in, so recording it changes no coordinate.
 */
export function migrateSessionOwnership(
  session: InspectionSession,
  options: SessionOwnershipOptions = {},
): SessionOwnershipMigration {
  const anchorLayerId = resolveSessionAnchorLayerId(session, options.loadedLayerId);
  const inferredMeasurementIds: string[] = [];
  const inferredAnnotationIds: string[] = [];
  let unattributed = 0;

  const owner = anchorLayerId ? sourceLocalOwnership(anchorLayerId, { inferred: true }) : null;

  const measurements = session.measurements.map((m) => {
    if (m.owner) return m;
    if (!owner) {
      unattributed += 1;
      return m;
    }
    inferredMeasurementIds.push(m.id);
    return { ...m, owner };
  });
  const annotations = session.annotations.map((a) => {
    if (a.owner) return a;
    if (!owner) {
      unattributed += 1;
      return a;
    }
    inferredAnnotationIds.push(a.id);
    return { ...a, owner };
  });

  return {
    measurements,
    annotations,
    anchorLayerId,
    inferredMeasurementIds,
    inferredAnnotationIds,
    unattributed,
  };
}

// --- persisted layer identity -> open layers ---------------------------------

type Vec3 = readonly [number, number, number];

/**
 * One open layer, as the import reads it: its live stable id plus the source
 * evidence that id was bound on. Every field is a source fact; none is the
 * display name alone.
 */
export interface LiveLayerEvidence {
  /** The stable id this page bound the layer to. */
  readonly layerId: string;
  /** The canonical source-fingerprint key that id is anchored on (`fingerprintKey`). */
  readonly fingerprint: string;
  readonly contentFingerprint?: string;
  /** SHA-256 of the whole source file, when it was computed. */
  readonly sha256?: string;
  /** The file's own source origin, or null when the layer has none. */
  readonly sourceOrigin: Vec3 | null;
  /** The layer's own vertical axis. */
  readonly upAxis: 'x' | 'y' | 'z';
  /** Horizontal EPSG the file declares, when it declares one. */
  readonly epsg?: number | null;
}

/** What became of one layer id the file names. */
export type PersistedLayerMatch =
  | { readonly kind: 'resolved'; readonly liveId: string }
  /** No open layer carries this source: the work waits for it. */
  | { readonly kind: 'missing' }
  /** More than one open layer carries this source, or one open layer carries two saved ones. */
  | { readonly kind: 'ambiguous' };

export interface SessionLayerMapping {
  /** Every saved layer id the file names, with its outcome. */
  readonly byId: ReadonlyMap<string, PersistedLayerMatch>;
}

/** A shift below this many source units is the same origin. */
const ORIGIN_TOLERANCE = 1e-6;

/**
 * Whether a fingerprint key records anything beyond a file name. A key that
 * holds a name and nothing that tells content apart (count, extents) collides
 * between different scans, so it can never establish identity on its own.
 */
export function keyHasContentFacts(key: string): boolean {
  const parts = key.split('\0');
  return parts[0] === 'f' && parts.slice(2, 6).some((p) => p !== '');
}

/** A SHA-256 as hex in lower case, or null when there is none. */
function normDigest(d: string | undefined): string | null {
  const v = d?.trim().toLowerCase();
  return v ? v : null;
}

function originsAgree(a: Vec3 | null, b: Vec3): boolean {
  if (!a) return false;
  return [0, 1, 2].every((k) => Math.abs(a[k]! - b[k]!) <= ORIGIN_TOLERANCE);
}

/**
 * Whether an open layer sits in a saved layer's frame: the same file origin,
 * or a record of it at zero ({@link recordedAtZero}), the same vertical axis and
 * declared EPSG, and no sampled content that differs. The file name is not part
 * of it.
 */
function sameFrame(rec: SessionLayerSource, l: LiveLayerEvidence): boolean {
  const epsg = rec.crs?.epsg;
  return !sessionContentsDiffer(rec.contentFingerprint, l.contentFingerprint)
    && (originsAgree(l.sourceOrigin, rec.sourceOrigin) || recordedAtZero(rec, l, l.fingerprint))
    && l.upAxis === rec.upAxis
    && (epsg == null || l.epsg == null || l.epsg === epsg);
}

/**
 * The open layers whose whole-file digest {@link mapSessionLayers} can use:
 * those in the frame of a saved layer that records a SHA-256. Only these are
 * worth hashing; a layer in no such frame can match no record by its digest.
 */
export function layersNeedingDigest(
  records: readonly SessionLayerSource[],
  live: readonly LiveLayerEvidence[],
): Set<string> {
  const withDigest = records.filter((r) => normDigest(r.sha256));
  return new Set(live.filter((l) => withDigest.some((r) => sameFrame(r, l))).map((l) => l.layerId));
}

/**
 * Map each layer a session's project frame records onto the open layers.
 *
 * A saved layer is the open layer whose source fingerprint key is identical
 * ({@link sameKey}), whose file origin is the same, or recorded at zero, and
 * whose vertical axis and declared EPSG agree. Anything weaker is not identity:
 * a file name is shared by unrelated captures, so a key without content facts
 * never matches. Several open layers matching one record, or one open layer
 * matched by several records, is ambiguous, and its work is bound to none of them.
 *
 * Open copies of one file are the exception. They have the same whole-file
 * SHA-256, or the same sampled content fingerprint, so the work has one place
 * on each. A record goes on the copy with its own layer id, else on the first
 * copy in `live` that no other record has. A caller puts the active layer first.
 *
 * A record no key matches is the open layer with the same whole-file SHA-256
 * and the same frame (origin, axis, EPSG, content fingerprint), whatever the
 * file is called now: a renamed file is the same bytes. The digest must be
 * carried by exactly one open layer, and that layer must not already be the
 * key match of another record; a layer with no digest never matches this way.
 *
 * A record that still has no layer is the one open layer, itself unmatched, with
 * the same frame, sampled content fingerprint, file name and declared point
 * count: one file read at another density has other extents, so another key.
 *
 * One file open twice at the save, at two densities or as two copies, has two
 * records. With one copy open here both are that layer, when their frames, file
 * names, point counts and sampled content fingerprints agree and they were
 * drawn from one origin.
 *
 * A record of work placed on a large file streamed from disk may have no
 * SHA-256, and its key may hold the extents of a preview. It is the one open
 * layer in the same frame with the same key or the same digest, or the one with
 * the same sampled content fingerprint, file name, point count and axis. A
 * sample of that file may be drawn from another origin than the stream, so the
 * last rule does not compare origins ({@link alignStreamRecords}). It describes
 * no layer of its own, so it takes nothing from another record of the same file.
 */
export function mapSessionLayers(
  frame: SessionProjectFrame | { readonly layers: readonly SessionLayerSource[] },
  live: readonly LiveLayerEvidence[],
): SessionLayerMapping {
  const candidates = new Map<string, LiveLayerEvidence[]>();
  const records = frame.layers.filter((r) => !isPreviewRecord(r.layerId));
  for (const rec of records) {
    candidates.set(rec.layerId, keyHasContentFacts(rec.sourceFingerprint)
      ? live.filter((l) => sameKey(rec, l, l.fingerprint) && sameFrame(rec, l))
      : []);
  }
  // A record no key matched: the one open layer with its whole-file digest and frame.
  const keyMatched = new Set([...candidates.values()].flat().map((l) => l.layerId));
  const ambiguousByDigest = new Set<string>();
  const copies = new Map<string, readonly LiveLayerEvidence[]>();
  for (const rec of records) {
    const digest = normDigest(rec.sha256);
    if (!digest || candidates.get(rec.layerId)!.length > 0) continue;
    const same = live.filter((l) => normDigest(l.sha256) === digest && sameFrame(rec, l));
    if (same.length > 1) { ambiguousByDigest.add(rec.layerId); copies.set(rec.layerId, same); }
    else if (same.length === 1 && !keyMatched.has(same[0]!.layerId)) candidates.set(rec.layerId, same);
  }
  // A record still unmatched: the same file, read at another density.
  const claimed = new Set([...candidates.values()].flat().map((l) => l.layerId));
  for (const rec of records) {
    if (!rec.contentFingerprint || ambiguousByDigest.has(rec.layerId) || candidates.get(rec.layerId)!.length > 0) continue;
    candidates.set(rec.layerId, live.filter((l) => !claimed.has(l.layerId) && l.contentFingerprint === rec.contentFingerprint
      && nameAndCount(l.fingerprint) === nameAndCount(rec.sourceFingerprint) && sameFrame(rec, l)));
  }
  // Where the sampled facts allow several pairings, the one with equal digests is the pairing.
  const digestOf = new Map(records.map((r) => [r.layerId, r.sha256]));
  for (const [savedId, c] of candidates) {
    const exact = c.filter((l) => l.sha256 && l.sha256 === digestOf.get(savedId));
    if (c.length > 1 && exact.length === 1) candidates.set(savedId, exact);
  }
  for (const l of live) {
    const claimers = [...candidates].filter(([, c]) => c.length === 1 && c[0]!.layerId === l.layerId).map(([id]) => id);
    const exact = claimers.filter((id) => l.sha256 && digestOf.get(id) === l.sha256);
    if (claimers.length > 1 && exact.length === 1) for (const id of claimers) if (id !== exact[0]) candidates.set(id, []);
  }
  const claims = new Map<string, number>();
  for (const c of candidates.values()) if (c.length === 1) claims.set(c[0]!.layerId, (claims.get(c[0]!.layerId) ?? 0) + 1);
  const byId = new Map<string, PersistedLayerMatch>();
  for (const [savedId, c] of candidates) {
    if (ambiguousByDigest.has(savedId)) byId.set(savedId, { kind: 'ambiguous' });
    else if (c.length === 0) byId.set(savedId, { kind: 'missing' });
    else if (c.length > 1 || claims.get(c[0]!.layerId)! > 1) byId.set(savedId, { kind: 'ambiguous' });
    else byId.set(savedId, { kind: 'resolved', liveId: c[0]!.layerId });
  }
  // One file open more than once.
  for (const [savedId, c] of candidates) if (c.length > 1) copies.set(savedId, c);
  const has = new Set([...byId.values()].flatMap((m) => (m.kind === 'resolved' ? [m.liveId] : [])));
  const twice = [...copies].filter(([, c]) => oneFile(c));
  for (const own of [true, false]) {
    for (const [savedId, c] of twice) {
      if (byId.get(savedId)!.kind === 'resolved') continue;
      const l = c.find((x) => !has.has(x.layerId) && (!own || x.layerId === savedId));
      if (l) { byId.set(savedId, { kind: 'resolved', liveId: l.layerId }); has.add(l.layerId); }
    }
  }
  for (const rec of records) {
    if (byId.get(rec.layerId)!.kind === 'resolved' || !rec.contentFingerprint) continue;
    const open = live.filter((l) => l.contentFingerprint === rec.contentFingerprint && nameAndCount(l.fingerprint) === nameAndCount(rec.sourceFingerprint) && sameFrame(rec, l));
    const twin = records.find((r) => r !== rec && r.contentFingerprint === rec.contentFingerprint && candidates.get(r.layerId)!.some((l) => l === open[0])
      && !(rec.sha256 && r.sha256 && normDigest(rec.sha256) !== normDigest(r.sha256)) && drawnAlike(r, rec));
    if (open.length === 1 && twin) byId.set(rec.layerId, { kind: 'resolved', liveId: open[0]!.layerId });
  }
  for (const rec of frame.layers) if (isPreviewRecord(rec.layerId)) byId.set(rec.layerId, streamedRecordMatch(rec, live));
  return { byId };
}

/** Whether the open layers are copies of one file. */
function oneFile(layers: readonly LiveLayerEvidence[]): boolean {
  return layers.every((a, i) => layers.slice(i + 1).every((b) => {
    const [digest, other] = [normDigest(a.sha256), normDigest(b.sha256)];
    return digest && other ? digest === other : !!a.contentFingerprint && b.contentFingerprint === a.contentFingerprint;
  }));
}

/** Whether two records of a project frame state one scene origin. A source record outside a frame states none. */
function drawnAlike(a: SessionLayerSource, b: SessionLayerSource): boolean {
  if (!('sourceToProject' in a) || !('sourceToProject' in b)) return false;
  return originsAgree(recordBase(a as SessionLayerRecord), recordBase(b as SessionLayerRecord));
}

/** The open layer a record of work on a streamed large file is, by {@link mapSessionLayers}'s rule for one. */
function streamedRecordMatch(rec: SessionLayerSource, live: readonly LiveLayerEvidence[]): PersistedLayerMatch {
  const digest = normDigest(rec.sha256);
  const same = live.filter((l) => (sameFrame(rec, l) && (
    (keyHasContentFacts(rec.sourceFingerprint) && l.fingerprint === rec.sourceFingerprint)
    || (digest !== null && normDigest(l.sha256) === digest)))
    || (!!rec.contentFingerprint && l.contentFingerprint === rec.contentFingerprint && l.upAxis === rec.upAxis && l.sourceOrigin !== null
      && nameAndCount(l.fingerprint) === nameAndCount(rec.sourceFingerprint)));
  if (same.length === 0) return { kind: 'missing' };
  return oneFile(same) ? { kind: 'resolved', liveId: same[0]!.layerId } : { kind: 'ambiguous' };
}

/**
 * The session with each record of a streamed file that maps to an open sample
 * restated at the sample's file origin, and the work local to that record moved
 * by the difference, so its survey coordinates stay. The same is done with a
 * record at zero of an open layer ({@link recordedAtZero}). When another record
 * of the file, not a preview, maps to the same layer, both are stated in the frame
 * of that other record, so the work of both is read through one layer id.
 */
export function alignStreamRecords(session: InspectionSession, mapping: SessionLayerMapping, live: readonly LiveLayerEvidence[]): InspectionSession {
  const moves = new Map<string, { readonly source: Vec3; readonly project: Vec3; readonly record: SessionLayerRecord }>();
  const layers = session.projectFrame?.layers ?? [];
  const minus = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
  for (const r of layers) {
    const m = mapping.byId.get(r.layerId);
    const to = m?.kind === 'resolved' ? live.find((l) => l.layerId === m.liveId)?.sourceOrigin : null;
    if (!to || m?.kind !== 'resolved') continue;
    const twin = layers.find((l) => {
      const own = isPreviewRecord(l.layerId) ? undefined : mapping.byId.get(l.layerId);
      return own?.kind === 'resolved' && own.liveId === m.liveId;
    });
    const was = recordBase(r);
    const base = twin ? recordBase(twin) : was;
    if (originsAgree(to, r.sourceOrigin) && originsAgree(was, base)) continue;
    moves.set(r.layerId, { source: minus(r.sourceOrigin, to), project: minus(was, base), record: { ...r, sourceOrigin: to, sourceToProject: minus(to, base) } });
  }
  if (moves.size === 0) return session;
  const moveOf = (x: { owner?: WorkOwnership }): Vec3 | undefined => {
    const move = moves.get(x.owner?.layerId ?? '');
    return x.owner?.frame === 'source-local' ? move?.source : move?.project;
  };
  return {
    ...session,
    projectFrame: { ...session.projectFrame!, layers: layers.map((l) => moves.get(l.layerId)?.record ?? l) },
    measurements: session.measurements.map((m) => { const d = moveOf(m); return d ? shiftMeasurement(m, d, moves.get(m.owner!.layerId!)!.record.upAxis === 'y' ? 'y' : 'z') : m; }),
    annotations: session.annotations.map((a) => { const d = moveOf(a); return d ? shiftAnnotation(a, d) : a; }),
  };
}

/**
 * The session with each measurement picked on one recorded static layer owned by
 * that layer. A file may name the layer that was active, or none, beside the
 * pick; the points are on the layer they were picked on.
 */
export function ownedByPicks(session: InspectionSession): InspectionSession {
  const recorded = new Set((session.projectFrame?.layers ?? []).map((l) => l.layerId).filter((id) => !isPreviewRecord(id)));
  if (recorded.size === 0) return session;
  return {
    ...session,
    measurements: session.measurements.map((m) => {
      const [picked, another] = new Set(m.pickLayers ?? []);
      return !picked || another || !recorded.has(picked) || m.owner?.layerId === picked || m.owner?.frame === 'source-local' ? m
        : { ...m, owner: { layerId: picked, frame: 'project' } };
    }),
  };
}

/** Every layer id a session's work and arrangement name, frame records excluded. */
export function sessionWorkLayerIds(session: InspectionSession): Set<string> {
  const ids = new Set<string>();
  const add = (id: string | undefined): void => { if (id) ids.add(id); };
  for (const m of session.measurements) {
    add(m.owner?.layerId);
    for (const id of m.pickLayers ?? []) add(id);
  }
  for (const a of session.annotations) add(a.owner?.layerId);
  add(session.layerId);
  return ids;
}

/**
 * The mapping for a file with no project frame. Such a file describes one scan,
 * which the scan-identity check has already matched to the active layer, so
 * the one id it names is that layer. A frameless file naming several ids
 * cannot say which is which: each is ambiguous.
 */
export function mapSingleScanSession(
  session: InspectionSession,
  activeLayerId: string | null,
): SessionLayerMapping {
  const ids = sessionWorkLayerIds(session);
  const byId = new Map<string, PersistedLayerMatch>();
  for (const id of ids) {
    byId.set(id, ids.size === 1 && activeLayerId ? { kind: 'resolved', liveId: activeLayerId } : { kind: 'ambiguous' });
  }
  return { byId };
}

/**
 * A session with no project frame, saved on a static layer and imported on the
 * same scan streamed with nothing else open. Work on such a stream names no
 * layer, so the marks naming the saved layer come off. Work placed in a project
 * frame the file does not record keeps its mark, and a file naming several
 * layers is returned as it is.
 */
export function withoutSingleScanMarks(session: InspectionSession): InspectionSession {
  if (session.projectFrame || sessionWorkLayerIds(session).size !== 1) return session;
  const plain = <T extends { owner?: WorkOwnership; pickLayers?: readonly string[] }>(x: T): T => {
    if (x.owner?.frame === 'project') return x;
    const { owner: _owner, pickLayers: _picks, ...rest } = x;
    return rest as T;
  };
  return { ...session, measurements: session.measurements.map(plain), annotations: session.annotations.map(plain) };
}

/**
 * Records for the layers a session with no project frame names, so work held
 * from it can be written into a frame and read back in the same place.
 *
 * Such a file has one frame, `session.origin`, so every record is a layer in
 * its own frame at that origin. The file's own layer (`session.layerId`) is
 * keyed on the facts its scan summary states, so a later open of that exact
 * scan can be matched to it. Every other id has no source evidence at all and
 * gets a key with no content facts, which never matches an open layer.
 */
export function framelessHeldRecords(session: InspectionSession, layerIds: Iterable<string>): SessionLayerRecord[] {
  const o = session.origin;
  const summary = session.scanSummary;
  return [...layerIds].map((layerId) => {
    const own = !!summary && layerId === session.layerId;
    return {
      layerId,
      sourceFingerprint: own
        ? fingerprintKey({ fileName: summary.fileName, sourcePoints: summary.sourcePoints, width: summary.width, depth: summary.depth, height: summary.height, epsg: summary.epsg, crs: summary.crs, origin: [o[0], o[1], o[2]] })
        : fingerprintKey({}),
      sourceName: own ? summary.fileName : '',
      ...(own && summary.contentFingerprint ? { contentFingerprint: summary.contentFingerprint } : {}),
      ...(own && summary.sha256 ? { sha256: summary.sha256 } : {}),
      sourceOrigin: [o[0], o[1], o[2]],
      sourceToProject: [0, 0, 0],
      upAxis: session.upAxis,
    };
  });
}

/**
 * The session with every saved layer id replaced by the open layer it maps to.
 * Frame records, owners, pick records, profile provenance, layer groups and the
 * top-level layer id move together, so the file stays consistent with itself.
 * An id that maps to nothing keeps its saved value, unless that value happens
 * to be a live id of some other layer, in which case it is renamed so it can
 * never be read as that layer.
 */
export function remapSessionLayerIds(
  session: InspectionSession,
  mapping: SessionLayerMapping,
  liveIds: ReadonlySet<string>,
): InspectionSession {
  const to = new Map<string, string>();
  for (const [savedId, match] of mapping.byId) {
    if (match.kind === 'resolved') to.set(savedId, match.liveId);
    else if (liveIds.has(savedId)) to.set(savedId, `${savedId}~unmatched`);
  }
  if (to.size === 0) return session;
  const id = (v: string): string => to.get(v) ?? v;
  const owner = <T extends { owner?: WorkOwnership }>(x: T): T =>
    x.owner?.layerId ? { ...x, owner: { ...x.owner, layerId: id(x.owner.layerId) } } : x;
  const measurements = session.measurements.map((m) => {
    const next = owner(m);
    if (next.pickLayers) next.pickLayers = next.pickLayers.map(id);
    if (next.profileProvenance) {
      next.profileProvenance = {
        ...next.profileProvenance,
        sources: next.profileProvenance.sources.map((s) => ({ ...s, layerId: id(s.layerId) })),
      };
    }
    return next === m ? { ...m, ...(m.pickLayers ? { pickLayers: m.pickLayers.map(id) } : {}) } : next;
  });
  return {
    ...session,
    measurements,
    annotations: session.annotations.map(owner),
    ...(session.layerId ? { layerId: id(session.layerId) } : {}),
    ...(session.layerGroups ? { layerGroups: session.layerGroups.map((g) => ({ ...g, memberIds: g.memberIds.map(id) })) } : {}),
    ...(session.projectFrame
      ? { projectFrame: { ...session.projectFrame, layers: session.projectFrame.layers.map((l) => ({ ...l, layerId: id(l.layerId) })) } }
      : {}),
  };
}

/** Why an item of saved work was not placed among the open layers. */
export type HeldReason = 'missing' | 'ambiguous';

/** Every member source the groups record. */
export function groupMemberSources(groups: readonly SessionLayerGroup[] | undefined): SessionLayerSource[] {
  return (groups ?? []).flatMap((g) => g.memberSources ?? []);
}

/** A group member that was not placed: why, and the file name its source record states ('' when none). */
export interface UnplacedGroupMember {
  readonly reason: HeldReason;
  readonly name: string;
}

/**
 * Name each group member by the open layer it is, before the groups are applied.
 *
 * A member the work mapping resolved (a frame record, or the one scan of a
 * frameless file) takes that layer. Any other member is matched on the source
 * record its group stores, by the same rules and guards as a frame record
 * ({@link mapSessionLayers}): never by file name alone, and a source that two
 * open layers carry, or an open layer two saved members claim, is ambiguous.
 * A member with neither keeps its id, which names an open layer only when the
 * file was saved in this page.
 *
 * A member that is not placed keeps its saved id and its record, so the next
 * save writes it back; an id that happens to be a live id of another layer is
 * renamed, as {@link remapSessionLayerIds} does, so it can never be read as
 * that layer. `frameLayers` supply file names for the notice only.
 */
export function resolveLayerGroups(
  groups: readonly SessionLayerGroup[],
  work: SessionLayerMapping | null,
  live: readonly LiveLayerEvidence[],
  frameLayers: readonly SessionLayerSource[] = [],
): { readonly groups: SessionLayerGroup[]; readonly unplaced: ReadonlyMap<string, UnplacedGroupMember> } {
  const liveIds = new Set(live.map((l) => l.layerId));
  const fromWork = (id: string): PersistedLayerMatch | undefined => work?.byId.get(id);
  const records = groupMemberSources(groups).filter((r) => fromWork(r.layerId)?.kind !== 'resolved');
  const byRecord = mapSessionLayers({ layers: records }, live).byId;
  // Open layers the work mapping already gave to a saved id.
  const workClaims = new Map<string, string>();
  for (const [savedId, m] of work?.byId ?? []) if (m.kind === 'resolved') workClaims.set(m.liveId, savedId);
  const names = new Map<string, string>();
  for (const r of [...frameLayers, ...groupMemberSources(groups)]) if (r.sourceName && !names.has(r.layerId)) names.set(r.layerId, r.sourceName);
  const outcome = (id: string): PersistedLayerMatch => {
    const w = fromWork(id);
    if (w?.kind === 'resolved') return w;
    const g = byRecord.get(id);
    if (g?.kind === 'resolved') {
      const other = workClaims.get(g.liveId);
      return other !== undefined && other !== id ? { kind: 'ambiguous' } : g;
    }
    if (g) return g;
    if (w) return w;
    return liveIds.has(id) ? { kind: 'resolved', liveId: id } : { kind: 'missing' };
  };
  const unplaced = new Map<string, UnplacedGroupMember>();
  const out = groups.map((g): SessionLayerGroup => {
    const rename = new Map<string, string>();
    const memberIds = g.memberIds.map((id) => {
      const m = outcome(id);
      if (m.kind === 'resolved') return m.liveId;
      const kept = liveIds.has(id) ? `${id}~unmatched` : id;
      rename.set(id, kept);
      unplaced.set(kept, { reason: m.kind, name: names.get(id) ?? '' });
      return kept;
    });
    const { memberSources, ...rest } = g;
    const waiting = (memberSources ?? []).filter((s) => rename.has(s.layerId)).map((s) => ({ ...s, layerId: rename.get(s.layerId)! }));
    return { ...rest, memberIds, ...(waiting.length > 0 ? { memberSources: waiting } : {}) };
  });
  return { groups: out, unplaced };
}

/**
 * Split saved work into what names only resolved layers (or none) and what
 * names a layer that is missing or ambiguous. Run on the REMAPPED session with
 * the mapping keyed by live id, so resolved ids are recognised by value.
 */
export function partitionHeldWork(
  session: InspectionSession,
  unresolved: ReadonlyMap<string, HeldReason>,
): {
  readonly measurements: Measurement[];
  readonly annotations: Annotation[];
  readonly held: { readonly measurements: Measurement[]; readonly annotations: Annotation[] };
  readonly missing: number;
  readonly ambiguous: number;
} {
  let missing = 0;
  let ambiguous = 0;
  const reasonOf = (ids: readonly string[]): HeldReason | null => {
    const r = ids.map((i) => unresolved.get(i)).filter((x): x is HeldReason => !!x);
    if (r.length === 0) return null;
    return r.includes('ambiguous') ? 'ambiguous' : 'missing';
  };
  const count = (r: HeldReason): void => { if (r === 'missing') missing++; else ambiguous++; };
  const measurements: Measurement[] = [];
  const heldM: Measurement[] = [];
  for (const m of session.measurements) {
    const r = reasonOf([...(m.owner?.layerId ? [m.owner.layerId] : []), ...(m.pickLayers ?? [])]);
    if (r) { heldM.push(m); count(r); } else measurements.push(m);
  }
  const annotations: Annotation[] = [];
  const heldA: Annotation[] = [];
  for (const a of session.annotations) {
    const r = reasonOf(a.owner?.layerId ? [a.owner.layerId] : []);
    if (r) { heldA.push(a); count(r); } else annotations.push(a);
  }
  return { measurements, annotations, held: { measurements: heldM, annotations: heldA }, missing, ambiguous };
}

/** The open scene a restore is written into, as owner normalisation reads it. */
export interface RestoreTarget {
  /** Live ids of the open layers. */
  readonly liveIds: ReadonlySet<string>;
  /** True when the open scene has a project frame. */
  readonly hasProjectFrame: boolean;
  /** The origin a live layer's scene coordinates are local to, or null when it is not open. */
  layerOrigin(layerId: string): Vec3 | null;
  /** The origin work rebased by the session's single delta is local to (the active layer's). */
  readonly exportOrigin: Vec3;
  /** A live layer's own file origin, or null. */
  sourceOrigin(layerId: string): Vec3 | null;
}

/**
 * Restate each restored item's owner the way the open scene holds work on that
 * layer, moving its coordinates to match. With a project frame open, work is
 * `project` and local to its layer's scene origin; with none (a single layer in
 * its own frame), the same coordinates are local to the layer's file origin and
 * the owner says `source-local`. Writing it back with a `project` owner and no
 * frame would make the next import refuse it.
 *
 * `rebasedBy` says which origin the rebase left each item local to: the
 * owning layer's scene origin (`layer`), the session's single delta onto the
 * active layer (`export`), or its own file origin, untouched (`source`).
 * Work with no owner, or an owner naming no open layer, is returned as it is.
 */
export function normalizeRestoredOwners(
  measurements: readonly Measurement[],
  annotations: readonly Annotation[],
  rebasedBy: (id: string, owner: WorkOwnership) => 'layer' | 'export' | 'source',
  upAxis: 'y' | 'z',
  target: RestoreTarget,
): { readonly measurements: Measurement[]; readonly annotations: Annotation[] } {
  const plan = (id: string, owner: WorkOwnership | undefined): { d: Vec3; owner: WorkOwnership } | null => {
    const L = owner?.layerId;
    if (!owner || !L || !target.liveIds.has(L)) return null;
    const to = target.layerOrigin(L);
    if (!to) return null;
    const how = rebasedBy(id, owner);
    const from = how === 'layer' ? to : how === 'export' ? target.exportOrigin : target.sourceOrigin(L);
    if (!from) return null;
    const next: WorkOwnership = {
      layerId: L,
      frame: target.hasProjectFrame ? 'project' : 'source-local',
      ...(owner.inferred ? { inferred: true } : {}),
    };
    return { d: [from[0] - to[0], from[1] - to[1], from[2] - to[2]], owner: next };
  };
  return {
    measurements: measurements.map((m) => {
      const p = plan(m.id, m.owner);
      return p ? { ...shiftMeasurement(m, p.d, upAxis), owner: p.owner } : m;
    }),
    annotations: annotations.map((a) => {
      const p = plan(a.id, a.owner);
      return p ? { ...shiftAnnotation(a, p.d), owner: p.owner } : a;
    }),
  };
}
