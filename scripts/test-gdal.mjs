#!/usr/bin/env node
/**
 * Runs the tests that read exported files back with GDAL, PROJ, pyproj and
 * Python osgeo.gdal + NumPy, and fails when any of them was skipped. Used by the CI
 * job "gdal". A missing tool already fails the files themselves
 * (tests/helpers/requireGdal.ts); this also refuses the opt-out.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const GDAL_TEST_FILES = [
  'tests/demPackageGdal.test.ts',
  'tests/demPackageRasters.test.ts',
  'tests/demGeoTiffGdal.test.ts',
  'tests/demGeoTiffVerticalCrs.test.ts',
  'tests/demUnknownHeightUnit.test.ts',
  'tests/rasterAgreementMatrix.test.ts',
  'tests/measurementExportGdal.test.ts',
  'tests/exportLas14WktGdalReadBack.test.ts',
  'tests/verifyBoundaryProj.test.ts',
];

if (process.env.OLV_ALLOW_NO_GDAL === '1') {
  console.error('test:gdal: OLV_ALLOW_NO_GDAL=1 is set. This run requires GDAL and does not accept the opt-out.');
  process.exit(1);
}
if (!existsSync(join('node_modules', 'vitest', 'vitest.mjs'))) {
  console.error('test:gdal: needs-install: the locked vitest is not installed (node_modules absent). Run `npm ci` first.');
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), 'olv-test-gdal-'));
const out = join(dir, 'results.json');
const run = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', ...GDAL_TEST_FILES,
  '--reporter=default', '--reporter=json', `--outputFile.json=${out}`,
], { stdio: 'inherit' });
let report;
try { report = JSON.parse(readFileSync(out, 'utf8')); } catch { report = null; }
rmSync(dir, { recursive: true, force: true });
if (!report) {
  console.error('test:gdal: vitest wrote no results');
  process.exit(run.status || 1);
}
const skipped = report.numPendingTests + report.numTodoTests;
console.log(`test:gdal: ${report.numPassedTests} passed, ${report.numFailedTests} failed, ${skipped} skipped, ${report.numTotalTestSuites} suites`);
if (skipped > 0) {
  console.error('test:gdal: a GDAL test was skipped. Every one must run.');
  process.exit(1);
}
process.exit(run.status === 0 && report.numFailedTests === 0 ? 0 : 1);
