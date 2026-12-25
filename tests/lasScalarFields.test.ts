/**
 * The scalar Extra Bytes fields of one stored record: which descriptors are
 * listed, where each value sits, and the text shown for it. Values are written
 * byte by byte from the LAS 1.4 R15 layout.
 */
import { describe, expect, it } from 'vitest';
import { decodeScalarFields, scalarFieldLayout, type ScalarFieldLayout } from '../src/io/lasScalarFields';
import { NO_DATA, OFFSET, SCALE, descriptors, type FieldSpec } from './helpers/scalarFieldsLas';

function layoutOf(fields: readonly FieldSpec[], width: number): ScalarFieldLayout {
  const layout = scalarFieldLayout(descriptors(fields), width);
  if ('problem' in layout) throw new Error(layout.problem);
  return layout;
}

/** The value text of one field whose raw bytes `write` puts at byte 0. */
function one(f: FieldSpec, width: number, write: (dv: DataView) => void): string {
  const extra = new Uint8Array(width);
  write(new DataView(extra.buffer));
  return decodeScalarFields(layoutOf([f], width), extra)[0]!.value;
}

describe('scalar types', () => {
  it('reads types 1 to 10', () => {
    expect(one({ type: 1, name: 'a' }, 1, (d) => d.setUint8(0, 200))).toBe('200');
    expect(one({ type: 2, name: 'a' }, 1, (d) => d.setInt8(0, -5))).toBe('-5');
    expect(one({ type: 3, name: 'a' }, 2, (d) => d.setUint16(0, 40000, true))).toBe('40000');
    expect(one({ type: 4, name: 'a' }, 2, (d) => d.setInt16(0, -300, true))).toBe('-300');
    expect(one({ type: 5, name: 'a' }, 4, (d) => d.setUint32(0, 4000000000, true))).toBe('4000000000');
    expect(one({ type: 6, name: 'a' }, 4, (d) => d.setInt32(0, -70000, true))).toBe('-70000');
    expect(one({ type: 7, name: 'a' }, 8, (d) => d.setBigUint64(0, 18446744073709551615n, true))).toBe('18446744073709551615');
    expect(one({ type: 8, name: 'a' }, 8, (d) => d.setBigInt64(0, -9007199254740993n, true))).toBe('-9007199254740993');
    expect(one({ type: 9, name: 'a' }, 4, (d) => d.setFloat32(0, 0.1, true))).toBe('0.1');
    expect(one({ type: 10, name: 'a' }, 8, (d) => d.setFloat64(0, -2.75, true))).toBe('-2.75');
  });

  it('places a field after a type 0 run and after 2 and 3 value fields', () => {
    // 3 undocumented bytes, 2 x u16 (type 13), 3 x u8 (type 21), then a u16.
    const layout = layoutOf([{ type: 0, options: 3 }, { type: 13, name: 'pair' }, { type: 21, name: 'triple' }, { type: 3, name: 'last' }], 12);
    const extra = new Uint8Array(12).fill(0xee);
    new DataView(extra.buffer).setUint16(10, 321, true);
    expect(decodeScalarFields(layout, extra).map((f) => [f.label, f.value])).toEqual([['last', '321']]);
    expect(layout).toMatchObject({ skipped: 3, reservedAt: null });
  });

  it('lists nothing after a reserved type, whose width is not known', () => {
    const layout = layoutOf([{ type: 1, name: 'first' }, { type: 40, name: 'odd' }, { type: 1, name: 'after' }], 8);
    expect(layout.fields.map((f) => f.label)).toEqual(['first']);
    expect(layout.reservedAt).toBe(2);
  });
});

describe('no-data, scale and offset', () => {
  it('tests the raw value for no-data before the scale', () => {
    const f: FieldSpec = { type: 3, name: 'a', options: NO_DATA | SCALE | OFFSET, noData: 100n, scale: 0.01, offset: 99 };
    expect(one(f, 2, (d) => d.setUint16(0, 100, true))).toBe('no data');
    // 1 * 0.01 + 99 = 99.01; 100 is no-data only as a raw value, so raw 0 shows 99.
    expect(one(f, 2, (d) => d.setUint16(0, 1, true))).toBe('99.01');
    expect(one({ ...f, scale: 1, offset: 1 }, 2, (d) => d.setUint16(0, 99, true))).toBe('100');
  });

  it('reads a signed, a 64-bit and a float no-data value', () => {
    expect(one({ type: 4, name: 'a', options: NO_DATA, noData: -9999n }, 2, (d) => d.setInt16(0, -9999, true))).toBe('no data');
    expect(one({ type: 8, name: 'a', options: NO_DATA, noData: -9007199254740993n }, 8, (d) => d.setBigInt64(0, -9007199254740993n, true))).toBe('no data');
    expect(one({ type: 8, name: 'a', options: NO_DATA, noData: -9007199254740993n }, 8, (d) => d.setBigInt64(0, -9007199254740992n, true))).toBe('-9007199254740992');
    expect(one({ type: 9, name: 'a', options: NO_DATA, noData: -9999.1 }, 4, (d) => d.setFloat32(0, -9999.1, true))).toBe('no data');
    expect(one({ type: 10, name: 'a', options: NO_DATA, noData: NaN }, 8, (d) => d.setFloat64(0, NaN, true))).toBe('no data');
  });

  it('ignores a scale, offset or no-data value whose option bit is clear', () => {
    expect(one({ type: 3, name: 'a', noData: 7n, scale: 0.5, offset: 10 }, 2, (d) => d.setUint16(0, 7, true))).toBe('7');
  });

  it('scales without float noise and keeps 64-bit digits', () => {
    expect(one({ type: 3, name: 'a', options: SCALE, scale: 0.01 }, 2, (d) => d.setUint16(0, 1234, true))).toBe('12.34');
    expect(one({ type: 5, name: 'a', options: SCALE, scale: 0.1 }, 4, (d) => d.setUint32(0, 3, true))).toBe('0.3');
    expect(one({ type: 7, name: 'a', options: SCALE | OFFSET, scale: 0.001, offset: 5 }, 8, (d) => d.setBigUint64(0, 9007199254740993001n, true))).toBe('9007199254740998.001');
    // 18446744073709551615 * 1.000000000000001 = 18446744073709570061.744073709551615, cut to 32 characters.
    expect(one({ type: 7, name: 'a', options: SCALE, scale: 1.000000000000001 }, 8, (d) => d.setBigUint64(0, 18446744073709551615n, true))).toBe('18446744073709570061.74407370955');
    // Exact product 0.03762970455037203932...: a fraction with no long whole part is shown as a double.
    expect(one({ type: 10, name: 'a', options: SCALE, scale: 0.3048006096012192 }, 8, (d) => d.setFloat64(0, 0.1234567890123456, true))).toBe('0.03762970455037204');
  });

  it('gives no value for a non-finite value, scale or offset, or a zero scale', () => {
    expect(one({ type: 9, name: 'a' }, 4, (d) => d.setFloat32(0, NaN, true))).toBe('no value (stored as NaN)');
    expect(one({ type: 10, name: 'a' }, 8, (d) => d.setFloat64(0, Infinity, true))).toBe('no value (stored as Infinity)');
    for (const f of [{ scale: NaN, options: SCALE }, { scale: 0, options: SCALE }, { offset: Infinity, options: OFFSET }]) {
      expect(one({ type: 3, name: 'a', ...f }, 2, (d) => d.setUint16(0, 12, true))).toBe('no value (stored 12, scale or offset not usable)');
    }
    expect(one({ type: 10, name: 'a', options: SCALE, scale: 1e300 }, 8, (d) => d.setFloat64(0, 1e300, true))).toBe('no value (stored 1e+300, scaled value out of range)');
  });
});

describe('names and the producer\'s text', () => {
  it('labels blank and repeated names by position', () => {
    const layout = layoutOf([{ type: 1, name: 'echo' }, { type: 1 }, { type: 1, name: 'echo' }, { type: 1, name: 'alone' }], 4);
    expect(layout.fields.map((f) => f.label)).toEqual(['echo (field 1)', 'Field 2 (no name)', 'echo (field 3)', 'alone']);
  });

  it('names a validity field only with its own name and type', () => {
    const layout = layoutOf([{ type: 1, name: 'intensity_valid' }, { type: 3, name: 'rgb_valid' }, { type: 1, name: 'valid' }], 4);
    expect(layout.fields.map((f) => f.validity)).toEqual([true, false, false]);
  });

  it('keeps the description as plain text of at most 32 characters', () => {
    const layout = layoutOf([
      { type: 1, name: 'a', description: 'metres' },
      { type: 1, name: 'b' },
      { type: 1, name: 'c\u0007d', description: '<b>x</b>\u202e' + 'y'.repeat(40) },
    ], 3);
    expect(layout.fields.map((f) => f.description)).toEqual(['metres', null, expect.stringMatching(/^[\x20-\x7e]{1,32}$/)]);
    expect(layout.fields[2]!.label).toBe('c?d');
  });
});

describe('a record that cannot be placed', () => {
  it('is refused when it is cut, empty, or runs past the point record', () => {
    expect(scalarFieldLayout(null, 4)).toEqual({ problem: expect.stringContaining('no description') });
    expect(scalarFieldLayout(descriptors([{ type: 1, name: 'a' }]).subarray(0, 191), 4)).toEqual({ problem: expect.stringContaining('damaged') });
    expect(scalarFieldLayout(descriptors([{ type: 7, name: 'a' }]), 4)).toEqual({ problem: expect.stringContaining('do not fit') });
  });

  it('accepts a record that leaves bytes undescribed', () => {
    expect(layoutOf([{ type: 1, name: 'a' }], 4).fields).toHaveLength(1);
  });
});
