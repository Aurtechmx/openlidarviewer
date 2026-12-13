/**
 * Reads a LAS 1.4 file written by the converter back from its bytes: the
 * native intensity of each record and every Extra Bytes field by name.
 */

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** A LAS 1.4 file's native intensities and its Extra Bytes fields by name, read from the bytes. */
export function readLas14(bytes: Uint8Array): { intensity: number[]; fields: Map<string, (number | bigint)[]> } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = dv.getUint16(94, true);
  const offset = dv.getUint32(96, true);
  const vlrs = dv.getUint32(100, true);
  const recLen = dv.getUint16(105, true);
  const fmt = bytes[104];
  const n = Number(dv.getBigUint64(247, true));
  const base = [0, 0, 0, 0, 0, 0, 30, 36, 38][fmt];
  let p = headerSize;
  let record: Uint8Array | null = null;
  for (let v = 0; v < vlrs; v++) {
    const user = text(bytes.subarray(p + 2, p + 18)).replace(/\0.*$/s, '');
    const size = dv.getUint16(p + 20, true);
    if (user === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) record = bytes.subarray(p + 54, p + 54 + size);
    p += 54 + size;
  }
  const intensity = Array.from({ length: n }, (_, i) => dv.getUint16(offset + i * recLen + 12, true));
  const fields = new Map<string, (number | bigint)[]>();
  if (record) {
    let at = base;
    for (let d = 0; d < record.length / 192; d++) {
      const type = record[d * 192 + 2];
      const name = text(record.subarray(d * 192 + 4, d * 192 + 36)).replace(/\0.*$/s, '');
      const width = type === 0 ? record[d * 192 + 3] : [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8][type];
      const read = (r: number): number | bigint => {
        const o = offset + r * recLen + at;
        switch (type) {
          case 1: return dv.getUint8(o);
          case 5: return dv.getUint32(o, true);
          case 6: return dv.getInt32(o, true);
          case 7: return dv.getBigUint64(o, true);
          case 8: return dv.getBigInt64(o, true);
          case 10: return dv.getFloat64(o, true);
          default: return NaN;
        }
      };
      fields.set(name, Array.from({ length: n }, (_, r) => read(r)));
      at += width;
    }
  }
  return { intensity, fields };
}
