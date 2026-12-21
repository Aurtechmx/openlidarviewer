/**
 * referenceCompare.test.ts: what the reference check accepts on a platform
 * other than the recorded one, and what it still refuses.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareReference } from '../scripts/lib/referenceCompare.mjs';

const ref = (n: string, f: string): string => readFileSync(`tests/fixtures/reference/${n}/${f}`, 'utf8');
const ASPECT = ref('aspect', 'aspect-gdal.asc'), SLOPE = ref('slope', 'slope-gdal.asc'), CONTOUR = ref('contour', 'contour-gdal.geojson');

/** Move the first measured cell by `d`. */
function nudge(text: string, d: number): string {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim().split(/\s+/).length > 2 && l.trim().split(/\s+/).some((t) => Number(t) !== -9999));
  const cells = lines[i]!.trim().split(/\s+/);
  const k = cells.findIndex((t) => Number(t) !== -9999);
  cells[k] = String(Number(cells[k]) + d);
  lines[i] = cells.join(' ');
  return lines.join('\n');
}

describe('a reference rerun on another platform', () => {
  it('accepts the differences measured between Linux and macOS', () => {
    expect(compareReference('aspect', ASPECT, nudge(ASPECT, 0.00003052)).ok).toBe(true);
    expect(compareReference('slope', SLOPE, nudge(SLOPE, 0.00000191)).ok).toBe(true);
  });
  it('refuses a difference over the tolerance', () => {
    expect(compareReference('aspect', ASPECT, nudge(ASPECT, 0.001)).reason).toMatch(/over the tolerance/);
    expect(compareReference('slope', SLOPE, nudge(SLOPE, 0.0001)).ok).toBe(false);
  });
  it('wraps aspect at 360', () => {
    const grid = (v: number): string => `ncols 1\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -9999\n${v}`;
    expect(compareReference('aspect', grid(359.99999), grid(0.00001)).ok).toBe(true);
  });
  it('refuses a moved grid, a changed NoData cell and a cell that is not a number', () => {
    expect(compareReference('slope', SLOPE, SLOPE.replace(/xllcorner\s+\S+/, 'xllcorner 1')).reason).toMatch(/grid differs/);
    expect(compareReference('slope', SLOPE, SLOPE.replace('-9999 ', '1 ').replace('NODATA_value 1', 'NODATA_value -9999')).ok).toBe(false);
    expect(compareReference('slope', SLOPE, nudge(SLOPE, Number.NaN)).ok).toBe(false);
  });
  it('checks contours by structure and then by coordinate', () => {
    const g = JSON.parse(CONTOUR);
    const moved = structuredClone(g);
    moved.features[0].geometry.coordinates[0][0] += 1e-7;
    expect(compareReference('contour', CONTOUR, JSON.stringify(moved)).ok).toBe(true);
    moved.features[0].geometry.coordinates[0][0] += 1e-3;
    expect(compareReference('contour', CONTOUR, JSON.stringify(moved)).ok).toBe(false);
    moved.features.pop();
    expect(compareReference('contour', CONTOUR, JSON.stringify(moved)).reason).toMatch(/features/);
  });
  it('refuses an angle outside its range, before wrapping it', () => {
    const grid = (v: number | string): string => `ncols 1\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\nNODATA_value -9999\n${v}`;
    expect(compareReference('aspect', grid(10), grid(400)).reason).toMatch(/outside 0 to 360/);
    expect(compareReference('aspect', grid(400), grid(400)).ok).toBe(false);
    expect(compareReference('aspect', grid(350), grid(-10)).ok).toBe(false);
    expect(compareReference('slope', grid(91), grid(91)).ok).toBe(false);
    expect(compareReference('hillshade', grid(256), grid(256)).ok).toBe(false);
    expect(compareReference('slope', grid('inf'), grid('inf')).reason).toMatch(/finite/);
    expect(compareReference('slope', grid('nan'), grid('nan')).reason).toMatch(/finite/);
    expect(compareReference('slope', grid(1).replace('cellsize 1\n', ''), grid(1).replace('cellsize 1\n', '')).ok).toBe(false);
  });
  it('refuses moved part boundaries, another dimension and another CRS', () => {
    const pts = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5]];
    const fc = (coordinates: unknown, type = 'MultiLineString', extra: object = {}): string => JSON.stringify({
      type: 'FeatureCollection', ...extra, features: [{ type: 'Feature', properties: { level: 1 }, geometry: { type, coordinates } }],
    });
    const base = fc([pts.slice(0, 3), pts.slice(3)]);
    expect(compareReference('contour', base, base).ok).toBe(true);
    expect(compareReference('contour', base, fc([pts.slice(0, 2), pts.slice(2)])).ok).toBe(false);
    expect(compareReference('contour', base, fc([pts])).ok).toBe(false);
    // The same eight numbers, read as 2D and as 4D positions.
    expect(compareReference('contour', fc([[0, 0], [1, 1]], 'LineString'), fc([[0, 0, 1, 1]], 'LineString')).ok).toBe(false);
    expect(compareReference('contour', base, fc([pts.slice(0, 3), pts.slice(3)], 'MultiLineString', { crs: { type: 'name', properties: { name: 'EPSG:1' } } })).reason).toMatch(/CRS/);
    expect(compareReference('contour', fc([[null, 0], [1, 1]], 'LineString'), fc([[null, 0], [1, 1]], 'LineString')).ok).toBe(false);
    expect(compareReference('contour', '{"type":"FeatureCollection","features":[]}', '{"type":"FeatureCollection","features":[]}').ok).toBe(false);
  });
  it('has no rule for a reference it does not know', () => {
    expect(compareReference('new', '', '').ok).toBe(false);
  });
});

describe('the reference check', () => {
  const tmps: string[] = [];
  afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const copy = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'olv-refs-'));
    tmps.push(d);
    cpSync('tests/fixtures/reference', d, { recursive: true });
    return d;
  };
  /** Stand-ins for the tools: each writes the committed output of the directory it runs in. */
  const tools = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'olv-tools-'));
    tmps.push(d);
    for (const t of ['gdal', 'gdaldem', 'gdal_contour']) {
      const f = join(d, t);
      writeFileSync(f, '#!/bin/sh\nfor a in "$@"; do case "$a" in */olv-refcheck-*) /bin/cp "$(/usr/bin/basename "$a")" "$a";; esac; done\n');
      chmodSync(f, 0o755);
    }
    return d;
  };
  const run = (dir: string, args: string[], path: string): { code: number | null; out: string } => {
    const r = spawnSync(process.execPath, ['scripts/verify-reference-reproducibility.mjs', '--dir', dir, ...args], { encoding: 'utf8', env: { PATH: path } });
    return { code: r.status, out: r.stdout + r.stderr };
  };

  it('passes when every expected reference reproduces', () => {
    const r = run(copy(), ['--release'], tools());
    expect(r.out).toMatch(/4 reference\(s\) reproduced/);
    expect(r.code).toBe(0);
  });
  it('fails when an expected fixture is missing', () => {
    const d = copy();
    rmSync(join(d, 'slope', 'slope-gdal.asc'));
    expect(run(d, [], tools())).toMatchObject({ code: 1 });
    rmSync(join(d, 'contour'), { recursive: true });
    const r = run(d, ['--release'], tools());
    expect(r.out).toMatch(/contour: missing/);
    expect(r.code).toBe(1);
  });
  it('fails on a command it cannot parse', () => {
    const d = copy();
    writeFileSync(join(d, 'aspect', 'command.txt'), 'gdaldem aspect ../slope/input-dem.asc elsewhere.asc\n');
    const r = run(d, [], tools());
    expect(r.out).toMatch(/aspect: unparsed/);
    expect(r.code).toBe(1);
  });
  it('fails on a reference nobody registered', () => {
    const d = copy();
    cpSync(join(d, 'slope'), join(d, 'other'), { recursive: true });
    expect(run(d, [], tools())).toMatchObject({ code: 1 });
  });
  it('fails in release mode when a tool is absent, and skips it otherwise', () => {
    const t = tools();
    rmSync(join(t, 'gdal_contour'));
    const rel = run(copy(), ['--release'], t);
    expect(rel.out).toMatch(/contour: no-tool/);
    expect(rel.code).toBe(1);
    expect(run(copy(), [], t)).toMatchObject({ code: 0 });
  });
  it('fails when nothing ran', () => {
    const empty = mkdtempSync(join(tmpdir(), 'olv-empty-'));
    tmps.push(empty);
    expect(run(empty, [], tools())).toMatchObject({ code: 1 });
    expect(run(copy(), [], empty).out).toMatch(/nothing was checked/);
  });
  it('fails when a rerun writes other bytes on the recorded platform, or another CRS', () => {
    const t = tools();
    writeFileSync(join(t, 'gdal'), '#!/bin/sh\nfor a in "$@"; do case "$a" in */olv-refcheck-*) /bin/cp "$(/usr/bin/basename "$a")" "$a"; echo GEOGCS > "${a%.asc}.prj";; esac; done\n');
    const r = run(copy(), [], t);
    expect(r.out).toMatch(/the CRS differs/);
    expect(r.code).toBe(1);
  });
});

describe('reference grid metadata', () => {
  it('rejects conflicting origins and resolutions even when the last one matches', () => {
    for (const prefix of ['xllcorner 1', 'CELLSIZE 50']) {
      expect(compareReference('slope', SLOPE, prefix + '\n' + SLOPE).ok).toBe(false);
    }
  });
  it('rejects zero spacing, a missing origin and hexadecimal grid values', () => {
    const grid = 'ncols 1\nnrows 1\nxllcorner 0\nyllcorner 0\ncellsize 1\n1';
    for (const bad of [grid.replace('cellsize 1', 'cellsize 0'), grid.replace('xllcorner 0\n', '')]) {
      expect(compareReference('slope', bad, bad).ok).toBe(false);
    }
    expect(compareReference('slope', grid, grid.slice(0, -1) + '0x1').ok).toBe(false);
  });
});
