/**
 * CrsService.ts
 *
 * The CRS service boundary — one place every consumer asks "what CRS
 * is the active scan in?" Before this module, CRS state was spread
 * across four orthogonal seams:
 *
 *   - a per-load signal resolver that was never wired in (removed).
 *   - `CrsRegistry` carried the well-known EPSG catalogue.
 *   - `CrsOverrideStore` persisted user choices.
 *   - `main.ts` glued them via `resolveCloudCrs` + a `_currentResolvedCrs`
 *     module cache the inspector / measurement / point inspector each
 *     reached for through different channels.
 *
 * The service unifies that:
 *
 *   - Owns the per-scan `ResolvedCrs` state.
 *   - Combines detection + override + registry into one entry point.
 *   - Surfaces the validation verdict (`canDisplayMetric`,
 *     `canSaveMeasurement`).
 *   - Forwards UTM helpers so callers don't reach across modules.
 *   - Pub/sub for listeners that need to react to a CRS swap (the
 *     measurement HUD's CRS badge, the inspector's override panel,
 *     the point inspector's coordinate context).
 *
 * Pure-data shape, no DOM. The override store IS browser-dependent;
 * the service injects it as a port so tests can swap a fake.
 */

import type {
  CrsKind,
  CrsSource,
  ResolvedCrs,
} from './CoordinateTypes';
import {
  isEpsgCodeInRange,
  resolvedFromCrsInfo,
  unknownCrs,
} from './CoordinateTypes';
import { cloudFileOf, fileDigestFailed, knownSourceSha256, settledFileSha256, sourceDigestFailed } from '../io/sourceFiles';
import { metresPerLinearUnit, unitKeyContradictionNote, type CrsInfo, type CrsLinearUnit } from '../io/crs';
import { epsgCrsKind, type EpsgCrsKind } from '../convert/epsg';
import {
  validateCrsForMeasurement,
  type CrsValidationResult,
} from './CrsValidation';
import { withMercatorScale } from './mercatorScale';
import { spatialContextFrom, type SpatialContext } from './SpatialContext';
import {
  latLonToUtm,
  utmZoneFor,
  type UtmGridPoint,
} from './UtmConverter';
import { getCrsEntry, resolveHorizontalDatum } from './CrsRegistry';
import {
  clearOverride as defaultClearOverride,
  getOverride as defaultGetOverride,
  isLocalLinearUnit,
  keyForDataset,
  LOCAL_UNIT_NAMES,
  setOverride as defaultSetOverride,
  snapshotOverrides,
  type CrsOverride,
  type LocalLinearUnit,
} from './CrsOverrideStore';

/** The port the service uses to read + write user overrides. */
export interface CrsOverridePort {
  readonly get: (datasetKey: string) => CrsOverride | undefined;
  /** `false` when the record could not be written; any other return is read as written. */
  readonly set: (
    datasetKey: string,
    override: Omit<CrsOverride, 'updatedAt'>,
  ) => unknown;
  /** `false` when the record could not be deleted; any other return is read as deleted. */
  readonly clear: (datasetKey: string) => unknown;
  /**
   * Every stored key, when the port can list them. Used only to tell whether a
   * record stored under a whole-file SHA-256 could still apply to a source
   * whose digest is not known yet. A port without it is read as "maybe".
   */
  readonly keys?: () => readonly string[];
}

/** The browser-backed default port — uses the persistent localStorage store. */
export const DEFAULT_CRS_OVERRIDE_PORT: CrsOverridePort = {
  get: defaultGetOverride,
  set: defaultSetOverride,
  clear: defaultClearOverride,
  keys: () => snapshotOverrides().map((e) => e.datasetKey),
};

/**
 * What a stored override waits on its source digest to do: write a record, or
 * delete one. `seq` orders it against every other write the service makes, so
 * an older intent that settles late never replaces a newer one.
 */
type PendingSourceWrite = (
  | { readonly kind: 'set'; readonly record: Omit<CrsOverride, 'updatedAt'> }
  | { readonly kind: 'clear' }
) & { readonly seq?: number };

/**
 * Whether a local layer's source file has been identified, for matching a
 * correction stored under its whole-file SHA-256: `pending` while the digest
 * is computed, `verified` once known, `failed` when it could not be computed,
 * `confirmed` when the user accepted the header CRS without it.
 */
export type LayerIdentityState = 'pending' | 'verified' | 'failed' | 'confirmed';

/** Where the active layer's own override is kept. See {@link CrsService.overrideSaveState}. */
export type OverrideSaveState = 'saved' | 'pending' | 'session' | 'unsaved';

/** A loaded static layer, as the per-layer resolve reads it. */
export interface LayerCrsInput {
  readonly name: string;
  readonly metadata?: { readonly crs?: CrsInfo | null } | null;
}

/**
 * The resolved CRS of one loaded layer: its own bound override, else a record
 * stored under its whole-file SHA-256, else its declaration. The one per-layer
 * resolve Layer Health, the terrain run and export checks and Compare share.
 */
export function resolveLayerCrs(crs: Pick<CrsService, 'resolveFor'>, cloud: LayerCrsInput): ResolvedCrs {
  return crs.resolveFor({
    name: cloud.name,
    detected: cloud.metadata?.crs ?? undefined,
    source: 'las-vlr',
    identity: datasetIdentity(cloud as Parameters<typeof datasetIdentity>[0]),
  });
}

/** A subscriber called whenever the service's current CRS changes. */
export type CrsListener = (crs: ResolvedCrs | null) => void;

/**
 * Inputs to `resolveForScan` — everything the service needs to combine
 * a per-load `CrsInfo` with an existing override and emit a single
 * `ResolvedCrs`.
 */
/**
 * Relative difference between two spans, or null when either is unusable.
 *
 * A non-positive or non-finite value is NOT a small measurement — it is a
 * degenerate one (bounds not computed yet, an empty buffer, a flat axis), and
 * comparing it against a real span would read as total disagreement and discard
 * a choice the user legitimately made. Unusable means "cannot tell".
 */
function spanRelDiff(a: number, b: number): number | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a <= 0 || b <= 0) return null;
  return Math.abs(a - b) / Math.max(a, b);
}

/**
 * Whether a remembered override's dataset and the one being opened positively
 * DISAGREE on point count or bounds spans.
 *
 * Only ever returns false on POSITIVE disagreement: if either side recorded no
 * identity, this cannot tell them apart and says so by returning true. That is
 * not a verified match — {@link classifyOverrideMatch} additionally requires
 * the source position before an override is applied.
 *
 * The tolerances mirror `matchSessionToScan`, which fingerprints a scan on the
 * same two facts for the same reason: 1% on each bounds span, 0.5% on the point
 * count. Both are far wider than float noise and far tighter than the gap
 * between two genuinely different surveys.
 */
export function sameDataset(
  stored: { readonly pointCount?: number; readonly extent?: readonly [number, number, number] } | undefined,
  loaded: { readonly pointCount?: number; readonly extent?: readonly [number, number, number] } | undefined,
): boolean {
  if (!stored || !loaded) return true;
  if (stored.pointCount !== undefined && loaded.pointCount !== undefined) {
    const d = spanRelDiff(stored.pointCount, loaded.pointCount);
    if (d !== null && d > 0.005) return false;
  }
  if (stored.extent && loaded.extent) {
    for (let i = 0; i < 3; i++) {
      const d = spanRelDiff(stored.extent[i], loaded.extent[i]);
      if (d !== null && d > 0.01) return false;
    }
  }
  return true;
}

/** Round an absolute coordinate to 1 mm, so float noise is not a difference. */
function roundMm(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * A scan's identity for override matching: its source point total, the x/y/z
 * spans of its bounds, and the absolute bounds minimum in the source frame
 * (local bounds minimum plus the source/render origin, rounded to 1 mm).
 * Structural, so any object carrying these fields works. Returns undefined when
 * no fact is available.
 *
 * The position is what tells two same-shaped files apart: spans and count
 * survive any translation, so a survey and a copy shifted 100 km matched on
 * everything recorded before it.
 */
export function datasetIdentity(cloud: {
  readonly declaredPointCount?: number;
  readonly sourceDeclaredPointCount?: number;
  readonly pointCount?: number;
  readonly bounds?: () => { readonly min: readonly number[]; readonly max: readonly number[] };
  /** Static clouds: the frame `bounds()` is relative to. */
  readonly sourceOrigin?: readonly number[];
  readonly origin?: readonly number[];
  // A STREAMING source states the same facts in its own shape: a declared
  // source total, bounds as one flat [minX,minY,minZ,maxX,maxY,maxZ] in render
  // space, and the render origin they are relative to.
  readonly sourcePointCount?: number | null;
  readonly dataBounds?: () => readonly number[] | null | undefined;
  readonly localBounds?: () => readonly number[] | null | undefined;
  readonly renderOrigin?: readonly number[];
  /** A content digest of the source, when the caller already holds one. */
  readonly sourceDigest?: string | null;
  /** The catalogue item a stream was opened from, when it was picked from one. */
  readonly catalogItem?: CatalogItemIdentity | null;
} | null | undefined): DatasetIdentity | undefined {
  if (!cloud) return undefined;
  const pointCount = cloud.sourceDeclaredPointCount
    ?? cloud.declaredPointCount
    ?? cloud.sourcePointCount
    ?? cloud.pointCount
    ?? undefined;
  let extent: [number, number, number] | undefined;
  let localMin: readonly number[] | undefined;
  try {
    const b = cloud.bounds?.();
    if (b) {
      extent = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
      localMin = b.min;
    } else {
      // Prefer the tight data bounds; the octree cube is a last resort.
      const f = (cloud.dataBounds ?? cloud.localBounds)?.();
      if (f && f.length >= 6) {
        extent = [f[3] - f[0], f[4] - f[1], f[5] - f[2]];
        localMin = [f[0], f[1], f[2]];
      }
    }
  } catch {
    extent = undefined;
    localMin = undefined;
  }
  const o = cloud.sourceOrigin ?? cloud.origin ?? cloud.renderOrigin ?? [0, 0, 0];
  let min: [number, number, number] | undefined;
  if (localMin) {
    const m = [0, 1, 2].map((i) => roundMm((o[i] ?? 0) + localMin[i]));
    if (m.every(Number.isFinite)) min = [m[0], m[1], m[2]];
  }
  const digest = cloud.sourceDigest ?? undefined;
  const item = cloud.catalogItem ?? undefined;
  const localFile = cloudFileOf(cloud) !== undefined;
  const sha256 = localFile ? knownSourceSha256(cloud) ?? undefined : undefined;
  if (pointCount === undefined && !extent && !digest && !item && !localFile) return undefined;
  const identity: DatasetIdentity = {
    ...(pointCount !== undefined ? { pointCount } : {}),
    ...(extent ? { extent } : {}),
    ...(min ? { min } : {}),
    ...(digest ? { digest } : {}),
    ...(item ? { catalogItem: { id: item.id, bbox: [item.bbox[0], item.bbox[1], item.bbox[2], item.bbox[3]] as const } } : {}),
    ...(sha256 ? { sha256 } : {}),
  };
  // The layer itself, for binding an override to it in memory. Not enumerable,
  // so it is never stored or compared as part of the identity.
  if (localFile) Object.defineProperty(identity, 'layer', { value: cloud, enumerable: false });
  return identity;
}

/** The identity facts that are written into a stored override record. */
function storableIdentity(identity: DatasetIdentity | undefined): DatasetIdentity | undefined {
  if (!identity) return undefined;
  const { sha256: _sha, layer: _layer, ...rest } = identity;
  return rest;
}

/** The store key of a local source's whole-file SHA-256. */
export function keyForSourceSha256(sha256: string): string {
  return `sha256:${sha256.toLowerCase()}`;
}

/** A catalogue item a source was opened from: its id and WGS84 bbox. */
export interface CatalogItemIdentity {
  readonly id: string;
  readonly bbox: readonly [number, number, number, number];
}

/** The facts a dataset is identified by. See {@link datasetIdentity}. */
export interface DatasetIdentity {
  readonly pointCount?: number;
  readonly extent?: readonly [number, number, number];
  /** Absolute bounds minimum in the source frame, rounded to 1 mm. */
  readonly min?: readonly [number, number, number];
  /**
   * Content fingerprint of the source, when available. Names its scheme
   * (`olvsrc1-file:...`, see `io/sourceFingerprint.ts`); two digests are
   * compared only when their schemes match.
   */
  readonly digest?: string;
  /** The catalogue item the source was opened from, when it was picked from one. */
  readonly catalogItem?: CatalogItemIdentity;
  /**
   * The whole-file SHA-256 of a local source, once it has been computed. The
   * only fact that lets a remembered override be applied to a local file.
   */
  readonly sha256?: string;
  /**
   * The loaded layer (a local source held as a File), set non-enumerable by
   * {@link datasetIdentity}. A user override is bound to it in memory, so it
   * never reaches another layer, even one with the same name.
   */
  readonly layer?: object;
}

/** The scheme a digest names (the part before ':'), or '' when it names none. */
function digestScheme(d: string): string {
  const i = d.indexOf(':');
  return i < 0 ? '' : d.slice(0, i);
}

/** Two digests taken the same way, so that comparing them means something. */
function comparableDigests(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && digestScheme(a) === digestScheme(b);
}

function sameBbox(a: readonly number[], b: readonly number[]): boolean {
  // The stored side comes from localStorage, so its shape is not trusted.
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-9);
}

/** Version of the identity a new override records. 2 = includes `min`. */
export const OVERRIDE_IDENTITY_VERSION = 2;

/**
 * How a remembered override relates to the dataset being opened.
 *
 * - `verified`: every strong fact agrees (declaration, spans, absolute
 *   position, and the count where both state one; or an equal content
 *   digest). Applied as user-confirmed.
 * - `candidate`: nothing positively disagrees on name, declaration, count or
 *   spans, but the position differs or a fact is missing (including every
 *   legacy record). Offered as a suggestion, never applied silently.
 * - `catalogue`: a catalogue record (see {@link isCatalogueRecord}) for the
 *   item the source was opened from, and the source declares no CRS of its
 *   own. Applied as catalogue metadata, not as user-confirmed.
 * - `different`: a positive disagreement on declaration, count, spans or
 *   digest, or a catalogue record for a source that declares its own CRS (the
 *   file's declaration wins). Neither applied nor suggested.
 */
export type OverrideMatch =
  | { readonly kind: 'verified' }
  | { readonly kind: 'catalogue' }
  | { readonly kind: 'candidate'; readonly reason: OverrideSuggestionReason }
  | { readonly kind: 'different' };

/** Why a remembered override was only suggested. */
export type OverrideSuggestionReason = 'legacy' | 'identity-missing' | 'position-differs';

/** A remembered override offered for, but not applied to, the active scan. */
export interface OverrideSuggestion {
  readonly datasetKey: string;
  readonly epsg: number | null;
  /** The kinds `setOverride` can re-apply; any other stored kind is not offered. */
  readonly kind: 'projected' | 'geographic' | 'local';
  /** The unit of a remembered local choice, when it declared one. */
  readonly localUnit?: LocalLinearUnit;
  readonly reason: OverrideSuggestionReason;
}

/**
 * Whether a stored record was written for a catalogue pick rather than chosen
 * by the user. A pick is recorded before the file is opened, so it never
 * observed a declaration; records written before `catalogue` existed are
 * recognised by exactly that shape.
 */
export function isCatalogueRecord(override: CrsOverride): boolean {
  if (typeof override.catalogue === 'string') return true;
  return !!override.identity?.catalogItem && override.detectedEpsgObserved !== true;
}

/**
 * Classify a stored override against the dataset being opened. Pure.
 */
export function classifyOverrideMatch(
  override: CrsOverride,
  detected: CrsInfo | undefined,
  loaded: DatasetIdentity | undefined,
): OverrideMatch {
  // A catalogue record is metadata about the item, not a correction the user
  // made: it never replaces a CRS the source declares itself, whether the two
  // EPSGs agree (nothing to add) or not (the file wins).
  const catalogue = isCatalogueRecord(override);
  if (catalogue && detected) return { kind: 'different' };
  const observed = override.detectedEpsgObserved === true;
  // Declaration: a record that observed it must agree exactly (including "both
  // declared nothing"); a legacy record disagrees only when both sides state one.
  const declarationDiffers = observed
    ? override.detectedEpsg !== detected?.epsg
    : (override.detectedEpsg !== undefined
      && detected?.epsg !== undefined
      && override.detectedEpsg !== detected.epsg);
  if (declarationDiffers) return { kind: 'different' };
  const stored = override.identity;
  const digestsComparable = comparableDigests(stored?.digest, loaded?.digest);
  if (digestsComparable && stored?.digest !== loaded?.digest) return { kind: 'different' };
  if (!sameDataset(stored, loaded)) return { kind: 'different' };

  // A record made for a catalogue item (a Planetary Computer pick, written
  // before the file was opened, so it holds no declaration or position) belongs
  // to a source opened from that item. Another item is a different source; a
  // source not opened from the catalogue cannot be confirmed either way.
  const item = stored?.catalogItem;
  if (item && override.identityVersion === OVERRIDE_IDENTITY_VERSION) {
    const other = loaded?.catalogItem;
    if (!other) return { kind: 'candidate', reason: 'identity-missing' };
    if (other.id !== item.id || !sameBbox(other.bbox, item.bbox)) return { kind: 'different' };
    return catalogue ? { kind: 'catalogue' } : { kind: 'verified' };
  }

  const legacy = override.identityVersion !== OVERRIDE_IDENTITY_VERSION || !observed;
  if (legacy) return { kind: 'candidate', reason: 'legacy' };
  if (digestsComparable) return { kind: 'verified' };
  // Position and spans are required on both sides. The point count is compared
  // whenever both sides state it (above) but is not required: a stream may not
  // know its total yet, and the count is translation-invariant anyway.
  if (!stored || !loaded || !stored.extent || !loaded.extent || !stored.min || !loaded.min) {
    return { kind: 'candidate', reason: 'identity-missing' };
  }
  for (let i = 0; i < 3; i++) {
    const span = stored.extent[i];
    const tol = Math.max(Number.isFinite(span) && span > 0 ? span * 0.01 : 0, 0.01);
    if (!(Math.abs(stored.min[i] - loaded.min[i]) <= tol)) {
      return { kind: 'candidate', reason: 'position-differs' };
    }
  }
  return { kind: 'verified' };
}

export interface ResolveForScanInput {
  /**
   * Display name of the loaded scan. Used to compute the override-
   * store key — case-insensitive, whitespace-trimmed, truncated.
   */
  readonly name: string;
  /** Detected CRS from the LAS/COPC/EPT loader, or `undefined`. */
  readonly detected: CrsInfo | undefined;
  /** Where the detection came from — drives the source label. */
  readonly source: CrsSource;
  /**
   * The scan's own size, shape and position, for telling two same-named
   * datasets apart before a remembered override is applied to the wrong one.
   * Without it a remembered override cannot be verified, so it is not applied
   * (the active scan gets it as a suggestion instead).
   */
  readonly identity?: DatasetIdentity;
  /** Part of the file's header records could not be read, so `detected` may be missing or incomplete. */
  readonly recordsNotRead?: boolean;
}

/**
 * The CRS service. One instance per Viewer / per session is plenty;
 * the service owns no DOM and no module-level state beyond the port.
 *
 * Listeners receive `null` when the active scan closes and a fresh
 * `ResolvedCrs` after every successful resolve / override change.
 */
/**
 * Structural equality of two resolved CRS records. Plain data only (strings,
 * numbers, booleans, optional fields), compared key by key so that an
 * `undefined` field and an absent one read the same. Any differing fact,
 * including `source` and `userConfirmed`, is a different frame: the metric
 * claims a frame permits depend on them.
 */
export function sameResolvedCrs(a: ResolvedCrs, b: ResolvedCrs): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const va = (a as unknown as Record<string, unknown>)[k];
    const vb = (b as unknown as Record<string, unknown>)[k];
    if (va === vb) continue;
    if (va == null && vb == null) continue;
    if (typeof va === 'number' && typeof vb === 'number' && Number.isNaN(va) && Number.isNaN(vb)) continue;
    return false;
  }
  return true;
}

/**
 * The linear unit of an override code that neither the file nor the registry
 * describes, read from the EPSG code itself (`epsgCrsKind`: the built-in proj4
 * definitions, then the shipped EPSG tables). Or, when the code names a
 * different kind of CRS than the override claims, that kind.
 *
 * A projected code is in metres, international feet or US survey feet as the
 * code defines; any other unit, or a code the tables do not hold, is
 * 'unknown' with the placeholder factor 1, so `isLinearUnitKnown` is false and
 * metric claims are withheld. A geographic override is angular: 'unknown'.
 * A geocentric, compound, vertical or engineering code is never a projected
 * or geographic CRS.
 */
function overrideCodeUnit(
  epsg: number,
  kind: CrsKind,
): { readonly linearUnit: CrsLinearUnit; readonly linearUnitToMetres: number } | { readonly contradicts: EpsgCrsKind } {
  const code = epsgCrsKind(epsg);
  const horizontal = code.kind === 'projected' || code.kind === 'geographic';
  if (code.kind !== 'unknown' && (!horizontal || code.kind !== kind)) return { contradicts: code.kind };
  if (kind !== 'projected') return { linearUnit: 'unknown', linearUnitToMetres: 1 };
  switch (code.unit) {
    case 'metre':
    case 'foot':
    case 'us-survey-foot':
      return { linearUnit: code.unit, linearUnitToMetres: metresPerLinearUnit(code.unit) };
    default: return { linearUnit: 'unknown', linearUnitToMetres: 1 };
  }
}

/** A resolved kind named as the EPSG tables name it: a local frame is an engineering CRS. */
function epsgKindOf(kind: CrsKind): EpsgCrsKind {
  return kind === 'local' ? 'engineering' : kind;
}

/** The indefinite article before a kind's name. */
function articleFor(kind: EpsgCrsKind): 'a' | 'an' {
  return kind === 'engineering' || kind === 'unknown' ? 'an' : 'a';
}

/** What makes two suggestions the same offer: the record's key and the CRS it names. */
function suggestionKey(s: OverrideSuggestion): string {
  return `${s.datasetKey}|${s.kind}|${s.epsg}|${s.localUnit ?? ''}`;
}

export class CrsService {
  private readonly _port: CrsOverridePort;
  private readonly _listeners: Set<CrsListener> = new Set();
  private _currentDatasetKey: string | undefined = undefined;
  private _current: ResolvedCrs | null = null;
  /**
   * The active scan's {@link SpatialContext}, built ONCE per CRS and handed to
   * every consumer that needs a unit, datum, axis or metric permission.
   * Invalidated (not recomputed) on each CRS change, so a swap is still O(1)
   * and the rebuild happens on the next read.
   */
  private _context: SpatialContext | null = null;
  /**
   * The active scan's identity as last resolved, so applying an override
   * records WHICH dataset the choice was made for without every caller having
   * to pass it again.
   */
  private _currentIdentity: DatasetIdentity | undefined;
  /** The active scan's detection, for applying an accepted suggestion. */
  private _currentDetected: CrsInfo | undefined;
  private _currentSource: CrsSource = 'las-vlr';
  private _currentRecordsNotRead = false;
  /** A remembered override offered for the active scan but not applied. */
  private _suggestion: OverrideSuggestion | null = null;
  /**
   * Suggestions the user dismissed, per loaded layer, so re-resolving the same
   * layer (its digest settling, a layer switch) does not offer them again. A
   * new layer, or a different suggestion, is offered as before.
   */
  private readonly _dismissed = new WeakMap<object, Set<string>>();
  /**
   * Overrides applied for this app session only, never written to the port.
   * A session file supplies one without the user having chosen it in this app,
   * so it must not outlive the app or reach the next open of the scan until the
   * user keeps it. Read before the persisted record for the same dataset.
   */
  private readonly _sessionOverrides = new Map<string, CrsOverride>();
  /**
   * Overrides bound to a loaded local layer, set the moment the user picks one.
   * `null` records "use detected" for that layer. Read before any stored record,
   * and only for that layer: another layer with the same name never sees it.
   */
  private readonly _layerOverrides = new WeakMap<object, CrsOverride | null>();
  /**
   * Layers whose override is waiting for the source's whole-file SHA-256 before
   * it can be written to the persistent store. See {@link flushPendingOverrides}.
   */
  private readonly _pendingPersist = new WeakMap<object, PendingSourceWrite>();
  /** The layers with a pending write, held weakly so a closed layer is released. */
  private readonly _pendingRefs = new Set<WeakRef<object>>();
  /** Layers whose override the user applied for this app session only. */
  private readonly _sessionLayers = new WeakSet<object>();
  /** Layers whose last write or delete in the persistent store failed (storage full or disabled). */
  private readonly _unsavedLayers = new WeakSet<object>();
  /**
   * Pending writes of layers that were closed before their digest settled,
   * keyed by the source File (not the cloud, so the points are released). The
   * write completes when that File's digest settles and is dropped if it fails.
   */
  private readonly _orphanWrites = new Map<File, PendingSourceWrite>();
  /** Layers whose header CRS the user confirmed after their digest failed. */
  private readonly _confirmedLayers = new WeakSet<object>();
  /** Order of every write to a SHA-keyed record. */
  private _writeSeq = 0;
  /** The `seq` of the last write made to each SHA-keyed record. */
  private readonly _lastWriteSeq = new Map<string, number>();

  constructor(port: CrsOverridePort = DEFAULT_CRS_OVERRIDE_PORT) {
    this._port = port;
  }

  /**
   * The current ResolvedCrs, or `null` when no scan is open. It is the active
   * loaded scan's while one is open, and a stream's when the stream is the
   * whole scene (see `crsCoordinator.refreshCrsForStreamingCloud`).
   */
  current(): ResolvedCrs | null {
    return this._current;
  }

  /**
   * The active scan's spatial context — the single object every metric- and
   * coordinate-bearing consumer reads instead of re-deriving unit, datum, axis
   * and metric permission from the `ResolvedCrs` itself.
   *
   * This is THE application boundary where the context is built. Build it here
   * and pass it down; a leaf that calls `spatialContextFrom` while its caller
   * already holds a context has re-opened the divergence this replaces.
   *
   * Never `null`: with no scan open the context resolves to the explicit
   * unknown frame, whose `metricClaimsPermitted` is `false`, so a consumer that
   * reads it before a scan loads fails closed instead of dereferencing null.
   *
   * Memoised on the resolved CRS, so repeated reads inside one frame return the
   * same object and cannot disagree with each other.
   */
  context(): SpatialContext {
    this._context ??= spatialContextFrom(this._current);
    return this._context;
  }

  /**
   * The context of a CRS resolved for another scan ({@link resolveFor}). Built
   * on every call, so a caller that reads it often keeps it.
   */
  contextOf(resolved: ResolvedCrs): SpatialContext {
    return spatialContextFrom(resolved);
  }

  /** The dataset key the active scan resolves against, or `undefined`. */
  currentDatasetKey(): string | undefined {
    return this._currentDatasetKey;
  }

  /**
   * Resolve a CRS for a freshly-loaded scan. Combines the detector's
   * signal with any persisted user override, lands on a single
   * ResolvedCrs, caches it, and broadcasts to listeners. Returns the
   * same ResolvedCrs for the caller's convenience.
   */
  resolveForScan(input: ResolveForScanInput): ResolvedCrs {
    this._currentDatasetKey = keyForDataset(input.name);
    this._currentIdentity = input.identity;
    this._currentDetected = input.detected;
    this._currentSource = input.source;
    this._currentRecordsNotRead = input.recordsNotRead === true;
    const { resolved, suggestion } = this._resolveWithMatch(input);
    const layer = input.identity?.layer;
    this._suggestion = suggestion && layer && this._dismissed.get(layer)?.has(suggestionKey(suggestion)) ? null : suggestion;
    this._setCurrent(resolved);
    return resolved;
  }

  /**
   * A remembered override for a file with the active scan's name that could not
   * be verified as belonging to this file (legacy record, missing facts, or a
   * different position), or `null`. It was NOT applied; the UI offers it.
   */
  overrideSuggestion(): OverrideSuggestion | null {
    return this._suggestion;
  }

  /**
   * Apply the pending suggestion to the active scan as the user's own choice:
   * re-records the override against this scan's identity, so the next reopen
   * of the same source verifies and applies it. Returns the new CRS, or `null`
   * when there is no suggestion.
   */
  acceptOverrideSuggestion(): ResolvedCrs | null {
    const s = this._suggestion;
    if (!s || s.datasetKey !== this._currentDatasetKey) return null;
    return this.setOverride({
      override: { epsg: s.epsg, kind: s.kind, ...(s.localUnit ? { localUnit: s.localUnit } : {}) },
      detected: this._currentDetected,
      source: this._currentSource,
    });
  }

  /** Drop the pending suggestion without applying it; the same layer is not offered it again. */
  dismissOverrideSuggestion(): void {
    const s = this._suggestion;
    const layer = this._currentIdentity?.layer;
    if (s && layer) {
      const set = this._dismissed.get(layer) ?? new Set<string>();
      this._dismissed.set(layer, set.add(suggestionKey(s)));
    }
    this._suggestion = null;
  }

  /**
   * Resolve the authoritative CRS for ANY cloud — combining its detected CRS
   * with any persisted override — WITHOUT making it the active scan or touching
   * listeners. This is THE primitive every non-active consumer must use so it
   * sees the same resolved CRS the Inspector shows instead of reaching for raw
   * `cloud.metadata.crs`: epoch A/B comparison, each project layer, conversion,
   * and every export seam. `resolveForScan` is this plus "make it current".
   *
   * Pure w.r.t. service state (reads the override port only), so it is safe to
   * call for several clouds in one frame — the single-active-scan `current()`
   * cache cannot represent more than one cloud, which is exactly why the
   * multi-cloud consumers needed this.
   */
  resolveFor(input: ResolveForScanInput): ResolvedCrs {
    return this._resolve(input);
  }

  private _resolve(input: ResolveForScanInput): ResolvedCrs {
    return this._resolveWithMatch(input).resolved;
  }

  /**
   * An override belongs to the file it was made for. The key is the dataset
   * NAME, so `site-a/points.laz` and an unrelated `site-b/points.laz` collide.
   * Only a verified match (see {@link classifyOverrideMatch}) is applied; a
   * candidate is returned as a suggestion and the file resolves from its own
   * declaration, so a remembered choice never silently replaces another
   * source's CRS.
   */
  private _resolveWithMatch(input: ResolveForScanInput): {
    readonly resolved: ResolvedCrs;
    readonly suggestion: OverrideSuggestion | null;
  } {
    const datasetKey = keyForDataset(input.name);
    const layer = input.identity?.layer;
    if (layer && this._layerOverrides.has(layer)) {
      const bound = this._layerOverrides.get(layer);
      const resolved = bound
        ? this._fromOverride(bound, input.detected)
        : resolvedFromCrsInfo(input.detected, input.source) ?? unknownCrs();
      return { resolved: this._resolveDatum(resolved, input.identity), suggestion: null };
    }
    // A local source: only an exact whole-file SHA-256 match applies a stored
    // choice. The sampled fingerprint can be shared by two different files.
    const sha = layer ? input.identity?.sha256 : undefined;
    const exact = sha ? this._port.get(keyForSourceSha256(sha)) : undefined;
    if (exact) {
      return { resolved: this._resolveDatum(this._fromOverride(exact, input.detected), input.identity), suggestion: null };
    }
    const override = layer
      ? this._port.get(datasetKey)
      : this._sessionOverrides.get(datasetKey) ?? this._port.get(datasetKey);
    let match = override ? classifyOverrideMatch(override, input.detected, input.identity) : undefined;
    // A record found by name (or by sampled fingerprint) is at most a suggestion
    // for a local source, never applied without the user's confirmation.
    if (layer && match && (match.kind === 'verified' || match.kind === 'catalogue')) {
      match = { kind: 'candidate', reason: 'legacy' };
    }
    if (override && match?.kind === 'verified') {
      return { resolved: this._resolveDatum(this._fromOverride(override, input.detected), input.identity), suggestion: null };
    }
    if (override && match?.kind === 'catalogue') {
      return { resolved: this._resolveDatum(this._fromCatalogue(override, input.detected), input.identity), suggestion: null };
    }
    const resolved = this._resolveDatum(resolvedFromCrsInfo(input.detected, input.source) ?? unknownCrs(), input.identity);
    // Nothing to offer when the remembered choice is what the file already says.
    const redundant = override?.epsg !== null && override?.epsg === resolved.epsg && override?.kind === resolved.kind;
    const k = override?.kind;
    const suggestion = override && match?.kind === 'candidate' && !redundant
      && (k === 'projected' || k === 'geographic' || k === 'local')
      ? { datasetKey, epsg: override.epsg, kind: k, ...(k === 'local' && override.localUnit ? { localUnit: override.localUnit } : {}), reason: match.reason }
      : null;
    return { resolved, suggestion };
  }

  /**
   * Apply a user override to the active scan. Persists via the
   * configured port, re-resolves immediately, and broadcasts the new
   * CRS to listeners. No-op (returns null) when there's no active scan, or
   * when the EPSG is not a whole number from 1024 to 99999.
   *
   * `kind === 'detected'` is the "use detected" command — clear the persisted
   * override and fall back to whatever the loader supplied. It is DISTINCT from
   * `kind === 'local'` (with `epsg: null`), which persists a genuine
   * local-coordinates override; the two used to collide on the same
   * `{ epsg: null, kind: 'local' }` value, so "Local coordinates" silently
   * restored the detected CRS instead of pinning local (C3).
   */
  setOverride(args: {
    readonly override: {
      readonly epsg: number | null;
      readonly kind: 'projected' | 'geographic' | 'local' | 'detected';
      /** With `kind: 'local'`: the unit the user declared. Any other value is ignored. */
      readonly localUnit?: LocalLinearUnit;
    };
    /**
     * The detected CRS for the active dataset, so the service can
     * re-resolve cleanly when the user picks "use detected".
     */
    readonly detected: CrsInfo | undefined;
    /** Source the loader assigned to the detected CRS. */
    readonly source: CrsSource;
    /**
     * `false` applies the override for this app session only and writes nothing
     * to the persistent store: used for a CRS a session file carries, which the
     * user has not chosen here. Defaults to `true`, the user's own choice.
     */
    readonly persist?: boolean;
    /**
     * The open scan the override is for, when several are open. One that is
     * not the active scan is resolved with it from then on, and the active CRS
     * stays. Absent: the active scan.
     */
    readonly target?: { readonly name: string } & NonNullable<Parameters<typeof datasetIdentity>[0]>;
    /**
     * True when the target is a stream. With a loaded scan active, the CRS of the
     * stream places no loaded scan, so the listeners are told and the revision
     * stays.
     */
    readonly streamed?: boolean;
  }): ResolvedCrs | null {
    if (!this._currentDatasetKey) return null;
    const own = args.target ? datasetIdentity(args.target) : this._currentIdentity;
    const key = args.target ? keyForDataset(args.target.name) : this._currentDatasetKey;
    const active = !args.target || (own?.layer ? own.layer === this._currentIdentity?.layer : !this._currentIdentity?.layer && key === this._currentDatasetKey);
    const identity = active ? this._currentIdentity : own;
    const publish = (resolved: ResolvedCrs): ResolvedCrs => {
      if (active) this._setCurrent(resolved); else if (args.streamed) this.announce(); else this.noteLayerFramesChanged();
      return resolved;
    };
    // A code that is not a whole number in the EPSG range names no CRS. Nothing
    // is applied or stored, and the active CRS is left as it was.
    if (args.override.kind !== 'detected' && args.override.epsg !== null && !isEpsgCodeInRange(args.override.epsg)) {
      return null;
    }
    if (active) this._suggestion = null;
    const layer = identity?.layer;
    if (layer) return publish(this._setLayerOverride(layer, identity, args));
    if (args.override.kind === 'detected') {
      this._sessionOverrides.delete(key);
      this._port.clear(key);
      return publish(this._resolveDatum(
        resolvedFromCrsInfo(args.detected, args.source) ?? unknownCrs(), identity,
      ));
    }
    const localUnit = args.override.kind === 'local' && isLocalLinearUnit(args.override.localUnit) ? args.override.localUnit : undefined;
    const record = {
      epsg: args.override.epsg,
      kind: args.override.kind,
      ...(localUnit ? { localUnit } : {}),
      // What this file declared when the choice was made — see resolveForScan.
      // Without it the entry cannot be told apart from one belonging to an
      // unrelated file that happens to share a name.
      detectedEpsg: args.detected?.epsg,
      // Records that the declaration WAS looked at, so a later file declaring
      // something different — or declaring nothing when this one did — is not
      // mistaken for the same dataset.
      detectedEpsgObserved: true,
      ...(identity ? { identity: storableIdentity(identity) } : {}),
      identityVersion: OVERRIDE_IDENTITY_VERSION,
    };
    if (args.persist === false) {
      this._sessionOverrides.set(key, { ...record, updatedAt: Date.now() });
    } else {
      // The user's own choice supersedes anything a session file applied.
      this._sessionOverrides.delete(key);
      this._port.set(key, record);
    }
    const override = this._sessionOverrides.get(key) ?? this._port.get(key);
    if (!override) return active ? this._current : null;
    return publish(this._resolveDatum(this._fromOverride(override, args.detected), identity));
  }

  /**
   * Set or clear the override of a loaded local layer and return its resolved
   * CRS: bound to the layer at once, and persisted under the source's whole-file
   * SHA-256 (now, or when the digest settles). Name-keyed records are left
   * alone: they belong to no file in particular and stay suggestions.
   */
  private _setLayerOverride(
    layer: object,
    loaded: DatasetIdentity | undefined,
    args: Parameters<CrsService['setOverride']>[0],
  ): ResolvedCrs {
    const sha = knownSourceSha256(layer) ?? loaded?.sha256;
    const persist = args.persist !== false;
    if (persist) this._sessionLayers.delete(layer); else this._sessionLayers.add(layer);
    this._unsavedLayers.delete(layer);
    if (args.override.kind === 'detected') {
      this._layerOverrides.set(layer, null);
      if (!persist) this._dropPending(layer);
      else if (sha) { this._dropPending(layer); this._noteWrite(layer, this._port.clear(this._stampWrite(keyForSourceSha256(sha)))); }
      // The digest is still being computed: a record stored for these bytes
      // would return on the next open, so its deletion waits for the digest.
      else this._queuePending(layer, { kind: 'clear' });
      return this._resolveDatum(resolvedFromCrsInfo(args.detected, args.source) ?? unknownCrs(), loaded);
    }
    const localUnit = args.override.kind === 'local' && isLocalLinearUnit(args.override.localUnit) ? args.override.localUnit : undefined;
    const identity = storableIdentity(loaded);
    const record: Omit<CrsOverride, 'updatedAt'> = {
      epsg: args.override.epsg,
      kind: args.override.kind,
      ...(localUnit ? { localUnit } : {}),
      detectedEpsg: args.detected?.epsg,
      detectedEpsgObserved: true,
      ...(identity ? { identity: sha ? { ...identity, sha256: sha } : identity } : {}),
      identityVersion: OVERRIDE_IDENTITY_VERSION,
    };
    this._layerOverrides.set(layer, { ...record, updatedAt: Date.now() });
    if (!persist) {
      this._dropPending(layer);
    } else if (sha) {
      this._dropPending(layer);
      this._noteWrite(layer, this._port.set(this._stampWrite(keyForSourceSha256(sha)), record));
    } else {
      this._queuePending(layer, { kind: 'set', record });
    }
    return this._resolveDatum(this._fromOverride({ ...record, updatedAt: Date.now() }, args.detected), loaded);
  }

  /** Hold `write` for `layer` until its digest settles. The last call wins. */
  private _queuePending(layer: object, write: PendingSourceWrite): void {
    if (sourceDigestFailed(layer)) { this._dropPending(layer); return; }
    if (!this._pendingPersist.has(layer)) this._pendingRefs.add(new WeakRef(layer));
    this._pendingPersist.set(layer, { ...write, seq: ++this._writeSeq });
  }

  /** Record a write to `key` now, so an older pending write does not replace it. Returns `key`. */
  private _stampWrite(key: string): string {
    this._lastWriteSeq.set(key, ++this._writeSeq);
    return key;
  }

  /**
   * Carry out `write` for the record under `sha`, unless a newer write to the
   * same record was made meanwhile. Returns the store's outcome, or true when
   * it was superseded.
   */
  private _completeWrite(sha: string, write: PendingSourceWrite): unknown {
    const key = keyForSourceSha256(sha);
    if ((this._lastWriteSeq.get(key) ?? 0) > (write.seq ?? 0)) return true;
    this._lastWriteSeq.set(key, write.seq ?? ++this._writeSeq);
    if (write.kind === 'clear') return this._port.clear(key);
    const { record } = write;
    const identity = record.identity ? { ...record.identity, sha256: sha } : undefined;
    return this._port.set(key, { ...record, ...(identity ? { identity } : {}) });
  }

  private _dropPending(layer: object): void {
    this._pendingPersist.delete(layer);
    for (const ref of this._pendingRefs) {
      const held = ref.deref();
      if (held === undefined || held === layer) this._pendingRefs.delete(ref);
    }
  }

  /**
   * Write or delete every stored override still waiting for its source's
   * whole-file SHA-256 whose digest is now known, and drop the ones whose
   * digest could not be computed (they stay for this session only). Call when
   * a source digest settles or fails.
   */
  flushPendingOverrides(): void {
    for (const ref of [...this._pendingRefs]) {
      const layer = ref.deref();
      const write = layer ? this._pendingPersist.get(layer) : undefined;
      if (!layer || !write) { this._pendingRefs.delete(ref); continue; }
      const sha = knownSourceSha256(layer);
      if (!sha) {
        if (sourceDigestFailed(layer)) this._dropPending(layer);
        continue;
      }
      this._dropPending(layer);
      this._noteWrite(layer, this._completeWrite(sha, write));
    }
    // Writes of closed layers: the layer is gone, so the outcome has no panel to show.
    for (const [file, write] of [...this._orphanWrites]) {
      const sha = settledFileSha256(file);
      if (sha) { this._orphanWrites.delete(file); this._completeWrite(sha, write); }
      else if (fileDigestFailed(file)) this._orphanWrites.delete(file);
    }
  }

  /** Record whether `layer`'s write reached the persistent store. */
  private _noteWrite(layer: object, outcome: unknown): void {
    if (outcome === false) this._unsavedLayers.add(layer); else this._unsavedLayers.delete(layer);
  }

  /**
   * Forget what is held for a closed layer: its bound override, and the layer
   * itself. A write still waiting for the digest (a choice, or a reset to the
   * detected CRS) is kept against the source File and completes once the
   * digest settles, so closing the layer does not lose it.
   */
  forgetLayer(layer: object | null | undefined): void {
    if (!layer) return;
    const write = this._pendingPersist.get(layer);
    const file = cloudFileOf(layer);
    if (write && file && !fileDigestFailed(file)) {
      const held = this._orphanWrites.get(file);
      if (!held || (held.seq ?? 0) < (write.seq ?? 0)) this._orphanWrites.set(file, write);
    }
    this._dropPending(layer);
    this._layerOverrides.delete(layer);
    this._sessionLayers.delete(layer);
    this._unsavedLayers.delete(layer);
    this._confirmedLayers.delete(layer);
  }

  /** How many writes still wait for a digest, closed layers' included. For tests and diagnostics. */
  pendingWriteCount(): number {
    let n = this._orphanWrites.size;
    for (const ref of this._pendingRefs) {
      const layer = ref.deref();
      if (layer && this._pendingPersist.has(layer)) n += 1;
    }
    return n;
  }

  /**
   * Whether a stored correction could still change `layer`'s CRS: a local
   * source whose whole-file digest is not known yet (and has not failed), with
   * no override of its own in this session, while the store holds records
   * keyed by a SHA-256. A combination that reads it waits until it settles.
   */
  correctionPending(layer: object | null | undefined): boolean {
    if (!layer || !cloudFileOf(layer)) return false;
    if (this._layerOverrides.has(layer)) return false;
    // A closed layer's write still waits for its digest: it may be these bytes.
    if (this._orphanWrites.size > 0) return true;
    if (knownSourceSha256(layer) || sourceDigestFailed(layer)) return false;
    return this._shaRecordsStored();
  }

  /** Whether the store may hold a record keyed by a whole-file SHA-256. A port that cannot list keys is read as "maybe". */
  private _shaRecordsStored(): boolean {
    const keys = this._port.keys?.();
    return keys === undefined || keys.some((k) => k.startsWith('sha256:'));
  }

  /**
   * Whether `layer` is a local source whose file could not be identified (its
   * digest failed) while the store holds corrections keyed by a SHA-256, so a
   * correction the user saved for these bytes may not have been applied. Not
   * when the layer has its own override this session, or the user confirmed
   * its header CRS. A combination that reads it is refused until the digest is
   * retried, the header CRS confirmed, or a CRS chosen. Never matched by name.
   */
  correctionUnverified(layer: object | null | undefined): boolean {
    if (!layer || !cloudFileOf(layer)) return false;
    if (this._layerOverrides.has(layer) || this._confirmedLayers.has(layer)) return false;
    if (knownSourceSha256(layer) || !sourceDigestFailed(layer)) return false;
    return this._shaRecordsStored();
  }

  /** How far `layer`'s source file is identified; null for a layer with no local source file. */
  layerIdentityState(layer: object | null | undefined): LayerIdentityState | null {
    if (!layer || !cloudFileOf(layer)) return null;
    if (this._confirmedLayers.has(layer)) return 'confirmed';
    if (knownSourceSha256(layer)) return 'verified';
    return sourceDigestFailed(layer) ? 'failed' : 'pending';
  }

  /**
   * The user confirmed that `layer`'s declared (header) CRS is right although
   * its file could not be identified: it combines with other layers in that
   * CRS for the rest of this session. Only for a layer whose digest failed.
   */
  confirmHeaderCrs(layer: object | null | undefined): void {
    if (layer && cloudFileOf(layer) && sourceDigestFailed(layer) && !knownSourceSha256(layer)) this._confirmedLayers.add(layer);
  }

  /**
   * Where the active layer's own override is kept: `saved` under its whole-file
   * SHA-256, `pending` until that digest is known, `session` when it is applied
   * for this app session only (the digest could not be computed, or the
   * override came from a session file), `unsaved` when the browser refused to
   * write or delete the record (storage full or disabled), for a reset to the
   * detected CRS too. Null with no override on the layer.
   */
  overrideSaveState(): OverrideSaveState | null {
    const layer = this._currentIdentity?.layer;
    if (!layer || !this._layerOverrides.has(layer)) return null;
    if (this._unsavedLayers.has(layer)) return 'unsaved';
    if (!this._layerOverrides.get(layer)) return null;
    if (this._sessionLayers.has(layer) || sourceDigestFailed(layer)) return 'session';
    return knownSourceSha256(layer) && !this._pendingPersist.has(layer) ? 'saved' : 'pending';
  }

  /**
   * A layer other than the active one now resolves to another frame (a stored
   * correction applied once its digest settled). Results computed under the
   * old frames are out of date, so the revision advances and listeners hear it.
   */
  noteLayerFramesChanged(): void {
    this._crsRevision += 1;
    this.announce();
  }

  /**
   * Tell the listeners again, with the CRS and the revision unchanged, when a
   * large file streamed beside the loaded scans opens, closes or gets another
   * CRS, or when a choice of up axis moves no axis. Nothing computed under the
   * current CRS goes out of date.
   */
  announce(): void {
    for (const fn of this._listeners) {
      try { fn(this._current); } catch { /* as in _setCurrent */ }
    }
  }

  /** Whether a persistent override is stored for a local source with this whole-file SHA-256. */
  hasStoredSourceOverride(sha256: string): boolean {
    return this._port.get(keyForSourceSha256(sha256)) !== undefined;
  }

  /** Clear the active scan's CRS state. Used on close. */
  clear(): void {
    if (this._currentDatasetKey) this._sessionOverrides.delete(this._currentDatasetKey);
    this._currentDatasetKey = undefined;
    this._currentIdentity = undefined;
    this._currentDetected = undefined;
    this._currentRecordsNotRead = false;
    this._suggestion = null;
    this._setCurrent(null);
  }

  /** Whether part of the active scan's header records could not be read; see {@link ResolveForScanInput.recordsNotRead}. */
  recordsNotRead(): boolean {
    return this._currentRecordsNotRead;
  }

  /** The validation verdict for the current CRS — `null` when no scan is open. */
  validation(): CrsValidationResult {
    return validateCrsForMeasurement(this._current);
  }

  /**
   * The active scan's resolved horizontal datum (e.g. "NAD83(2011)", "WGS 84"),
   * or undefined when unknown. Single source of truth — consumers read this
   * instead of re-inferring the datum from the CRS name or EPSG ranges.
   */
  horizontalDatum(): string | undefined {
    return this._current?.horizontalDatum;
  }

  /** Compute UTM grid coords for a lat/lon point using the canonical helper. */
  utmFor(lat: number, lon: number, elevation?: number): UtmGridPoint {
    return latLonToUtm(lat, lon, elevation);
  }

  /** Compute the canonical UTM zone for a lat/lon point. */
  utmZoneFor(lat: number, lon: number): { zone: number; hemisphere: 'N' | 'S' } {
    return utmZoneFor(lat, lon);
  }

  /**
   * Compact display label combining EPSG + name for the volume HUD,
   * the inspector card, and the PDF report. Mirrors the formatting
   * the existing `formatCrsLabel` in `mapExportLayout` returns so
   * call sites read consistently across surfaces.
   */
  displayLabel(): string {
    const crs = this._current;
    if (!crs) return 'No scan loaded';
    if (crs.kind === 'local') return 'Local coordinates';
    if (crs.kind === 'unknown') return 'CRS unknown';
    if (typeof crs.epsg === 'number') {
      const entry = getCrsEntry(crs.epsg);
      const label = entry?.label ?? crs.name;
      return `EPSG:${crs.epsg} · ${label}`;
    }
    return crs.name;
  }

  /**
   * Subscribe to CRS change events. Returns an unsubscribe function;
   * call it to detach. The subscriber is fired immediately with the
   * current value so it can paint a one-line caveat on mount without
   * a separate "what is the current state?" call.
   */
  subscribe(listener: CrsListener): () => void {
    this._listeners.add(listener);
    // Defensive fire — the same isolation we apply to broadcasts so a
    // buggy first-fire doesn't poison the rest of the session.
    try {
      listener(this._current);
    } catch {
      // Swallow; the subscriber is registered and will receive future
      // broadcasts. Letting the constructor caller see this throw
      // would skip the unsubscribe registration and leak the listener.
    }
    return () => this._listeners.delete(listener);
  }

  /** Number of active subscribers — used by disposal tests. */
  subscriberCount(): number {
    return this._listeners.size;
  }

  // ── private ────────────────────────────────────────────────────────

  /**
   * Monotonic count of active-CRS changes. Not an identity: it answers only
   * "is this the same frame the result was computed under", which is what a
   * freshness check needs. Starts at 0 and never resets.
   */
  private _crsRevision = 0;

  /** The current spatial-frame revision. See {@link _crsRevision}. */
  crsRevision(): number {
    return this._crsRevision;
  }

  private _setCurrent(next: ResolvedCrs | null): void {
    const prev = this._current;
    this._current = next;
    // Every CHANGE to the active CRS advances the revision. A terrain result is
    // computed under one spatial frame — projected/geographic kind, horizontal
    // and vertical scale, datum — so a result minted at revision N describes a
    // frame that revision N+1 may have replaced. Scan identity alone cannot see
    // that: an override changes the frame without changing the scan.
    //
    // A re-resolution that lands the SAME frame is not a change. This bumped on
    // every call, so opening a second tile of one survey, or re-applying the
    // override already in force, advanced the revision: the freshness stamps
    // then refused the on-screen result as "coordinate system changed", every
    // derived classification was marked frame-invalid and the terrain cache
    // dropped, for a frame that had not moved. Equality is over the whole
    // resolved record, so any fact that differs still counts as a change.
    if (prev !== null && next !== null && sameResolvedCrs(prev, next)) {
      for (const fn of this._listeners) {
        try { fn(next); } catch { /* see below */ }
      }
      return;
    }
    this._crsRevision += 1;
    // Drop the memoised context so the next `context()` read rebuilds from the
    // CRS that just landed. Invalidate rather than recompute: a scan swap that
    // no one asks a spatial question about should not pay for one.
    this._context = null;
    for (const fn of this._listeners) {
      try {
        fn(next);
      } catch {
        // Defensive — a buggy subscriber must not poison the broadcast
        // for the rest. The Inspector / measurement HUD subscribers
        // are expected to be defensive themselves, but we don't trust
        // every future caller to do the right thing.
      }
    }
  }

  /**
   * Translate a `CrsOverride` (from the store) into a ResolvedCrs,
   * borrowing labels from the registry when the EPSG is known and
   * falling back to the detector's VLR labels otherwise.
   */
  private _fromOverride(
    override: CrsOverride,
    detected: CrsInfo | undefined,
  ): ResolvedCrs {
    if (override.kind === 'local' || override.epsg === null) {
      // A unit the user declared for local coordinates converts like any other
      // known unit; without one the frame withholds metric figures.
      const unit = override.kind === 'local' && isLocalLinearUnit(override.localUnit) ? override.localUnit : undefined;
      return {
        kind: 'local',
        name: unit ? LOCAL_UNIT_NAMES[unit] : 'Local coordinates (no CRS)',
        linearUnit: unit ?? 'unknown',
        linearUnitToMetres: unit ? metresPerLinearUnit(unit) : 1,
        source: 'user-override',
        confidence: 'high',
        userConfirmed: true,
      };
    }
    const entry = getCrsEntry(override.epsg);
    const confirmsDetected = detected?.epsg === override.epsg;
    // Vertical component is independent of a HORIZONTAL override: a compound
    // CRS keeps its height datum/unit when the user corrects the horizontal
    // EPSG (and a same-EPSG confirmation must not lose it at all). Preserve the
    // detected vertical fields unconditionally; without this even confirming
    // the detected EPSG stripped valid vertical metadata (the C2 defect). The
    // depth axis is one of them: a horizontal override cannot flip it, and
    // dropping it let depths under an unlisted datum pass as heights.
    const vertical = {
      verticalEpsg: detected?.verticalEpsg,
      ...(detected?.verticalEpsgFromName ? { verticalEpsgFromName: true as const } : {}),
      verticalDatum: detected?.verticalDatum,
      ...(detected?.verticalGeoid ? { verticalGeoid: detected.verticalGeoid } : {}),
      ...(detected?.verticalReferenceConflict ? { verticalReferenceConflict: detected.verticalReferenceConflict } : {}),
      verticalUnitToMetres: detected?.verticalUnitToMetres,
      ...(detected?.verticalLinearUnit !== undefined ? { verticalLinearUnit: detected.verticalLinearUnit } : {}),
      ...(detected?.verticalAxisDown ? { verticalAxisDown: true as const } : {}),
    };
    /** An override this cannot resolve: no kind, unit or code is guessed. */
    const unresolved = (name: string): ResolvedCrs => ({
      kind: 'unknown',
      name,
      linearUnit: 'unknown',
      linearUnitToMetres: 1,
      source: 'user-override',
      confidence: 'low',
      userConfirmed: true,
      ...vertical,
    });
    // A stored record or a catalogue record reaches here without passing
    // `setOverride`, so the EPSG range is checked again. A code outside it
    // names no EPSG CRS, and the code is not carried.
    if (!isEpsgCodeInRange(override.epsg)) {
      return unresolved(`EPSG:${override.epsg} (not an EPSG code from 1024 to 99999)`);
    }
    // A registry entry, or the file's own declaration of this code, naming a
    // different kind than the override is settled by the EPSG table (the one
    // `overrideCodeUnit` reads). A session file or a catalogue record can claim projected for
    // EPSG:4326, which read degrees as metres; a file's GeoKeys can claim
    // projected (GTModelType 1) for the geographic code 4326. When the table
    // names the override's kind, the override resolves with the table's unit
    // and its label says the file's declaration contradicted it. Otherwise it
    // stays unresolved and its label names what disagrees with what.
    // A code the table knows, of another kind than the override, never
    // resolves, even when the file names the same wrong kind: a confirmed
    // "projected 4269" read degrees as metres.
    const tableKind = epsgCrsKind(override.epsg).kind;
    if (tableKind !== 'unknown' && tableKind !== override.kind) {
      return unresolved(`EPSG:${override.epsg} (the code is ${articleFor(tableKind)} ${tableKind} CRS, not ${override.kind})`);
    }
    const detectedKind = confirmsDetected ? resolvedFromCrsInfo(detected, 'user-override')?.kind : undefined;
    const entryDisagrees = entry !== undefined && entry.kind !== override.kind;
    const fileDisagrees = detectedKind !== undefined && detectedKind !== override.kind;
    if (entryDisagrees || fileDisagrees) {
      const tableUnit = (override.kind === 'projected' || override.kind === 'geographic') && tableKind === override.kind
        ? overrideCodeUnit(override.epsg, override.kind)
        : undefined;
      if (tableUnit === undefined || 'contradicts' in tableUnit) {
        // No kind or unit is guessed, and the code is not carried, so no
        // export writes it as the claimed kind.
        const named: EpsgCrsKind = tableKind !== 'unknown' ? tableKind
          : epsgKindOf(fileDisagrees ? detectedKind : entry?.kind ?? 'unknown');
        const who = tableKind !== 'unknown' ? 'the code is' : fileDisagrees ? 'the file declares' : 'the registry lists';
        return unresolved(`EPSG:${override.epsg} (${who} ${articleFor(named)} ${named} CRS, not ${override.kind})`);
      }
      const declared = fileDisagrees
        ? ` (the file declares ${entry ? `EPSG:${override.epsg}` : 'it'} as ${epsgKindOf(detectedKind)}; the code is ${override.kind})`
        : '';
      // A ProjLinearUnitsGeoKey the file carries still counts: the table
      // settles the kind, not which of two contradicting units is right.
      const unitKey = confirmsDetected && override.kind === 'projected' ? detected.projLinearUnitsKey : undefined;
      const keyContradicts = unitKey !== undefined && unitKey !== tableUnit.linearUnit;
      return {
        kind: override.kind,
        name: `${entry?.label ?? `EPSG:${override.epsg}`}${declared}`,
        epsg: override.epsg,
        linearUnit: keyContradicts ? 'unknown' : tableUnit.linearUnit,
        linearUnitToMetres: keyContradicts ? 1 : tableUnit.linearUnitToMetres,
        ...(keyContradicts
          ? { linearUnitNote: unitKeyContradictionNote('ProjLinearUnitsGeoKey (3076) in the file', unitKey, override.epsg, tableUnit.linearUnit) }
          : {}),
        ...(unitKey !== undefined ? { projLinearUnitsKey: unitKey } : {}),
        ...(unitKey !== undefined && detected?.projLinearUnitsKeyMetres ? { projLinearUnitsKeyMetres: detected.projLinearUnitsKeyMetres } : {}),
        // The file's own WKT and datum describe the kind it got wrong, so
        // neither is carried; `_resolveDatum` fills the registry datum.
        source: 'user-override',
        confidence: 'high',
        userConfirmed: true,
        ...vertical,
      };
    }
    // Otherwise the linear unit, in priority order: borrow the detector's when
    // it described this exact EPSG; else read the registry entry's unit (set
    // only for the non-metre entries; otherwise metres for a projected entry
    // and 'unknown' for a geographic one, which is angular); else the kind and
    // unit the EPSG code itself names. That last case is a code from a session
    // file, a catalogue record or an old stored record: the picker offers
    // registry entries only.
    const unit = confirmsDetected
      ? { linearUnit: detected.linearUnit, linearUnitToMetres: detected.linearUnitToMetres }
      : entry
        ? {
          linearUnit: entry.linearUnit ?? (override.kind === 'geographic' ? 'unknown' as const : 'metre' as const),
          linearUnitToMetres: entry.linearUnitToMetres ?? 1,
        }
        : overrideCodeUnit(override.epsg, override.kind);
    if ('contradicts' in unit) {
      // The code names a different kind of CRS than the override claims. No
      // kind or unit is guessed, and the code is not carried, so no export
      // writes it as the claimed kind.
      return unresolved(`EPSG:${override.epsg} (the code is ${articleFor(unit.contradicts)} ${unit.contradicts} CRS, not ${override.kind})`);
    }
    const name =
      detected?.name && confirmsDetected
        ? detected.name
        : (entry?.label ?? `EPSG:${override.epsg}`);
    return {
      kind: override.kind,
      name,
      epsg: override.epsg,
      linearUnit: unit.linearUnit,
      linearUnitToMetres: unit.linearUnitToMetres,
      ...(confirmsDetected && detected.linearUnitByFactor ? { linearUnitByFactor: true as const } : {}),
      ...(confirmsDetected && detected.linearUnitNote ? { linearUnitNote: detected.linearUnitNote } : {}),
      ...(confirmsDetected && detected.projLinearUnitsKey ? { projLinearUnitsKey: detected.projLinearUnitsKey } : {}),
      ...(confirmsDetected && detected.projLinearUnitsKeyMetres ? { projLinearUnitsKeyMetres: detected.projLinearUnitsKeyMetres } : {}),
      ...(confirmsDetected && detected.mercatorScale ? { mercatorScale: detected.mercatorScale } : {}),
      // Horizontal datum: borrow the detector's WKT datum only when it described
      // this exact EPSG (so an override to a DIFFERENT EPSG drops the now-wrong
      // WKT datum); the registry fallback for the chosen EPSG is then applied
      // uniformly by `_resolveDatum`. Mirrors the name / unit precedence above.
      horizontalDatum:
        confirmsDetected ? detected?.horizontalDatum : undefined,
      source: 'user-override',
      confidence: 'high',
      userConfirmed: true,
      // The WKT describes the DETECTED horizontal frame. An override to a
      // different EPSG makes it describe the wrong CRS — carrying it would let
      // `terrain.prj` identify the rejected original while the numbers use the
      // chosen one. Keep it ONLY when the override confirms the detected EPSG;
      // otherwise drop it (same gate as name / unit / datum above). Was
      // unconditional `detected?.wkt` — the C1 contradiction.
      wkt: confirmsDetected ? detected?.wkt : undefined,
      ...vertical,
    };
  }

  /**
   * A catalogue record applied to a source that declares no CRS: the
   * catalogue's EPSG, labelled as the catalogue's assertion and NOT confirmed
   * by the user. An EPSG without WKT is medium confidence, as for a file.
   */
  private _fromCatalogue(override: CrsOverride, detected: CrsInfo | undefined): ResolvedCrs {
    return {
      ...this._fromOverride(override, detected),
      source: 'catalog-tile',
      assertedBy: typeof override.catalogue === 'string' ? override.catalogue : 'catalogue',
      confidence: 'medium',
      userConfirmed: false,
    };
  }

  /**
   * Fill the registry datum fallback so every resolution path ends with ONE
   * consistent horizontal datum (a WKT datum already present is preserved,
   * never downgraded; see {@link resolveHorizontalDatum}), and check the scale
   * of a Mercator grid at the scan's position when the scan has not. Idempotent.
   */
  private _resolveDatum(crs: ResolvedCrs, scan: DatasetIdentity | undefined): ResolvedCrs {
    const datum = resolveHorizontalDatum(crs.horizontalDatum, crs.epsg);
    const out = datum === crs.horizontalDatum ? crs : { ...crs, horizontalDatum: datum };
    const y = scan?.min?.[1];
    const span = scan?.extent?.[1];
    if (out.kind !== 'projected' || (out.mercatorScale ?? 'unchecked') !== 'unchecked' || y === undefined || span === undefined) return out;
    return withMercatorScale(out, y, y + span);
  }
}
