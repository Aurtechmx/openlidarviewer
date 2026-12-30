/**
 * olvDeclaration.ts: the machine-readable line OpenLiDARViewer writes into
 * the provenance text of its own LAS files, and reads back when it reopens one.
 *
 * The provenance text (LASF_Spec record 3) is written for people. This one
 * line states, in a fixed versioned form, the facts the viewer needs to read
 * the file the way it wrote it:
 *
 *   OpenLiDARViewer declaration v1: class-origin=derived; class-method=olv.class.derived-heuristic@3; class-edited=yes; gps-time=measured
 *
 * - `class-origin`: `cleared` or `derived` for codes not read from a source
 *   (`source` when only the edited mark applies), or `unknown` for codes an
 *   earlier build changed without recording how (never read as source).
 * - `class-method`: the classifier's `methodRegistry` id@version, derived only.
 * - `class-filled`: `yes` when a gap fill kept the producer classes.
 * - `class-edited`: `yes` when points were reclassified by hand in the viewer.
 * - `intensity=normalised`: the native intensity stores display values.
 * - `gps-time=measured`: the GPS time field holds measured instants even where
 *   it stores 0 (Adjusted Standard GPS Time of exactly 1e9 GPS seconds).
 * - `validity-not-flag`: the validity Extra Bytes fields (`intensity_valid`,
 *   `rgb_valid`, `gps_time_valid`) the source showed not to be 0/1 flags,
 *   comma-separated. Points kept from such a source may hold only 0 and 1,
 *   so the reader must not read them as flags.
 * - `validity-unconfirmed`: the validity fields not settled for the source
 *   when the file was written (a partly read stream); written as stored.
 * - `validity-renamed`: source fields that had a validity field's name but
 *   were not flags, kept under another name, as `from>to` pairs,
 *   comma-separated (`gps_time_valid>gps_time_valid_src`).
 *
 * Selection history (after the keys above): the `sel-` keys carry the
 * selection an export holds, as the CSV columns state it (`olvSelection.ts`):
 * `sel-source`, `sel-read`, `sel-sample`, `sel-kept`, `sel-kind`,
 * `sel-mixed=yes` and `sel-text` (percent-encoded). A reopened file states
 * it again in its next export.
 *
 * A file written before the v1 line (builds before 2026-12-07) states derived
 * codes only in its provenance prose; {@link legacyClassOrigin} reads that
 * exact wording, and marks any other changed classes as of unknown origin.
 *
 * The reader honours the line only in a file whose System Identifier is
 * `OpenLiDARViewer` and whose record 3 is labelled as OpenLiDARViewer
 * provenance, so no other LAS file is ever given a method or a time fact.
 * An unknown version is ignored; unknown keys in v1 are ignored.
 *
 * Pure: no DOM, no I/O.
 */
import { REPLACED_FRAME, type ClassificationState, type ClassMark, type ClassState } from '../model/PointCloud';
import { CLASS_ORIGIN_UNKNOWN_NOTE } from '../export/clearedClassNote';
import { recordFields, selectionFromRecord, selectionRecordFields, type InheritedSelection } from './olvSelection';

export const OLV_DECLARATION_PREFIX = 'OpenLiDARViewer declaration v1:';
/** The System Identifier both LAS writers put in the header. */
export const OLV_SYSTEM_IDENTIFIER = 'OpenLiDARViewer';
/** The record 3 description label the writers use when provenance lines are present. */
const OLV_PROVENANCE_LABEL = 'OpenLiDARViewer provenance';

export interface OlvClassOrigin {
  readonly state: ClassState;
  readonly method?: string;
  readonly filled?: boolean;
  readonly edited?: boolean;
  /** Source codes of unknown origin (`class-origin=unknown`); state is `source`. */
  readonly originUnknown?: boolean;
  /** Derived codes made before the coordinate system of the scan was changed (`class-frame=replaced`). */
  readonly frameReplaced?: boolean;
}

/**
 * The {@link ClassMark} codes of a declared origin carry, as a whole-file load
 * and a streamed crop of the same file mark them.
 */
export function classMarkOf(o: OlvClassOrigin): ClassMark {
  return {
    state: o.state, frame: o.state === 'derived' && o.frameReplaced ? REPLACED_FRAME : 0,
    ...(o.method ? { method: o.method } : {}),
    ...(o.filled ? { filled: true } : {}),
    ...(o.edited ? { edited: true } : {}),
    ...(o.state === 'source' && o.originUnknown ? { originUnknown: true } : {}),
  };
}

/**
 * The class facts of a streamed source's codes, by the rules of a whole-file
 * load of the file: a declared origin marks them, null leaves them the
 * producer's, and a declaration that was not read marks them of unknown origin.
 */
export function streamedClassFacts(declared: OlvClassOrigin | null | undefined): { readonly classificationProvenance: ClassificationState; readonly classMark?: ClassMark } {
  const o: OlvClassOrigin | null = declared === undefined ? { state: 'source', originUnknown: true } : declared;
  return o ? { classificationProvenance: o.state, classMark: classMarkOf(o) } : { classificationProvenance: 'source' };
}

export interface OlvDeclaration {
  readonly classOrigin?: OlvClassOrigin;
  /** The GPS time field holds measured instants, zero values included. */
  readonly gpsTimeMeasured?: boolean;
  /** The native intensity is a display mapping rather than a source measurement. */
  readonly intensityNormalised?: boolean;
  /** Validity fields the source showed not to be flags (`validity-not-flag`). */
  readonly validityNotFlag?: readonly string[];
  /** Validity fields not settled as flags for the source (`validity-unconfirmed`). */
  readonly validityUnconfirmed?: readonly string[];
  /** Source fields with a validity name, not flags, kept under another name (`validity-renamed`). */
  readonly validityRenamed?: readonly ValidityRename[];
  // --- Selection history keys (sel-*) ---
  /** The selection the file holds, as an OLV CSV would state it. */
  readonly selection?: InheritedSelection;
  /** Read from an older file whose class origin could not be read for certain: what to tell the user. */
  readonly classOriginNote?: string;
}

/** A source field with a validity field's name, written under another name. */
export interface ValidityRename {
  readonly from: string;
  readonly to: string;
}

const STATES: ReadonlySet<string> = new Set(['source', 'cleared', 'derived']);
/** A registry id@version: letters, digits and `._:-`, an optional `@version`. */
const METHOD = /^[A-Za-z0-9._:-]{1,96}(@[A-Za-z0-9._-]{1,32})?$/;

/**
 * The declaration line for these facts, or null when there is nothing to
 * declare (source codes never edited, and no time fact).
 */
export function olvDeclarationLine(d: OlvDeclaration): string | null {
  const parts: string[] = [];
  const c = d.classOrigin;
  const unknown = c?.state === 'source' && c.originUnknown === true;
  if (c && (c.state !== 'source' || c.edited || unknown)) {
    parts.push(`class-origin=${unknown ? 'unknown' : c.state}`);
    if (c.state === 'derived' && c.method && METHOD.test(c.method)) parts.push(`class-method=${c.method}`);
    if (c.state === 'derived' && c.filled) parts.push('class-filled=yes');
    if (c.edited) parts.push('class-edited=yes');
    if (c.state === 'derived' && c.frameReplaced) parts.push('class-frame=replaced');
  }
  if (d.intensityNormalised) parts.push('intensity=normalised');
  if (d.gpsTimeMeasured) parts.push('gps-time=measured');
  parts.push(...validityMeaningParts(d));
  // --- Selection history keys (sel-*) ---
  if (d.selection) parts.push(...selectionRecordFields(d.selection, SEL));
  return parts.length > 0 ? `${OLV_DECLARATION_PREFIX} ${parts.join('; ')}` : null;
}

/** The facts of the first v1 declaration line in `text`, or null when it holds none. */
export function parseOlvDeclaration(text: string): OlvDeclaration | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith(OLV_DECLARATION_PREFIX));
  if (line === undefined) return null;
  const fields = recordFields(line.slice(OLV_DECLARATION_PREFIX.length));
  const state = fields.get('class-origin');
  const method = fields.get('class-method');
  const unknown = state === 'unknown';
  const classOrigin: OlvClassOrigin | undefined = unknown
    ? { state: 'source', originUnknown: true, ...(fields.get('class-edited') === 'yes' ? { edited: true } : {}) }
    : state !== undefined && STATES.has(state)
    ? {
      state: state as ClassState,
      ...(state === 'derived' && method !== undefined && METHOD.test(method) ? { method } : {}),
      ...(state === 'derived' && fields.get('class-filled') === 'yes' ? { filled: true } : {}),
      ...(fields.get('class-edited') === 'yes' ? { edited: true } : {}),
      ...(state === 'derived' && fields.get('class-frame') === 'replaced' ? { frameReplaced: true } : {}),
    }
    : undefined;
  const intensityNormalised = fields.get('intensity') === 'normalised';
  const gpsTimeMeasured = fields.get('gps-time') === 'measured';
  const validity = validityMeaningOf(fields);
  // --- Selection history keys (sel-*) ---
  const selection = selectionFromRecord((k) => fields.get(`${SEL}${k}`));
  if (!classOrigin && !intensityNormalised && !gpsTimeMeasured && !validity.validityNotFlag && !validity.validityUnconfirmed && !validity.validityRenamed && !selection) return null;
  return { ...(intensityNormalised ? { intensityNormalised: true } : {}), ...(classOrigin ? { classOrigin } : {}), ...(unknown ? { classOriginNote: CLASS_ORIGIN_UNKNOWN_NOTE } : {}), ...(gpsTimeMeasured ? { gpsTimeMeasured: true } : {}), ...validity, ...(selection ? { selection } : {}) };
}

/** The prefix of the selection history keys. */
const SEL = 'sel-';

/** The method in a legacy class line: as {@link METHOD}, without `)` or `,`. */
const LEGACY_METHOD = '([A-Za-z0-9._:-]{1,96}(?:@[A-Za-z0-9._-]{1,32})?)';
const LEGACY_TAIL = `derived by the viewer \\(heuristic(?:, ${LEGACY_METHOD})?\\), not survey-grade\\. Validate before use\\.`;
/** The class line of OLV LAS files written before the v1 declaration, whole codes derived. */
const LEGACY_DERIVED = new RegExp(`^Classes: ${LEGACY_TAIL}$`);
/** The same for Fill unclassified: the producer classes kept, the gaps derived. */
const LEGACY_FILLED = new RegExp(`^Classes: producer classes kept; unclassified points ${LEGACY_TAIL}$`);
/** The earlier writer's class-edit line for codes changed in the viewer (cleared, derived or edited by hand). */
const LEGACY_CHANGED = /^Classes edited in app: yes\b/;

const LEGACY_UNCERTAIN = 'An earlier version of OpenLiDARViewer wrote this LAS. It records that the classes were changed in the viewer but not how (cleared, derived or edited by hand), so their origin is unknown: they are marked as neither the producer\'s classes nor hand edits.';

/**
 * The class origin an OLV LAS written before the v1 declaration states in its
 * provenance prose: the exact derived-class line names the method and whether
 * a gap fill kept the producer classes. A file that says its classes were
 * changed in the viewer but not with that wording has an unknown origin: it
 * is marked so (`originUnknown`), with a note, and never read as source or as
 * hand edits (those builds wrote the same line for cleared and derived
 * codes). Null when the prose says neither.
 */
export function legacyClassOrigin(text: string): Pick<OlvDeclaration, 'classOrigin' | 'classOriginNote'> | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (const l of lines) {
    const filled = LEGACY_FILLED.exec(l);
    const m = filled ?? LEGACY_DERIVED.exec(l);
    if (m) return { classOrigin: { state: 'derived', ...(m[1] && METHOD.test(m[1]) ? { method: m[1] } : {}), ...(filled ? { filled: true } : {}) } };
  }
  const changed = lines.some((l) => LEGACY_CHANGED.test(l) || (l.startsWith('Classes:') && l.includes('derived by the viewer')));
  return changed ? { classOrigin: { state: 'source', originUnknown: true }, classOriginNote: LEGACY_UNCERTAIN } : null;
}

/** The line that versions 0.7.0 to 0.7.2 wrote beside an intensity normalised for display, with no key for it. */
const LEGACY_NORMALISED = /^#? ?intensity: normalised to 0\D{1,3}65535 per scan for display/m;

/**
 * What an ASC of those versions says when its column holds no measured values:
 * none were retained, the source column was itself named normalised, or a
 * reduced copy with 16-bit intensity was allowed.
 */
const LEGACY_UNMEASURED = /source values not retained|\(per-scan mapping not stated in the source file\)|^#? ?Conversion event spectral-reduced: .*easured intensity is written as 16-bit integers/m;

/** What a 16-bit copy of a measured intensity says in those versions when its values were scaled or shifted to fit. */
const LEGACY_SCALED = /^#? ?Conversion event spectral-reduced: .*easured intensity is written as 16-bit integers \([^)]*\b(?:scaled|shifted)\b/m;

/**
 * Whether the provenance prose of an OLV file says that its native intensity
 * is a display mapping. In `points`, the whole header of an ASC, the column
 * holds the measured values unless the header says otherwise.
 */
export const legacyNormalisedIntensity = (text: string, points = false): boolean =>
  LEGACY_SCALED.test(text) || (LEGACY_NORMALISED.test(text) && (!points || LEGACY_UNMEASURED.test(text)));

// --- Validity field meaning (validity-not-flag, validity-unconfirmed) ---

/** The validity field names the meaning keys may list. */
const VALIDITY_FIELDS: readonly string[] = ['intensity_valid', 'rgb_valid', 'gps_time_valid'];

/** Known names only, once each, in a fixed order. */
const validityNames = (names: readonly string[] | undefined): string[] =>
  VALIDITY_FIELDS.filter((f) => names?.includes(f) === true);

/** A field name a rename may give: up to 32 letters, digits and `_.-`. */
const RENAMED_NAME = /^[A-Za-z0-9_.-]{1,32}$/;

/** Renames of known validity names to plain names, each target once. */
const validRenames = (list: readonly ValidityRename[] | undefined): ValidityRename[] => {
  const seen = new Set<string>();
  return (list ?? []).filter((r) => {
    const ok = VALIDITY_FIELDS.includes(r.from) && RENAMED_NAME.test(r.to) && !VALIDITY_FIELDS.includes(r.to) && !seen.has(r.to);
    if (ok) seen.add(r.to);
    return ok;
  });
};

/** The meaning keys for `d`; a field listed as not a flag is not also listed as unconfirmed. */
function validityMeaningParts(d: OlvDeclaration): string[] {
  const notFlag = validityNames(d.validityNotFlag);
  const unconfirmed = validityNames(d.validityUnconfirmed).filter((f) => !notFlag.includes(f));
  const renamed = validRenames(d.validityRenamed);
  return [
    ...(notFlag.length > 0 ? [`validity-not-flag=${notFlag.join(',')}`] : []),
    ...(unconfirmed.length > 0 ? [`validity-unconfirmed=${unconfirmed.join(',')}`] : []),
    ...(renamed.length > 0 ? [`validity-renamed=${renamed.map((r) => `${r.from}>${r.to}`).join(',')}`] : []),
  ];
}

/** The meaning keys read back; unknown names are ignored. */
function validityMeaningOf(fields: ReadonlyMap<string, string>): Pick<OlvDeclaration, 'validityNotFlag' | 'validityUnconfirmed' | 'validityRenamed'> {
  const list = (key: string): string[] => validityNames(fields.get(key)?.split(',').map((f) => f.trim()));
  const notFlag = list('validity-not-flag');
  const unconfirmed = list('validity-unconfirmed').filter((f) => !notFlag.includes(f));
  const renamed = validRenames(fields.get('validity-renamed')?.split(',').map((pair) => {
    const [from = '', to = ''] = pair.split('>').map((f) => f.trim());
    return { from, to };
  }));
  return {
    ...(notFlag.length > 0 ? { validityNotFlag: notFlag } : {}),
    ...(unconfirmed.length > 0 ? { validityUnconfirmed: unconfirmed } : {}),
    ...(renamed.length > 0 ? { validityRenamed: renamed } : {}),
  };
}

// --- End of validity field meaning ---

const VLR_HEADER = 54;
const TEXT_AREA_RECORD_ID = 3;

/**
 * The declaration in a LAS VLR block, or null when the file is not one
 * OpenLiDARViewer wrote, holds no declaration, or the head stops before it.
 */
export function readOlvDeclaration(buffer: ArrayBuffer, headerSize: number, vlrCount: number, systemIdentifier: string): OlvDeclaration | null {
  const text = readOlvProvenanceText(buffer, headerSize, vlrCount, systemIdentifier);
  if (text === null) return null;
  const v1 = parseOlvDeclaration(text);
  // No v1 line: an earlier build's file, read from its prose.
  const declared = v1 === null && !text.includes(OLV_DECLARATION_PREFIX) ? legacyClassOrigin(text) : v1;
  return legacyNormalisedIntensity(text) ? { ...declared, intensityNormalised: true } : declared;
}

/** The provenance text of a LAS file OpenLiDARViewer wrote, or null when there is none in the bytes given. */
export function readOlvProvenanceText(buffer: ArrayBuffer, headerSize: number, vlrCount: number, systemIdentifier: string): string | null {
  if (systemIdentifier !== OLV_SYSTEM_IDENTIFIER) return null;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const ascii = (from: number, length: number): string => {
    let s = '';
    for (let k = 0; k < length && bytes[from + k] !== 0; k++) s += String.fromCharCode(bytes[from + k]);
    return s;
  };
  let p = headerSize;
  for (let v = 0; v < vlrCount && p + VLR_HEADER <= buffer.byteLength; v++) {
    const size = view.getUint16(p + 20, true);
    if (ascii(p + 2, 16) === 'LASF_Spec' && view.getUint16(p + 18, true) === TEXT_AREA_RECORD_ID && ascii(p + 22, 32) === OLV_PROVENANCE_LABEL) {
      if (p + VLR_HEADER + size > buffer.byteLength) return null;
      return ascii(p + VLR_HEADER, size);
    }
    p += VLR_HEADER + size;
  }
  return null;
}
