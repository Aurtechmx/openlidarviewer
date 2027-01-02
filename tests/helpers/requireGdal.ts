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
import { accessSync, closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export const GDAL_OPT_OUT = process.env.OLV_ALLOW_NO_GDAL === '1';
export const GDAL_PYTHON = process.env.OLV_GDAL_PYTHON || 'python3';

/**
 * The environment for GDAL_PYTHON. PROJ_DATA and GDAL_DATA describe the GDAL
 * on PATH; an interpreter named by OLV_GDAL_PYTHON can link another PROJ, which
 * refuses a database older than it expects, so it uses its own data.
 */
export function gdalPythonEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (env.OLV_GDAL_PYTHON) for (const name of ['PROJ_DATA', 'PROJ_LIB', 'GDAL_DATA']) delete env[name];
  return env;
}

/**
 * Runs Python code with `input` on its standard input. The input is a file:
 * on macOS a piped input of some hundred kilobytes sometimes never reaches its
 * end, and then both processes wait for each other.
 */
export function runGdalPython(code: string, input: string | Uint8Array): { status: number | null; stdout: Buffer; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'olv-gdal-input-'));
  const file = join(dir, 'input');
  writeFileSync(file, input);
  const fd = openSync(file, 'r');
  try {
    const r = spawnSync(GDAL_PYTHON, ['-I', '-c', code], { stdio: [fd, 'pipe', 'pipe'], env: gdalPythonEnv(), maxBuffer: 1 << 26, timeout: 120_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.error ? String(r.error) : r.stderr.toString() };
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The full path of an installed tool, found in the absolute PATH entries, or
 * null. Each probe runs that path, so a relative PATH entry is never searched.
 */
function toolPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const file = join(dir, name);
    try { accessSync(file, constants.X_OK); return file; } catch { /* not here */ }
  }
  return null;
}

function runs(name: string, args: readonly string[]): boolean {
  const file = toolPath(name);
  return file !== null && spawnSync(file, args, { stdio: 'ignore' }).status === 0;
}

const PROBES: Record<string, () => boolean> = {
  gdalinfo: () => runs('gdalinfo', ['--version']),
  gdallocationinfo: () => runs('gdallocationinfo', ['--version']),
  gdalsrsinfo: () => runs('gdalsrsinfo', ['--version']),
  gdal_translate: () => runs('gdal_translate', ['--version']),
  projinfo: () => runs('projinfo', ['-q', '-o', 'PROJJSON', 'EPSG:5703']),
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
