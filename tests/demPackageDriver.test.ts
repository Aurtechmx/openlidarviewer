/**
 * demPackageDriver.test.ts — the DEM package driver builds the whole package
 * for a committed crop, and writes the records the Python readers check.
 *
 * `npm run dem:package -- <crop> <outdir>` runs this file with
 * OLV_DEM_PACKAGE_CROP and OLV_DEM_PACKAGE_OUT set, because the builders are
 * TypeScript the Node entry point cannot import on its own. Without them the
 * file builds the smallest committed crop into a temporary directory, so the
 * driver is exercised on every test run. The Python readers are not run here:
 * the gate executes no Python; the entry point runs them after this file.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCropDemPackage, returnsPerCell, SMALLEST_CROP, CROPS } from './support/demPackageDriver';
import { sha256Hex } from '../src/terrain/export/sha256';
import { hasEstonia, hasStreamLab, readAsciiSouthUp, SL_BIN, streamLabGround } from './support/terrainField';
import { resolveBuildSource } from '../scripts/lib/buildSource.mjs';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { ASPRS_GROUND_CLASS } from '../src/terrain/ground/liveDtmConstants';

const requested = process.env.OLV_DEM_PACKAGE_CROP;
const requestedOut = process.env.OLV_DEM_PACKAGE_OUT;
const cropId = requested ?? SMALLEST_CROP;
const present = CROPS.find((c) => c.cropId === cropId)?.present() ?? false;

describe.skipIf(!present)(`dem:package on ${cropId}`, () => {
  const outDir = requestedOut ?? mkdtempSync(join(tmpdir(), 'olv-dem-package-'));
  const cleanup = requestedOut === undefined;

  it('writes the package, its entries and the three reader records', async () => {
    const r = await buildCropDemPackage(cropId, outDir);
    try {
      expect(r.groundPoints).toBeGreaterThan(0);
      expect(existsSync(r.zipPath)).toBe(true);
      for (const name of [
        `${cropId}-dtm.tif`, `${cropId}_evidence.tif`, `${cropId}_sensitivity.tif`, `${cropId}_attention.tif`,
        `${cropId}_evidence.qml`, `${cropId}_attention.qml`, `${cropId}_attention-reason.qml`,
        `${cropId}_sensitivity.qml`, `${cropId}_sensitivity-members.qml`,
        `${cropId}-README.txt`, 'SHA256SUMS.txt',
      ]) {
        expect(r.entries, name).toContain(name);
        expect(existsSync(join(outDir, 'package', name)), name).toBe(true);
      }
      // Each reader record names the digest of the raster beside it.
      for (const [dir, tif] of [
        [r.oracleDirs['terrain-evidence'], 'terrain_evidence.tif'],
        [r.oracleDirs['terrain-attention'], 'terrain_attention.tif'],
        [r.oracleDirs['terrain-sensitivity'], 'terrain_sensitivity.tif'],
      ] as const) {
        const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as { sha256: string; cols: number; rows: number };
        expect(expected.sha256).toBe(sha256Hex(new Uint8Array(readFileSync(join(dir, tif)))));
        expect(expected.cols * expected.rows).toBe(r.cols * r.rows);
      }
      if (cropId === 'sl-field') {
        // Every return reaches the analysis; the class-2 set is the ground.
        expect(r.inputPoints).toBe(16791);
        expect(r.groundPoints).toBe(2595);
        // The canopy is measured from the vegetation returns, so the trees
        // along the stream stand well above the ground. With ground returns
        // alone the canopy topped out at 0.4 m.
        const chm = readAsciiSouthUp(join(outDir, 'package', 'sl-field-chm.asc'));
        const heights = Array.from(chm.z).filter((v) => v !== chm.nodata);
        expect(Math.max(...heights)).toBeGreaterThan(10);
        expect(heights.filter((v) => v > 3).length).toBeGreaterThan(100);
        // The passport and README name the crop file's digest and its credit.
        const passport = JSON.parse(readFileSync(join(outDir, 'package', 'sl-field-dtm.tif.olv-passport.json'), 'utf8')) as { source: { sha256: string | null } };
        expect(passport.source.sha256).toBe(sha256Hex(new Uint8Array(readFileSync(SL_BIN))));
        const readme = readFileSync(join(outDir, 'package', 'sl-field-README.txt'), 'utf8');
        expect(readme).toMatch(/Source credit +Hession, W\., Lehmann, L\., Resop, J\. and Chandel, A\. \(2026\)/);
        expect(readme).toContain(`Source SHA-256    ${passport.source.sha256}`);
      }
      if (requestedOut) console.log(`dem:package wrote ${r.zipPath} (${r.cols} x ${r.rows} cells from ${r.inputPoints} returns, ${r.groundPoints} of them ground)`);
    } finally {
      if (cleanup) rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it.skipIf(!hasStreamLab())('bins the returns per cell exactly as the rasteriser counted them', () => {
    // The evidence reader checks each cell's return list against support_count,
    // so the driver's binning rule has to be the rasteriser's own.
    const points = streamLabGround();
    const core = computeTerrainCore(points, {
      cellSizeM: 1,
      classification: new Uint8Array(points.length).fill(ASPRS_GROUND_CLASS),
      trustGroundClassification: true,
    });
    const lists = returnsPerCell(points, core.dtm);
    expect(lists.map((l) => l.length)).toEqual(Array.from(core.dtm.counts));
  });
});

describe.skipIf(requested !== undefined)('dem:package provenance', () => {
  it.skipIf(!hasEstonia())('writes a .prj beside each ASCII grid of the EPSG:3301 crop', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'olv-dem-package-'));
    try {
      const r = await buildCropDemPackage('estonia-tava', outDir);
      for (const key of ['dtm', 'dsm', 'chm']) {
        expect(r.entries).toContain(`estonia-tava-${key}.asc`);
        expect(r.entries).toContain(`estonia-tava-${key}.prj`);
        const prj = readFileSync(join(outDir, 'package', `estonia-tava-${key}.prj`), 'utf8');
        expect(prj).toMatch(/^PROJCS\["Estonian Coordinate System of 1997"/);
        expect(prj).toContain('AUTHORITY["EPSG","3301"]');
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('the command stamps the identity of this source tree, not the test placeholder', async () => {
    const { default: config } = await import('../config/vitest.dem-package.config.ts');
    const identity = JSON.parse((config.define as Record<string, string>).__BUILD_IDENTITY__) as { commit: string; dirty: boolean | null };
    const root = fileURLToPath(new URL('..', import.meta.url));
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
    const source = resolveBuildSource(root, { version: pkg.version });
    expect(identity.commit).not.toBe('testtest');
    expect(identity.commit).toBe(source.commit);
  });
});
