import { loadPcd } from '../src/io/loadPcd';

const enc = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;

/** An ascii PCD with the given fields (all float) and body rows. */
function asciiPcd(fields: string[], rows: string[], points = rows.length, comment = ''): ArrayBuffer {
  const n = fields.length;
  return enc(
    `# .PCD v0.7${comment}\nVERSION 0.7\nFIELDS ${fields.join(' ')}\nSIZE ${Array(n).fill(4).join(' ')}\n` +
      `TYPE ${Array(n).fill('F').join(' ')}\nCOUNT ${Array(n).fill(1).join(' ')}\n` +
      `WIDTH ${points}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${points}\nDATA ascii\n` +
      rows.join('\n') + '\n',
  );
}

describe('PCD ascii: a token is a number only when the whole token is one', () => {
  test('a coordinate with a unit suffix or a decimal comma is excluded, not read as its leading digits', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z'], ['1 2 3', '6ft 2 3', '6,125 2 3', '4 5 6']));
    expect(pc.pointCount).toBe(2);
    expect(pc.metadata?.loadWarnings?.join(' ')).toMatch(/2 /);
    const xs = [pc.positions[0] + pc.origin[0], pc.positions[3] + pc.origin[0]];
    expect(xs).toEqual([1, 4]);
  });

  test('exponents, signs, leading dots and Infinity spellings still parse as before', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z'], ['1e2 -2.5 +.5', '1E-1 2. 3', 'nan 1 1', 'Infinity 1 1']));
    expect(pc.pointCount).toBe(2);
    expect(pc.positions[0] + pc.origin[0]).toBeCloseTo(100, 9);
    expect(pc.positions[1] + pc.origin[1]).toBeCloseTo(-2.5, 9);
    expect(pc.positions[2] + pc.origin[2]).toBeCloseTo(0.5, 9);
    expect(pc.positions[3] + pc.origin[0]).toBeCloseTo(0.1, 6);
  });

  test('an intensity token with a suffix is missing, not its leading digits', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z', 'intensity'], ['0 0 0 100', '1 1 1 200dB', '2 2 2 300']));
    expect(pc.pointCount).toBe(3);
    expect(pc.intensity![0]).toBe(100);
    expect(pc.intensity![1]).toBe(0);
    expect(pc.attributeInvalid?.[1]).toBeTruthy();
    expect(pc.intensity![2]).toBe(300);
  });

  test('a label token with a suffix does not become a class', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z', 'label'], ['0 0 0 2', '1 1 1 5x']));
    expect(pc.classification?.[1]).not.toBe(5);
  });
});

describe('PCD ascii: more rows than POINTS', () => {
  test('every row is read and a warning names both counts', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z'], ['1 2 3', '4 5 6', '7 8 9'], 2));
    expect(pc.pointCount).toBe(3);
    const w = pc.metadata?.loadWarnings?.join(' ') ?? '';
    expect(w).toMatch(/declares 2 points/);
    expect(w).toMatch(/3 rows/);
  });

  test('a body that matches POINTS has no such warning', async () => {
    const pc = await loadPcd(asciiPcd(['x', 'y', 'z'], ['1 2 3', '4 5 6']));
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });
});

describe('PCD: a rejected file leaves the console as it was', () => {
  test('console.warn and console.error are the originals after a SIZE refusal', async () => {
    const warn = console.warn;
    const error = console.error;
    const bad = enc(
      '# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 0 4 4\nTYPE F F F\nCOUNT 1 1 1\n' +
        'WIDTH 1\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 1\nDATA binary\n' + '\0'.repeat(12),
    );
    await expect(loadPcd(bad)).rejects.toThrow(/SIZE/);
    expect(console.warn).toBe(warn);
    expect(console.error).toBe(error);
  });
});

describe('PCD: a non-ASCII header comment', () => {
  test('an accented comment in an ascii file loads the right points and values', async () => {
    const pc = await loadPcd(
      asciiPcd(['x', 'y', 'z', 'intensity'], ['1.5 2.5 3.5 10', '4.5 5.5 6.5 20'], 2, ' Météo données'),
    );
    expect(pc.pointCount).toBe(2);
    const g = (i: number, k: number): number => pc.positions[i * 3 + k] + pc.origin[k];
    expect([g(0, 0), g(0, 1), g(0, 2), g(1, 0), g(1, 1), g(1, 2)]).toEqual([1.5, 2.5, 3.5, 4.5, 5.5, 6.5]);
    expect([...pc.intensity!]).toEqual([10, 20]);
  });

  test('an accented comment in a binary file loads the right points', async () => {
    const head = new TextEncoder().encode(
      '# Météo\nVERSION 0.7\nFIELDS x y z\nSIZE 8 8 8\nTYPE F F F\nCOUNT 1 1 1\n' +
        'WIDTH 2\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 2\nDATA binary\n',
    );
    const buf = new ArrayBuffer(head.length + 48);
    new Uint8Array(buf).set(head);
    const v = new DataView(buf, head.length);
    [500000.25, 4500000.5, 100, 500001.25, 4500001.5, 101].forEach((x, i) => v.setFloat64(i * 8, x, true));
    const pc = await loadPcd(buf);
    expect(pc.pointCount).toBe(2);
    expect(pc.positions[3] + pc.origin[0]).toBe(500001.25);
    expect(pc.positions[4] + pc.origin[1]).toBe(4500001.5);
  });
});
