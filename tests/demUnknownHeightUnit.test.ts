import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireGdalTools } from './helpers/requireGdal';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildDemPackage } from '../src/terrain/export/demPackage';

// GDAL and PROJ are required here: a missing tool fails this file (tests/helpers/requireGdal.ts).
const HAVE_GDAL = requireGdalTools();

const folder = mkdtempSync(join(tmpdir(), 'olv-height-unit-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const points = Array.from({ length: 31 * 31 }, (_, i) => {
  const x = i % 31;
  const y = Math.floor(i / 31);
  return { x, y, z: 6 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 140) };
});

describe.skipIf(!HAVE_GDAL)('the GeoTIFF band carries only a resolved elevation unit', () => {
  for (const [name, known, factor, expected] of [
    ['unknown', false, 1, ''],
    ['metres', true, 1, 'metre'],
    ['feet', true, 0.3048, 'foot'],
  ] as const) {
    it(name, () => {
      const result = analyseContours(points, {
        cellSizeM: 2, horizontalUnitToMetres: 1, verticalUnitToMetres: factor,
        horizontalScaleKnown: known, verticalScaleKnown: known,
      });
      const zip = buildDemPackage(result, {
        basename: 'terrain', worldOrigin: { x: 0, y: 0, z: 0 },
        linearUnit: known ? 'metre' : 'unknown', verticalUnitToMetres: known ? factor : null,
      });
      const file = join(folder, name + '.zip');
      writeFileSync(file, zip);
      for (const product of ['dtm', 'dsm', 'chm']) {
        const raster = '/vsizip/' + file + '/terrain-' + product + '.tif';
        const info = JSON.parse(execFileSync('gdalinfo', ['-json', raster], { encoding: 'utf8' }));
        expect.soft(info.bands[0].unit ?? '', product).toBe(expected);
      }
    });
  }
});
