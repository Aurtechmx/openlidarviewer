/**
 * The class data a session file carries: one byte per loaded point, written
 * run-length encoded or raw, whichever is shorter, and read back as untrusted
 * input.
 */
import { CLASSIFIER_METHOD_TAG as TAG } from '../src/render/class/deriveClassification';
import { describe, expect, it } from 'vitest';
import {
  MAX_CLASS_DATA_CHARS,
  MAX_CLASS_CHANGE_LAYERS,
  SESSION_FILE_MAX_BYTES,
  classChangeMismatch,
  decodeClassCodes,
  encodeClassCodes,
  hashClassCodes,
  parseSessionClassChanges,
  positionsChecksum,
  writableClassChanges,
  type SessionClassChange,
} from '../src/io/sessionClassChanges';
import { MAX_SESSION_BYTES } from '../src/app/sessionIo';

const b64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64');
const roundTrip = (codes: Uint8Array): Uint8Array => decodeClassCodes(encodeClassCodes(codes), codes.length);

function entry(codes: Uint8Array, over: Partial<SessionClassChange> = {}): SessionClassChange {
  return {
    fileName: 'a.las',
    sha256: 'ab'.repeat(32),
    points: codes.length,
    basis: { sampled: false, stride: 1, pointsCheck: '0123456789abcdef' },
    state: 'source',
    ...encodeClassCodes(codes),
    codesHash: hashClassCodes(codes),
    ...over,
  };
}

describe('class code encoding', () => {
  it('round-trips an edited buffer', () => {
    const codes = new Uint8Array(10_000);
    for (let i = 0; i < codes.length; i++) codes[i] = i < 4000 ? 2 : i < 4100 ? 6 : i % 97 === 0 ? 255 : 5;
    expect([...roundTrip(codes)]).toEqual([...codes]);
  });

  it('writes an all-same buffer as one run', () => {
    const codes = new Uint8Array(3_000_000).fill(1);
    const enc = encodeClassCodes(codes);
    expect(enc.encoding).toBe('rle');
    expect(enc.data.length).toBeLessThanOrEqual(8);
    expect(roundTrip(codes).every((c) => c === 1)).toBe(true);
  });

  it('falls back to raw bytes when runs would be longer, so the worst case is one byte a point', () => {
    const codes = new Uint8Array(1001);
    for (let i = 0; i < codes.length; i++) codes[i] = i % 2 === 0 ? 2 : 5;
    const enc = encodeClassCodes(codes);
    expect(enc.encoding).toBe('raw');
    expect(enc.data.length).toBe(Math.ceil(codes.length / 3) * 4);
    expect([...roundTrip(codes)]).toEqual([...codes]);
  });

  it('round-trips an empty buffer', () => {
    const enc = encodeClassCodes(new Uint8Array(0));
    expect(enc.data).toBe('');
    expect(decodeClassCodes(enc, 0).length).toBe(0);
  });

  it('is deterministic', () => {
    const codes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 5);
    expect(encodeClassCodes(codes)).toEqual(encodeClassCodes(codes.slice()));
  });

  it('encodes and decodes 20 million points in reasonable time, both ways', () => {
    const n = 20_000_000;
    const coherent = new Uint8Array(n);
    for (let i = 0; i < n; i++) coherent[i] = (i >> 6) % 3 === 0 ? 2 : 5;
    const worst = new Uint8Array(n);
    for (let i = 0; i < n; i++) worst[i] = i & 1 ? 2 : 5;
    const t0 = performance.now();
    const a = encodeClassCodes(coherent);
    const b = encodeClassCodes(worst);
    const da = decodeClassCodes(a, n);
    const db = decodeClassCodes(b, n);
    const ms = performance.now() - t0;
    expect(a.encoding).toBe('rle');
    expect(b.encoding).toBe('raw');
    expect(b.data.length).toBeLessThanOrEqual(MAX_CLASS_DATA_CHARS);
    expect(hashClassCodes(da)).toBe(hashClassCodes(coherent));
    expect(hashClassCodes(db)).toBe(hashClassCodes(worst));
    expect(ms).toBeLessThan(15_000);
  }, 60_000);
});

describe('decoding untrusted class data', () => {
  it('refuses runs that sum below the point count', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 5]) }, 6)).toThrow(/5 points.*6/);
  });
  it('refuses runs that sum above the point count, without writing past it', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 5, 3, 0xff, 0xff, 0xff, 0x7f]) }, 6)).toThrow(/more points/);
  });
  it('refuses a zero-length run', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 0, 2, 4]) }, 4)).toThrow(/empty run/);
  });
  it('refuses a truncated run', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 0x80]) }, 4)).toThrow(/cut short/);
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 3, 5]) }, 4)).toThrow(/cut short/);
  });
  it('refuses a run length too long to be a count', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([2, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]) }, 4)).toThrow(/run length/);
  });
  it('refuses raw data of the wrong length', () => {
    expect(() => decodeClassCodes({ encoding: 'raw', data: b64([1, 2, 3]) }, 4)).toThrow(/3 points.*4/);
    expect(() => decodeClassCodes({ encoding: 'raw', data: b64([1, 2, 3, 4, 5]) }, 4)).toThrow(/5 points.*4/);
  });
  it('refuses text that is not base64', () => {
    expect(() => decodeClassCodes({ encoding: 'raw', data: 'not base64!' }, 4)).toThrow(/base64/);
    expect(() => decodeClassCodes({ encoding: 'raw', data: 'AQID' + '=' }, 3)).toThrow(/base64/);
  });
  it('refuses a class code above the allowed maximum', () => {
    expect(() => decodeClassCodes({ encoding: 'rle', data: b64([40, 4]) }, 4, 31)).toThrow(/class 40/);
    expect(() => decodeClassCodes({ encoding: 'raw', data: b64([1, 2, 32, 4]) }, 4, 31)).toThrow(/class 32/);
    expect(decodeClassCodes({ encoding: 'raw', data: b64([1, 2, 31, 4]) }, 4, 31)[2]).toBe(31);
  });
  it('refuses a point count that is not a whole number in range', () => {
    for (const n of [-1, 1.5, Number.NaN, 2 ** 32]) {
      expect(() => decodeClassCodes({ encoding: 'raw', data: '' }, n)).toThrow(/point count/);
    }
  });
});

describe('the session field', () => {
  const codes = Uint8Array.from([2, 2, 2, 6, 6, 1]);

  it('is absent when the file has none', () => {
    expect(parseSessionClassChanges(undefined)).toBeUndefined();
    expect(parseSessionClassChanges(null)).toBeUndefined();
  });

  it('reads back what it writes', () => {
    const block = { version: 1 as const, layers: [entry(codes, { state: 'derived', method: TAG, filled: true, support: 0.42, frame: 'f', frameStale: true, layerId: 'L1' })] };
    const text = JSON.stringify(writableClassChanges(block));
    expect(parseSessionClassChanges(JSON.parse(text))).toEqual(block);
  });

  it('reads the hand-edit mark on derived and cleared codes, filled or not, and not on source codes', () => {
    const marked = [
      entry(codes, { state: 'derived', method: TAG, edited: true }),
      entry(codes, { state: 'derived', method: TAG, filled: true, edited: true }),
      entry(codes, { state: 'cleared', edited: true }),
    ];
    const text = JSON.stringify(writableClassChanges({ version: 1, layers: marked }));
    expect(parseSessionClassChanges(JSON.parse(text))!.layers).toEqual(marked);
    const source = parseSessionClassChanges({ version: 1, layers: [{ ...entry(codes), edited: true }] });
    expect(source!.layers[0]).toEqual(entry(codes));
  });

  it('never writes the refusal note or an empty block', () => {
    expect(writableClassChanges({ version: 1, layers: [], refused: 'x' })).toBeUndefined();
    expect(writableClassChanges(undefined)).toBeUndefined();
  });

  const bad: Array<[string, unknown]> = [
    ['not an object', 7],
    ['a later version', { version: 2, layers: [] }],
    ['layers that are not a list', { version: 1, layers: {} }],
    ['too many layers', { version: 1, layers: Array.from({ length: MAX_CLASS_CHANGE_LAYERS + 1 }, () => entry(codes)) }],
    ['an entry that is not an object', { version: 1, layers: [3] }],
    ['a missing point count', { version: 1, layers: [{ ...entry(codes), points: undefined }] }],
    ['a negative point count', { version: 1, layers: [entry(codes, { points: -6 })] }],
    ['a fractional point count', { version: 1, layers: [entry(codes, { points: 6.5 })] }],
    ['an unknown state', { version: 1, layers: [{ ...entry(codes), state: 'edited' }] }],
    ['an unknown encoding', { version: 1, layers: [{ ...entry(codes), encoding: 'zip' }] }],
    ['data that is not text', { version: 1, layers: [{ ...entry(codes), data: [1, 2] }] }],
    ['a malformed digest', { version: 1, layers: [entry(codes, { sha256: 'xyz' })] }],
    ['a missing load basis', { version: 1, layers: [{ ...entry(codes), basis: null }] }],
    ['a zero stride', { version: 1, layers: [entry(codes, { basis: { sampled: false, stride: 0, pointsCheck: '0123456789abcdef' } })] }],
    ['a malformed position checksum', { version: 1, layers: [entry(codes, { basis: { sampled: false, stride: 1, pointsCheck: 'nope' } })] }],
    ['a malformed codes hash', { version: 1, layers: [entry(codes, { codesHash: '12' })] }],
    ['an over-long method id', { version: 1, layers: [entry(codes, { state: 'derived', method: 'm'.repeat(300) })] }],
    ['raw data longer than its point count allows', { version: 1, layers: [entry(codes, { encoding: 'raw', data: 'A'.repeat(400) })] }],
  ];
  for (const [name, raw] of bad) {
    it(`refuses the whole field for ${name}, with a reason and no layers`, () => {
      const out = parseSessionClassChanges(raw);
      expect(out?.layers).toEqual([]);
      expect(out?.refused).toMatch(/\S/);
    });
  }

  it('refuses class data above the size cap without decoding it', () => {
    const big = 'A'.repeat(MAX_CLASS_DATA_CHARS / 2 + 4);
    const out = parseSessionClassChanges({ version: 1, layers: [entry(codes, { encoding: 'rle', data: big }), entry(codes, { encoding: 'rle', data: big })] });
    expect(out?.layers).toEqual([]);
    expect(out?.refused).toMatch(/too large/);
  });

  it('holds the same whole-file ceiling the session reader enforces', () => {
    expect(SESSION_FILE_MAX_BYTES).toBe(MAX_SESSION_BYTES);
    expect(MAX_CLASS_DATA_CHARS).toBeLessThanOrEqual(SESSION_FILE_MAX_BYTES / 2);
  });
});

describe('matching class data to the open scan', () => {
  const codes = Uint8Array.from([2, 2, 6]);
  const e = entry(codes, { basis: { sampled: true, stride: 4, decoded: 12, declared: 12, pointsCheck: 'aaaaaaaaaaaaaaaa' } });
  const live = { points: 3, basis: e.basis, sha256: e.sha256!, confirmed: false, hasClasses: true };

  it('accepts the same file loaded the same way', () => {
    expect(classChangeMismatch(e, live)).toBeNull();
  });
  it('refuses a different file digest, whatever else matches', () => {
    expect(classChangeMismatch(e, { ...live, sha256: 'cd'.repeat(32), confirmed: true })).toMatch(/not the file/);
  });
  it('compares digests without regard to letter case', () => {
    expect(classChangeMismatch(e, { ...live, sha256: e.sha256!.toUpperCase() })).toBeNull();
  });
  it('without a digest on either side, applies only on a confirmed match', () => {
    expect(classChangeMismatch(e, { ...live, sha256: null })).toMatch(/could not be confirmed/);
    expect(classChangeMismatch(e, { ...live, sha256: null, confirmed: true })).toBeNull();
    expect(classChangeMismatch({ ...e, sha256: undefined }, { ...live, confirmed: true })).toBeNull();
    expect(classChangeMismatch({ ...e, sha256: undefined }, live)).toMatch(/could not be confirmed/);
  });
  it('refuses a different point count', () => {
    expect(classChangeMismatch(e, { ...live, points: 4 })).toMatch(/3 points.*4/);
  });
  it('refuses a full load against a display sample, and a different sample', () => {
    expect(classChangeMismatch(e, { ...live, basis: { ...e.basis, sampled: false, stride: 1 } })).toMatch(/display sample/);
    expect(classChangeMismatch({ ...e, basis: { ...e.basis, sampled: false, stride: 1 } }, live)).toMatch(/in full/);
    expect(classChangeMismatch(e, { ...live, basis: { ...e.basis, stride: 8 } })).toMatch(/different display sample/);
    expect(classChangeMismatch(e, { ...live, basis: { ...e.basis, decoded: 11 } })).toMatch(/different display sample/);
  });
  it('refuses the same counts over different loaded points', () => {
    expect(classChangeMismatch(e, { ...live, basis: { ...e.basis, pointsCheck: 'bbbbbbbbbbbbbbbb' } })).toMatch(/loaded points differ/);
  });
  it('accepts other positions of the same records only for a full load of the same file with a row at zero below its origin', () => {
    const full = { ...e, basis: { ...e.basis, sampled: false, stride: 1, decoded: 3, declared: 3 } };
    const open = { ...live, basis: { ...full.basis, pointsCheck: 'bbbbbbbbbbbbbbbb' }, zeroBelowOrigin: true };
    expect(classChangeMismatch(full, open)).toBeNull();
    expect(classChangeMismatch(full, { ...open, zeroBelowOrigin: false })).toMatch(/loaded points differ/);
    expect(classChangeMismatch(full, { ...open, sha256: null, confirmed: true })).toMatch(/loaded points differ/);
    expect(classChangeMismatch(e, { ...open, basis: { ...e.basis, pointsCheck: 'bbbbbbbbbbbbbbbb' } })).toMatch(/loaded points differ/);
  });
  it('refuses hand-edited file classes on a scan that has no classes', () => {
    expect(classChangeMismatch(e, { ...live, hasClasses: false })).toMatch(/no classes/);
  });
});

describe('the loaded-points checksum', () => {
  it('is 16 hex digits, stable, and changes when a point moves or the count changes', () => {
    const p = Float32Array.from({ length: 3000 }, (_, i) => Math.sin(i) * 100);
    const a = positionsChecksum(p);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(positionsChecksum(p.slice())).toBe(a);
    const moved = p.slice(); moved[1500] += 0.5;
    expect(positionsChecksum(moved)).not.toBe(a);
    expect(positionsChecksum(p.subarray(0, 2997))).not.toBe(a);
  });
  it('samples a large buffer rather than reading all of it', () => {
    const p = new Float32Array(3 * 5_000_000);
    for (let i = 0; i < p.length; i += 997) p[i] = i;
    const t0 = performance.now();
    positionsChecksum(p);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
