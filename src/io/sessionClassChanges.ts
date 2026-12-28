/**
 * sessionClassChanges.ts: the per-point classes a session file carries for a
 * loaded scan whose classes differ from its source file.
 *
 * What is stored is the scan's whole working class buffer, one code per loaded
 * point, not a list of changed points. The viewer edits classes in place and
 * keeps no copy of the file's own codes for a hand edit, so a list of changes
 * has no baseline to be written against. The buffer is written run-length
 * encoded, or as raw bytes when that is shorter, so the worst case is one byte
 * a point. Measured on a 32 million point airborne tile in file order the runs
 * come to about a quarter of a byte a point.
 *
 * Classes are per loaded point, so the block records what it was made on: the
 * source file's SHA-256, the loaded point count, how the scan was loaded (in
 * full or as a display sample, with the sampling step and the file's counts)
 * and a checksum of the loaded positions. A restore applies it only when all
 * of these match the open scan, with one exception for the checksum
 * ({@link LiveClassTarget.zeroBelowOrigin}).
 *
 * A session file is untrusted input. `parseSessionClassChanges` checks shape
 * and size without decoding; `decodeClassCodes` checks every run before the
 * caller touches a scan. A malformed block is refused whole, with a reason,
 * and never fails the rest of the session.
 *
 * Pure: no DOM, no three.js, no I/O.
 */
import { MAX_SESSION_ID_CHARS, MAX_SESSION_NAME_CHARS } from './sessionTextCaps';

/** Record version of the block this reader understands. */
export const CLASS_CHANGES_VERSION = 1;

/** Most scans one block may name; the session's frame holds at most as many layers. */
export const MAX_CLASS_CHANGE_LAYERS = 512;

/**
 * Whole-file ceiling of a session file, the one `app/sessionIo.ts` checks
 * before reading (`MAX_SESSION_BYTES`; a test holds the two equal).
 */
export const SESSION_FILE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Most base64 characters of class data one session may hold, over all its
 * scans: half the whole-file ceiling, so class data can never crowd the
 * measurements out of a file the reader would still open.
 */
export const MAX_CLASS_DATA_CHARS = SESSION_FILE_MAX_BYTES / 2;

/** Most loaded points one entry may declare (an index must fit 32 bits). */
const MAX_CLASS_POINTS = 0xffffffff;

/** How the scan was loaded, which decides which source records its points are. */
export interface ClassLoadBasis {
  /** True when the loaded points are a display sample of the file. */
  readonly sampled: boolean;
  /** Sampling step of the load: one record kept per this many. 1 for a full load. */
  readonly stride: number;
  /** Records decoded from the file before any thinning, when known. */
  readonly decoded?: number;
  /** Point count the file declares, when known. */
  readonly declared?: number;
  /** Checksum of the loaded positions ({@link positionsChecksum}). */
  readonly pointsCheck: string;
}

/** Where the stored codes came from, as `model/PointCloud.ts` tracks it. */
export type StoredClassState = 'source' | 'cleared' | 'derived';

/** The working classes of one loaded scan. */
export interface SessionClassChange {
  /** The scan's stable layer id when saved; a label, never what a restore matches on. */
  readonly layerId?: string;
  readonly fileName: string;
  /** Whole-file SHA-256 of the source, when it was known at save. */
  readonly sha256?: string;
  /** Loaded point count: the number of codes held. */
  readonly points: number;
  readonly basis: ClassLoadBasis;
  /** `source`: the file's codes with hand edits. `cleared`, `derived`: as named. */
  readonly state: StoredClassState;
  /** `methodRegistry` id@version of the classifier behind derived codes. */
  readonly method?: string;
  /** Derived by Fill unclassified points: the file's classes were kept. */
  readonly filled?: true;
  /**
   * Derived or cleared codes that held hand edits when saved: made after the
   * derive or clear, or kept by a fill. Absent in files saved before it was stored.
   */
  readonly edited?: true;
  /** The derive run's 0..1 support figure. */
  readonly support?: number;
  /** The coordinate frame derived codes were current under, as the writer keyed it. */
  readonly frame?: string;
  /** Derived codes that were already out of date with the frame when saved. */
  readonly frameStale?: true;
  readonly encoding: 'rle' | 'raw';
  /** Base64 of the encoded codes. */
  readonly data: string;
  /** {@link hashClassCodes} of the decoded codes. */
  readonly codesHash: string;
}

/** The session field. `refused` is set by the reader only and never written. */
export interface SessionClassChanges {
  readonly version: 1;
  readonly layers: readonly SessionClassChange[];
  /** Why the field in the file was refused; `layers` is then empty. */
  readonly refused?: string;
}

// ── base64 ──────────────────────────────────────────────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_CODE = new Uint8Array(64);
const B64_VALUE = new Int16Array(129).fill(-1);
for (let i = 0; i < 64; i++) {
  B64_CODE[i] = B64.charCodeAt(i);
  B64_VALUE[B64.charCodeAt(i)] = i;
}
const PAD = 61;

function toBase64(bytes: Uint8Array): string {
  const n = bytes.length;
  const out = new Uint8Array(Math.ceil(n / 3) * 4);
  let o = 0;
  let i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out[o++] = B64_CODE[v >> 18]!;
    out[o++] = B64_CODE[(v >> 12) & 63]!;
    out[o++] = B64_CODE[(v >> 6) & 63]!;
    out[o++] = B64_CODE[v & 63]!;
  }
  if (i < n) {
    const two = i + 1 < n;
    const v = (bytes[i]! << 16) | (two ? bytes[i + 1]! << 8 : 0);
    out[o++] = B64_CODE[v >> 18]!;
    out[o++] = B64_CODE[(v >> 12) & 63]!;
    out[o++] = two ? B64_CODE[(v >> 6) & 63]! : PAD;
    out[o++] = PAD;
  }
  // Decoded in slices: one call over tens of megabytes is slow in some engines.
  const dec = new TextDecoder();
  const SLICE = 1 << 20;
  if (out.length <= SLICE) return dec.decode(out);
  const parts: string[] = [];
  for (let p = 0; p < out.length; p += SLICE) parts.push(dec.decode(out.subarray(p, Math.min(out.length, p + SLICE))));
  return parts.join('');
}

const NOT_BASE64 = 'The class data is not valid base64.';

function fromBase64(text: string): Uint8Array {
  const len = text.length;
  if (len % 4 !== 0) throw new Error(NOT_BASE64);
  if (len === 0) return new Uint8Array(0);
  const pad = text.charCodeAt(len - 1) === PAD ? (text.charCodeAt(len - 2) === PAD ? 2 : 1) : 0;
  const out = new Uint8Array((len / 4) * 3 - pad);
  let o = 0;
  const whole = pad > 0 ? len - 4 : len;
  // The table reads -1 for a character outside the alphabet (index 128 stands
  // for every code above ASCII), and -1 in any of the four sets the sign bit
  // of `bad`. One check after the loop, so the loop holds no call and no branch.
  let bad = 0;
  for (let i = 0; i < whole; i += 4) {
    const a = B64_VALUE[Math.min(text.charCodeAt(i), 128)]!;
    const b = B64_VALUE[Math.min(text.charCodeAt(i + 1), 128)]!;
    const c = B64_VALUE[Math.min(text.charCodeAt(i + 2), 128)]!;
    const d = B64_VALUE[Math.min(text.charCodeAt(i + 3), 128)]!;
    bad |= a | b | c | d;
    out[o++] = (a << 2) | (b >> 4);
    out[o++] = ((b & 15) << 4) | (c >> 2);
    out[o++] = ((c & 3) << 6) | d;
  }
  if (bad < 0) throw new Error(NOT_BASE64);
  const value = (at: number): number => {
    const v = B64_VALUE[Math.min(text.charCodeAt(at), 128)]!;
    if (v < 0) throw new Error(NOT_BASE64);
    return v;
  };
  if (pad > 0) {
    const v = (value(len - 4) << 18) | (value(len - 3) << 12) | (pad === 1 ? value(len - 2) << 6 : 0);
    // Bits past the last byte must be zero, so one buffer has one spelling.
    if ((pad === 2 && (v & 0xffff) !== 0) || (pad === 1 && (v & 0xff) !== 0)) throw new Error(NOT_BASE64);
    out[o++] = v >> 16;
    if (pad === 1) out[o++] = (v >> 8) & 255;
  }
  return out;
}

// ── codes ───────────────────────────────────────────────────────────────────

/** Bytes the run-length form of `codes` takes: per run, the code then its length as a LEB128 varint. */
function rleSize(codes: Uint8Array, stopAbove: number): number {
  const n = codes.length;
  let bytes = 0;
  let i = 0;
  while (i < n) {
    const c = codes[i]!;
    let j = i + 1;
    while (j < n && codes[j] === c) j++;
    let run = j - i;
    bytes += 2;
    while (run >= 128) { run = Math.floor(run / 128); bytes++; }
    if (bytes > stopAbove) return bytes;
    i = j;
  }
  return bytes;
}

/** Base64 characters `bytes` bytes take. */
const base64Chars = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * The length of the text {@link encodeClassCodes} would write for `codes`,
 * found in one pass over the codes and with no buffer made, so a scan that
 * cannot fit a budget is never encoded.
 */
export function encodedClassChars(codes: Uint8Array): number {
  return base64Chars(Math.min(rleSize(codes, codes.length), codes.length));
}

/**
 * Encode a class buffer for the session file: run-length when that is strictly
 * shorter than the raw bytes, else raw. The same buffer always gives the same
 * text.
 */
export function encodeClassCodes(codes: Uint8Array): { encoding: 'rle' | 'raw'; data: string } {
  const n = codes.length;
  const size = rleSize(codes, n);
  if (size >= n) return { encoding: n === 0 ? 'rle' : 'raw', data: toBase64(codes) };
  const out = new Uint8Array(size);
  let o = 0;
  let i = 0;
  while (i < n) {
    const c = codes[i]!;
    let j = i + 1;
    while (j < n && codes[j] === c) j++;
    let run = j - i;
    out[o++] = c;
    while (run >= 128) { out[o++] = (run % 128) | 128; run = Math.floor(run / 128); }
    out[o++] = run;
    i = j;
  }
  return { encoding: 'rle', data: toBase64(out) };
}

/**
 * Decode class data into exactly `count` codes, or throw with the reason.
 * Nothing is returned from data that is truncated, over-long, holds a run of
 * zero points, or names a class above `maxCode`.
 */
export function decodeClassCodes(
  stored: { readonly encoding: 'rle' | 'raw'; readonly data: string },
  count: number,
  maxCode = 255,
): Uint8Array {
  if (!Number.isInteger(count) || count < 0 || count > MAX_CLASS_POINTS) {
    throw new Error('The class data declares a point count that is not a whole number in range.');
  }
  const bytes = fromBase64(stored.data);
  const wrongCount = (held: number): Error =>
    new Error(`The class data holds ${held.toLocaleString('en-US')} points, not the ${count.toLocaleString('en-US')} it declares.`);
  const aboveMax = (code: number): Error => new Error(`The class data names class ${code}, above the highest class this scan can hold (${maxCode}).`);
  if (stored.encoding === 'raw') {
    if (bytes.length !== count) throw wrongCount(bytes.length);
    if (maxCode < 255) for (let i = 0; i < count; i++) if (bytes[i]! > maxCode) throw aboveMax(bytes[i]!);
    return bytes;
  }
  const out = new Uint8Array(count);
  const CUT = 'The class data is cut short in the middle of a run.';
  let at = 0;
  let i = 0;
  while (i < bytes.length) {
    const code = bytes[i++]!;
    if (code > maxCode) throw aboveMax(code);
    let run = 0;
    let scale = 1;
    let digits = 0;
    for (;;) {
      if (i >= bytes.length) throw new Error(CUT);
      const b = bytes[i++]!;
      if (++digits > 5) throw new Error('The class data holds a run length too long to be a point count.');
      run += (b & 127) * scale;
      scale *= 128;
      if (b < 128) break;
    }
    if (run === 0) throw new Error('The class data holds an empty run.');
    if (run > count - at) throw new Error(`The class data holds more points than the ${count.toLocaleString('en-US')} it declares.`);
    out.fill(code, at, at + run);
    at += run;
  }
  if (at !== count) throw wrongCount(at);
  return out;
}

const hex8 = (n: number): string => (n >>> 0).toString(16).padStart(8, '0');

/** FNV-1a (32-bit) of a class buffer, as 8 hex digits. A damage check, not a signature. */
export function hashClassCodes(codes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < codes.length; i++) h = Math.imul(h ^ codes[i]!, 0x01000193);
  return hex8(h);
}

/** Points the positions checksum reads at most, spread evenly over the buffer. */
const CHECKSUM_POINTS = 65_536;

/**
 * A checksum of the loaded positions, as 16 hex digits: the point count and the
 * exact bits of up to 65,536 evenly spaced points. Two loads of one file that
 * kept different records (another sampling step, another sampler) differ here
 * even at the same count. Positions are fixed for a loaded scan's life, so the
 * value does not move with placement or coordinate system changes.
 */
export function positionsChecksum(positions: Float32Array): string {
  const points = Math.floor(positions.length / 3);
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, points * 3);
  const step = Math.max(1, Math.floor(points / CHECKSUM_POINTS));
  let a = Math.imul(0x811c9dc5 ^ points, 0x01000193);
  let b = Math.imul(0x9e3779b9 ^ points, 0x85ebca6b);
  for (let p = 0; p < points; p += step) {
    for (let k = p * 3; k < p * 3 + 3; k++) {
      const v = bits[k]!;
      a = Math.imul(a ^ v, 0x01000193);
      a ^= a >>> 15;
      b = Math.imul(b ^ ((v << 13) | (v >>> 19)), 0xc2b2ae35);
      b ^= b >>> 13;
    }
  }
  return hex8(a) + hex8(b);
}

// ── the session field ───────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= MAX_CLASS_POINTS;
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_SESSION_ID_CHARS;
/** C0 and C1 controls, DEL and the Unicode line and paragraph separators: none belongs in a name or an id. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const isClean = (v: string): boolean => !CONTROL_CHARACTER.test(v);
/**
 * A method tag as the registry writes it: a dotted lower-case id, `@`, a
 * version number. The text reaches export comments and report metadata, so
 * nothing else is read; whether this viewer knows the id is the restore's check.
 */
const METHOD_TAG = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+){1,8}@\d{1,6}$/;

function parseBasis(raw: unknown): ClassLoadBasis | string {
  if (!isRecord(raw)) return 'holds no record of how its scan was loaded';
  if (typeof raw.sampled !== 'boolean') return 'does not say whether its scan was a display sample';
  if (!isCount(raw.stride, 1)) return 'holds a sampling step that is not a whole number of 1 or more';
  if (raw.decoded !== undefined && !isCount(raw.decoded, 0)) return 'holds a decoded point count that is not a whole number';
  if (raw.declared !== undefined && !isCount(raw.declared, 0)) return 'holds a declared point count that is not a whole number';
  if (typeof raw.pointsCheck !== 'string' || !/^[0-9a-f]{16}$/.test(raw.pointsCheck)) return 'holds a malformed checksum of the loaded points';
  return {
    sampled: raw.sampled,
    stride: raw.stride,
    ...(raw.decoded !== undefined ? { decoded: raw.decoded } : {}),
    ...(raw.declared !== undefined ? { declared: raw.declared } : {}),
    pointsCheck: raw.pointsCheck,
  };
}

function parseEntry(raw: unknown): SessionClassChange | string {
  if (!isRecord(raw)) return 'holds an entry that is not a record';
  if (!isCount(raw.points, 1)) return 'holds a point count that is not a whole number of 1 or more';
  if (raw.state !== 'source' && raw.state !== 'cleared' && raw.state !== 'derived') return 'names a class state this viewer does not know';
  if (raw.encoding !== 'rle' && raw.encoding !== 'raw') return 'names an encoding this viewer does not read';
  if (typeof raw.data !== 'string') return 'holds class data that is not text';
  // Raw codes take one byte a point, and no well-formed entry is longer than that.
  const rawChars = base64Chars(raw.points);
  if (raw.data.length > rawChars || (raw.encoding === 'raw' && raw.data.length !== rawChars)) {
    return 'holds class data of a length its point count does not allow';
  }
  if (typeof raw.fileName !== 'string' || raw.fileName.length > MAX_SESSION_NAME_CHARS) return 'holds no source file name';
  if (!isClean(raw.fileName)) return 'holds a source file name with a line break or control character';
  if (raw.sha256 !== undefined && (typeof raw.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(raw.sha256))) return 'holds a malformed SHA-256';
  if (typeof raw.codesHash !== 'string' || !/^[0-9a-f]{8}$/.test(raw.codesHash)) return 'holds a malformed hash of its classes';
  if (raw.layerId !== undefined && !(isText(raw.layerId) && isClean(raw.layerId))) return 'holds a malformed layer id';
  if (raw.method !== undefined && !(isText(raw.method) && METHOD_TAG.test(raw.method))) return 'holds a malformed method id';
  if (raw.frame !== undefined && !(isText(raw.frame) && isClean(raw.frame))) return 'holds a malformed frame record';
  if (raw.support !== undefined && !(typeof raw.support === 'number' && raw.support >= 0 && raw.support <= 1)) return 'holds a support figure outside 0 to 1';
  const basis = parseBasis(raw.basis);
  if (typeof basis === 'string') return basis;
  const derived = raw.state === 'derived';
  return {
    ...(raw.layerId !== undefined ? { layerId: raw.layerId } : {}),
    fileName: raw.fileName,
    ...(raw.sha256 !== undefined ? { sha256: raw.sha256.toLowerCase() } : {}),
    points: raw.points,
    basis,
    state: raw.state,
    // Derive facts are read for derived codes only: nothing else has a method.
    ...(derived && raw.method !== undefined ? { method: raw.method } : {}),
    ...(derived && raw.filled === true ? { filled: true as const } : {}),
    // Hand edits on top of derived or cleared codes; source codes carry theirs in the codes.
    ...((derived || raw.state === 'cleared') && raw.edited === true ? { edited: true as const } : {}),
    ...(derived && raw.support !== undefined ? { support: raw.support } : {}),
    ...(derived && raw.frame !== undefined ? { frame: raw.frame } : {}),
    ...(derived && raw.frameStale === true ? { frameStale: true as const } : {}),
    encoding: raw.encoding,
    data: raw.data,
    codesHash: raw.codesHash,
  };
}

/**
 * Read the session's class-changes field. Absent gives undefined. A field that
 * is malformed anywhere is refused whole: the result has no layers and says
 * why. Never throws, so the rest of the session still opens.
 */
export function parseSessionClassChanges(raw: unknown): SessionClassChanges | undefined {
  if (raw === undefined || raw === null) return undefined;
  const refuse = (why: string): SessionClassChanges => ({ version: CLASS_CHANGES_VERSION, layers: [], refused: why });
  if (!isRecord(raw)) return refuse('the class data in the session is not a record');
  if (raw.version !== CLASS_CHANGES_VERSION) return refuse('the class data in the session was written in a form this viewer does not read');
  if (!Array.isArray(raw.layers)) return refuse('the class data in the session holds no list of scans');
  if (raw.layers.length > MAX_CLASS_CHANGE_LAYERS) return refuse('the class data in the session names more scans than this viewer will load');
  let chars = 0;
  for (const e of raw.layers) if (isRecord(e) && typeof e.data === 'string') chars += e.data.length;
  if (chars > MAX_CLASS_DATA_CHARS) return refuse('the class data in the session is too large for this viewer to load');
  const layers: SessionClassChange[] = [];
  for (const e of raw.layers) {
    const entry = parseEntry(e);
    if (typeof entry === 'string') return refuse(`the class data in the session ${entry}`);
    layers.push(entry);
  }
  return layers.length > 0 ? { version: CLASS_CHANGES_VERSION, layers } : undefined;
}

/** The field as it is written: the reader's refusal note dropped, absent when it holds no scan. */
export function writableClassChanges(block: SessionClassChanges | undefined): SessionClassChanges | undefined {
  if (!block || block.layers.length === 0) return undefined;
  return { version: CLASS_CHANGES_VERSION, layers: block.layers };
}

// ── matching ────────────────────────────────────────────────────────────────

/** The open scan's side of a match. */
export interface LiveClassTarget {
  readonly points: number;
  readonly basis: ClassLoadBasis;
  /** Whole-file SHA-256 of the open scan's source, or null when none is held. */
  readonly sha256: string | null;
  /**
   * The session import's own verdict that this scan is the session's scan (a
   * strong match, or the user's word). Read only when a digest is missing.
   */
  readonly confirmed: boolean;
  /** Whether the open scan carries classes. */
  readonly hasClasses: boolean;
  /**
   * A row at zero lies below the scan's origin, which the reader takes from the
   * other points (`sanitizeCloud.ts`). A session of version 0.7.2 states the
   * checksum of the same points about zero, so for a full load of the same file
   * another checksum is no mismatch.
   */
  readonly zeroBelowOrigin?: boolean;
}

/**
 * Why stored classes must not be applied to the open scan, as a clause that
 * follows "because", or null when every check passes: the same source file,
 * the same loaded point count, the same load basis and the same loaded points.
 */
export function classChangeMismatch(entry: SessionClassChange, live: LiveClassTarget): string | null {
  if (entry.sha256 && live.sha256) {
    if (entry.sha256.toLowerCase() !== live.sha256.toLowerCase()) return 'the open file is not the file they were made on (its SHA-256 differs)';
  } else if (!live.confirmed) {
    return 'the open file could not be confirmed as their source (no SHA-256 to compare)';
  }
  const n = (v: number): string => v.toLocaleString('en-US');
  const a = entry.basis;
  const b = live.basis;
  if (a.sampled && !b.sampled) return 'they were made on a display sample of the file and the scan is now loaded in full';
  if (!a.sampled && b.sampled) return 'they were made on the scan loaded in full and it is now a display sample';
  if (entry.points !== live.points) return `they cover ${n(entry.points)} points and the open scan holds ${n(live.points)}`;
  if (a.stride !== b.stride || a.decoded !== b.decoded || a.declared !== b.declared) {
    return a.sampled ? 'they were made on a different display sample of the file' : 'the file was read differently when they were made';
  }
  // Two full loads of one file hold the same records in the same order, about whichever origin.
  const sameRecords = live.zeroBelowOrigin && !a.sampled && entry.sha256 && live.sha256;
  if (a.pointsCheck !== b.pointsCheck && !sameRecords) return 'the loaded points differ from the ones they were made on';
  if (entry.state === 'source' && !live.hasClasses) return 'the open scan has no classes of its own to edit';
  return null;
}
