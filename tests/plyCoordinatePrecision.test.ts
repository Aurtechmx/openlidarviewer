/**
 * PLY coordinates keep their full value whatever the axis type and element
 * layout: 32-bit integer axes are read as integers, not through float32, and
 * double axes are read precisely when the vertex element carries a list
 * property or another element comes before it. All inputs are built here.
 */
import { describe, expect, it } from 'vitest';
import { loadPly } from '../src/io/loadPly';
import { convertCloud } from '../src/convert/convertCloud';
import type { PointCloud } from '../src/model/PointCloud';

type Scalar = 'char' | 'uchar' | 'short' | 'ushort' | 'int' | 'uint' | 'int32' | 'uint32' | 'float' | 'double';
type Format = 'ascii' | 'binary_little_endian' | 'binary_big_endian';
type Prop = { name: string; type: Scalar } | { name: string; list: [Scalar, Scalar] };
/** One element; each row holds a number per scalar property and an array per list property. */
interface Element {
  name: string;
  props: Prop[];
  rows: Array<Array<number | number[]>>;
}

const SIZE: Record<Scalar, number> = {
  char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, double: 8,
};

function writeScalar(view: DataView, at: number, type: Scalar, v: number, le: boolean): number {
  switch (type) {
    case 'char': view.setInt8(at, v); break;
    case 'uchar': view.setUint8(at, v); break;
    case 'short': view.setInt16(at, v, le); break;
    case 'ushort': view.setUint16(at, v, le); break;
    case 'int': case 'int32': view.setInt32(at, v, le); break;
    case 'uint': case 'uint32': view.setUint32(at, v, le); break;
    case 'float': view.setFloat32(at, v, le); break;
    case 'double': view.setFloat64(at, v, le); break;
  }
  return at + SIZE[type];
}

/** Build a PLY of the given elements, in declaration order, in any encoding. */
function buildPly(format: Format, elements: Element[]): ArrayBuffer {
  const head: string[] = ['ply', `format ${format} 1.0`];
  for (const e of elements) {
    head.push(`element ${e.name} ${e.rows.length}`);
    for (const p of e.props) {
      head.push('list' in p ? `property list ${p.list[0]} ${p.list[1]} ${p.name}` : `property ${p.type} ${p.name}`);
    }
  }
  head.push('end_header', '');
  const headBytes = new TextEncoder().encode(head.join('\n'));
  if (format === 'ascii') {
    const lines: string[] = [];
    for (const e of elements) {
      for (const row of e.rows) {
        lines.push(row.map((v) => (Array.isArray(v) ? [v.length, ...v].join(' ') : String(v))).join(' '));
      }
    }
    const body = new TextEncoder().encode(lines.join('\n') + '\n');
    const out = new Uint8Array(headBytes.length + body.length);
    out.set(headBytes);
    out.set(body, headBytes.length);
    return out.buffer;
  }
  const le = format === 'binary_little_endian';
  let size = 0;
  for (const e of elements) {
    for (const row of e.rows) {
      e.props.forEach((p, k) => {
        if ('list' in p) size += SIZE[p.list[0]] + (row[k] as number[]).length * SIZE[p.list[1]];
        else size += SIZE[p.type];
      });
    }
  }
  const out = new Uint8Array(headBytes.length + size);
  out.set(headBytes);
  const view = new DataView(out.buffer, headBytes.length);
  let at = 0;
  for (const e of elements) {
    for (const row of e.rows) {
      e.props.forEach((p, k) => {
        if ('list' in p) {
          const items = row[k] as number[];
          at = writeScalar(view, at, p.list[0], items.length, le);
          for (const v of items) at = writeScalar(view, at, p.list[1], v, le);
        } else {
          at = writeScalar(view, at, p.type, row[k] as number, le);
        }
      });
    }
  }
  return out.buffer;
}

function world(pc: PointCloud): number[][] {
  const out: [number, number, number] = [0, 0, 0];
  const rows: number[][] = [];
  for (let i = 0; i < pc.pointCount; i++) {
    pc.worldXYZ(i, out);
    rows.push([...out]);
  }
  return rows;
}

/**
 * The data rows of the XYZ the Export panel writes, as numbers. `reduced`
 * ticks the reduced copy, for a file whose vertex list property is not kept.
 */
function xyzRows(pc: PointCloud, reduced = false): number[][] {
  const { file } = convertCloud(pc, { format: 'xyz', ...(reduced ? { allowSpectralLoss: true } : {}) });
  return new TextDecoder()
    .decode(file!.bytes)
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith('#'))
    .map((l) => l.trim().split(/\s+/).map(Number));
}

const BINARY: Format[] = ['binary_little_endian', 'binary_big_endian'];
const ALL: Format[] = ['ascii', ...BINARY];

const xyz = (type: Scalar): Prop[] => [
  { name: 'x', type },
  { name: 'y', type },
  { name: 'z', type },
];

describe('PLY 32-bit integer axes keep every integer', () => {
  const cases: Array<[string, Scalar, number[][]]> = [
    ['int, 1-unit edge at 500000000', 'int', [[500000000, 7, 9], [500000001, 7, 9]]],
    ['int32, 1-unit edge at 500000000', 'int32', [[500000000, 7, 9], [500000001, 7, 9]]],
    ['uint, 1-unit edge at 500000000', 'uint', [[500000000, 7, 9], [500000001, 7, 9]]],
    ['uint32, values above 2^31', 'uint32', [[4000000000, 3000000001, 9], [4000000001, 3000000002, 10]]],
    ['int, negative values', 'int', [[-500000001, -7, -9], [-500000000, -7, -9]]],
    ['int, the 16,777,216 boundary', 'int', [[16777216, 16777217, 16777215], [16777217, 16777216, 16777218]]],
    ['uint, the 16,777,216 boundary', 'uint', [[16777216, 16777217, 16777215], [16777217, 16777216, 16777218]]],
    ['int, small integers', 'int', [[1, 2, 3], [4, 5, 6], [-7, 8, -9]]],
    ['uint, small integers', 'uint', [[0, 1, 2], [3, 4, 5]]],
  ];
  for (const format of ALL) {
    for (const [label, type, rows] of cases) {
      it(`${format} ${label}`, async () => {
        const pc = await loadPly(buildPly(format, [{ name: 'vertex', props: xyz(type), rows }]));
        expect(world(pc)).toEqual(rows);
        expect(xyzRows(pc)).toEqual(rows);
      });
    }
  }

  it('the 1-unit edge survives with a separate double axis and an integer pair', async () => {
    const rows = [[500000000, 500000000, 0.5], [500000001, 500000001, 0.25]];
    const props: Prop[] = [{ name: 'x', type: 'int' }, { name: 'y', type: 'uint' }, { name: 'z', type: 'double' }];
    for (const format of BINARY) {
      const pc = await loadPly(buildPly(format, [{ name: 'vertex', props, rows }]));
      expect(world(pc)).toEqual(rows);
    }
  });

  it('short and char axes still load as before', async () => {
    const rows = [[-3, 2, 1], [300, -200, 100]];
    const props: Prop[] = [{ name: 'x', type: 'short' }, { name: 'y', type: 'short' }, { name: 'z', type: 'short' }];
    for (const format of BINARY) {
      expect(world(await loadPly(buildPly(format, [{ name: 'vertex', props, rows }])))).toEqual(rows);
    }
  });
});

describe('PLY double axes keep their decimals in every element layout', () => {
  const ROWS = [
    [500000.0, 5000000.0, 100.0],
    [500000.0, 5000000.02, 100.0],
    [500000.0, 5000000.22, 100.0],
  ];
  /** Neighbour lists of different lengths, so a fixed stride would misread. */
  const NBR = [[1, 2], [], [0, 1, 2, 0]];

  const layouts: Array<[string, () => Element[]]> = [
    ['plain', () => [{ name: 'vertex', props: xyz('double'), rows: ROWS }]],
    [
      'vertex list property',
      () => [
        {
          name: 'vertex',
          props: [...xyz('double'), { name: 'nbr', list: ['uchar', 'int'] }],
          rows: ROWS.map((r, i) => [...r, NBR[i]]),
        },
      ],
    ],
    [
      'list property between the axes',
      () => [
        {
          name: 'vertex',
          props: [{ name: 'x', type: 'double' }, { name: 'nbr', list: ['int', 'double'] }, { name: 'y', type: 'double' }, { name: 'z', type: 'double' }],
          rows: ROWS.map((r, i) => [r[0], NBR[i].map((v) => v + 0.5), r[1], r[2]]),
        },
      ],
    ],
    [
      'element before the vertices',
      () => [
        { name: 'acq', props: [{ name: 'id', type: 'int' }], rows: [[42]] },
        { name: 'vertex', props: xyz('double'), rows: ROWS },
      ],
    ],
    [
      'element with lists before the vertices, and both together',
      () => [
        { name: 'acq', props: [{ name: 'id', type: 'int' }, { name: 'tags', list: ['ushort', 'uchar'] }], rows: [[42, [1, 2, 3]], [43, []]] },
        {
          name: 'vertex',
          props: [...xyz('double'), { name: 'nbr', list: ['uchar', 'int'] }],
          rows: ROWS.map((r, i) => [...r, NBR[i]]),
        },
        { name: 'face', props: [{ name: 'vertex_indices', list: ['uchar', 'int'] }], rows: [[[0, 1, 2]]] },
      ],
    ],
  ];

  for (const format of ALL) {
    for (const [label, build] of layouts) {
      it(`${format} ${label}`, async () => {
        const pc = await loadPly(buildPly(format, build()));
        expect(pc.pointCount).toBe(3);
        const w = world(pc);
        for (let i = 0; i < 3; i++) {
          for (let a = 0; a < 3; a++) expect(Math.abs(w[i][a] - ROWS[i][a])).toBeLessThan(1e-6);
        }
        // The 0.200 edge between the second and third northings.
        expect(w[2][1] - w[1][1]).toBeCloseTo(0.2, 6);
        // A vertex list property is not kept, so the export needs the reduced copy.
        const hasList = build().some((e) => e.name === 'vertex' && e.props.some((p) => 'list' in p && p.list));
        expect(pc.metadata?.spectral?.fieldsNotKept).toEqual(hasList ? ['nbr'] : undefined);
        const out = xyzRows(pc, hasList);
        expect(out.map((r) => r[1])).toEqual([5000000, 5000000.02, 5000000.22]);
      });
    }
  }

  it('wide colour in a vertex element with a list property is read by its type', async () => {
    const props: Prop[] = [
      ...xyz('double'),
      { name: 'red', type: 'ushort' },
      { name: 'green', type: 'ushort' },
      { name: 'blue', type: 'ushort' },
      { name: 'nbr', list: ['uchar', 'int'] },
    ];
    for (const format of ALL) {
      const rows = [[0, 0, 0, 65535, 32768, 1000, [1, 2]], [1, 1, 1, 0, 256, 512, []]];
      const pc = await loadPly(buildPly(format, [{ name: 'vertex', props, rows }]));
      expect([...pc.colors!]).toEqual([255, 128, 3, 0, 1, 2]);
    }
  });
});

describe('PLY refusals instead of rounded coordinates', () => {
  it('a short ASCII body is refused', async () => {
    const text = 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3\n4 5 6\n';
    await expect(loadPly(new TextEncoder().encode(text).buffer as ArrayBuffer)).rejects.toThrow();
  });

  it('a short ASCII body with long values is refused', async () => {
    const text =
      'ply\nformat ascii 1.0\nelement vertex 3\nproperty double x\nproperty double y\nproperty double z\nend_header\n' +
      '500000.000000 5000000.000000 100.000000\n500000.000000 5000000.020000 100.000000\n';
    await expect(loadPly(new TextEncoder().encode(text).buffer as ArrayBuffer)).rejects.toThrow();
  });

  it('a binary vertex list that runs past the body is refused', async () => {
    const buf = buildPly('binary_little_endian', [
      {
        name: 'vertex',
        props: [...xyz('double'), { name: 'nbr', list: ['uchar', 'int'] }],
        rows: [[500000, 5000000.02, 100, []], [500000, 5000000.22, 100, []]],
      },
    ]);
    // The last record's list claims 200 items the body does not hold.
    new Uint8Array(buf)[buf.byteLength - 1] = 200;
    await expect(loadPly(buf)).rejects.toThrow();
  });

  it('a binary vertex list with a negative length is refused with a plain message', async () => {
    const buf = buildPly('binary_little_endian', [
      {
        name: 'vertex',
        props: [...xyz('double'), { name: 'nbr', list: ['char', 'uchar'] }],
        rows: [[500000, 5000000.02, 100, []], [500000, 5000000.22, 100, []]],
      },
    ]);
    new Uint8Array(buf)[buf.byteLength - 1] = 0xff; // length -1
    await expect(loadPly(buf)).rejects.toThrow(/cannot be read at full precision/);
  });

  it('a short ASCII body names the reason', async () => {
    const text =
      'ply\nformat ascii 1.0\nelement vertex 3\nproperty double x\nproperty double y\nproperty double z\nend_header\n' +
      '500000.000000 5000000.000000 100.000000\n500000.000000 5000000.020000 100.000000\n';
    await expect(loadPly(new TextEncoder().encode(text).buffer as ArrayBuffer)).rejects.toThrow(
      /declares 3 vertex records, but the body ends after record 2/,
    );
  });
});
