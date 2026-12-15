import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPts } from '../src/io/loadPts';
import { LoadError } from '../src/io/loadErrors';

/** Read a fixture as a tightly-sliced ArrayBuffer. */
function loadFixture(name: string): ArrayBuffer {
  const file = readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

/** Encode a PTS text body as an ArrayBuffer. */
function pts(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer;
}

describe('loadPts — 7-column fixture (x y z intensity r g b)', () => {
  test('decodes the count-prefixed fixture', async () => {
    const pc = await loadPts(loadFixture('tiny.pts'), 'tiny.pts');
    expect(pc.pointCount).toBe(3); // the leading "3" is a count line, not a point
    expect(pc.sourceFormat).toBe('pts');
  });

  test('recentres positions and reads RGB before intensity', async () => {
    const pc = await loadPts(loadFixture('tiny.pts'));
    expect(pc.origin).toEqual([1, 2, 3]);
    expect(pc.positions[6]).toBeCloseTo(6, 4); // (7,8,9) → local (6,6,6)
    expect(pc.colors).toBeInstanceOf(Uint8Array);
    expect(Array.from(pc.colors!.slice(0, 3))).toEqual([255, 128, 0]);
    // Intensity 100/150/200 — already a wide range, kept as raw values.
    expect(Array.from(pc.intensity!)).toEqual([100, 150, 200]);
  });
});

describe('loadPts — column variants', () => {
  test('3-column files (x y z) carry neither intensity nor colour', async () => {
    const pc = await loadPts(pts('0 0 0\n1 1 1\n2 2 2\n'));
    expect(pc.pointCount).toBe(3);
    expect(pc.intensity).toBeUndefined();
    expect(pc.colors).toBeUndefined();
  });

  test('4-column files carry intensity; a 0–1 range is rescaled', async () => {
    const pc = await loadPts(pts('2\n0 0 0 0.5\n1 1 1 1.0\n'));
    expect(pc.pointCount).toBe(2);
    expect(pc.intensity![0]).toBe(Math.round(0.5 * 65535));
    expect(pc.colors).toBeUndefined();
  });

  test('6-column files carry colour but no intensity', async () => {
    const pc = await loadPts(pts('1 1 1 10 20 30\n2 2 2 40 50 60\n'));
    expect(pc.pointCount).toBe(2);
    expect(pc.intensity).toBeUndefined();
    expect(Array.from(pc.colors!.slice(0, 3))).toEqual([10, 20, 30]);
  });
});

describe('loadPts — robustness', () => {
  test('malformed lines are skipped, not fatal', async () => {
    const pc = await loadPts(pts('0 0 0\ngarbage line here\n5 5 5\n'));
    expect(pc.pointCount).toBe(2);
  });

  test('a file with no readable points throws a clear error', async () => {
    await expect(loadPts(pts('# just a comment\n'))).rejects.toThrow();
  });
});

describe('loadPts — declared-count honesty', () => {
  test('a leading count larger than the points read warns about the shortfall', async () => {
    // Declares 5 points; only three follow — a truncated capture. The count is
    // informational by spec, so this warns rather than refusing.
    const pc = await loadPts(pts('5\n0 0 0\n1 1 1\n2 2 2\n'));
    expect(pc.pointCount).toBe(3);
    const warnings = pc.metadata?.loadWarnings ?? [];
    expect(warnings.some((w) => /declared 5/i.test(w) && /\b3\b/.test(w))).toBe(true);
  });

  test('a leading count matching the points read does not warn', async () => {
    const pc = await loadPts(pts('3\n0 0 0\n1 1 1\n2 2 2\n'));
    expect(pc.pointCount).toBe(3);
    const warnings = pc.metadata?.loadWarnings ?? [];
    expect(warnings.some((w) => /declared|count/i.test(w))).toBe(false);
  });

  test('a file with no leading count line does not warn', async () => {
    // The first line is a 3-token point, not a lone integer, so there is no
    // declared count to reconcile against.
    const pc = await loadPts(pts('0 0 0\n1 1 1\n2 2 2\n'));
    expect(pc.pointCount).toBe(3);
    const warnings = pc.metadata?.loadWarnings ?? [];
    expect(warnings.some((w) => /declared|count/i.test(w))).toBe(false);
  });
});

describe('loadPts: rows that switch between the colour layouts', () => {
  test('a 7-column row after 6-column rows is refused, naming the point and both layouts', async () => {
    const err = await loadPts(pts('1 2 3 0 255 0\n2 3 4 3 255 0 0\n')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toMatch(/point 2/);
    expect((err as Error).message).toMatch(/x y z r g b/);
    expect((err as Error).message).toMatch(/x y z intensity r g b/);
  });

  test('a 6-column row after 7-column rows is refused', async () => {
    const err = await loadPts(pts('1 2 3 5 10 20 30\n2 3 4 5 10 20 30\n3 4 5 10 20 30\n')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toMatch(/point 3/);
  });

  test('a short row in a 7-column file is still read with its colour marked unavailable', async () => {
    const pc = await loadPts(pts('1 2 3 5 10 20 30\n2 3 4 5 10\n'));
    expect(pc.pointCount).toBe(2);
  });
});
