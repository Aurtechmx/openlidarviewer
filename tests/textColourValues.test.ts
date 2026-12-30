/**
 * Colours in text files that are not a colour: missing, not a number, or outside
 * the range of their type. Each reader keeps the point, marks its colour
 * unavailable and leaves the colour blank in CSV.
 */
import { describe, expect, it } from 'vitest';
import { toCsv } from '../src/io/exporters';
import { loadObj } from '../src/io/loadObj';
import { loadPcd } from '../src/io/loadPcd';
import { loadPly } from '../src/io/loadPly';
import { loadPts } from '../src/io/loadPts';
import { loadPtx } from '../src/io/loadPtx';
import { loadXyz } from '../src/io/loadXyz';
import type { PointCloud } from '../src/model/PointCloud';

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const ply = (type: string) => (reds: string[]): Promise<PointCloud> => loadPly(bytes(
  `ply\nformat ascii 1.0\nelement vertex ${reds.length}\nproperty float x\nproperty float y\nproperty float z\n${['red', 'green', 'blue'].map((c) => `property ${type} ${c}\n`).join('')}end_header\n${reds.map((r, i) => `${i} 0 0 ${r} 20 30\n`).join('')}`));
const pcd = (type: string) => (values: string[]): Promise<PointCloud> => loadPcd(bytes(
  `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z rgb\nSIZE 4 4 4 4\nTYPE F F F ${type}\nCOUNT 1 1 1 1\nWIDTH ${values.length}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${values.length}\nDATA ascii\n${values.map((v, i) => `${i} 0 0 ${v}\n`).join('')}`));
const IDENTITY = '0 0 0\n1 0 0\n0 1 0\n0 0 1\n1 0 0 0\n0 1 0 0\n0 0 1 0\n0 0 0 1\n';

const NOT_A_NUMBER = ['nan', 'inf', '-inf', 'abc'];
const OUTSIDE_BYTE = ['-1', '256', '300', '70000', '1e3'];

/** [reader, load from the values of one channel, good value, values that are no colour] */
const READERS: [string, (values: string[]) => Promise<PointCloud>, string, string[]][] = [
  ['PLY uchar', ply('uchar'), '10', [...NOT_A_NUMBER, ...OUTSIDE_BYTE, '1.5']],
  ['PLY ushort', ply('ushort'), '2570', [...NOT_A_NUMBER, '-1', '65536', '70000', '1.5', '1e3']],
  ['PLY float', ply('float'), '0.5', NOT_A_NUMBER.slice(0, 3)],
  ['PCD F', pcd('F'), '4.2108e+06', NOT_A_NUMBER],
  ['PCD U', pcd('U'), '660510', [...NOT_A_NUMBER, '-1', '1.5', '4294967296']],
  ['PTS', (v) => loadPts(bytes(`${v.length}\n${v.map((r, i) => `${i} 0 0 5 ${r} 20 30\n`).join('')}`), 'a.pts'), '10', [...NOT_A_NUMBER, ...OUTSIDE_BYTE]],
  ['PTX', (v) => loadPtx(bytes(`${v.length}\n1\n${IDENTITY}${v.map((r, i) => `${i + 1} 0 0 0.5 ${r} 20 30\n`).join('')}`), 'a.ptx'), '10', [...NOT_A_NUMBER, ...OUTSIDE_BYTE]],
  ['CSV', (v) => loadXyz(bytes(`x,y,z,r,g,b\n${v.map((r, i) => `${i}.5,0.5,0.5,${r},20,30\n`).join('')}`), 'a.csv'), '10', [...NOT_A_NUMBER, ...OUTSIDE_BYTE, '']],
  ['OBJ', (v) => loadObj(bytes(v.map((r, i) => `v ${i} 0 0 ${r} 20 30\n`).join('')), 'a.obj'), '10', OUTSIDE_BYTE],
];

const colours = (cloud: PointCloud): string[] => {
  const [head, ...rows] = toCsv(cloud).trim().split('\n').filter((l) => !l.startsWith('#'));
  const at = head!.split(',').indexOf('r');
  return rows.map((r) => r.split(',').slice(at, at + 3).join(','));
};

describe.each(READERS)('%s colour', (_name, load, good, bad) => {
  it.each(bad)('is blank for "%s", and the other points keep theirs', async (value) => {
    const [want] = colours(await load([good, good, good]));
    expect(want).toMatch(/^\d+,\d+,\d+$/);
    const cloud = await load([good, value, good]);
    expect(cloud.pointCount).toBe(3);
    expect(colours(cloud)).toEqual([want, ',,', want]);
  });
});

describe('the load warning', () => {
  it.each([
    ['PTS', '1 point has a colour outside 0 to 255, so its colour is marked unavailable.'],
    ['PTX', '1 point has a colour outside 0 to 255, so its colour is marked unavailable.'],
    ['CSV', '1 point has a colour outside 0 to 255, marked unavailable.'],
    ['PCD U', '1 point has an rgb value in the PCD file that is not a packed colour, so its colour is marked unavailable.'],
  ])('of %s names the point', async (name, warning) => {
    const [, load, good] = READERS.find((r) => r[0] === name)!;
    const cloud = await load([good, name === 'PCD U' ? '-1' : '300', good]);
    expect(cloud.metadata?.loadWarnings).toContain(warning);
  });
});

describe('one colour that is none does not change how the others are read', () => {
  const rows = (red: string): string[] => ['0.5 0.75 0.25', `${red} 0.2 0.4`, '0.5 0.25 1'];
  it.each([
    ['CSV', (r: string[]) => loadXyz(bytes(`x,y,z,r,g,b\n${r.map((c, i) => `${i},1,1,${c.replaceAll(' ', ',')}\n`).join('')}`), 'c.csv')],
    ['CSV that states 0-1', (r: string[]) => loadXyz(bytes(`# colour: 0-1\nx,y,z,r,g,b\n${r.map((c, i) => `${i},1,1,${c.replaceAll(' ', ',')}\n`).join('')}`), 'c.csv')],
    ['PTS', (r: string[]) => loadPts(bytes(`3\n${r.map((c, i) => `${i} 1 1 5 ${c}\n`).join('')}`), 'c.pts')],
  ])('%s', async (_name, load) => {
    const good = colours(await load(rows('0.4')));
    expect(good[0]).toBe('128,191,64');
    for (const red of ['301', '-1']) expect(colours(await load(rows(red)))).toEqual([good[0], ',,', good[2]]);
  });

  it('a file that states 0-1 has no colour for a value above 1', async () => {
    const cloud = await loadXyz(bytes('# colour: 0-1\nx,y,z,r,g,b\n0,1,1,0.5,0.75,0.25\n1,1,1,2,0.2,0.4\n'), 'c.csv');
    expect(colours(cloud)).toEqual(['128,191,64', ',,']);
  });
});

it('PCD text beyond the range of a 32-bit float is no colour', async () => {
  const at = colours(await pcd('F')(['4.2108e+06', '1e60', '4.2108e+06']));
  expect(at[1]).toBe(',,');
  expect(at[0]).toBe(at[2]);
});

it('a negative char colour in PLY text is the value a binary file holds in the same bits', async () => {
  const head = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty char red\nproperty char green\nproperty char blue\nend_header\n');
  const file = new Uint8Array(head.length + 45);
  file.set(head);
  const view = new DataView(file.buffer, head.length);
  [-56, 0, 100].forEach((r, i) => { view.setFloat32(i * 15, i, true); view.setInt8(i * 15 + 12, r); view.setInt8(i * 15 + 13, 20); view.setInt8(i * 15 + 14, 30); });
  const text = colours(await ply('char')(['-56', '0', '100']));
  expect(text).toEqual(colours(await loadPly(file.buffer)));
  expect(text[0]).toBe('200,20,30');
  expect(colours(await ply('char')(['-129', '0']))[0]).toBe(',,');
});
