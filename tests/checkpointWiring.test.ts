/**
 * checkpointWiring.test.ts: comparing a checkpoint file with the terrain on screen.
 *
 * The dialog and the download are replaced with recorders; sampling and the
 * CSV are the real code. The tests check each refusal, the labels the dialog
 * shows, the comparison against the terrain's world position, the refusal
 * once the terrain changed, and the CSV that Save downloads.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CheckpointDialogInput } from '../src/ui/checkpointDialog';

const dialogs = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/checkpointDialog', () => ({ openCheckpointDialog: (d: unknown) => { dialogs.push(d); } }));
const downloads = vi.hoisted(() => [] as Array<{ blob: Blob; name: string }>);
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => downloads.push({ blob, name }) }));

import { openCheckpointCheck, type CheckpointShell, type CheckpointTerrainInput } from '../src/app/checkpointWiring';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { CheckpointRow } from '../src/validation/checkpointCsv';

beforeEach(() => {
  dialogs.length = 0;
  downloads.length = 0;
});

/** A 2 × 2 terrain of 10 m cells, heights 0, 1, 2, 3 above the world origin. */
function terrain(over: Partial<CheckpointTerrainInput> = {}, crs: string | null = 'EPSG:26919'): CheckpointTerrainInput {
  const dtm = { z: new Float32Array([0, 1, 2, 3]), coverage: new Uint8Array([2, 2, 2, 2]), cols: 2, rows: 2, cellSizeM: 10, originH1: 0, originH2: 0, ...(crs ? { crs } : {}) };
  return {
    result: { dtm } as unknown as AnalyseContoursResult,
    isGeographic: false,
    worldOriginX: 300000,
    worldOriginY: 4700000,
    worldOriginZ: 50,
    crsName: 'NAD83 / UTM zone 19N',
    resolvedUnitToMetres: 1,
    filename: 'ridge.laz',
    sceneUpAxis: 'z',
    isStale: () => false,
    ...over,
  };
}

function shellWith(input: CheckpointTerrainInput | null) {
  const toasts: string[] = [];
  const shell: CheckpointShell = { input: async () => input, toast: (m) => toasts.push(m) };
  return { shell, toasts };
}

const row = (id: string, x: number, y: number, z: number): CheckpointRow =>
  ({ line: 2, id, x, y, z, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null });

const lastDialog = () => dialogs.at(-1) as CheckpointDialogInput;

describe('checkpoint check: refusals', () => {
  const cases: Array<[string, CheckpointTerrainInput | null, string]> = [
    ['no terrain', null, 'Run terrain analysis first. Checkpoints are compared with its current terrain.'],
    ['geographic terrain', terrain({ isGeographic: true }), 'Checkpoints are compared on terrain in a projected coordinate system.'],
    ['a Y-up scan', terrain({ sceneUpAxis: 'y' }), 'Checkpoints are compared on Z-up scans.'],
    ['no world position', terrain({ worldOriginZ: null }), 'The terrain has no world position, so surveyed coordinates cannot be placed on it.'],
    ['an unknown unit', terrain({ resolvedUnitToMetres: 0.5 }), 'The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'],
    ['no unit at all', terrain({ resolvedUnitToMetres: null }), 'The terrain\'s horizontal unit is not known, so surveyed coordinates cannot be placed on it.'],
    ['a height unit unlike the horizontal unit', terrain({ resolvedUnitToMetres: 1200 / 3937, verticalUnitToMetres: 1 }), 'The terrain\'s height unit differs from its horizontal unit (m against US ft). Checkpoints are compared when both are the same unit.'],
  ];
  for (const [what, input, message] of cases) {
    it(`refuses ${what} without opening the dialog`, async () => {
      const { shell, toasts } = shellWith(input);
      await openCheckpointCheck(shell);
      expect(toasts).toEqual([message]);
      expect(dialogs).toHaveLength(0);
    });
  }
});

describe('checkpoint check: dialog, comparison and CSV', () => {
  it('opens when the height unit matches the horizontal unit or is not known', async () => {
    for (const v of [1, null]) {
      const before = dialogs.length;
      const { shell, toasts } = shellWith(terrain({ resolvedUnitToMetres: 1, verticalUnitToMetres: v }));
      await openCheckpointCheck(shell);
      expect(toasts).toEqual([]);
      expect(dialogs.length).toBe(before + 1);
    }
  });

  it('labels the dialog with the terrain CRS and unit', async () => {
    const { shell, toasts } = shellWith(terrain({ resolvedUnitToMetres: 1200 / 3937 }));
    await openCheckpointCheck(shell);
    expect(toasts).toEqual([]);
    expect(lastDialog().crsLabel).toBe('EPSG:26919');
    expect(lastDialog().unitLabel).toBe('US ft');
  });

  it('falls back to the CRS name, then to a plain phrase, when the terrain names no CRS', async () => {
    await openCheckpointCheck(shellWith(terrain({}, null)).shell);
    expect(lastDialog().crsLabel).toBe('NAD83 / UTM zone 19N');
    await openCheckpointCheck(shellWith(terrain({ crsName: null }, null)).shell);
    expect(lastDialog().crsLabel).toBe('the scan\'s coordinate system');
  });

  it('places surveyed coordinates on the terrain through its world position', async () => {
    const { shell } = shellWith(terrain());
    await openCheckpointCheck(shell);
    // Cell (1, 0) holds height 1, so its world height is 51.
    const { samples, summary } = lastDialog().compare([row('cp1', 300015, 4700005, 51.1), row('away', 299000, 4700005, 50)], 0.15, 'unknown');
    expect(samples[0]!.status).toBe('returned');
    expect(samples[0]!.terrainZ).toBeCloseTo(51, 6);
    expect(samples[1]!.status).toBe('outside');
    expect(summary).toBeTruthy();
  });

  it('refuses to compare once the terrain on screen has changed', async () => {
    let stale = false;
    const { shell } = shellWith(terrain({ isStale: () => stale }));
    await openCheckpointCheck(shell);
    expect(() => lastDialog().compare([row('cp1', 300015, 4700005, 51)], null, 'unknown')).not.toThrow();
    stale = true;
    expect(() => lastDialog().compare([row('cp1', 300015, 4700005, 51)], null, 'unknown'))
      .toThrow('The terrain on screen changed since this dialog opened. Close it, run terrain analysis again, and reopen it.');
  });

  it('downloads the results as CSV named after the scan', async () => {
    const { shell } = shellWith(terrain({ filename: 'ridge.copc.laz' }));
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown'));
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.name).toBe('ridge.copc-checkpoints.csv');
    expect(downloads[0]!.blob.type).toBe('text/csv');
    const lines = (await downloads[0]!.blob.text()).trim().split('\n');
    expect(lines[0]).toMatch(/^line,id,x,y,surveyed_z/);
    expect(lines[1]).toContain('cp1');
  });

  it('writes the results CSV with a UTF-8 byte-order mark', async () => {
    const { shell } = shellWith(terrain({ filename: 'ridge.copc.laz' }));
    await openCheckpointCheck(shell);
    const comparison = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    downloads.length = 0;
    lastDialog().save(comparison);
    expect([...new Uint8Array(await downloads[0]!.blob.arrayBuffer()).subarray(0, 4)]).toEqual([0xef, 0xbb, 0xbf, 0x6c]);
  });

  it('names the CSV "terrain" when the scan has no file name', async () => {
    const { shell } = shellWith(terrain({ filename: null }));
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([], null, 'unknown'));
    expect(downloads[0]!.name).toBe('terrain-checkpoints.csv');
  });
});

describe('checkpoint check: saving after the terrain changed', () => {
  const STALE = 'The terrain on screen changed since this dialog opened. Close it, run terrain analysis again, and reopen it.';

  it('refuses to save results once the terrain on screen has changed, through the same check as Compare', async () => {
    let stale = false;
    const { shell } = shellWith(terrain({ isStale: () => stale }));
    await openCheckpointCheck(shell);
    const comparison = lastDialog().compare([row('cp1', 300015, 4700005, 51.1)], 0.15, 'unknown');
    stale = true;
    expect(() => lastDialog().save(comparison)).toThrow(STALE);
    expect(downloads).toHaveLength(0);
  });

  it('writes the difference to one decimal past the tolerance and the accuracy status of each row', async () => {
    const { shell } = shellWith(terrain());
    await openCheckpointCheck(shell);
    lastDialog().save(lastDialog().compare([row('cp1', 300015, 4700005, 50.875)], 0.125, 'unknown'));
    const lines = (await downloads[0]!.blob.text()).replace(/^\uFEFF/, '').trim().split('\n');
    expect(lines[0]).toBe('line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,eligible,in_accuracy,accuracy_status,within_tolerance');
    expect(lines[1]).toBe('2,cp1,300015,4700005,50.875,independent,,returned,51.0000,0.1250,measured,yes,no,insufficient,yes');
  });
});
