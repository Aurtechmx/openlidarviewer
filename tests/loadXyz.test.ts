import { loadXyz } from '../src/io/loadXyz';

/** Encode a string to a tight ArrayBuffer for the loader. */
function xyzBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

test('parses whitespace-delimited x y z lines', async () => {
  const cloud = await loadXyz(xyzBuffer('0 0 0\n1 2 3\n4 5 6\n'));
  expect(cloud.pointCount).toBe(3);
  expect(cloud.sourceFormat).toBe('xyz');
  expect(cloud.colors).toBeUndefined();
});

test('parses comma-delimited lines', async () => {
  const cloud = await loadXyz(xyzBuffer('0,0,0\n10,20,30\n'));
  expect(cloud.pointCount).toBe(2);
});

test('skips comment lines and a non-numeric header row', async () => {
  const cloud = await loadXyz(xyzBuffer('x,y,z\n# a comment\n0,0,0\n1,1,1\n'));
  expect(cloud.pointCount).toBe(2);
});

test('reads six-column files as positions plus 0-255 colour', async () => {
  const cloud = await loadXyz(xyzBuffer('0 0 0 255 128 0\n1 1 1 0 64 255\n'));
  expect(cloud.pointCount).toBe(2);
  expect(cloud.colors).toBeDefined();
  expect(Array.from(cloud.colors!.slice(0, 6))).toEqual([255, 128, 0, 0, 64, 255]);
});

test('scales 0-1 float colour up to 0-255', async () => {
  const cloud = await loadXyz(xyzBuffer('0 0 0 1 0.5 0\n'));
  expect(cloud.colors?.[0]).toBe(255);
  expect(cloud.colors?.[1]).toBe(128);
  expect(cloud.colors?.[2]).toBe(0);
});

test('recentres large survey coordinates via the coordinate bridge', async () => {
  const cloud = await loadXyz(xyzBuffer('500100 4100200 50\n500101 4100201 51\n'));
  expect(cloud.origin).toEqual([500100, 4100200, 50]);
  // First point sits at the origin → local (0,0,0).
  expect(cloud.positions[0]).toBeCloseTo(0, 4);
  expect(cloud.positions[1]).toBeCloseTo(0, 4);
  expect(cloud.positions[2]).toBeCloseTo(0, 4);
  expect(cloud.positions[3]).toBeCloseTo(1, 4);
});

test('records the decoded point count', async () => {
  const cloud = await loadXyz(xyzBuffer('0 0 0\n1 1 1\n2 2 2\n'));
  expect(cloud.decodedPointCount).toBe(3);
});

test('throws on a file with no readable points', async () => {
  await expect(loadXyz(xyzBuffer('# nothing here\n\n'))).rejects.toThrow();
});

test('a whitespace header row above comma-separated points does not set the separator', async () => {
  const cloud = await loadXyz(xyzBuffer('X Y Z\n1,2,3\n4,5,6\n'));
  expect(cloud.pointCount).toBe(2);
  expect(Array.from(cloud.positions.slice(0, 3)).every(Number.isFinite)).toBe(true);
});

test('a title line above comma-separated points is skipped and the points load', async () => {
  const cloud = await loadXyz(xyzBuffer('Survey 2024\n1,2,3\n4,5,6\n'));
  expect(cloud.pointCount).toBe(2);
});

test('a title line holding a number is not counted as a skipped record', async () => {
  for (const title of ['Site A 2023', 'Site A, 2023', 'Área 7 2023']) {
    const cloud = await loadXyz(xyzBuffer(`${title}\n1 2 3\n4 5 6\n`));
    expect(cloud.pointCount, title).toBe(2);
    expect(cloud.metadata?.loadWarnings ?? [], title).toEqual([]);
  }
});

test('a title line does not stop a column header below it', async () => {
  const cloud = await loadXyz(xyzBuffer('Site A 2023\nz,y,x\n3,2,1\n4,3,2\n'));
  expect(cloud.pointCount).toBe(2);
  expect(cloud.origin).toEqual([1, 2, 3]);
  expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
});

test('a title line with no number does not take the header row slot', async () => {
  const cloud = await loadXyz(xyzBuffer('Site Alpha\nz,y,x\n3,2,1\n4,3,2\n'));
  expect(cloud.pointCount).toBe(2);
  expect(cloud.origin).toEqual([1, 2, 3]);
  expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
});

test('a header with intensity and colour below a title line with no number is read', async () => {
  const cloud = await loadXyz(xyzBuffer('Site Alpha\nx y z intensity red green blue\n1 2 3 100 10 20 30\n4 5 6 200 40 50 60\n'));
  expect(cloud.pointCount).toBe(2);
  expect(Array.from(cloud.intensity!)).toEqual([100, 200]);
  expect(Array.from(cloud.colors!.slice(0, 6))).toEqual([10, 20, 30, 40, 50, 60]);
  expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
});

test('a header of unknown column names with no title still counts as the header row', async () => {
  const cloud = await loadXyz(xyzBuffer('_e _n _h\n1 2 3\nfoo bar baz\n4 5 6\n'));
  expect(cloud.pointCount).toBe(2);
  expect(cloud.metadata?.loadWarnings?.join(' ')).toMatch(/1 record was skipped .*line 3\b/);
});

test('a bad line below a title line is still counted as skipped', async () => {
  const cloud = await loadXyz(xyzBuffer('Site A 2023\n1 2 3\nSite B 2024\n4 5 6\n'));
  expect(cloud.pointCount).toBe(2);
  expect(cloud.metadata?.loadWarnings?.join(' ')).toMatch(/1 record was skipped .*line 3\b/);
});

test('a first line that starts with a number or a number word is a damaged record, not a title', async () => {
  for (const first of ['1e5 x 3', '-3.2 A 3', '+4 A 3', 'nan 2 3', 'NaN 2 3', 'Infinity 2 3', 'inf 2 3']) {
    const cloud = await loadXyz(xyzBuffer(`${first}\n1 2 3\n4 5 6\n`));
    expect(cloud.pointCount, first).toBe(2);
    expect(cloud.metadata?.loadWarnings?.join(' '), first).toMatch(/1 record was skipped .*line 1\b/);
  }
});

test('a comma header row above whitespace points does not set the separator', async () => {
  const cloud = await loadXyz(xyzBuffer('x,y,z\n1 2 3\n4 5 6\n'));
  expect(cloud.pointCount).toBe(2);
});

test('a plain x y z file keeps no per-point attribute flags while reading', async () => {
  // Only colour or intensity columns can be missing per point, so a plain
  // x y z file should not grow a fourth per-point array on the way in.
  const n = 2000;
  let text = '';
  for (let i = 0; i < n; i++) text += `${i} ${i * 2} ${i * 3}\n`;
  const buf = xyzBuffer(text);
  const realPush = Array.prototype.push;
  let pushes = 0;
  Array.prototype.push = function (this: unknown[], ...items: unknown[]): number {
    pushes++;
    return realPush.apply(this, items);
  };
  let loading: ReturnType<typeof loadXyz>;
  try {
    loading = loadXyz(buf);
  } finally {
    Array.prototype.push = realPush;
  }
  const cloud = await loading;
  expect(cloud.pointCount).toBe(n);
  expect(cloud.attributeInvalid).toBeUndefined();
  // x, y and z: three pushes per point, plus a handful for the header lines.
  expect(pushes).toBeLessThan(3 * n + 100);
});
