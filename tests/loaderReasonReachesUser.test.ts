/**
 * A file refused for a reason the loader knows shows that reason, not the
 * general line of its failure category.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeLoadError } from '../src/io/loadErrors';
import { loadE57 } from '../src/io/loadE57';
import { loadXyz } from '../src/io/loadXyz';

const text = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const shown = async (load: () => Promise<unknown>): Promise<string> => {
  try {
    await load();
  } catch (err) {
    return describeLoadError(err);
  }
  throw new Error('the file was not refused');
};

describe('the message shown for a refused file', () => {
  it('names an ESRI ASCII raster grid', async () => {
    const grid = 'ncols 3\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -9999\n1 2 3\n4 5 6\n';
    expect(await shown(() => loadXyz(text(grid), 'dtm.asc')))
      .toBe('This file is an ESRI ASCII raster grid (ncols/nrows header), not a point list. Open it in a GIS as a raster.');
  });

  it('names a GRASS ASCII raster grid', async () => {
    const grid = 'north: 4000\nsouth: 3000\neast: 2000\nwest: 1000\nrows: 2\ncols: 2\n1 2\n3 4\n';
    expect(await shown(() => loadXyz(text(grid), 'dtm.asc')))
      .toBe('This file is a GRASS ASCII raster grid (north/south/east/west header), not a point list. Open it in a GIS as a raster.');
  });

  it('says an E57 holds no valid points', async () => {
    const b = readFileSync(join(__dirname, 'fixtures', 'e57-libe57format', 'ZeroPoints.e57'));
    const buffer = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    expect(await shown(async () => loadE57(buffer, 'ZeroPoints.e57'))).toBe('E57: the file contains no valid points.');
  });
});
