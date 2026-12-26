/**
 * lasClassLookup.ts: the LAS Classification Lookup record (user id
 * `LASF_Spec`, record id 0).
 *
 * The record is 256 entries of 16 bytes (255 in LAS 1.2): an unsigned class
 * number and a 15-byte description. A producer uses it to say what its own class numbers
 * mean, typically the user-definable classes 64 to 255 of LAS 1.4, so the
 * meaning of those numbers travels only with this record.
 *
 * Pure: no DOM, no I/O.
 */

import { decodeLasText } from './crs';

/** One class number and the producer's description of it. */
export interface ClassLookupEntry {
  readonly code: number;
  readonly description: string;
}

const VLR_HEADER = 54;
const USER_ID = 'LASF_Spec';
export const CLASS_LOOKUP_RECORD_ID = 0;
const ENTRY_BYTES = 16;
const DESCRIPTION_BYTES = 15;
/** The record holds 256 entries (LAS 1.4 R15, Classification Lookup). */
export const CLASS_LOOKUP_ENTRIES = 256;
export const CLASS_LOOKUP_BYTES = CLASS_LOOKUP_ENTRIES * ENTRY_BYTES;
/** LAS 1.2 states "255 recs X 16 byte struct len" for the same record. */
const CLASS_LOOKUP_BYTES_LAS12 = 255 * ENTRY_BYTES;

const isStandardLength = (bytes: number): boolean => bytes === CLASS_LOOKUP_BYTES || bytes === CLASS_LOOKUP_BYTES_LAS12;

/**
 * The entries of a Classification Lookup payload that carry a description, in
 * stored order. A class number listed twice keeps its first description.
 * Returns null when no entry has a description, and for a payload whose length
 * no LAS version states: some files hold a text list under this record id, and
 * cutting it into entries gives wrong names.
 */
export function parseClassLookup(payload: Uint8Array): ClassLookupEntry[] | null {
  if (!isStandardLength(payload.length)) return null;
  const out: ClassLookupEntry[] = [];
  const seen = new Set<number>();
  for (let at = 0; at + ENTRY_BYTES <= payload.length; at += ENTRY_BYTES) {
    const code = payload[at];
    const description = decodeLasText(payload.subarray(at + 1, at + ENTRY_BYTES));
    if (description.trim() === '' || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, description });
  }
  return out.length > 0 ? out : null;
}

/** What a VLR block says of the class names. */
interface ClassLookupRead {
  /** The named entries, or null when there are none or the block stops before them. */
  readonly entries: ClassLookupEntry[] | null;
  /** The block has a record of another length and no standard one. */
  readonly unreadable: boolean;
}

/** The Classification Lookup of the VLR block: its first record of the standard length. */
export function readClassLookupRecord(buffer: ArrayBuffer, headerSize: number, vlrCount: number): ClassLookupRead {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let p = headerSize;
  let unreadable = false;
  for (let v = 0; v < vlrCount && p + VLR_HEADER <= buffer.byteLength; v++) {
    const size = view.getUint16(p + 20, true);
    let user = '';
    for (let k = 0; k < 16 && bytes[p + 2 + k] !== 0; k++) user += String.fromCharCode(bytes[p + 2 + k]);
    if (user === USER_ID && view.getUint16(p + 18, true) === CLASS_LOOKUP_RECORD_ID) {
      if (isStandardLength(size)) {
        const whole = p + VLR_HEADER + size <= buffer.byteLength;
        return { entries: whole ? parseClassLookup(bytes.subarray(p + VLR_HEADER, p + VLR_HEADER + size)) : null, unreadable: false };
      }
      unreadable = true;
    }
    p += VLR_HEADER + size;
  }
  return { entries: null, unreadable };
}

/**
 * The 4,096-byte record payload for `entries`, in the order given, with the
 * unused entries zero. A description is written as UTF-8 and cut at the last
 * whole character that fits 15 bytes; one read from a file always fits.
 */
export function encodeClassLookup(entries: readonly ClassLookupEntry[]): Uint8Array {
  const out = new Uint8Array(CLASS_LOOKUP_BYTES);
  const enc = new TextEncoder();
  entries.slice(0, CLASS_LOOKUP_ENTRIES).forEach((e, i) => {
    const at = i * ENTRY_BYTES;
    out[at] = e.code & 0xff;
    const text = enc.encode(e.description);
    let end = Math.min(DESCRIPTION_BYTES, text.length);
    if (end < text.length) while (end > 0 && (text[end] & 0xc0) === 0x80) end--;
    out.set(text.subarray(0, end), at + 1);
  });
  return out;
}
