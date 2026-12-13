/**
 * A streamed COPC whose Extra Bytes record names fewer bytes than each record
 * carries: a LAS 1.4 export of the display sample writes the settled validity
 * fields again from the flags, and the loss text names the other bytes as not
 * written too.
 */
import { describe, expect, it } from 'vitest';
import { spectralLosses } from '../src/convert/spectralLoss';
import { extraBytesUnnamedWidth, streamedSpectral } from '../src/io/sourceSpectral';

/** An Extra Bytes record: one 192-byte descriptor per `[name, data type]`. */
function record(fields: readonly (readonly [string, number])[]): Uint8Array {
  const out = new Uint8Array(fields.length * 192);
  fields.forEach(([name, type], c) => {
    out[c * 192 + 2] = type;
    out.set(new TextEncoder().encode(name), c * 192 + 4);
  });
  return out;
}

const VALIDITY = ['intensity_valid', 'rgb_valid', 'gps_time_valid'] as const;

/** A format 7 COPC whose records carry `width` Extra Bytes, with `settled` fields confirmed as flags. */
function copc(rec: Uint8Array, width: number, settled: readonly string[]) {
  return streamedSpectral({
    kind: 'copc',
    metadata: { header: { pointDataRecordFormat: 7, pointRecordLength: 36 + width }, info: { gpsTimeRange: [0, 0] } },
    extraBytesRecord: rec,
    settledValidityFields: () => settled,
  });
}

describe('Extra Bytes no named field covers', () => {
  it('counts undescribed bytes and fields with no name', () => {
    expect(extraBytesUnnamedWidth(record(VALIDITY.map((n) => [n, 1])), 6)).toBe(3);
    expect(extraBytesUnnamedWidth(record(VALIDITY.map((n) => [n, 1])), 3)).toBe(0);
    // intensity_valid (1 byte), an unnamed byte, label (2 bytes), then 2 undescribed bytes.
    expect(extraBytesUnnamedWidth(record([['intensity_valid', 1], ['', 1], ['label', 3]]), 6)).toBe(3);
    // A reserved data type leaves the layout unknown: nothing is claimed.
    expect(extraBytesUnnamedWidth(record([['intensity_valid', 1], ['odd', 31]]), 6)).toBe(0);
    expect(extraBytesUnnamedWidth(null, 6)).toBe(0);
  });

  it('LAS 1.4 names the undescribed bytes when every named field is settled', () => {
    const source = copc(record(VALIDITY.map((n) => [n, 1])), 6, VALIDITY);
    expect(source).toMatchObject({ extraBytes: 6, extraBytesFields: [...VALIDITY], extraBytesUnnamed: 3, extraBytesFromFlags: [...VALIDITY] });
    expect(spectralLosses(source, {}, 'las14')).toContain(
      '6 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid) are not written as stored: ' +
        '3 bytes with no field name are not written, and intensity_valid, rgb_valid and gps_time_valid are written from the missing-sample flags when a written point is marked missing',
    );
  });

  it('names a lost field and the undescribed bytes together', () => {
    const source = copc(record([['intensity_valid', 1], ['', 1], ['label', 3]]), 6, ['intensity_valid']);
    expect(spectralLosses(source, {}, 'las14').join('; ')).toContain(
      'are not written as stored: label and 3 bytes with no field name are not written, and intensity_valid is written from the missing-sample flags',
    );
  });

  it('one undescribed byte is named in the singular', () => {
    const source = copc(record(VALIDITY.map((n) => [n, 1])), 4, VALIDITY);
    expect(spectralLosses(source, {}, 'las14').join('; ')).toContain(': 1 byte with no field name is not written, and intensity_valid');
  });

  it('fully described bytes add nothing to the text', () => {
    const source = copc(record(VALIDITY.map((n) => [n, 1])), 3, VALIDITY);
    expect(source?.extraBytesUnnamed).toBeUndefined();
    expect(spectralLosses(source, {}, 'las14').join('; ')).toContain(
      '3 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid) are not written as stored: intensity_valid, rgb_valid and gps_time_valid are written',
    );
  });
});
