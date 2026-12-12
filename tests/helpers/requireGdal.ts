/**
 * GDAL, PROJ and the GDAL Python bindings are required by the tests that
 * import this helper. A missing tool FAILS the test file with a message that
 * says what to install; it never turns into a skip. The CI job "gdal" installs
 * every tool listed here.
 *
 * The one opt-out is OLV_ALLOW_NO_GDAL=1, for a machine that cannot install
 * GDAL. With it set, the missing tools are reported and the tests that need
 * them are skipped. CI never sets it.
 *
 * The Python interpreter is `python3`, or OLV_GDAL_PYTHON when set, always run
 * with `-I`.
 */
import { spawnSync } from 'node:child_process';

export const GDAL_OPT_OUT = process.env.OLV_ALLOW_NO_GDAL === '1';
export const GDAL_PYTHON = process.env.OLV_GDAL_PYTHON || 'python3';

const PROBES: Record<string, () => boolean> = {
  gdalinfo: () => spawnSync('gdalinfo', ['--version'], { stdio: 'ignore' }).status === 0,
  gdalsrsinfo: () => spawnSync('gdalsrsinfo', ['--version'], { stdio: 'ignore' }).status === 0,
  gdal_translate: () => spawnSync('gdal_translate', ['--version'], { stdio: 'ignore' }).status === 0,
  projinfo: () => spawnSync('projinfo', ['-q', '-o', 'PROJJSON', 'EPSG:5703'], { stdio: 'ignore' }).status === 0,
  'python3 osgeo.gdal + numpy': () =>
    spawnSync(GDAL_PYTHON, ['-I', '-c', 'from osgeo import gdal; import numpy'], { stdio: 'ignore' }).status === 0,
  'python3 pyproj': () =>
    spawnSync(GDAL_PYTHON, ['-I', '-c', 'import pyproj'], { stdio: 'ignore' }).status === 0,
  'GDAL LIBKML driver': () =>
    spawnSync(GDAL_PYTHON, ['-I', '-c', "from osgeo import gdal; import sys; sys.exit(0 if gdal.GetDriverByName('LIBKML') else 1)"], { stdio: 'ignore' }).status === 0,
};

export type GdalTool = keyof typeof PROBES;

/**
 * Check the named tools. Returns true when all are present. When one is
 * missing, throws (failing the test file) unless OLV_ALLOW_NO_GDAL=1, in
 * which case it returns false so the caller can skip.
 */
export function requireGdalTools(tools: readonly GdalTool[] = ['gdalinfo', 'projinfo']): boolean {
  const missing = tools.filter((t) => !PROBES[t]());
  if (missing.length === 0) return true;
  const message =
    `GDAL tests need ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not available. ` +
    'Install GDAL, PROJ, the GDAL Python bindings, NumPy and pyproj (Debian: gdal-bin proj-bin python3-gdal python3-numpy python3-pyproj; ' +
    'macOS: brew install gdal numpy pyproj). Set OLV_GDAL_PYTHON to pick the interpreter. ' +
    'Only on a machine that cannot install them, OLV_ALLOW_NO_GDAL=1 skips these tests; CI never sets it.';
  if (GDAL_OPT_OUT) {
    console.warn(`[requireGdal] ${message}`);
    return false;
  }
  throw new Error(message);
}
