/**
 * groundPointsFixture.test.ts: the published ground points fixture.
 *
 * tests/fixtures/ground-points holds a small synthetic survey (survey.las),
 * the expected CSV in both coordinate frames and the expected counts. This
 * file checks that OLV reproduces them for any read part size and in any
 * number locale, then runs check.py, which reads the exported files with
 * Python's csv and json modules and with GDAL's CSV driver, and selects the
 * rows again from survey.las by the published rules.
 *
 * OLV_WRITE_GROUND_FIXTURE=1 rewrites the fixture files.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { writeLas } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { buildGroundPointsOutput, selectGroundPoints, type GroundSelection } from '../src/terrain/export/groundPointsExport';
import { GDAL_PYTHON, requireGdalTools } from './helpers/requireGdal';

const DIR = resolve(__dirname, 'fixtures/ground-points');
const WRITE = process.env.OLV_WRITE_GROUND_FIXTURE === '1';
const HAVE = requireGdalTools(['python3 osgeo.gdal + numpy']);
const out = mkdtempSync(join(tmpdir(), 'olv-ground-points-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

interface Pt { x: number; y: number; z: number; c: number; f?: number }

/**
 * An 8 m square at large projected coordinates, 2 m cells. Positions are in
 * metres from (500000, 4100000); elevations rise to the east and north.
 */
export function fixturePoints(): Pt[] {
  const z = (x: number, y: number, dz = 0) => Math.round((100 + 0.1 * x + 0.05 * y + dz) * 1000) / 1000;
  const p = (x: number, y: number, c = 2, f = 0, dz = 0): Pt => ({ x: 500000 + x, y: 4100000 + y, z: z(x, y, dz), c, f });
  const pts: Pt[] = [];
  // Cell (0,0): a vegetation return at the centre is not ground; two ground
  // returns at equal distance from the centre keep the lower record index.
  pts.push(p(1, 1, 5, 0, 4), p(1.3, 1, 2, 0, 0.011), p(0.7, 1, 2, 0, 0.022));
  // Cells (0,0) and (1,0): x = 2 m is a cell edge and belongs to cell (1,0).
  pts.push(p(1.999, 0.5), p(2, 0.5));
  // Cell (0,1): a withheld ground return at the centre is left out.
  pts.push(p(1, 3, 2, 4), p(1.5, 3.5));
  // Cell (1,1): a synthetic ground return at the centre is left out.
  pts.push(p(3, 3, 2, 1), p(2.5, 3.4));
  // Cell (2,1): two ground returns at one position keep the lower index.
  pts.push(p(5.2, 3.1, 2, 0, 0.5), p(5.2, 3.1, 2, 0, 0.9));
  // Cell (3,3) has no eligible return: a gap in the output.
  pts.push(p(7, 7, 5, 0, 6), p(7.1, 7.1, 2, 4));
  // The other cells: two ground returns each, the nearer one kept.
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      if ((i === 0 && j === 0) || (i === 1 && j === 0) || (i === 0 && j === 1) || (i === 1 && j === 1) || (i === 2 && j === 1) || (i === 3 && j === 3)) continue;
      pts.push(p(2 * i + 0.4, 2 * j + 1.7), p(2 * i + 1.1, 2 * j + 0.8));
    }
  }
  return pts;
}

function lasBytes(points: Pt[]): Uint8Array {
  const g: GlobalPoints = {
    count: points.length,
    x: Float64Array.from(points.map((q) => q.x)),
    y: Float64Array.from(points.map((q) => q.y)),
    z: Float64Array.from(points.map((q) => q.z)),
    classification: Uint8Array.from(points.map((q) => q.c)),
    classificationFlags: Uint8Array.from(points.map((q) => q.f ?? 0)),
  };
  return writeLas(g, { epsg: 32612, isGeographic: false, linearUnitCode: 9001, quantisation: { scale: [0.001, 0.001, 0.001], offset: [500000, 4100000, 0] } });
}

const software = { app: 'OpenLiDARViewer', version: 'fixture', commit: 'fixture' };
const outputOf = (sel: GroundSelection, frame: 'survey' | 'local') =>
  buildGroundPointsOutput({ selection: sel, frame, sourceName: 'survey.las', sourceSha256: null, sourceSha256Note: 'not recorded for the fixture', createdAt: '2026-12-14T00:00:00.000Z', software, attribution: 'OpenLiDARViewer test fixture', license: 'AGPL-3.0-only' });

const lasFile = (): File => new File([readFileSync(join(DIR, 'survey.las'))], 'survey.las');
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('published ground points fixture', () => {
  if (WRITE) {
    it('writes the fixture', async () => {
      mkdirSync(join(DIR, 'expected'), { recursive: true });
      writeFileSync(join(DIR, 'survey.las'), lasBytes(fixturePoints()));
      const sel = await selectGroundPoints({ file: lasFile(), spacing: 2 });
      const survey = await outputOf(sel, 'survey');
      const local = await outputOf(sel, 'local');
      writeFileSync(join(DIR, 'expected/ground-points-survey.csv'), survey.csv);
      writeFileSync(join(DIR, 'expected/ground-points-local.csv'), local.csv);
      const expected = {
        spacing: 2,
        counts: survey.metadata.counts,
        gridOrigin: (survey.metadata.selection as Record<string, unknown>).gridOrigin,
        selectedRecords: sel.rows.map((r) => r.index),
        csvSha256: { survey: (survey.metadata.csv as { sha256: string }).sha256, local: (local.metadata.csv as { sha256: string }).sha256 },
        localOrigin: (local.metadata.coordinates as { localOrigin: string[] }).localOrigin,
      };
      writeFileSync(join(DIR, 'expected/expected.json'), JSON.stringify(expected, null, 2) + '\n');
      expect(expected.selectedRecords.length).toBeGreaterThan(0);
    });
    return;
  }

  const expected = JSON.parse(readFileSync(join(DIR, 'expected/expected.json'), 'utf8')) as {
    counts: Record<string, number>;
    selectedRecords: number[];
    csvSha256: { survey: string; local: string };
  };

  it('selects the expected records for any read part size', async () => {
    for (const partBytes of [20, 60, 140, 1 << 20]) {
      const sel = await selectGroundPoints({ file: lasFile(), spacing: 2, partBytes });
      expect(sel.rows.map((r) => r.index), `part ${partBytes}`).toEqual(expected.selectedRecords);
      expect({ ...sel.counts, selected: sel.rows.length }).toEqual(expected.counts);
    }
  });

  it('writes the expected CSV in both frames, byte for byte, in any number locale', async () => {
    const sel = await selectGroundPoints({ file: lasFile(), spacing: 2 });
    const survey = await outputOf(sel, 'survey');
    const local = await outputOf(sel, 'local');
    expect(text(survey.csv)).toBe(readFileSync(join(DIR, 'expected/ground-points-survey.csv'), 'utf8'));
    expect(text(local.csv)).toBe(readFileSync(join(DIR, 'expected/ground-points-local.csv'), 'utf8'));
    expect((survey.metadata.csv as { sha256: string }).sha256).toBe(expected.csvSha256.survey);
    expect((local.metadata.csv as { sha256: string }).sha256).toBe(expected.csvSha256.local);
    const real = Number.prototype.toLocaleString;
    // eslint-disable-next-line no-extend-native
    Number.prototype.toLocaleString = function (this: number) { return real.call(this, 'de-DE'); };
    try {
      const again = await outputOf(sel, 'local');
      expect(text(again.csv)).toBe(text(local.csv));
    } finally {
      // eslint-disable-next-line no-extend-native
      Number.prototype.toLocaleString = real;
    }
  });

  it('writes metadata.json with every field the published schema requires', async () => {
    const schema = JSON.parse(readFileSync(resolve(__dirname, '../docs/methods/ground-points-metadata.schema.json'), 'utf8'));
    const sel = await selectGroundPoints({ file: lasFile(), spacing: 2 });
    type Node = { required?: string[]; properties?: Record<string, Node>; const?: unknown; enum?: unknown[]; if?: unknown; then?: { required?: string[] } };
    const problems: string[] = [];
    const walk = (node: Node, value: unknown, path: string): void => {
      if (node.const !== undefined && JSON.stringify(node.const) !== JSON.stringify(value)) problems.push(`${path} is not ${JSON.stringify(node.const)}`);
      if (node.enum && !node.enum.includes(value)) problems.push(`${path} is not one of ${node.enum.join(', ')}`);
      if (!node.properties || typeof value !== 'object' || value === null) return;
      const v = value as Record<string, unknown>;
      for (const k of node.required ?? []) if (!(k in v)) problems.push(`${path}.${k} is missing`);
      for (const [k, child] of Object.entries(node.properties)) if (k in v) walk(child, v[k], `${path}.${k}`);
    };
    for (const frame of ['survey', 'local'] as const) {
      const o = await outputOf(sel, frame);
      walk(schema as Node, o.metadata, frame);
      if (frame === 'local') for (const k of ['localOrigin', 'transform']) if (!(k in (o.metadata.coordinates as object))) problems.push(`local.coordinates.${k} is missing`);
    }
    expect(problems).toEqual([]);
  });

  it.runIf(HAVE)('check.py reads the files with csv, json and GDAL and selects the same rows from survey.las', async () => {
    const sel = await selectGroundPoints({ file: lasFile(), spacing: 2 });
    for (const frame of ['survey', 'local'] as const) {
      const o = await outputOf(sel, frame);
      const dir = join(out, frame);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ground-points.csv'), o.csv);
      writeFileSync(join(dir, 'metadata.json'), JSON.stringify(o.metadata, null, 2));
      const run = spawnSync(GDAL_PYTHON, ['-I', join(DIR, 'check.py'), join(DIR, 'survey.las'), dir], { encoding: 'utf8' });
      expect(run.stderr + run.stdout, frame).toContain('check.py: all checks passed');
      expect(run.status, run.stderr).toBe(0);
    }
  });
});
