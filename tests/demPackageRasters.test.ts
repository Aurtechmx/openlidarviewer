/**
 * Every DEM package raster read back with an independent TypeScript GeoTIFF
 * reader, on every machine: GeoKeys (horizontal and vertical EPSG, vertical
 * unit), NoData, placement and every sample. Then the README surface digest
 * against the four controls of the public New York review. GDAL repeats the
 * raster checks in demPackageGdal.test.ts.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GEOKEY, readGeoTiff } from './helpers/geoTiffReader';
import { buildNyPackages, readmeSurfaceDigest, type NyPackage } from './helpers/nyDemPackages';
import { demSurfaceDigest, DEM_SURFACE_DIGEST_VERSION } from '../src/terrain/export/demSurfaceDigest';
import { deliveredHeight, readBack, roundTripPackages } from './helpers/referenceRoundTrip';

const PACKAGES = buildNyPackages();
const byName = (name: string): NyPackage => PACKAGES.find((p) => p.name === name)!;
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const METRE = 9001;

describe('DEM package rasters, read without GDAL', () => {
  for (const pkg of PACKAGES) {
    for (const product of ['dtm', 'dsm', 'chm'] as const) {
      it(`${pkg.name} ${product}: GeoKeys, NoData, placement and every sample`, () => {
        const tif = readGeoTiff(pkg.files.get(`terrain-${product}.tif`)!);
        expect([tif.width, tif.height, tif.samplesPerPixel, tif.sampleFormat]).toEqual([2, 2, 1, 'float32']);
        expect(tif.geoKeys.get(GEOKEY.ProjectedCSType)).toBe(6347);
        expect(tif.pixelScale?.slice(0, 2)).toEqual([1, 1]);
        expect(tif.tiePoint?.slice(3, 5)).toEqual([pkg.x, pkg.y + 2]);
        expect(tif.noData).toBe(-9999);
        if (product === 'chm') {
          // A height above ground: no vertical CRS; this fixture has no canopy.
          expect(tif.geoKeys.has(GEOKEY.VerticalCSType)).toBe(false);
          expect([...tif.samples]).toEqual([-9999, -9999, -9999, -9999]);
          return;
        }
        expect(tif.geoKeys.get(GEOKEY.VerticalCSType)).toBe(pkg.verticalEpsg);
        expect(tif.geoKeys.get(GEOKEY.VerticalUnits)).toBe(METRE);
        if (product === 'dsm') {
          // The fixture has no surface tops, so its DSM is NoData everywhere.
          expect([...tif.samples]).toEqual([-9999, -9999, -9999, -9999]);
          return;
        }
        pkg.pointMeans.forEach((mean, i) => {
          if (mean == null) expect(tif.samples[i], `cell ${i}`).toBe(-9999);
          else expect(Math.abs(tif.samples[i] - mean), `cell ${i}`).toBeLessThanOrEqual(1e-4);
        });
      });
    }
  }
});

describe('DEM package rasters, read back by the reference terrain reader', () => {
  for (const pkg of roundTripPackages()) {
    for (const ext of ['tif', 'asc'] as const) {
      it(`${pkg.name} ${ext}: placement, holes, heights and no difference from the terrain`, async () => {
        const { grid, difference } = await readBack(pkg, ext);
        expect([grid.originX, grid.originY, grid.cellSize, grid.cols, grid.rows]).toEqual([pkg.originX, pkg.originY, pkg.cellSize, pkg.cols, pkg.rows]);
        expect([grid.context.epsg, grid.context.verticalEpsg, grid.context.verticalUnitToMetres]).toEqual([pkg.epsg, pkg.verticalEpsg, 1]);
        // Float32 holds the rounded height exactly; text holds it to half the last decimal written.
        const allowed = ext === 'tif' ? 0 : 0.0005 + 1e-9;
        for (let i = 0; i < pkg.cols * pkg.rows; i++) {
          const h = deliveredHeight(pkg, i);
          expect(grid.valid[i], `cell ${i}`).toBe(h === null ? 0 : 1);
          if (h !== null) expect(Math.abs(grid.heights[i]! - Math.fround(h)), `cell ${i}`).toBeLessThanOrEqual(ext === 'tif' ? allowed : allowed + Math.abs(h - Math.fround(h)));
        }
        const covered = pkg.support.filter((c) => c !== 0).length;
        expect(difference).toMatchObject({ cells: pkg.cols * pkg.rows, compared: covered, missingInTerrain: 0, missingInReference: 0 });
        expect(difference.all.largestAbsolute!).toBeLessThanOrEqual(ext === 'tif' ? 4e-5 : 0.0005 + 4e-5);
      });
    }
  }

  it('a height above ground has no vertical reference, so it is not compared', async () => {
    await expect(readBack(roundTripPackages()[0]!, 'tif', { product: 'chm' })).rejects.toThrow(/does not state the vertical reference/);
  });

  it('a part of the file reads the same heights at its own corner', async () => {
    const pkg = roundTripPackages().find((p) => p.name === 'cropped edge')!;
    const whole = (await readBack(pkg, 'tif')).grid;
    const part = (await readBack(pkg, 'tif', { window: { col: 1, row: 0, width: pkg.cols - 1, height: 2 } })).grid;
    expect([part.originX, part.originY]).toEqual([pkg.originX + pkg.cellSize, pkg.originY + (pkg.rows - 2) * pkg.cellSize]);
    for (let r = 0; r < part.rows; r++) {
      for (let c = 0; c < part.cols; c++) expect(part.heights[r * part.cols + c]).toBe(whole.heights[(r + pkg.rows - 2) * whole.cols + c + 1]);
    }
  });
});

describe('README surface digest identifies the delivered DTM', () => {
  const base = byName('NVA22001');
  const digest = (n: string): string => readmeSurfaceDigest(byName(n));
  const dtmSha = (n: string): string => sha(byName(n).files.get('terrain-dtm.tif')!);

  it('repeat: same bytes, same digest', () => {
    expect(dtmSha('control-repeat')).toBe(dtmSha('NVA22001'));
    expect(digest('control-repeat')).toBe(digest('NVA22001'));
  });
  it('origin +1 m: different bytes, different digest', () => {
    expect(dtmSha('control-origin')).not.toBe(dtmSha('NVA22001'));
    expect(digest('control-origin')).not.toBe(digest('NVA22001'));
  });
  it('vertical datum 5714: same samples, different digest', () => {
    const a = readGeoTiff(byName('control-datum').files.get('terrain-dtm.tif')!);
    const b = readGeoTiff(base.files.get('terrain-dtm.tif')!);
    expect([...a.samples]).toEqual([...b.samples]);
    expect(a.geoKeys.get(GEOKEY.VerticalCSType)).toBe(5714);
    expect(digest('control-datum')).not.toBe(digest('NVA22001'));
  });
  it('values +1 m and origin +1 m: byte-identical TIFFs and the same digest', () => {
    expect(dtmSha('control-values')).toBe(dtmSha('control-origin'));
    expect(digest('control-values')).toBe(digest('control-origin'));
  });
  it('the per-file checksum manifest still lists every file', () => {
    for (const pkg of PACKAGES) {
      const manifest = new TextDecoder().decode(pkg.files.get('SHA256SUMS.txt') ?? new Uint8Array());
      const listed = manifest.split('\n').filter(Boolean).map((l) => l.split('  '));
      expect(listed.length).toBeGreaterThan(0);
      for (const [hex, name] of listed) expect(sha(pkg.files.get(name)!), name).toBe(hex);
    }
  });
});

describe('the canonical form', () => {
  const input = {
    values: Float64Array.from([1, 2, 3, 4]), coverage: Uint8Array.from([2, 2, 0, 1]),
    cols: 2, rows: 2, cellSize: 1, originX: 10, originY: 20,
    horizontalEpsg: 6347, isGeographic: false, horizontalUnit: 'm',
    verticalEpsg: 5703, verticalUnitCode: METRE, noData: -9999,
  };
  it('is versioned', () => {
    expect(DEM_SURFACE_DIGEST_VERSION).toBe('olv-dem-surface/2');
  });
  it('ignores the value under an uncovered cell, which is stored as NoData', () => {
    expect(demSurfaceDigest({ ...input, values: Float64Array.from([1, 2, 99, 4]) }))
      .toBe(demSurfaceDigest(input));
  });
  it('hashes float32 samples: values equal as float32 digest equal', () => {
    expect(demSurfaceDigest({ ...input, values: Float64Array.from([1 + 1e-12, 2, 3, 4]) }))
      .toBe(demSurfaceDigest(input));
  });
  it('moves with coverage, NoData, unit, vertical EPSG and the method digest', () => {
    const ref = demSurfaceDigest(input);
    expect(demSurfaceDigest({ ...input, coverage: Uint8Array.from([2, 1, 0, 1]) })).not.toBe(ref);
    expect(demSurfaceDigest({ ...input, noData: -32767 })).not.toBe(ref);
    expect(demSurfaceDigest({ ...input, verticalUnitCode: 9002 })).not.toBe(ref);
    expect(demSurfaceDigest({ ...input, verticalEpsg: null })).not.toBe(ref);
    expect(demSurfaceDigest(input, 'abc')).not.toBe(ref);
  });
});
