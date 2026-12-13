/**
 * src/geo/CrsOverrideStore.ts
 *
 * User CRS overrides — persistent across sessions, keyed by the
 * dataset name. When a user opens "east-levee.copc.laz" and confirms
 * its CRS as EPSG:32612, that choice survives a page refresh and
 * persists into the next session.
 *
 * Storage is `localStorage` only. The override is a small JSON object
 * (~40 bytes per entry); the store caps the active entry count at
 * `MAX_ENTRIES` so a user who opens hundreds of distinct scans
 * doesn't grow localStorage unboundedly — oldest entries are evicted
 * LRU-style.
 *
 * The store honours the same `?notelemetry=1` opt-out that the local-
 * first usage counter does. Under that flag, reads return `undefined`
 * (treating overrides as if the store were empty) and writes are
 * no-ops. That makes the privacy contract uniform across the local-
 * first stores.
 *
 * Pure — no DOM, no module-level state beyond a defensive `_disabled`
 * latch.
 */

import type { CrsKind } from './CoordinateTypes';

const STORAGE_KEY = 'olv:crs-overrides';
const MAX_ENTRIES = 100;
const SCHEMA_VERSION = 1;

/** A linear unit the user can declare for local coordinates. */
export type LocalLinearUnit = 'metre' | 'us-survey-foot' | 'foot';

/** Whether `v` is a {@link LocalLinearUnit}. */
export function isLocalLinearUnit(v: unknown): v is LocalLinearUnit {
  return v === 'metre' || v === 'us-survey-foot' || v === 'foot';
}

/** The name of local coordinates in a declared unit, as the picker and the resolved CRS say it. */
export const LOCAL_UNIT_NAMES: Readonly<Record<LocalLinearUnit, string>> = {
  metre: 'Local coordinates in metres (no CRS)',
  'us-survey-foot': 'Local coordinates in US survey feet (no CRS)',
  foot: 'Local coordinates in international feet (no CRS)',
};

/**
 * One user-supplied CRS choice. Stored under a `datasetKey` (typically
 * the loaded scan's `name` — see `keyForDataset()`).
 */
export interface CrsOverride {
  /** EPSG code the user picked, or `null` when the user marked the dataset as local-coordinates-only. */
  readonly epsg: number | null;
  /** What kind of CRS this represents — gates whether conversion is offered. */
  readonly kind: CrsKind;
  /**
   * The linear unit the user declared for local coordinates; only with
   * `kind: 'local'`. Absent means no unit, so metric figures are withheld.
   * On read, any other value (or a unit on another kind) is dropped.
   */
  readonly localUnit?: LocalLinearUnit;
  /** Timestamp (ms since epoch) of the most recent set; drives LRU eviction. */
  readonly updatedAt: number;
  /**
   * The EPSG the FILE declared when this override was made, when it declared
   * one. Entries are keyed by dataset name alone, so an unrelated file with the
   * same name collides; this records enough to tell the two apart. Absent on
   * entries written before the field existed, and on files that declared no CRS
   * — in both cases there is no evidence either way and the override applies.
   */
  readonly detectedEpsg?: number;
  /**
   * Whether the declaration above was actually OBSERVED when the override was
   * made, as opposed to simply missing from the record.
   *
   * `detectedEpsg: undefined` conflated two different states: a legacy entry
   * written before that field existed (no evidence either way) and a file that
   * positively declared NO CRS (evidence: this dataset had none). The second is
   * the common case for the scans a user overrides, so the guard fell open
   * exactly where it was needed — a later unrelated file of the same name, also
   * declaring nothing, matched and inherited the first one's frame.
   *
   * `true` with `detectedEpsg` absent therefore means "declared nothing", which
   * a file declaring an EPSG can be told apart from. Absent entirely marks a
   * legacy record, which keeps its previous fail-open behaviour rather than
   * dropping a choice the user really made.
   */
  readonly detectedEpsgObserved?: boolean;
  /**
   * The dataset's own size and shape when the override was made: source point
   * count, and the x/y/z spans of its bounds.
   *
   * The name is not an identity. Two unrelated files called `points.laz`, both
   * declaring no CRS, matched on every other field the record held, so the
   * first one's frame was applied to the second — internally consistent
   * coordinates in the wrong place on Earth. These two facts are already in
   * hand wherever the override is resolved, and the session-restore path
   * (`matchSessionToScan`) fingerprints a scan on exactly the same pair.
   *
   * Spans alone are not an identity either: two same-shaped files translated
   * apart matched. `min` is the absolute bounds minimum in the source frame
   * (rounded to 1 mm), which places the dataset; `digest` is a content digest
   * of the source when the caller holds one.
   *
   * Absent on legacy entries. A legacy entry, or one without `min`, is offered
   * to the user as a suggestion and never applied silently.
   *
   * `digest` names its scheme (`olvsrc1-file:...`) and is compared only with a
   * digest of the same scheme. `catalogItem` is set on a record written for a
   * catalogue pick (a Planetary Computer item, recorded before the file is
   * opened): it then applies only to a source opened from that item.
   */
  readonly identity?: {
    readonly pointCount?: number;
    readonly extent?: readonly [number, number, number];
    readonly min?: readonly [number, number, number];
    readonly digest?: string;
    /** Whole-file SHA-256 of a local source; set on records keyed by it. */
    readonly sha256?: string;
    readonly catalogItem?: {
      readonly id: string;
      readonly bbox: readonly [number, number, number, number];
    };
  };
  /**
   * Version of the identity recorded above. 2 = records the source position
   * (`identity.min`). Absent = legacy, which can only ever be a suggestion.
   */
  readonly identityVersion?: number;
  /**
   * The catalogue that stated this EPSG (e.g. "Planetary Computer STAC"). Set
   * only on a record written for a catalogue pick, never on a user's choice: it
   * resolves as catalogue metadata, not as a user override, and only for a
   * source that declares no CRS of its own.
   */
  readonly catalogue?: string;
}

interface StoredEnvelope {
  readonly version: number;
  readonly entries: readonly { readonly key: string; readonly override: CrsOverride }[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Suppression — match the usage-counter privacy contract
// ─────────────────────────────────────────────────────────────────────────────

let _disabled = false;

/**
 * True when the store is suppressed: either the `?notelemetry=1`
 * URL flag is set, or `localStorage` is unavailable in this
 * environment (private browsing, Node test, etc.).
 */
export function isSuppressed(): boolean {
  if (_disabled) return true;
  if (typeof window === 'undefined') return true;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('notelemetry')) return true;
  } catch {
    return true;
  }
  try {
    // Probe — some environments (Safari private mode) throw on access.
    window.localStorage.getItem(STORAGE_KEY);
  } catch {
    _disabled = true;
    return true;
  }
  return false;
}

/** Test hook — reset the suppression latch between unit tests. */
export function _resetSuppressionLatchForTesting(): void {
  _disabled = false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build a stable key for a dataset. The store keys on the dataset
 * name (e.g. `east-levee.copc.laz`). Whitespace + case normalisation
 * keeps `My Scan.LAZ` and `my scan.laz` aligned across sessions.
 *
 * The key is intentionally short (~50 chars) — long URLs are
 * truncated so the storage stays bounded.
 */
export function keyForDataset(name: string): string {
  // Local sources are stored under `sha256:<hex>` (see CrsService
  // keyForSourceSha256). Records under a bare name key, from earlier versions
  // or from streamed and catalogue sources, are read as before; for a local
  // file they are offered as a suggestion only.
  return name.trim().toLowerCase().slice(0, 200);
}

/** Get the override for a dataset, or `undefined` if none is set. */
export function getOverride(datasetKey: string): CrsOverride | undefined {
  if (isSuppressed()) return undefined;
  const envelope = safeLoad();
  if (!envelope) return undefined;
  const entry = envelope.entries.find((e) => e.key === datasetKey);
  return entry ? normalizeOverride(entry.override) : undefined;
}

/**
 * Set or replace the override for a dataset. Touching the entry
 * refreshes its `updatedAt`, so frequently-used datasets stay in
 * the store under LRU eviction. Returns whether the record was written: false
 * when the store is unavailable or the browser refused the write.
 */
export function setOverride(
  datasetKey: string,
  override: Omit<CrsOverride, 'updatedAt'>,
): boolean {
  if (isSuppressed()) return false;
  const envelope = safeLoad() ?? { version: SCHEMA_VERSION, entries: [] };
  const now = Date.now();
  const next: CrsOverride = { ...override, updatedAt: now };

  // Replace-or-insert, then prune to MAX_ENTRIES by LRU.
  const without = envelope.entries.filter((e) => e.key !== datasetKey);
  const updated = [{ key: datasetKey, override: next }, ...without]
    .sort((a, b) => b.override.updatedAt - a.override.updatedAt)
    .slice(0, MAX_ENTRIES);

  return safeSave({ version: SCHEMA_VERSION, entries: updated });
}

/**
 * Clear a single dataset's override. Returns whether the store now holds no
 * record for it: true when none was set, false when the store is unavailable
 * or the write failed (the record may then return on the next open).
 */
export function clearOverride(datasetKey: string): boolean {
  if (isSuppressed()) return false;
  const envelope = safeLoad();
  if (!envelope) return true;
  const entries = envelope.entries.filter((e) => e.key !== datasetKey);
  if (entries.length === envelope.entries.length) return true;
  return safeSave({ version: SCHEMA_VERSION, entries });
}

/** Wipe every override. Used by the Inspector's "Reset CRS overrides" affordance. */
export function clearAllOverrides(): void {
  if (isSuppressed()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* swallow — defensive */
  }
}

/** Snapshot every active override. Used by the inspector's debug panel. */
export function snapshotOverrides(): readonly (CrsOverride & {
  readonly datasetKey: string;
})[] {
  if (isSuppressed()) return [];
  const envelope = safeLoad();
  if (!envelope) return [];
  return envelope.entries.map((e) => ({ datasetKey: e.key, ...normalizeOverride(e.override) }));
}

/**
 * A stored record with its local unit checked: kept only as one of the three
 * units on a local record. A corrupt or hand-edited unit is dropped, so the
 * frame withholds metric figures instead of converting by a guess.
 */
function normalizeOverride(o: CrsOverride): CrsOverride {
  if (!('localUnit' in o)) return o;
  if (o.kind === 'local' && isLocalLinearUnit(o.localUnit)) return o;
  const { localUnit: _dropped, ...rest } = o;
  return rest;
}

// ─────────────────────────────────────────────────────────────────────────────
// Private — load / save with defensive fallbacks
// ─────────────────────────────────────────────────────────────────────────────

function safeLoad(): StoredEnvelope | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredEnvelope(parsed)) return null;
    if (parsed.version !== SCHEMA_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Write the envelope; false when the browser refused it (quota exceeded, storage disabled). */
function safeSave(envelope: StoredEnvelope): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    // Quota exceeded or storage disabled: disable the store for the rest of
    // the session so we don't spam errors. The caller is told the write failed.
    _disabled = true;
    return false;
  }
}

function isStoredEnvelope(value: unknown): value is StoredEnvelope {
  if (!value || typeof value !== 'object') return false;
  const env = value as { version?: unknown; entries?: unknown };
  if (typeof env.version !== 'number') return false;
  if (!Array.isArray(env.entries)) return false;
  return env.entries.every(
    (entry) =>
      entry !== null &&
      typeof entry === 'object' &&
      'key' in entry &&
      typeof entry.key === 'string' &&
      'override' in entry &&
      isOverride(entry.override),
  );
}

function isOverride(value: unknown): value is CrsOverride {
  if (!value || typeof value !== 'object') return false;
  const o = value as { epsg?: unknown; kind?: unknown; updatedAt?: unknown };
  const epsgOk = o.epsg === null || typeof o.epsg === 'number';
  const kindOk =
    o.kind === 'projected' ||
    o.kind === 'geographic' ||
    o.kind === 'local' ||
    o.kind === 'unknown';
  const updatedOk = typeof o.updatedAt === 'number';
  return epsgOk && kindOk && updatedOk;
}
