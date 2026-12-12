/**
 * schema.ts
 *
 * Interprets the parsed E57 XML tree into typed structures — the scan list,
 * each scan's point prototype, pose, and colour / intensity limits. Pure and
 * DOM-free.
 */

import type { XmlNode } from './xml';
import { child, childrenNamed } from './xml';

/** A prototype field's storage encoding. */
export type E57FieldType = 'float' | 'integer' | 'scaledInteger';

/** One field of a CompressedVector point record. */
export interface E57Field {
  name: string;
  type: E57FieldType;
  /** Float fields: bytes per value (4 = single, 8 = double). */
  floatBytes?: 4 | 8;
  /** Integer / scaledInteger fields: value added back to the packed integer. */
  minimum?: number;
  /**
   * Integer / scaledInteger fields: the declared upper bound, verbatim.
   *
   * Besides {@link bitWidthFor}, the colour normalisation reads it as the
   * channel range when a scan declares no `colorLimits`. It is retained because the bound, not the width, is
   * what lets a later step choose an integer array wide enough for a declared
   * index without guessing: a field packed in 11 bits still says 2047, and
   * `2 ** bitWidth - 1 + minimum` is only the same number when the writer used
   * a power-of-two range. Keeping it has no behavioural effect.
   */
  maximum?: number;
  /** Integer / scaledInteger fields: bit width of the packed integer. */
  bitWidth?: number;
  /** scaledInteger fields only. */
  scale?: number;
  offset?: number;
}

/** A scan's rigid-body placement in the file's global coordinate frame. */
export interface E57Pose {
  /** Rotation quaternion, `[w, x, y, z]`. */
  rotation: [number, number, number, number];
  translation: [number, number, number];
}

/**
 * One declared index range from a scan's `indexBounds`, inclusive at both ends.
 *
 * Present only when the file declared the axis. An EMPTY element is the E57
 * type's default value (0), which is a declaration; an absent element is not,
 * and an axis whose declared bound is unusable is reported as absent rather
 * than repaired.
 */
export interface E57IndexRange {
  minimum: number;
  maximum: number;
}

/**
 * A scan's `indexBounds`: the row, column and return ranges the writer used.
 *
 * Modelled per axis rather than as six loose numbers because the axes are
 * declared independently — the pump fixture states row 0..1073 and column
 * 0..344 while leaving both return elements empty — and a caller needs to know
 * which axes it may rely on, not merely what number an absent one defaulted to.
 */
export interface E57IndexBounds {
  row: E57IndexRange | null;
  column: E57IndexRange | null;
  return: E57IndexRange | null;
}

/**
 * Which structured prototype fields a scan actually declares, by LOCAL name so
 * an extension prefix does not hide one.
 *
 * A scan that declares `rowIndex` and `columnIndex` is structurally different
 * from one that does not, and that difference has to be read from the file
 * rather than inferred from the presence of `indexBounds` (a writer may state
 * bounds for a scan whose records carry no indices, and the reverse).
 */
export interface E57StructuredFields {
  rowIndex: boolean;
  columnIndex: boolean;
  returnIndex: boolean;
  returnCount: boolean;
  sphericalRange: boolean;
}

/** A declared minimum..maximum pair. */
export interface E57Range {
  minimum: number;
  maximum: number;
}

/** Per-channel colour ranges (ASTM E2807 `colorLimits`). */
export interface E57ColorLimits {
  red: E57Range;
  green: E57Range;
  blue: E57Range;
}

/** One scan (a `data3D` child). */
export interface E57Scan {
  name: string;
  guid: string;
  recordCount: number;
  /** Physical offset of this scan's CompressedVector binary section. */
  fileOffset: number;
  prototype: E57Field[];
  pose: E57Pose | null;
  /**
   * Why this scan's pose cannot be used, when it cannot: a rotation component
   * written but not a finite number, or a degenerate quaternion. `pose` is
   * then null, and the loader skips the scan rather than place it by a guess.
   */
  poseRefused?: string;
  /**
   * Per-channel colour range used for 0–255 normalisation: the declared
   * `colorLimits`, else the colour fields' declared Integer bounds; null when
   * neither is available.
   */
  colorLimits: E57ColorLimits | null;
  /** Declared `intensityLimits`; null if absent or left at its empty default. */
  intensityLimits: E57Range | null;
  /** The declared `indexBounds` structure, or null when the scan has none. */
  indexBounds: E57IndexBounds | null;
  /** Which structured fields this scan's prototype declares. */
  structuredFields: E57StructuredFields;
  /**
   * The scan's declared `acquisitionStart` as GPS seconds (seconds since
   * 1980-01-06T00:00Z), the base a `timeStamp` field counts from; null when
   * absent, empty, zero or not a finite number.
   */
  acquisitionStart?: number | null;
}

/** File-level provenance metadata. */
export interface E57Metadata {
  formatName: string;
  guid: string;
  library: string;
  /** Acquisition time as a GPS-time float, or null when absent. */
  creationDateTime: number | null;
}

/**
 * One metadata field exactly as the file declared it. `value` is verbatim
 * (numbers re-printed from the parsed value, strings untouched); nothing here
 * is inferred or verified by the viewer.
 */
export interface E57DeclaredField {
  /** Local element name as declared, e.g. "sensorModel" or "datasetType". */
  name: string;
  /** The declared value, verbatim. */
  value: string;
  /** Namespace URI for extension-namespace fields (absent for standard E57 fields). */
  namespaceUri?: string;
}

/**
 * Declared-only source metadata read from the E57 XML section — the standard
 * root/scan provenance fields plus any extension-namespace (e.g. `olv:`)
 * String/Integer/Float leaf elements at root or scan level, in document order.
 *
 * E57 quirk honoured here: an EMPTY element with a type attribute means the
 * type's default value (Integer/Float 0, String ""). A zero dateTimeValue and
 * empty strings are treated as NOT DECLARED and omitted — the viewer never
 * displays a fabricated zero timestamp or blank field.
 */
export interface E57SourceMetadata {
  /** Standard E57-schema fields that were actually declared, in order. */
  standard: E57DeclaredField[];
  /** Extension-namespace leaf fields (any prefix), in document order. */
  extensions: E57DeclaredField[];
}

/** The interpreted E57 document. */
export interface E57DocumentSchema {
  scans: E57Scan[];
  /** Images in the `images2D` vector. They are counted, never decoded or shown. */
  imageCount: number;
  metadata: E57Metadata;
  /**
   * Declared-only source metadata (standard + extension-namespace fields), or
   * null when the file declares nothing beyond geometry. Built defensively:
   * malformed metadata degrades to omission (with a warning), never a throw.
   */
  sourceMetadata: E57SourceMetadata | null;
  /**
   * Non-fatal anomalies found while interpreting the XML (e.g. a pose
   * quaternion that had to be normalised).
   * The loader carries these to the user as load warnings.
   */
  warnings: string[];
}

/**
 * Number of bits needed to pack integers in the range `[0, max - min]`.
 *
 * The range must be a finite, safe integer. A malformed schema whose bounds
 * individually pass `Number.isFinite` can still make `max - min` overflow to
 * `Infinity` (e.g. `min = -1e308, max = 1e308`), and `2 ** bits <= Infinity`
 * stays true forever — an unbounded loop that would hang the main thread on a
 * hostile file. Reject a non-finite / beyond-2^53 range HERE (the loud-failure
 * convention {@link readRecordCount} already uses) so the loop can only ever
 * run the ≤ 53 iterations a safe-integer range allows.
 */
function bitWidthFor(min: number, max: number): number {
  const range = max - min;
  if (!Number.isFinite(range) || range <= 0) return 0;
  if (!Number.isSafeInteger(range)) {
    throw new Error(
      `E57: integer field range ${range} exceeds the safe-integer limit: unsupported.`,
    );
  }
  let bits = 0;
  while (2 ** bits <= range) bits++;
  return bits;
}

/** A node's text content as a number, or `fallback` when empty / invalid. */
function numText(node: XmlNode | undefined, fallback = 0): number {
  if (!node || node.text === '') return fallback;
  const v = Number(node.text);
  return Number.isFinite(v) ? v : fallback;
}

/** An attribute as a number, or `fallback` when absent / invalid. */
function attrNum(node: XmlNode, attr: string, fallback: number): number {
  const raw = node.attrs[attr];
  if (raw === undefined || raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

/**
 * A geometry / schema-bearing attribute: absent → `absentDefault` (a legitimate
 * spec default), but a value that is PRESENT yet non-finite is a corrupt file
 * and throws rather than silently collapsing to a fallback. The silent fallback
 * of {@link attrNum} is right for descriptive metadata; it is wrong for numbers
 * that size a field or place/scale the scan, where a coerced `0`/`1` decodes
 * into a plausible but wrong coordinate instead of a visible error.
 */
function attrFloatStrict(node: XmlNode, attr: string, absentDefault: number): number {
  const raw = node.attrs[attr];
  if (raw === undefined || raw === '') return absentDefault;
  const v = Number(raw);
  if (!Number.isFinite(v)) {
    throw new Error(`E57: field "${node.name}" has a non-finite ${attr} "${raw}".`);
  }
  return v;
}

/** {@link attrFloatStrict} for integer-valued schema bounds (minimum / maximum). */
function attrIntStrict(node: XmlNode, attr: string, absentDefault: number): number {
  const raw = node.attrs[attr];
  if (raw === undefined || raw === '') return absentDefault;
  const v = attrFloatStrict(node, attr, absentDefault);
  if (!Number.isSafeInteger(v)) {
    throw new Error(
      `E57: field "${node.name}" has a non-integer ${attr} "${node.attrs[attr]}".`,
    );
  }
  return v;
}

/**
 * A required pose-translation component: absent → `fallback`, but a present
 * non-finite value throws. A silently-zeroed translation misplaces the whole
 * scan with no warning — exactly the failure {@link readRecordCount} guards
 * against for counts.
 */
function numTextStrict(node: XmlNode | undefined, label: string, fallback = 0): number {
  if (!node || node.text === '') return fallback;
  const v = Number(node.text);
  if (!Number.isFinite(v)) {
    throw new Error(`E57: pose ${label} is non-finite ("${node.text}").`);
  }
  return v;
}

/**
 * ASTM E2807 defaults for an Integer / ScaledInteger `minimum` and `maximum`
 * left out of the prototype: the full int64 range. Defaulting them to 0 would
 * pack the field in 0 bits and decode every value as 0.
 */
const E57_INT64_MIN = -(2 ** 63);
const E57_INT64_MAX = 2 ** 63 - 1;

/**
 * Read an Integer / ScaledInteger field's bounds, with the spec defaults for an
 * absent attribute. A field whose resulting range is wider than this decoder
 * reads exactly (the safe-integer limit) is refused with a message naming the
 * missing bound, rather than decoded into wrong values.
 */
function readIntBounds(node: XmlNode): { min: number; max: number; bitWidth: number } {
  const min = attrIntStrict(node, 'minimum', E57_INT64_MIN);
  const max = attrIntStrict(node, 'maximum', E57_INT64_MAX);
  const absent = ['minimum', 'maximum'].filter((a) => node.attrs[a] === undefined || node.attrs[a] === '');
  if (absent.length > 0 && !Number.isSafeInteger(max - min)) {
    throw new Error(
      `E57: integer field "${node.name}" declares no ${absent.join(' or ')}, so it spans the full 64-bit range; such fields are not supported.`,
    );
  }
  return { min, max, bitWidth: bitWidthFor(min, max) };
}

/** Interpret one prototype field node. */
function readField(node: XmlNode): E57Field {
  const type = node.attrs.type;
  if (type === 'Float') {
    return {
      name: node.name,
      type: 'float',
      floatBytes: node.attrs.precision === 'single' ? 4 : 8,
    };
  }
  if (type === 'Integer') {
    const { min, max, bitWidth } = readIntBounds(node);
    return {
      name: node.name,
      type: 'integer',
      minimum: min,
      maximum: max,
      bitWidth,
    };
  }
  if (type === 'ScaledInteger') {
    const { min, max, bitWidth } = readIntBounds(node);
    return {
      name: node.name,
      type: 'scaledInteger',
      minimum: min,
      maximum: max,
      bitWidth,
      scale: attrFloatStrict(node, 'scale', 1),
      offset: attrFloatStrict(node, 'offset', 0),
    };
  }
  throw new Error(
    `E57: unsupported prototype field type "${type ?? '(none)'}" on "${node.name}".`,
  );
}

/**
 * Norm deviation from 1 beyond which a pose quaternion is normalised (with a
 * warning). Tighter than any plausible decimal-text roundoff, looser than
 * float noise — a norm off by more than this is a writer bug, not printing.
 */
const QUAT_NORM_TOLERANCE = 1e-6;

/** Norm below which a quaternion carries no usable direction at all. */
const QUAT_DEGENERATE_NORM = 1e-6;

/**
 * One rotation component. Absent (no element, or an empty one) → `missing`,
 * the spec default. Present but not a finite number → null: a malformed value
 * the caller must not replace with a default.
 */
function quatComponent(rot: XmlNode | undefined, name: string, missing: number): number | null {
  const node = rot ? child(rot, name) : undefined;
  if (!node || node.text.trim() === '') return missing;
  const v = Number(node.text);
  return Number.isFinite(v) ? v : null;
}

/** A pose as read: the placement, or why the scan cannot be placed. */
interface PoseRead {
  pose: E57Pose | null;
  refused?: string;
}

/**
 * Read an optional pose (rotation quaternion + translation).
 *
 * Quaternion policy (documented so it can be argued with): the rotation
 * formula downstream assumes a UNIT quaternion — a non-unit one silently
 * SCALES the geometry, and a zero / non-finite one collapses it. So:
 *   - near-unit (within {@link QUAT_NORM_TOLERANCE}) → used as-is;
 *   - finite but non-unit → normalised, with a warning recording the norm;
 *   - a component written but not a finite number, or a degenerate
 *     quaternion (non-finite norm, or norm ≈ 0) → REFUSED. Any rotation put
 *     in its place would be a guess that places the scan wrongly, so the
 *     scan is skipped by the loader, which reports why.
 * An absent component takes its default (w = 1, x = y = z = 0). Translation
 * components that are present but non-finite throw ({@link numTextStrict}).
 */
function readPose(scan: XmlNode, scanName: string, warnings: string[]): PoseRead {
  const pose = child(scan, 'pose');
  if (!pose) return { pose: null };
  const rot = child(pose, 'rotation');
  const tr = child(pose, 'translation');
  const translation: [number, number, number] = [
    numTextStrict(tr ? child(tr, 'x') : undefined, 'translation.x'),
    numTextStrict(tr ? child(tr, 'y') : undefined, 'translation.y'),
    numTextStrict(tr ? child(tr, 'z') : undefined, 'translation.z'),
  ];
  const parts: number[] = [];
  for (const [name, missing] of [['w', 1], ['x', 0], ['y', 0], ['z', 0]] as const) {
    const v = quatComponent(rot, name, missing);
    if (v === null) {
      const raw = (rot && child(rot, name)?.text) ?? '';
      const shown = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
      return { pose: null, refused: `pose rotation ${name} is not a finite number ("${shown}")` };
    }
    parts.push(v);
  }
  let rotation: [number, number, number, number] = [parts[0], parts[1], parts[2], parts[3]];
  const norm = Math.hypot(rotation[0], rotation[1], rotation[2], rotation[3]);
  if (!Number.isFinite(norm) || norm < QUAT_DEGENERATE_NORM) {
    return { pose: null, refused: 'pose rotation quaternion is degenerate (zero or non-finite norm)' };
  }
  if (Math.abs(norm - 1) > QUAT_NORM_TOLERANCE) {
    warnings.push(
      `Scan "${scanName}": pose rotation quaternion has norm ` +
        `${norm.toFixed(6)} (expected 1): normalised before use.`,
    );
    rotation = [
      rotation[0] / norm,
      rotation[1] / norm,
      rotation[2] / norm,
      rotation[3] / norm,
    ];
  }
  return { pose: { rotation, translation } };
}

/**
 * Read + validate a scan's declared record count. The value comes from an
 * XML attribute in a possibly-remote file, and it later sizes one
 * Float64Array per prototype field — so a non-integer, negative, or
 * beyond-2^53 value must fail HERE, loudly, rather than poison the decoder's
 * allocation arithmetic. (The byte-level plausibility bound lives in
 * `compressedVector.ts`, next to the allocations it protects.)
 */
function readRecordCount(points: XmlNode): number {
  const count = attrNum(points, 'recordCount', 0);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`E57: invalid recordCount "${count}": expected a non-negative integer.`);
  }
  return count;
}

/**
 * A field's LOCAL name, after any extension `prefix:` — so `nor:normalX` and
 * `x:rowIndex` resolve to `normalX` and `rowIndex`.
 *
 * Duplicated from `preflight.ts` rather than imported: preflight already
 * imports this module, and the structured declarations are read here, at the
 * point the prototype is interpreted.
 */
function localFieldName(name: string): string {
  return name.slice(name.indexOf(':') + 1);
}

/**
 * One `indexBounds` axis, or null when the file does not usably declare it.
 *
 * Both element names must be considered: an axis counts as declared when
 * EITHER endpoint element is present, and a present-but-empty element is the
 * E57 default value 0. A bound that is present and unreadable (non-finite, or
 * beyond the safe-integer range) yields null rather than a throw — nothing
 * consumes these bounds yet, and a file that decodes today must keep decoding.
 */
function readIndexRange(bounds: XmlNode, axis: string): E57IndexRange | null {
  const minNode = child(bounds, `${axis}Minimum`);
  const maxNode = child(bounds, `${axis}Maximum`);
  if (!minNode && !maxNode) return null;
  const read = (node: XmlNode | undefined): number | null => {
    if (!node || node.text.trim() === '') return 0; // empty element = the default value
    const v = Number(node.text);
    return Number.isSafeInteger(v) ? v : null;
  };
  const minimum = read(minNode);
  const maximum = read(maxNode);
  if (minimum === null || maximum === null) return null;
  return { minimum, maximum };
}

/** A scan's `indexBounds` structure, or null when it declares none. */
function readIndexBounds(scan: XmlNode): E57IndexBounds | null {
  const bounds = child(scan, 'indexBounds');
  if (!bounds) return null;
  return {
    row: readIndexRange(bounds, 'row'),
    column: readIndexRange(bounds, 'column'),
    return: readIndexRange(bounds, 'return'),
  };
}

/** Which structured fields a prototype declares, matched by local name. */
function readStructuredFields(prototype: readonly E57Field[]): E57StructuredFields {
  const local = new Set(prototype.map((f) => localFieldName(f.name)));
  return {
    rowIndex: local.has('rowIndex'),
    columnIndex: local.has('columnIndex'),
    returnIndex: local.has('returnIndex'),
    returnCount: local.has('returnCount'),
    sphericalRange: local.has('sphericalRange'),
  };
}

/**
 * Whether this scan could carry an acquisition grid, on the strength of what it
 * DECLARES. Pure, and deliberately not wired into the decode: it is the seam a
 * later step reads, and stating it separately keeps the eligibility rule
 * reviewable on its own.
 *
 * All four facts are required together. Prototype indices without bounds leave
 * the grid's extent unknown; bounds without indices state an extent no record
 * can be placed in; and a range whose maximum sits below its minimum describes
 * no grid at all. The cell count must stay a safe integer so a later allocation
 * cannot be sized from arithmetic that has already lost precision.
 */
export function e57ScanSupportsStructuredRange(scan: E57Scan): boolean {
  const { rowIndex, columnIndex } = scan.structuredFields;
  if (!rowIndex || !columnIndex) return false;
  const row = scan.indexBounds?.row;
  const column = scan.indexBounds?.column;
  if (!row || !column) return false;
  if (row.maximum < row.minimum || column.maximum < column.minimum) return false;
  const cells = (row.maximum - row.minimum + 1) * (column.maximum - column.minimum + 1);
  return Number.isSafeInteger(cells) && cells > 0;
}

/**
 * A declared min..max limits pair, or null when the structure is absent or
 * both bounds are left at the empty-element default 0.
 */
function readRange(node: XmlNode | undefined, minName: string, maxName: string): E57Range | null {
  if (!node) return null;
  const minimum = numText(child(node, minName));
  const maximum = numText(child(node, maxName));
  if (minimum === 0 && maximum === 0) return null;
  return { minimum, maximum };
}

/**
 * The colour range per channel: the declared `colorLimits` when present,
 * otherwise each colour field's declared Integer minimum/maximum, so a 16-bit
 * colour channel without `colorLimits` is not clipped at 255.
 */
function readColorLimits(node: XmlNode | undefined, prototype: E57Field[]): E57ColorLimits | null {
  const red = readRange(node, 'colorRedMinimum', 'colorRedMaximum');
  const green = readRange(node, 'colorGreenMinimum', 'colorGreenMaximum');
  const blue = readRange(node, 'colorBlueMinimum', 'colorBlueMaximum');
  if (red && green && blue) return { red, green, blue };
  const fromField = (name: string): E57Range | null => {
    const f = prototype.find((p) => p.name === name || p.name.endsWith(`:${name}`));
    if (!f || f.type !== 'integer') return null;
    const minimum = f.minimum ?? 0;
    const maximum = f.maximum ?? 0;
    return maximum > minimum ? { minimum, maximum } : null;
  };
  const fr = fromField('colorRed');
  const fg = fromField('colorGreen');
  const fb = fromField('colorBlue');
  if (fr && fg && fb) return { red: fr, green: fg, blue: fb };
  return null;
}

/** Interpret one `data3D` scan structure. */
function readScan(scan: XmlNode, warnings: string[]): E57Scan {
  const points = child(scan, 'points');
  if (!points) throw new Error('E57: a scan has no point data.');
  const proto = child(points, 'prototype');
  if (!proto) throw new Error('E57: a scan has no point prototype.');
  // Resolved before the pose so pose warnings can name the scan.
  const name = child(scan, 'name')?.text ?? 'Scan';

  const prototype = proto.children.map(readField);
  // Read in the order the fields were always validated, so the first error a
  // malformed file reports is unchanged.
  const recordCount = readRecordCount(points);
  const fileOffset = attrNum(points, 'fileOffset', 0);
  const indexBounds = readIndexBounds(scan);
  const placed = readPose(scan, name, warnings);
  return {
    name,
    guid: child(scan, 'guid')?.text ?? '',
    recordCount,
    fileOffset,
    prototype,
    indexBounds,
    structuredFields: readStructuredFields(prototype),
    pose: placed.pose,
    ...(placed.refused ? { poseRefused: placed.refused } : {}),
    colorLimits: readColorLimits(child(scan, 'colorLimits'), prototype),
    intensityLimits: readRange(child(scan, 'intensityLimits'), 'intensityMinimum', 'intensityMaximum'),
    acquisitionStart: readDateTimeSeconds(child(scan, 'acquisitionStart')),
  };
}

/**
 * A dateTime structure's `dateTimeValue` in GPS seconds, or null when the
 * element is absent, empty, zero (the empty-element default) or not finite.
 */
function readDateTimeSeconds(node: XmlNode | undefined): number | null {
  const t = node ? child(node, 'dateTimeValue')?.text.trim() : undefined;
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) && v !== 0 ? v : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Declared source metadata
//
// Everything below reads what the file DECLARES — nothing is inferred, and a
// value the writer left at its empty-element default (Integer/Float 0,
// String "") is treated as not declared rather than displayed as a
// fabricated zero / blank. Malformed metadata degrades to omission.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The ASTM E57 core namespace marker. Elements in it are standard, so they are
 * skipped when collecting vendor extensions.
 *
 * Anchored to the host on purpose. The unanchored form matched `astm.org` and
 * `E57` anywhere in the URI, so a namespace such as
 * `http://vendor.example/?ref=astm.org/E57` was read as core and its fields
 * were dropped from the reported extensions instead of being declared. The
 * real namespace is `http://www.astm.org/COMMIT/E57/2010-e57-v1.0`, so
 * requiring astm.org to be the actual host loses nothing.
 */
const E57_CORE_NS = /^https?:\/\/(?:www\.)?astm\.org\/[^?#]*E57/i;

/** Trimmed element text, or undefined when the element is missing / empty. */
function declaredText(node: XmlNode | undefined): string | undefined {
  const t = node?.text.trim();
  return t || undefined;
}

/** Element text as a re-printed number, or undefined when missing / empty / NaN. */
function declaredNumText(node: XmlNode | undefined): string | undefined {
  const t = declaredText(node);
  if (t === undefined) return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? String(v) : undefined;
}

/**
 * Format a declared E57 dateTime structure. The spec stores seconds since the
 * GPS epoch (1980-01-06T00:00Z); a ZERO / empty dateTimeValue is the
 * empty-element default and therefore NOT a declaration — omitted, never
 * shown as a fabricated 1980 timestamp. Leap seconds are not applied (the
 * value is labelled as GPS time so the ~18 s offset stays visible as such).
 */
function declaredDateTime(node: XmlNode | undefined): string | undefined {
  if (!node) return undefined;
  const t = declaredText(child(node, 'dateTimeValue'));
  if (t === undefined) return undefined;
  const seconds = Number(t);
  if (!Number.isFinite(seconds) || seconds === 0) return undefined;
  const ms = Date.UTC(1980, 0, 6) + seconds * 1000;
  if (!Number.isFinite(ms)) return undefined;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return undefined;
  return `${d.toISOString().replace(/\.\d{3}Z$/, 'Z')} (GPS time ${t})`;
}

/** Push `{name, value}` when the value is actually declared. */
function pushDeclared(
  out: E57DeclaredField[],
  name: string,
  value: string | undefined,
): void {
  if (value !== undefined) out.push({ name, value });
}

/**
 * A min–max limits structure ("intensityLimits") as a single declared value,
 * or undefined when no child carries an explicit value. An empty minimum next
 * to a declared maximum renders as its spec default (0) — that pairing is a
 * real declaration, unlike a wholly-empty structure.
 */
function declaredRange(
  node: XmlNode | undefined,
  minName: string,
  maxName: string,
): string | undefined {
  if (!node) return undefined;
  const minNode = child(node, minName);
  const maxNode = child(node, maxName);
  if (declaredText(minNode) === undefined && declaredText(maxNode) === undefined) {
    return undefined;
  }
  const lo = declaredNumText(minNode) ?? '0';
  const hi = declaredNumText(maxNode) ?? '0';
  return `${lo} to ${hi}`;
}

/** The colorLimits structure as one compact declared row, or undefined. */
function declaredColorLimits(node: XmlNode | undefined): string | undefined {
  if (!node) return undefined;
  const parts: string[] = [];
  for (const [label, minN, maxN] of [
    ['R', 'colorRedMinimum', 'colorRedMaximum'],
    ['G', 'colorGreenMinimum', 'colorGreenMaximum'],
    ['B', 'colorBlueMinimum', 'colorBlueMaximum'],
  ] as const) {
    const range = declaredRange(node, minN, maxN);
    if (range !== undefined) parts.push(`${label} ${range}`);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/**
 * Collect extension-namespace String/Integer/Float LEAF elements among the
 * direct children of `node`, in document order. An element counts when its
 * name carries a prefix that does not resolve to the E57 core namespace.
 * Empty text is the type's default value — treated as not declared (omitted).
 */
function extensionLeaves(
  node: XmlNode,
  nsUris: Record<string, string>,
  prefixNames: (name: string) => string,
): E57DeclaredField[] {
  const out: E57DeclaredField[] = [];
  for (const c of node.children) {
    const colon = c.name.indexOf(':');
    if (colon <= 0 || c.children.length > 0) continue;
    const prefix = c.name.slice(0, colon);
    const uri = nsUris[prefix];
    if (uri !== undefined && E57_CORE_NS.test(uri)) continue;
    const type = c.attrs.type;
    if (type !== 'String' && type !== 'Integer' && type !== 'Float') continue;
    const value = c.text.trim();
    if (!value) continue; // empty-element default — not a declaration.
    const field: E57DeclaredField = { name: prefixNames(c.name.slice(colon + 1)), value };
    if (uri !== undefined) field.namespaceUri = uri;
    out.push(field);
  }
  return out;
}

/** The `xmlns:prefix` declarations on the root element. */
function namespaceDeclarations(root: XmlNode): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(root.attrs)) {
    if (k.startsWith('xmlns:')) out[k.slice(6)] = v;
  }
  return out;
}

/**
 * Read the declared-only source metadata: standard root/scan provenance
 * fields plus extension-namespace leaves. Returns null when nothing beyond
 * geometry is declared. Never throws — the caller wraps it so malformed
 * metadata degrades to omission with a warning.
 */
function readSourceMetadata(root: XmlNode): E57SourceMetadata | null {
  const nsUris = namespaceDeclarations(root);
  const standard: E57DeclaredField[] = [];
  const extensions: E57DeclaredField[] = [];

  // Root-level standard fields, in a stable reading order.
  pushDeclared(standard, 'guid', declaredText(child(root, 'guid')));
  pushDeclared(standard, 'e57LibraryVersion', declaredText(child(root, 'e57LibraryVersion')));
  pushDeclared(standard, 'creationDateTime', declaredDateTime(child(root, 'creationDateTime')));
  pushDeclared(standard, 'coordinateMetadata', declaredText(child(root, 'coordinateMetadata')));

  // Per-scan standard fields. A single-scan file uses the plain field names;
  // multi-scan files prefix each with its scan index so nothing collides.
  const data3D = child(root, 'data3D');
  const scanNodes = data3D ? childrenNamed(data3D, 'vectorChild') : [];
  scanNodes.forEach((scan, i) => {
    const p = (name: string): string =>
      scanNodes.length > 1 ? `scan ${i + 1} ${name}` : name;
    pushDeclared(standard, p('name'), declaredText(child(scan, 'name')));
    // The scan-level guid keeps a "scan" prefix even in single-scan files —
    // the root declares its own `guid`, and two identically-named rows with
    // different values would read as a contradiction rather than two fields.
    pushDeclared(
      standard,
      scanNodes.length > 1 ? `scan ${i + 1} guid` : 'scan guid',
      declaredText(child(scan, 'guid')),
    );
    pushDeclared(standard, p('description'), declaredText(child(scan, 'description')));
    pushDeclared(standard, p('sensorVendor'), declaredText(child(scan, 'sensorVendor')));
    pushDeclared(standard, p('sensorModel'), declaredText(child(scan, 'sensorModel')));
    pushDeclared(standard, p('sensorSerialNumber'), declaredText(child(scan, 'sensorSerialNumber')));
    pushDeclared(standard, p('acquisitionStart'), declaredDateTime(child(scan, 'acquisitionStart')));
    pushDeclared(standard, p('acquisitionEnd'), declaredDateTime(child(scan, 'acquisitionEnd')));
    pushDeclared(standard, p('temperature'), declaredNumText(child(scan, 'temperature')));
    pushDeclared(standard, p('relativeHumidity'), declaredNumText(child(scan, 'relativeHumidity')));
    pushDeclared(standard, p('atmosphericPressure'), declaredNumText(child(scan, 'atmosphericPressure')));
    pushDeclared(
      standard,
      p('intensityLimits'),
      declaredRange(child(scan, 'intensityLimits'), 'intensityMinimum', 'intensityMaximum'),
    );
    pushDeclared(standard, p('colorLimits'), declaredColorLimits(child(scan, 'colorLimits')));
    extensions.push(...extensionLeaves(scan, nsUris, p));
  });

  // Root-level extension leaves, after the per-scan blocks (document order in
  // typical files, where the extension block trails the data3D vector).
  extensions.push(...extensionLeaves(root, nsUris, (n) => n));

  return standard.length > 0 || extensions.length > 0 ? { standard, extensions } : null;
}

/** Interpret a parsed E57 XML root into the scan list and metadata. */
export function readE57Document(root: XmlNode): E57DocumentSchema {
  const warnings: string[] = [];
  const data3D = child(root, 'data3D');
  const scans = data3D
    ? childrenNamed(data3D, 'vectorChild').map((s) => readScan(s, warnings))
    : [];
  const images2D = child(root, 'images2D');
  const imageCount = images2D ? childrenNamed(images2D, 'vectorChild').length : 0;
  if (imageCount > 0) {
    warnings.push(`The file holds ${imageCount} image${imageCount === 1 ? '' : 's'} (images2D); images are not displayed.`);
  }
  const created = child(root, 'creationDateTime');
  // Declared metadata must never sink a load: malformed metadata degrades to
  // "omitted" (with a warning), and the geometry pipeline proceeds untouched.
  let sourceMetadata: E57SourceMetadata | null = null;
  try {
    sourceMetadata = readSourceMetadata(root);
  } catch {
    sourceMetadata = null;
    warnings.push(
      'The file\'s declared source metadata could not be interpreted: it is omitted.',
    );
  }
  return {
    scans,
    imageCount,
    warnings,
    sourceMetadata,
    metadata: {
      formatName: child(root, 'formatName')?.text ?? '',
      guid: child(root, 'guid')?.text ?? '',
      library: child(root, 'e57LibraryVersion')?.text ?? '',
      creationDateTime: created ? numText(child(created, 'dateTimeValue')) : null,
    },
  };
}
