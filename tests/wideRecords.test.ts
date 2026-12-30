/**
 * wideRecords.test.ts: point list records with more fields than the header or the first record.
 *
 * A comma inside a number or a name puts every later value one column on. Such a
 * record is skipped and listed when a value that is read may have moved, judged by
 * the records before it. Otherwise it is read from the left, and listed when a
 * number follows the last named column.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

const ADVICE = 'A comma inside a number (100,75 or 1,250.5) or a name puts values in the wrong columns. Write them without one.';
const FROM_LEFT = 'The columns were read from the left.';
const SPLIT_HINT = ' If the numbers have a comma inside (100,75 or 1,250.5), each one is split in two and read in the wrong columns. Write them without one.';

async function load(text: string) {
  const c = await loadXyz(new TextEncoder().encode(text).buffer as ArrayBuffer, 'points.csv');
  const points = Array.from({ length: c.pointCount }, (_, i) => [0, 1, 2].map((a) => Math.round((c.origin[a]! + c.positions[i * 3 + a]!) * 1000) / 1000));
  return { points, z: points.map((p) => p[2]), warnings: [...(c.metadata?.loadWarnings ?? [])], rgb: c.colors && [...c.colors], intensity: c.intensity && [...c.intensity], classes: c.classification && [...c.classification] };
}
const skipped = (line: number, of = 'the header'): string => `1 record was skipped for more fields than ${of} (line ${line}). ${ADVICE}`;
const listed = (line: number, of = 'the header'): string => `1 record has more fields than ${of} (line ${line}). ${FROM_LEFT}`;

/** Two ordinary records with one decimal in x, y and z, each with `tail` behind it. */
const rows = (tail = ''): string[] => [`500000.5,4000000.5,100.5${tail}`, `500002.5,4000002.5,102.5${tail}`];
/** Two ordinary records with whole numbers. */
const WHOLE = ['500000,4000000,100', '500002,4000002,102'];

describe('a comma-separated record that a comma inside a value may have widened', () => {
  // [what the comma is in, header, records before it, the record]
  it.each<[string, string, string[], string]>([
    ['x, decimal comma', 'x,y,z', rows(), '500001,5,4000001.5,101.5'],
    ['y, decimal comma', 'x,y,z', rows(), '500001.5,4000001,5,101.5'],
    ['the height, decimal comma', 'x,y,z', rows(), '500001.5,4000001.5,101,75'],
    ['x, thousands', 'x,y,z', ['998.5,995.5,35.5', '999.5,996.5,36.5'], '1,001.5,997.5,37.5'],
    ['x, thousands and decimals', 'x,y,z', ['1250.5,2500.5,100.5', '1251.5,2501.5,100.6'], '1,252,5,2502.5,101.5'],
    ['x with a point between the thousands', 'x,y,z', ['500000.123,4000000.956,100.284', '500001.123,4000001.956,100.384'], '500.006,623,4000009.956,102.284'],
    ['x with an exponent', 'x,y,z', ['1.505E+02,2.5,100.5', '1.506E+02,2.6,100.6'], '1,515E+02,3.5,101.5'],
    ['the height with an exponent', 'x,y,z', ['1.5,2.5,1.005e2', '1.6,2.6,1.006e2'], '2.5,3.5,1,015e2'],
    ['the height, with words behind it', 'x,y,z', rows(), '500001.5,4000001.5,101,5 by the gate'],
    ['the height, with a unit', 'x,y,z', rows(), '500001.5,4000001.5,101,5 m'],
    ['the height, with a mark', 'x,y,z', rows(), '500001.5,4000001.5,101,5*'],
    ['the height, before a mark of a missing intensity', 'x,y,z,intensity', rows(',7'), '500001.5,4000001.5,101,75,n/a'],
    ['x, before an infinite intensity', 'x,y,z,intensity', rows(',7'), '500001,5,4000001.5,101,inf'],
    ['x, before a class name', 'x,y,z,classification', rows(',Ground'), '500001,5,4000001.5,101.5,Ground'],
    ['the height, before the first remark', 'x,y,z,remark', rows(','), '500001.5,4000001.5,101,75,by the gate'],
    ['the height, before the first code that is a word', 'x,y,z,code', rows(',12'), '500001.5,4000001.5,101,5,GATE'],
    ['a point number', 'id,x,y,z', ['1,500000.5,4000000.5,100.5', '2,500000.6,4000000.6,100.6'], '12,5,500001.5,4000001.5,101.5'],
    ['a point number before whole coordinates', 'id,x,y,z', WHOLE.map((r, i) => `${i + 1},${r}`), '12,5,500001,4000001,101'],
    ['a point number before whole coordinates below zero', 'id,x,y,z', ['1,-500,-400,-100', '2,-502,-402,-102'], '12,5,-501,-401,-101'],
    ['a point number under a header that ends in a comma', 'id,x,y,z,', ['1,500000.5,4000000.5,100.5,', '2,500000.6,4000000.6,100.6,'], '12,5,500001.5,4000001.5,101.5'],
    ['a name', 'id,x,y,z', ['BM 1,500000.5,4000000.5,100.5', 'BM 2,500000.6,4000000.6,100.6'], 'BM 12, 1987,500001.5,4000001.5,101.5'],
    ['a date', 'date,x,y,z', ['May 1 2023,500000.5,4000000.5,100.5', 'May 1 2023,500000.6,4000000.6,100.6'], 'May 1, 2023,500001.5,4000001.5,101.5'],
    ['a clock time', 'time,x,y,z', ['12:00:00.1,500000.5,4000000.5,100.5', '12:00:00.2,500000.6,4000000.6,100.6'], '12:00:00,500,500001.5,4000001.5,101.5'],
    ['a GPS time, thousands', 'gps_time,x,y,z', ['43200.00,500105.55,4000516.34,323.13', '43200.50,500105.65,4000516.44,323.23'], '43,201.00,500392.95,4000834.03,192.68'],
    ['a code between y and z', 'x,y,code,z', ['1.5,2.5,tree,35.5', '1.6,2.6,tree,35.6'], '2.5,3.5,tree, 7,36.5'],
    ['a class between y and z', 'x,y,classification,z', ['2421.180,1125.416,2,174.104', '203.103,1199.246,1,69.607'], '2415.387,400.326,3,1,15.694'],
    ['the intensity, thousands', 'x,y,z,intensity,classification', rows(',4893,2'), '500001.5,4000001.5,101.5,4,893,2'],
    ['the intensity, thousands, under a header that ends in a comma', 'x,y,z,intensity,classification,', rows(',1101,2,'), '500001.5,4000001.5,101.5,1,101,2'],
    ['a colour from 0 to 1', 'x,y,z,r,g,b', rows(',0.5,0.25,0.75'), '500001.5,4000001.5,101.5,0,5,0.25,0.75'],
  ])('is skipped and listed: %s', async (_, header, before, record) => {
    const after = before[0]!;
    const got = await load([header, ...before, record, after].join('\n'));
    const without = await load([header, ...before, after].join('\n'));
    expect(got.points).toEqual(without.points);
    expect(got.warnings).toContain(skipped(4));
    expect(got.warnings.filter((w) => w.includes('more fields'))).toHaveLength(1);
  });

  it('is skipped in a file that names no columns, held to the first record', async () => {
    const got = await load('1.5,2,100\n2.5,3,100,75\n3.5,4,100,80\n4,5,6\n');
    expect(got.z).toEqual([100, 6]);
    expect(got.warnings).toEqual([`2 records were skipped for more fields than the first record (lines 2, 3). ${ADVICE}`]);
  });

  it('is listed by the first ten lines and the number of the others', async () => {
    const got = await load(`x,y,z\n${rows().join('\n')}\n${'500001.5,4000001.5,101,5\n'.repeat(1210)}`);
    expect(got.points).toHaveLength(2);
    expect(got.warnings).toEqual([`1,210 records were skipped for more fields than the header (lines 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 and 1,200 more). ${ADVICE}`]);
  });

  it('never moves a value into another column, in 3,000 files with one split number', async () => {
    let seed = 20261225;
    const random = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = <T,>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
    for (let f = 0; f < 3000; f++) {
      const local = random() < 0.4; const decimals = 1 + Math.floor(random() * 3);
      const tail = pick([[], ['intensity'], ['r', 'g', 'b'], ['classification'], ['code'], ['intensity', 'classification']]);
      const start = pick([[], ['id'], ['name']]);
      const header = [...start, 'x', 'y', 'z', ...tail]; const split = pick(['x', 'y', 'z']);
      const count = 3 + Math.floor(random() * 6); const at = 1 + Math.floor(random() * (count - 1));
      const lines: string[] = []; const want: number[][] = [];
      for (let k = 0; k < count; k++) {
        const value: Record<string, string> = {
          x: ((local ? 0 : 500000) + random() * 3000).toFixed(decimals), y: ((local ? 0 : 4000000) + random() * 3000).toFixed(decimals), z: (random() * 1500).toFixed(decimals),
          id: `${k + 1}`, name: `P${k + 1}`, intensity: `${Math.floor(random() * 4000)}`, classification: `${Math.floor(random() * 18)}`, code: pick(['EP', 'TREE', 'GND']),
          r: `${Math.floor(random() * 256)}`, g: `${Math.floor(random() * 256)}`, b: `${Math.floor(random() * 256)}`,
        };
        const point = [value.x!, value.y!, value.z!].map((v) => Math.round(Number(v) * 1000) / 1000);
        if (k === at) value[split] = value[split]!.replace('.', ',');
        else want.push(point);
        lines.push(header.map((h) => value[h]!).join(',') + (k === at ? pick(['', '', ',by the gate', ',12', ',']) : ''));
      }
      const text = `${header.join(',')}\n${lines.join('\n')}\n`;
      const got = await load(text);
      expect(got.points.length, text).toBe(want.length);
      got.points.forEach((p, i) => p.forEach((v, a) => expect(Math.abs(v - want[i]![a]!), text).toBeLessThan(0.3)));
    }
  });
});

describe('a wider record that is read', () => {
  it.each<[string, string, string[], string, number]>([
    ['a remark', 'x,y,z', rows(), '500001.5,4000001.5,101.5,by the gate', 101.5],
    ['a remark behind an empty field', 'x,y,z', rows(), '500001.5,4000001.5,101.5,,by the gate', 101.5],
    ['a code on some records', 'x,y,z', rows(), '500001.5,4000001.5,101.5,EP', 101.5],
    ['a code on some records with whole numbers', 'x,y,z', WHOLE, '500001,4000001,101,EP', 101],
    ['a remark behind a class', 'x,y,z,classification', ['500000,4000000,100.25,2', '500002,4000002,102.25,2'], '500001,4000000,101.25,2,by the gate', 101.25],
    ['a remark behind whole x and y and a class', 'x,y,z,classification', rows(',2'), '500001,4000002,101.5,2,by the gate', 101.5],
    ['a remark behind a code that is a number, with whole numbers', 'x,y,z,code', WHOLE.map((r) => `${r},12`), '500001,4000001,101,7,by the gate', 101],
    ['a mark behind whole x and y', 'x,y,z', rows(), '500001,4000001,101.5,?', 101.5],
    ['a remark behind a quality', 'x,y,z,quality', rows(',0.035'), '500001.5,4000001.5,101.5,0.036,by the gate', 101.5],
    ['a remark behind a point number and whole numbers', 'id,x,y,z', WHOLE.map((r, i) => `${i + 1},${r}`), '3,500001,4000001,101,by the gate', 101],
    ['a remark with a comma in the last column', 'id,x,y,z,code', rows(',EP').map((r, i) => `${i + 1},${r}`), '3,500001.5,4000001.5,101.5,MH, sewer', 101.5],
    ['a remark behind an empty last column', 'x,y,z,classification,', WHOLE.map((r) => `${r},11,`), '500001,4000001,101,8,,,by the gate', 101],
    ['a mark behind whole colours', 'x,y,z,r,g,b', WHOLE.map((r) => `${r},11,12,13`), '500001,4000001,101,96,90,166,?', 101],
    ['a word behind the colours', 'x,y,z,r,g,b', rows(',10,20,30'), '500001.5,4000001.5,101.5,10,20,30,EP', 101.5],
  ])('with no warning: %s', async (_, header, before, record, z) => {
    const got = await load([header, ...before, record, before[0]!].join('\n'));
    expect(got.points[2]!.slice(2)).toEqual([z]);
    expect(got.points).toHaveLength(4);
    expect(got.warnings).toEqual([]);
  });

  it.each<[string, string, string[], string, number]>([
    ['a number behind z', 'x,y,z', rows(), '500001.5,4000001.5,101.5,7', 101.5],
    ['colours on some records', 'x,y,z', rows(), '500001.5,4000001.5,101.5,10,20,30', 101.5],
    ['a number behind a whole x', 'x,y,z', rows(), '500001,4000001.5,101.5,7', 101.5],
    ['a number behind a whole y', 'x,y,z', rows(), '500001.5,4000001,101.5,7', 101.5],
    ['a remark in two parts, the second a number', 'x,y,z', WHOLE, '500001,4000001,101,gate 7, 7', 101],
    ['a number behind the colours', 'x,y,z,r,g,b', rows(',10,20,30'), '500001.5,4000001.5,101.5,10,20,30,7', 101.5],
    ['a number behind z, with colours before x', 'r,g,b,x,y,z', rows().map((r) => `20,30,40,${r}`), '21,31,41,500001.5,4000001.5,101.5,7', 101.5],
    ['a number behind z, with a line and a station before x', 'line,station,x,y,z', rows().map((r, i) => `12,${101 + i},${r}`), '12,103,500001.5,4000001.5,101.5,7', 101.5],
  ])('from the left, and listed: %s', async (_, header, before, record, z) => {
    const got = await load([header, ...before, record, before[0]!].join('\n'));
    expect(got.points[2]!.slice(2)).toEqual([z]);
    expect(got.points).toHaveLength(4);
    expect(got.warnings).toEqual([listed(4)]);
  });

  it('between semicolons, tabs or spaces, where a comma inside a number splits nothing', async () => {
    for (const sep of [';', '\t', ' ']) {
      const got = await load(['x,y,z', '1,2,100', '2,3,100,75', '3,4,101,EP'].join('\n').replaceAll(',', sep));
      expect(got.z, sep).toEqual([100, 100, 101]);
      expect(got.warnings, sep).toEqual([listed(3)]);
    }
  });

  it('with empty fields at the end, or a remark under an unnamed last column', async () => {
    expect((await load('x,y,z\n1,2,100,\n2,3,101,,\n')).z).toEqual([100, 101]);
    expect(await load('x,y,z,\n1,2,100,\n2,3,101,by the gate\n')).toMatchObject({ z: [100, 101], warnings: [] });
    expect(await load('x\ty\tz\tsite name\t\n1\t2\t100\ta b\t\n2\t3\t101\ta b\tby the gate\n')).toMatchObject({ z: [100, 101], warnings: [] });
    // Columns the first record leaves empty are columns.
    expect((await load('1.5,2,3,,,\n2.5,3,4,255,0,0\n')).z).toEqual([3, 4]);
  });
});

describe('the width a record is held to', () => {
  it('is that of the header or, when it has more fields, the first record', async () => {
    const got = await load('X,Y,Z\n1.5,2.5,100.5,7\n2.5,3.5,101.5,8\n3.5,4.5,102,5,9\n4.5,5.5,103.5,9\n');
    expect(got.z).toEqual([100.5, 101.5, 103.5]);
    expect(got.warnings).toEqual(['The header has 3 names (X, Y, Z) but the first record has 4 fields. The names were matched to the columns from the left.', skipped(4, 'the first record')]);
  });

  it('counts an unnamed last column of the header, which a decimal comma can fill', async () => {
    const got = await load('x,y,z,\n1.5,2.5,100.5\n2.5,3.5,100,75\n3.5,4.5,100.5,7\n');
    expect(got.z).toEqual([100.5, 100.5]);
    expect(got.warnings).toEqual([skipped(3), listed(4)]);
  });

  it('is kept when the header is repeated above it, in a line or a comment', async () => {
    const six = ['1.5,2.5,3.5,10,20,30', '2.5,2.5,3.5,10,20,30', '3.5,2.5,3.5,10,20,30'];
    for (const again of ['X,Y,Z', '//X,Y,Z', '# X,Y,Z']) {
      const got = await load(['X,Y,Z', ...six, again, ...six].join('\n'));
      expect(got.points, again).toHaveLength(6);
      expect(got.rgb, again).toEqual(Array.from({ length: 6 }, () => [10, 20, 30]).flat());
      expect(got.warnings.filter((w) => w.includes('more fields')), again).toEqual([]);
    }
    expect((await load('X,Y,Z\n1.5,2.5,3.5\nX,Y,Z,Code\n2.5,2.5,3.5,EP\n3.5,2.5,3.5,EP\n')).points).toHaveLength(3);
    expect((await load('x,y,z\n1,2,100\nx,y,z,station\n2,3,101,7\n')).z).toEqual([100, 101]);
    // The width stays three fields, so the split height is found.
    const split = await load('X,Y,Z\n1.5,2.5,100.5\n2.5,3.5,101.5\nX,Y,Z\n3.5,4.5,100,75\n');
    expect(split.z).toEqual([100.5, 101.5]);
    expect(split.warnings.filter((w) => w.includes('more fields'))).toEqual([skipped(5)]);
  });

  it('is found below a title line of any length', async () => {
    for (const title of ['Site Alpha survey 2026', 'Site Alpha north field survey', 'Red Rock Canyon north survey', 'Site x north field survey']) {
      const got = await load(`${title}\n1.5,2.5,100.25\n2.5,3.5,100,75\n3.5,4.5,101.25\n`);
      expect(got.z, title).toEqual([100.25, 101.25]);
      expect(got.warnings.at(-1), title).toBe(skipped(3, 'the first record'));
    }
  });
});

describe('the first record against the line that names the columns', () => {
  const named = (what: string, names: number, list: string, fields: number, rest = 'The names were matched to the columns from the left.'): string =>
    `The ${what} ${names} names (${list}) but the first record has ${fields} fields. ${rest}`;

  it('names a comma inside a number when the first record may hold one', async () => {
    const wide = named('header has', 3, 'x, y, z', 4);
    expect((await load('x,y,z\n1.5,2.5,100,75\n2.5,3.5,101,25\n')).warnings).toEqual([wide + SPLIT_HINT]);
    expect((await load('x,y,z\n1.5,2.5,100.5,75\n')).warnings).toEqual([wide]);
    expect((await load('x y z\n1.5 2.5 100 75\n')).warnings).toEqual([wide]);
    // Six fields are three split numbers, or x, y, z and a colour.
    const colour = 'Columns 4 to 6 were read as red, green and blue.';
    expect((await load('x,y,z\n466000,25,5101000,50,312,75\n')).warnings).toEqual([named('header has', 3, 'x, y, z', 6, colour + SPLIT_HINT), '1 point has a colour outside 0 to 255, marked unavailable.']);
    expect((await load('x,y,z\n1.5,2.5,100.5,255,0,0\n')).warnings).toEqual([named('header has', 3, 'x, y, z', 6, colour)]);
  });

  it('reports a comment that names another number of columns', async () => {
    expect((await load('# columns: x y z\n1.5 2 100 75\n2.5 3 101 75\n')).warnings).toEqual([named('line that names the columns has', 3, 'x, y, z', 4)]);
  });
});

describe('the separator', () => {
  it('is the one of the first record, whatever a later remark holds', async () => {
    for (const sep of [' ', '\t']) {
      const lines = Array.from({ length: 30 }, (_, i) => [`${500000 + i}.5`, `${4000000 + i}.5`, `${100 + i}.5`].join(sep));
      lines[9] += `${sep}gate, north side`;
      const got = await load(lines.join('\n'));
      expect(got.points, JSON.stringify(sep)).toHaveLength(30);
      expect(got.warnings, JSON.stringify(sep)).toEqual([]);
    }
  });
});

describe('a point number in the first column', () => {
  const numbered = (n: number, tail: (i: number) => string): string => Array.from({ length: n }, (_, i) => `${i + 1},${4649876 + i}.45,${500123 + i}.12,${132 + i}.55${tail(i)}\n`).join('');
  const AS_ID = 'so it was read as a point id; x, y and z come from columns 2 to 4.';

  it('is found when one description holds a comma, or when only some records have a code', async () => {
    for (const tail of [(i: number) => (i === 4 ? ',MH, sewer' : ',EP'), (i: number) => (i === 4 ? ',FH, 3 in' : ',EP'), (i: number) => (i >= 2 ? ',EP' : '')]) {
      const got = await load(numbered(8, tail));
      expect(got.points).toHaveLength(8);
      expect(got.points[0]).toEqual([4649876.45, 500123.12, 132.55]);
      expect(got.warnings).toEqual([expect.stringContaining(AS_ID)]);
    }
  });

  it('is found when a record is skipped for a split number, which stands for one point number', async () => {
    const lines = numbered(8, () => '').split('\n');
    const plain = await load(lines.join('\n'));
    for (const record of ['5,4649880,45,500127.12,136.55', '5,4649880.45,500127.12,136,55', '1,005,4649880.45,500127.12,136.55']) {
      const got = await load(lines.map((l, i) => (i === 4 ? record : l)).join('\n'));
      expect(got.points, record).toEqual(plain.points.filter((_, i) => i !== 4));
      expect(got.warnings, record).toEqual([expect.stringContaining(AS_ID), skipped(5, 'the first record')]);
    }
  });

  it('is found in three records, one of them skipped', async () => {
    for (const record of ['2,500124.5,4649877.5,132,5', '2,500124,5,4649877.5,132.5']) {
      const got = await load(`1,500123.5,4649876.5,132.5\n${record}\n3,500125.5,4649878.5,134.5\n`);
      expect(got.points, record).toEqual([[500123.5, 4649876.5, 132.5], [500125.5, 4649878.5, 134.5]]);
      expect(got.warnings, record).toEqual([expect.stringContaining(AS_ID), skipped(2, 'the first record')]);
    }
  });

  it('is found below a line with the number of points', async () => {
    for (const text of [numbered(5, () => ''), numbered(5, () => ',EP'), numbered(5, () => '').replaceAll(',', ' ')]) {
      const got = await load(`5\n${text}`);
      expect(got.points).toHaveLength(5);
      expect(got.points[0]).toEqual([4649876.45, 500123.12, 132.55]);
      expect(got.warnings).toEqual([expect.stringContaining(AS_ID)]);
    }
  });
});

describe('a line with the number of points', () => {
  const POINTS = ['1.5,2.5,3.5,100,10,20,30', '2.5,2.5,3.5,101,10,20,30', '3.5,2.5,3.5,102,10,20,30', '4.5,2.5,3.5,103,10,20,30'];
  it('may stand above or below the names of the columns', async () => {
    for (const names of ['//X,Y,Z,Intensity,R,G,B', '# x,y,z,intensity,r,g,b', 'X,Y,Z,Intensity,R,G,B']) {
      for (const top of [[names, '4'], ['4', names]]) {
        for (const sep of [',', ' ']) {
          const text = [...top, ...POINTS].join('\n').replaceAll(',', sep);
          const got = await load(text);
          expect(got.points.map((p) => p[0]), text).toEqual([1.5, 2.5, 3.5, 4.5]);
          expect([got.rgb, got.intensity], text).toEqual([Array.from({ length: 4 }, () => [10, 20, 30]).flat(), [100, 101, 102, 103]]);
          expect(got.warnings, text).toEqual([]);
        }
      }
    }
  });
  it('keeps y before x when the names say so', async () => {
    expect((await load('//Y X Z\n2\n2.5 1.5 3.5\n2.6 1.6 3.6\n')).points).toEqual([[1.5, 2.5, 3.5], [1.6, 2.6, 3.6]]);
  });
});
