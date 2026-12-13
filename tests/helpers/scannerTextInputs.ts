/**
 * Small PTX and PTS inputs for the incomplete-block, per-record colour and
 * colour-scale tests. Each PTX block is one 1x1 grid with an identity
 * transform and a single record at (x, 2, 3) with intensity 0.5.
 */

/** One PTX block whose single record is `x 2 3 0.5`, plus `rgb` when given. */
export function ptxBlock(x: number, rgb = ''): string {
  return [
    '1', '1',
    '0 0 0', '1 0 0', '0 1 0', '0 0 1',
    '1 0 0 0', '0 1 0 0', '0 0 1 0', '0 0 0 1',
    `${x} 2 3 0.5${rgb ? ` ${rgb}` : ''}`,
  ].join('\n') + '\n';
}

/**
 * One PTX block that declares a `cols`x1 grid, its scanner at `dx` along x
 * and its transform translated by `dx`, followed by `records` as written. Fewer records than `cols` makes a block
 * that ends short of its declared grid.
 */
export function ptxGridBlock(cols: number, records: readonly string[], dx = 0): string {
  return [
    String(cols), '1',
    `${dx} 0 0`, '1 0 0', '0 1 0', '0 0 1',
    '1 0 0 0', '0 1 0 0', '0 0 1 0', `${dx} 0 0 1`,
    ...records,
  ].join('\n') + '\n';
}

/** Records `30 3 4 0.5` to `40 3 4 0.5`: the eleven a short block leaves out. */
const middle = Array.from({ length: 11 }, (_, k) => `${30 + k} 3 4 0.5`);
/** A second block one cell wide, translated 1000 along x, its record at local (20, 2, 3). */
const registeredSecond = ptxGridBlock(1, ['20 2 3 0.5'], 1000);

const gray = ptxBlock(10);
const rgb = ptxBlock(20, '17 83 201');
/** The second block's header with no record after it, ending in a newline. */
const partialGrid = gray + ptxBlock(20, '17 83 201').split('\n').slice(0, 10).join('\n') + '\n';

/** The PTX inputs, by name. */
export const PTX_INPUTS: Readonly<Record<string, string>> = {
  'gray-only': gray,
  'rgb-only': rgb,
  'gray-before-rgb': gray + rgb,
  'rgb-before-gray': rgb + gray,
  'two-rgb': ptxBlock(10, '9 18 27') + rgb,
  'partial-second-header': gray + '1\n1\n0 0 0\n1 0 0\n',
  'partial-second-grid': partialGrid,
  'grid-eof-no-newline': partialGrid.replace(/\n+$/, ''),
  'genuine-no-return': partialGrid + '0 0 0 0\n',
  // A 12x1 first block with all its records, then a registered second block.
  'registered-full': ptxGridBlock(12, ['10 2 3 0.5', ...middle]) + registeredSecond,
  // The same first block with its eleven middle records missing: the second
  // block's header follows the first record.
  'registered-middle-gap': ptxGridBlock(12, ['10 2 3 0.5']) + registeredSecond,
  // Two complete 1x1 blocks with the same points as the gap file.
  'registered-only-two': ptxGridBlock(1, ['10 2 3 0.5']) + registeredSecond,
};

/** Seven-column copy of a six-column PTS: intensity 30 after x y z. */
function seven(pts: string): string {
  const [head, ...rows] = pts.split('\n').filter((l) => l.length > 0);
  return [head, ...rows.map((r) => {
    const t = r.split(' ');
    return [...t.slice(0, 3), '30', ...t.slice(3)].join(' ');
  })].join('\n') + '\n';
}

const ptsDark = '2\n10 2 3 1 0 1\n11 2 3 0 1 0\n';
const ptsByteReference = '3\n10 2 3 1 0 1\n11 2 3 0 1 0\n12 2 3 2 5 4\n';

/** The PTS inputs, by name. */
export const PTS_INPUTS: Readonly<Record<string, string>> = {
  'pts-dark': ptsDark,
  'pts-byte-reference': ptsByteReference,
  'pts-dark-seven': seven(ptsDark),
  'pts-byte-reference-seven': seven(ptsByteReference),
};

/** Text as an ArrayBuffer, the shape the loaders take. */
export function bytesOf(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}
