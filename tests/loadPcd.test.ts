import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPcd } from '../src/io/loadPcd';
import { F4, pcdBytes } from './helpers/pcdBytes';

/** Read a fixture as a tightly-sliced ArrayBuffer. */
function loadFixture(name: string): ArrayBuffer {
  const file = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

/** Build a minimal binary PCD with `x y z` float32 fields. */
function makeBinaryPcd(points: [number, number, number][]): ArrayBuffer {
  const header =
    `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\n` +
    `COUNT 1 1 1\nWIDTH ${points.length}\nHEIGHT 1\n` +
    `VIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${points.length}\nDATA binary\n`;
  const headerBytes = new TextEncoder().encode(header);
  const buf = new ArrayBuffer(headerBytes.length + points.length * 12);
  new Uint8Array(buf).set(headerBytes, 0);
  const view = new DataView(buf);
  points.forEach((p, i) => {
    const base = headerBytes.length + i * 12;
    view.setFloat32(base, p[0], true);
    view.setFloat32(base + 4, p[1], true);
    view.setFloat32(base + 8, p[2], true);
  });
  return buf;
}

describe('loadPcd — ASCII', () => {
  test('decodes the 4-point ASCII fixture', async () => {
    const pc = await loadPcd(loadFixture('tiny.pcd'), 'tiny.pcd');
    expect(pc.pointCount).toBe(4);
    expect(pc.sourceFormat).toBe('pcd');
  });

  test('positions are recentred about the floored-min origin', async () => {
    const pc = await loadPcd(loadFixture('tiny.pcd'));
    expect(pc.origin).toEqual([1, 2, 3]); // floored min of (1,2,3)
    // First point (1,2,3) recentres to the local origin.
    expect(pc.positions[0]).toBeCloseTo(0, 5);
    expect(pc.positions[1]).toBeCloseTo(0, 5);
    expect(pc.positions[2]).toBeCloseTo(0, 5);
    // Last point (10,11,12) → local (9,9,9).
    expect(pc.positions[9]).toBeCloseTo(9, 5);
  });

  test('a 0–1 intensity field is rescaled to the full Uint16 range', async () => {
    const pc = await loadPcd(loadFixture('tiny.pcd'));
    expect(pc.intensity).toBeInstanceOf(Uint16Array);
    expect(pc.intensity!).toHaveLength(4);
    expect(pc.intensity![0]).toBe(Math.round(0.25 * 65535));
    expect(pc.intensity![3]).toBe(65535);
    // The fixture carries no rgb or normals.
    expect(pc.colors).toBeUndefined();
    expect(pc.normals).toBeUndefined();
  });
});

describe('loadPcd — binary', () => {
  test('decodes a minimal binary PCD', async () => {
    const pc = await loadPcd(makeBinaryPcd([
      [0, 0, 0],
      [2, 4, 6],
      [8, 10, 12],
    ]));
    expect(pc.pointCount).toBe(3);
    expect(pc.origin).toEqual([0, 0, 0]);
    expect(pc.positions[6]).toBeCloseTo(8, 5);
  });
});

/** Build a minimal binary PCD whose `x y z` fields are 8-byte floats. */
function makeDoubleBinaryPcd(points: [number, number, number][]): ArrayBuffer {
  const header =
    `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\n` +
    `COUNT 1 1 1\nWIDTH ${points.length}\nHEIGHT 1\n` +
    `VIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${points.length}\nDATA binary\n`;
  const headerBytes = new TextEncoder().encode(header);
  const buf = new ArrayBuffer(headerBytes.length + points.length * 24);
  new Uint8Array(buf).set(headerBytes, 0);
  const view = new DataView(buf);
  points.forEach((p, i) => {
    const base = headerBytes.length + i * 24;
    view.setFloat64(base, p[0], true);
    view.setFloat64(base + 8, p[1], true);
    view.setFloat64(base + 16, p[2], true);
  });
  return buf;
}

describe('loadPcd — UTM-scale coordinates keep sub-millimetre precision', () => {
  // A bare f32 snaps 500000.123 to a ~3 cm grid and 4000000.123 to ~25 cm —
  // the origin subtraction must happen in f64, BEFORE the f32 narrowing, for
  // the coordinate-bridge contract to mean anything.
  const utmPoints: [number, number, number][] = [
    [500000.123, 4000000.123, 210.25],
    [500010.623, 4000010.623, 215.75],
  ];

  test('ascii body: origin + local position reconstructs within 1 mm', async () => {
    const pcd =
      `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\n` +
      `COUNT 1 1 1\nWIDTH 2\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 2\nDATA ascii\n` +
      utmPoints.map((p) => p.join(' ')).join('\n') + '\n';
    const pc = await loadPcd(new TextEncoder().encode(pcd).buffer, 'utm.pcd');
    expect(pc.pointCount).toBe(2);
    for (let i = 0; i < 2; i++) {
      expect(Math.abs(pc.positions[i * 3] + pc.origin[0] - utmPoints[i][0])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 1] + pc.origin[1] - utmPoints[i][1])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 2] + pc.origin[2] - utmPoints[i][2])).toBeLessThan(0.001);
    }
  });

  test('binary body with 8-byte float fields: reconstructs within 1 mm', async () => {
    const pc = await loadPcd(makeDoubleBinaryPcd(utmPoints), 'utm-f64.pcd');
    expect(pc.pointCount).toBe(2);
    for (let i = 0; i < 2; i++) {
      expect(Math.abs(pc.positions[i * 3] + pc.origin[0] - utmPoints[i][0])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 1] + pc.origin[1] - utmPoints[i][1])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 2] + pc.origin[2] - utmPoints[i][2])).toBeLessThan(0.001);
    }
  });

  // x/y/z are not required to lead the record, and a multi-count field can sit
  // before them — the f64 column extractor must locate x/y/z by name and sum
  // the COUNT-widths ahead of each. A leading 3-wide `normal` + trailing `rgb`
  // put x/y/z at token columns 3/4/5, out of field order (z before x/y is not
  // used here but the index math is identical).
  test('ascii body with a reordered, multi-count field layout stays sub-mm', async () => {
    const pcd =
      `# .PCD v0.7\nVERSION 0.7\nFIELDS normal x y z rgb\nSIZE 4 8 8 8 4\n` +
      `TYPE F F F F U\nCOUNT 3 1 1 1 1\nWIDTH 2\nHEIGHT 1\n` +
      `VIEWPOINT 0 0 0 1 0 0 0\nPOINTS 2\nDATA ascii\n` +
      utmPoints
        .map((p) => `0 0 1 ${p[0]} ${p[1]} ${p[2]} 4278190080`)
        .join('\n') + '\n';
    const pc = await loadPcd(new TextEncoder().encode(pcd).buffer, 'reordered.pcd');
    expect(pc.pointCount).toBe(2);
    for (let i = 0; i < 2; i++) {
      expect(Math.abs(pc.positions[i * 3] + pc.origin[0] - utmPoints[i][0])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 1] + pc.origin[1] - utmPoints[i][1])).toBeLessThan(0.001);
      expect(Math.abs(pc.positions[i * 3 + 2] + pc.origin[2] - utmPoints[i][2])).toBeLessThan(0.001);
    }
  });
});

describe('loadPcd — malformed input', () => {
  test('a non-PCD buffer throws a clear, caught error', async () => {
    const junk = new TextEncoder().encode('not a pcd file at all').buffer;
    await expect(loadPcd(junk)).rejects.toThrow();
  });

  test('a non-finite point loads clean and suppresses three\'s NaN bounding-sphere message on BOTH channels', async () => {
    // three logs the message through console.error (BufferGeometry) — spy BOTH
    // channels so this fails if it reaches either, not just console.warn.
    const logged: string[] = [];
    const origWarn = console.warn;
    const origError = console.error;
    console.warn = (...args: unknown[]): void => void logged.push(String(args[0]));
    console.error = (...args: unknown[]): void => void logged.push(String(args[0]));
    let pc;
    try {
      // Middle point is non-finite: PCDLoader.parse computes a bounding sphere
      // internally and would log "Computed radius is NaN" before we sanitise.
      pc = await loadPcd(makeBinaryPcd([[1, 2, 3], [NaN, 5, 6], [7, 8, 9]]));
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
    // The unplaceable point is excluded; the two finite points survive, all finite.
    expect(pc.positions).toHaveLength(6);
    for (const v of pc.positions) expect(Number.isFinite(v)).toBe(true);
    // The redundant three bounding-sphere NaN message reached neither console channel.
    expect(logged.some((m) => m.includes('computeBoundingSphere') && m.includes('NaN'))).toBe(false);
  });
});

/** Build an in-memory ASCII PCD with the given field names and rows. */
function asciiPcd(fields: string[], rows: string[]): ArrayBuffer {
  const header = [
    '# .PCD v0.7 - Point Cloud Data file format',
    'VERSION 0.7',
    `FIELDS ${fields.join(' ')}`,
    `SIZE ${fields.map(() => 4).join(' ')}`,
    `TYPE ${fields.map(() => 'F').join(' ')}`,
    `COUNT ${fields.map(() => 1).join(' ')}`,
    `WIDTH ${rows.length}`,
    'HEIGHT 1',
    'VIEWPOINT 0 0 0 1 0 0 0',
    `POINTS ${rows.length}`,
    'DATA ascii',
    '',
  ].join('\n');
  return new TextEncoder().encode(header + rows.join('\n') + '\n').buffer as ArrayBuffer;
}

describe('loadPcd — ASCII body scanner', () => {
  test('reads x/y/z at the right column when other fields sit between them', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'intensity', 'y', 'z'], ['1 9 2 3', '4 9 5 6']));
    expect(pc.pointCount).toBe(2);
    // Recentred on the floored min origin [1,2,3] ⇒ [0,0,0] and [3,3,3].
    expect(Array.from(pc.positions.slice(0, 6)).map((v) => Math.round(v))).toEqual([
      0, 0, 0, 3, 3, 3,
    ]);
  });

  test('keeps UTM-scale coordinates precise through the f64 path', async () => {
    const pc = await loadPcd(
      asciiPcd(['x', 'y', 'z'], ['500000.000 4500000.000 100.000', '500000.001 4500000.000 100.000']),
    );
    expect(pc.positions[3] - pc.positions[0]).toBeCloseTo(0.001, 6);
  });

  test('skips blank lines and tolerates irregular spacing', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z'], ['  1\t 2   3 ', '', '4  5\t\t6']));
    expect(pc.pointCount).toBe(2);
  });
});

describe('loadPcd — header larger than the probe still keeps f64 precision', () => {
  test('a valid header past 4 KiB engages the f64 path (UTM easting round-trips)', async () => {
    // Pad the header past 4096 bytes with comment lines so DATA sits well beyond
    // the old fixed probe. A UTM easting is the tell: f32 snaps 500000.1 to a
    // ~3 cm grid before the origin is subtracted; the f64 path keeps it.
    const padding = Array.from(
      { length: 200 },
      (_, i) => `# padding comment ${i} ${'x'.repeat(24)}`,
    ).join('\n');
    const pcd =
      `# .PCD v0.7\nVERSION 0.7\n${padding}\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\n` +
      `COUNT 1 1 1\nWIDTH 1\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 1\nDATA ascii\n` +
      `500000.1 4000000.1 210.25\n`;
    // Guard: the DATA line really is past the old 4 KiB cap, or the test proves
    // nothing.
    expect(pcd.indexOf('DATA ascii')).toBeGreaterThan(4096);
    const pc = await loadPcd(new TextEncoder().encode(pcd).buffer as ArrayBuffer, 'big-header.pcd');
    expect(pc.pointCount).toBe(1);
    const worldX = pc.positions[0] + pc.origin[0];
    // A bare f32 read lands ~6 mm away (500000.09375); the f64 path is exact.
    expect(Math.abs(worldX - 500000.1)).toBeLessThan(1e-3);
  });
});

describe('loadPcd — a lying ascii POINTS count degrades cleanly', () => {
  test('an absurd declared count reads the real rows instead of throwing RangeError', async () => {
    // POINTS lies by orders of magnitude. The old ascii path sized a
    // Float64Array from it (maxRows * 3 overflows a typed-array length) and
    // threw a raw RangeError from outside loadPcd's try/finally. The allocation
    // must be bounded by the body so a lying header degrades to a correct read.
    const pcd =
      `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\n` +
      `COUNT 1 1 1\nWIDTH 2000000000\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\n` +
      `POINTS 2000000000\nDATA ascii\n1 2 3\n4 5 6\n`;
    const pc = await loadPcd(new TextEncoder().encode(pcd).buffer as ArrayBuffer, 'liar.pcd');
    expect(pc.pointCount).toBe(2);
    // The two real rows decoded through the f64 path, not PCDLoader's fallback.
    expect(pc.positions[3] - pc.positions[0]).toBeCloseTo(3, 5);
  });
});

describe('loadPcd — packed rgb keeps the stored sRGB bytes', () => {
  // PCL packs rgb as (r << 16) | (g << 8) | b. The stored bytes are the colour;
  // three.js PCDLoader keeps them as linear floats, which must be converted
  // back to sRGB before they are scaled to bytes.
  const pack = (r: number, g: number, b: number): number => (r << 16) | (g << 8) | b;

  test('ascii body: (128, 64, 255) reads back unchanged', async () => {
    const text =
      '# .PCD v0.7\nVERSION 0.7\nFIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F U\n' +
      'COUNT 1 1 1 1\nWIDTH 1\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 1\nDATA ascii\n' +
      `1 2 3 ${pack(128, 64, 255)}\n`;
    const bytes = new TextEncoder().encode(text);
    const pc = await loadPcd(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    expect([...pc.colors!]).toEqual([128, 64, 255]);
  });

  test('binary body: every byte value 0..255 reads back unchanged', async () => {
    const n = 256;
    const header =
      '# .PCD v0.7\nVERSION 0.7\nFIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F U\n' +
      `COUNT 1 1 1 1\nWIDTH ${n}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${n}\nDATA binary\n`;
    const headerBytes = new TextEncoder().encode(header);
    const buf = new ArrayBuffer(headerBytes.length + n * 16);
    new Uint8Array(buf).set(headerBytes, 0);
    const view = new DataView(buf);
    for (let i = 0; i < n; i++) {
      const base = headerBytes.length + i * 16;
      view.setFloat32(base, i, true);
      view.setFloat32(base + 4, 0, true);
      view.setFloat32(base + 8, 0, true);
      view.setUint32(base + 12, pack(i, 255 - i, (i * 7) % 256), true);
    }
    const pc = await loadPcd(buf);
    // Points are kept in order (all finite), so index i is the i-th record.
    for (let i = 0; i < n; i++) {
      expect([pc.colors![i * 3], pc.colors![i * 3 + 1], pc.colors![i * 3 + 2]]).toEqual([
        i,
        255 - i,
        (i * 7) % 256,
      ]);
    }
  });
});

describe('loadPcd — header sizes that would defeat the allocation guard', () => {
  /** A PCD header with the given SIZE/COUNT text and a small body of `bodyBytes` zero bytes. */
  function craft(opts: { size: string; count?: string; points: number | string; data?: string; bodyBytes?: number; extra?: string }): ArrayBuffer {
    const header =
      `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE ${opts.size}\nTYPE F F F\n` +
      `COUNT ${opts.count ?? '1 1 1'}\nWIDTH ${opts.points}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\n` +
      `POINTS ${opts.points}\n${opts.extra ?? ''}DATA ${opts.data ?? 'binary'}\n`;
    const head = new TextEncoder().encode(header);
    const out = new Uint8Array(head.length + (opts.bodyBytes ?? 48));
    out.set(head);
    return out.buffer;
  }

  test.each([
    ['SIZE 0 0 0', '0 0 0'],
    ['non-numeric SIZE', 'a b c'],
    ['negative SIZE', '4 -4 4'],
    ['fractional SIZE', '4 4.5 4'],
  ])('refuses %s with a large POINTS count instead of building a huge cloud', async (_label, size) => {
    await expect(loadPcd(craft({ size, points: 5_000_000 }), 'x.pcd')).rejects.toMatchObject({
      name: 'LoadError',
      category: 'malformed-file',
    });
  });

  test('refuses a zero COUNT and a SIZE line shorter than FIELDS', async () => {
    await expect(loadPcd(craft({ size: '4 4 4', count: '0 0 0', points: 5_000_000 }))).rejects.toMatchObject({ name: 'LoadError' });
    await expect(loadPcd(craft({ size: '4 4', points: 5_000_000 }))).rejects.toMatchObject({ name: 'LoadError' });
  });

  test('refuses a binary_compressed chunk whose SIZE entries are zero', async () => {
    const buf = craft({ size: '0 0 0', points: 5_000_000, data: 'binary_compressed', bodyBytes: 16 });
    // compressed = 8, decompressed = 8: inside the LZF bound, so only the SIZE check can catch it.
    const dv = new DataView(buf, buf.byteLength - 16, 8);
    dv.setUint32(0, 8, true);
    dv.setUint32(4, 8, true);
    await expect(loadPcd(buf)).rejects.toMatchObject({ name: 'LoadError' });
  });

  test('a repeated POINTS line cannot hide a larger first one from the guard', async () => {
    const buf = craft({ size: '4 4 4', points: 5_000_000, extra: 'POINTS 4\n' });
    await expect(loadPcd(buf)).rejects.toMatchObject({ name: 'LoadError' });
  });

  test('a well-formed binary file with the same header shape still loads', async () => {
    const pc = await loadPcd(makeBinaryPcd([[1, 2, 3], [4, 5, 6]]), 'ok.pcd');
    expect(pc.pointCount).toBe(2);
  });
});

describe('loadPcd — the header guard reads the facts PCDLoader reads', () => {
  /** A binary PCD whose header lines are given verbatim, with a 48-byte body. */
  function withHeader(lines: readonly string[], bodyBytes = 48): ArrayBuffer {
    const head = new TextEncoder().encode(`${lines.join('\n')}\nDATA binary\n`);
    const out = new Uint8Array(head.length + bodyBytes);
    out.set(head);
    return out.buffer;
  }
  const base = ['# .PCD v0.7', 'VERSION 0.7', 'FIELDS x y z', 'SIZE 4 4 4', 'TYPE F F F', 'COUNT 1 1 1', 'WIDTH 4', 'HEIGHT 1'];

  test.each([
    ['an indented POINTS line before the real one', [' POINTS 1', 'POINTS 2000000000']],
    ['a tab-separated POINTS line before the real one', ['POINTS\t1', 'POINTS 2000000000']],
    ['an indented POINTS line after the real one', ['POINTS 2000000000', '  POINTS 1']],
    ['a lone indented POINTS line', [' POINTS 4']],
  ])('refuses %s, naming the key', async (_label, pointsLines) => {
    const buf = withHeader([...base, ...pointsLines]);
    await expect(loadPcd(buf, 'x.pcd')).rejects.toMatchObject({
      name: 'LoadError',
      category: 'malformed-file',
      message: expect.stringContaining('a POINTS line is not written as "POINTS <value>"'),
    });
  });

  test.each([
    ['SIZE', ['FIELDS x y z', ' SIZE 4 4 4', 'SIZE 0 0 0']],
    ['COUNT', ['FIELDS x y z', 'COUNT\t1 1 1', 'COUNT 0 0 0']],
  ])('refuses an alternative spelling of %s', async (key, lines) => {
    const header = base.filter((l) => !/^(FIELDS|SIZE|COUNT)/.test(l));
    const buf = withHeader([...header, ...lines, 'POINTS 5000000']);
    await expect(loadPcd(buf, 'x.pcd')).rejects.toMatchObject({
      name: 'LoadError',
      message: expect.stringContaining(`a ${key} line is not written as`),
    });
  });

  test('a repeated well-formed POINTS line is read the way the loader reads it: the first wins', async () => {
    // First line 5,000,000 records of 12 bytes in a 48-byte body: refused on size.
    await expect(loadPcd(withHeader([...base, 'POINTS 5000000', 'POINTS 4']), 'x.pcd')).rejects.toMatchObject({
      message: expect.stringContaining('POINTS 5000000'),
    });
  });

  test('a commented-out POINTS line is not a POINTS line', async () => {
    const buf = withHeader([...base, '# POINTS 5000000', 'POINTS 4']);
    const pc = await loadPcd(buf, 'ok.pcd');
    expect(pc.pointCount).toBe(4);
  });

  test.each(['binary', 'binary_compressed'] as const)(
    'CRLF line endings and trailing spaces load %s points and attributes as stored',
    async (encoding) => {
      const rows = [[1, 2, 3, 10], [4, 5, 6, 20], [7, 8, 9, 30], [10.5, -11.25, 12, 40]];
      const fields = [F4('x'), F4('y'), F4('z'), F4('intensity')];
      // Header lines in CRLF, a trailing space on POINTS, and CRLF after DATA.
      const plain = new Uint8Array(pcdBytes(fields, rows, encoding));
      const text = new TextDecoder('latin1').decode(plain);
      const at = text.indexOf(`DATA ${encoding}\n`) + `DATA ${encoding}\n`.length;
      const head = new TextEncoder().encode(
        text.slice(0, at).replace('POINTS 4\n', 'POINTS 4 \n').replace(/\n/g, '\r\n'),
      );
      const out = new Uint8Array(head.length + plain.length - at);
      out.set(head);
      out.set(plain.subarray(at), head.length);
      const pc = await loadPcd(out.buffer, 'crlf.pcd');
      expect(pc.pointCount).toBe(4);
      for (let i = 0; i < 4; i++) {
        expect([0, 1, 2].map((k) => pc.origin[k] + pc.positions[i * 3 + k])).toEqual(rows[i].slice(0, 3));
      }
      expect(Array.from(pc.intensity!)).toEqual([10, 20, 30, 40]);
    },
  );
});
