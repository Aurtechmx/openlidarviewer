/**
 * pcdDataLine.ts: where a PCD header ends and its body begins.
 *
 * The body starts right after the line feed that ends the DATA line (PCL reads
 * the header line by line and takes the stream position after that line). The
 * DATA line may end in LF or CRLF and may carry trailing spaces; all of it is
 * header. three.js's PCDLoader instead takes the body to start one character
 * after the encoding word, which leaves the LF of a CRLF, or a trailing space,
 * in front of a binary payload and shifts every record. {@link pcdLoaderInput}
 * hands it a copy whose DATA line ends in a single LF, so it starts where the
 * other readers start. The payload bytes are not changed.
 *
 * Pure: no DOM, no I/O.
 */

/** How the DATA line ends. */
export type PcdDataLineEnd = 'lf' | 'lone-cr' | 'none';

export interface PcdDataLine {
  /** Offset just past the line ending of the DATA line: the first body byte. */
  readonly bodyOffset: number;
  readonly ending: PcdDataLineEnd;
}

/**
 * Locate the DATA line by a byte scan, without decoding the (possibly binary,
 * possibly huge) body as text. DATA must open a line. When no DATA line is
 * found the whole buffer is header, so the caller's DATA pattern still gets
 * its chance to fail.
 */
export function pcdDataLine(buffer: ArrayBuffer): PcdDataLine {
  const bytes = new Uint8Array(buffer);
  const n = bytes.length;
  for (let i = 1; i + 3 < n; i++) {
    const prev = bytes[i - 1];
    if (prev !== 10 && prev !== 13) continue;
    if (
      (bytes[i] === 0x44 || bytes[i] === 0x64) && // D d
      (bytes[i + 1] === 0x41 || bytes[i + 1] === 0x61) && // A a
      (bytes[i + 2] === 0x54 || bytes[i + 2] === 0x74) && // T t
      (bytes[i + 3] === 0x41 || bytes[i + 3] === 0x61) // A a
    ) {
      let j = i + 4;
      while (j < n && bytes[j] !== 10 && bytes[j] !== 13) j++;
      if (j >= n) return { bodyOffset: n, ending: 'none' };
      if (bytes[j] === 10) return { bodyOffset: j + 1, ending: 'lf' };
      // A CR ends the line only as the first half of a CRLF pair. A lone CR
      // leaves the line open for a reader that reads to the next LF, which
      // would then be a payload byte.
      if (j + 1 < n && bytes[j + 1] === 10) return { bodyOffset: j + 2, ending: 'lf' };
      return { bodyOffset: j + 1, ending: 'lone-cr' };
    }
  }
  return { bodyOffset: n, ending: 'none' };
}

/**
 * The bytes to give PCDLoader. It starts the body at `tokenEnd + 1`, one
 * character after the encoding word; when that is not `bodyOffset`, the DATA
 * line's ending is replaced by one LF so both start at the same payload byte.
 * PCDLoader also slices an ascii body from the decoded text at a byte offset,
 * so each non-ASCII header byte (an accented comment, say) is replaced with
 * `?` to keep characters and bytes in step. `tokenEnd` is a byte offset.
 */
export function pcdLoaderInput(buffer: ArrayBuffer, tokenEnd: number, bodyOffset: number): ArrayBuffer {
  const src = new Uint8Array(buffer);
  let ascii = true;
  for (let i = 0; i < tokenEnd; i++) {
    if (src[i] > 0x7f) {
      ascii = false;
      break;
    }
  }
  if (ascii && tokenEnd + 1 >= bodyOffset) return buffer;
  const join = tokenEnd + 1 >= bodyOffset;
  const out = join ? src.slice() : new Uint8Array(tokenEnd + 1 + (src.length - bodyOffset));
  if (!join) {
    out.set(src.subarray(0, tokenEnd), 0);
    out[tokenEnd] = 10;
    out.set(src.subarray(bodyOffset), tokenEnd + 1);
  }
  if (!ascii) for (let i = 0; i < tokenEnd; i++) if (out[i] > 0x7f) out[i] = 0x3f;
  return out.buffer;
}

/**
 * The file with the padding inside its FIELDS, SIZE, TYPE and COUNT lines
 * reduced to single spaces. Some exporters align these columns, and PCDLoader
 * counts each extra space as a field. The points are not touched.
 */
export function pcdFieldSpacing(buffer: ArrayBuffer): ArrayBuffer {
  const { bodyOffset, ending } = pcdDataLine(buffer);
  if (ending === 'none') return buffer;
  const bytes = new Uint8Array(buffer);
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, bodyOffset));
  const aligned = header.replace(/^(FIELDS|SIZE|TYPE|COUNT) ([^\r\n]*)/gim,
    (_, key: string, values: string) => key + ' ' + values.replace(/[ \t]+/g, ' ').replace(/^ | $/g, ''));
  if (aligned === header) return buffer;
  const result = new Uint8Array(aligned.length + bytes.length - bodyOffset);
  // One byte per header character, as in pcdLoaderInput.
  for (let i = 0; i < aligned.length; i++) result[i] = aligned.charCodeAt(i) <= 127 ? aligned.charCodeAt(i) : 63;
  result.set(bytes.subarray(bodyOffset), aligned.length);
  return result.buffer;
}
