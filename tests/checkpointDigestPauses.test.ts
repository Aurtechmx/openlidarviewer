/**
 * checkpointDigestPauses.test.ts: the digests of a checkpoint ZIP and summary
 * are taken in short slices, and a save stopped at a pause writes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointDialogInput } from '../src/ui/checkpointDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/checkpointDialog', () => ({ openCheckpointDialog: (d: unknown) => { dialogs.push(d); } }));
vi.mock('../src/app/checkpointReview', () => ({ showCheckpointReview: () => () => {}, endCheckpointReview: () => {}, reopenCheckpointSettings: () => false }));
const downloads = vi.hoisted(() => [] as Blob[]);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => downloads.push(blob) }));

import { openCheckpointCheck, type CheckpointTerrainInput } from '../src/app/checkpointWiring';
import { dropCheckpointComparison, heldCheckpointComparison } from '../src/app/heldCheckpointComparison';
import { exportDigests } from '../src/science/exportDigestRecord';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { gridIdentity } from '../src/terrain/ground/gridIdentity';
import type { CheckpointRow } from '../src/validation/checkpointCsv';
import type { CheckpointComparison } from '../src/validation/checkpointTerrain';
import { checkpointResultsZip, comparisonIdentity, summaryOf } from '../src/validation/checkpointExport';

const SHA = 'c'.repeat(64);
const never = new AbortController().signal;
const N = 400;
const dtm = {
  z: Float32Array.from({ length: N * N }, (_, i) => (i % 97 === 0 ? NaN : Math.sin(i / 50))),
  coverage: new Uint8Array(N * N).fill(2), selection: new Uint8Array(N * N).fill(1),
  cols: N, rows: N, cellSizeM: 1, originH1: 0, originH2: 0, crs: 'EPSG:26919',
};
const expectedId = gridIdentity(dtm, { x: 300000, y: 4700000, z: 50 }, { crs: 'EPSG:26919', horizontalUnitToMetres: 1, verticalUnitToMetres: null });
const rows: CheckpointRow[] = Array.from({ length: 6000 }, (_, i) => ({
  line: i + 2, id: `cp${i}`, x: 300000 + (i % N), y: 4700000 + (i % 91), z: 50, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null,
}));

/** Called with the number of freshness checks since the save began. */
let onCheck: (n: number) => void = () => {};
let checks = 0;
let stale = false;

beforeEach(() => {
  dialogs.length = 0;
  downloads.length = 0;
  checks = 0;
  stale = false;
  onCheck = () => {};
  dropCheckpointComparison();
  // Every reading of the clock is past the end of the slice, so each step ends in a pause.
  let t = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (t += 1000));
});
afterEach(() => { vi.restoreAllMocks(); });

async function dialog(): Promise<CheckpointDialogInput> {
  const input: CheckpointTerrainInput = {
    result: { dtm } as unknown as AnalyseContoursResult, isGeographic: false, worldOriginX: 300000, worldOriginY: 4700000, worldOriginZ: 50,
    crsName: null, resolvedUnitToMetres: 1, filename: 'ridge.laz', sceneUpAxis: 'z', layerId: 'c1',
    isStale: () => { onCheck(++checks); return stale; },
    exportDigests: async () => exportDigests({ sha256: SHA, note: null }, null),
  };
  await openCheckpointCheck({ input: async () => input, toast: () => {} });
  return dialogs.at(-1) as CheckpointDialogInput;
}

describe('the digests of a checkpoint save', () => {
  it('are taken with pauses and give the ZIP of the one-call digests', async () => {
    const d = await dialog();
    const c = d.compare(rows, 0.15, 'unknown') as CheckpointComparison;
    const beforeSave = checks;
    const r = await d.saveVersioned!(c, never);
    expect(r.state).toBe('ready');
    expect(checks - beforeSave).toBeGreaterThan(5);
    const frame = { sourceId: `sha256:${SHA}`, terrainId: expectedId, crs: 'EPSG:26919', unit: 'm' };
    expect(new Uint8Array(await downloads[0]!.arrayBuffer())).toEqual(checkpointResultsZip(c, summaryOf(c, frame)));
    expect(r).toMatchObject({ key: { parametersSha256: comparisonIdentity(c, frame).parametersSha256 } });
  });

  it('write nothing once the terrain changed at a pause', async () => {
    const d = await dialog();
    const c = d.compare(rows, 0.15, 'unknown');
    checks = 0;
    onCheck = (n) => { if (n >= 5) stale = true; };
    expect(await d.saveVersioned!(c, never)).toMatchObject({ state: 'stale', code: 'source.changed' });
    expect(downloads).toHaveLength(0);
  });

  it('write nothing once the save was cancelled at a pause', async () => {
    const d = await dialog();
    const c = d.compare(rows, 0.15, 'unknown');
    const abort = new AbortController();
    checks = 0;
    onCheck = (n) => { if (n === 5) abort.abort(); };
    expect(await d.saveVersioned!(c, abort.signal)).toMatchObject({ state: 'cancelled' });
    expect(downloads).toHaveLength(0);
  });

  it('write nothing once a newer comparison was made at a pause', async () => {
    const d = await dialog();
    const c = d.compare(rows, 0.15, 'unknown');
    checks = 0;
    onCheck = (n) => { if (n === 5) { onCheck = () => {}; d.compare(rows.slice(0, 3), 0.2, 'unknown'); } };
    expect(await d.saveVersioned!(c, never)).toMatchObject({ state: 'stale', code: 'comparison.changed' });
    expect(downloads).toHaveLength(0);
  });

  it('give a summary the terrain ID at once, also while it is being taken', async () => {
    const d = await dialog();
    d.compare(rows, 0.15, 'unknown');
    expect(heldCheckpointComparison()!.terrainId()).toBe(expectedId);
    await new Promise((r) => { setTimeout(r, 20); });
    expect(heldCheckpointComparison()!.terrainId()).toBe(expectedId);
  });
});

describe('comparisonIdentity', () => {
  it('refuses a value that does not fit and names the field', async () => {
    const d = await dialog();
    const c = d.compare(rows.slice(0, 4), 0.15, 'unknown') as CheckpointComparison;
    const bad = { ...c, samples: c.samples.map((s, i) => (i === 2 ? { ...s, row: { ...s.row, line: 1.5 } } : s)) };
    const frame = { sourceId: 's', terrainId: 't', crs: 'EPSG:26919', unit: 'm' };
    expect(() => comparisonIdentity(bad, frame)).toThrow(new RangeError('parameters.rows[2].line is not a whole number'));
    expect(() => comparisonIdentity({ ...bad, tolerance: NaN }, frame)).toThrow(new RangeError('parameters.tolerance is not a finite number'));
  });

  it('gives a fixed digest for fixed rows, and for text that looks like the row list', async () => {
    const d = await dialog();
    const c = d.compare(rows.slice(0, 4), 0.15, 'unknown') as CheckpointComparison;
    const id = (crs: string) => comparisonIdentity(c, { sourceId: 's', terrainId: 't', crs, unit: 'm' }).parametersSha256;
    expect([id('EPSG:26919'), id('"rows":[]')]).toMatchInlineSnapshot(`
      [
        "e4bb3b4886ee6e11ce86d1a2b7204f20f7ada253cf7719e7f755e1ea83e76b20",
        "0e6ef2b8b264ec80baffec5632b3f40ae7683f7eed1db799627305cacdfb35b6",
      ]
    `);
  });
});
