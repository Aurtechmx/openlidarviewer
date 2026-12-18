/**
 * observatoryNoReturnE57.test.ts: per-cell no-return evidence from a
 * structured E57 scan, from the file's invalid-state column through the
 * acquisition grid into the Observatory ledger.
 *
 * ASTM E2807 gives `cartesianInvalidState` three values: 0 a valid point,
 * 1 a direction with no meaningful range, 2 a point with no meaningful
 * coordinates. Only 1 says the scanner fired that way and got nothing back.
 *
 * The synthetic scan stands at a declared pose and covers azimuth 20° to 130°
 * (columns, 10° apart) and elevation +30° to -30° (rows, 10° apart), every
 * valid return at range 10. Two 3 x 3 blocks of cells carry no valid return:
 * one flagged 1 (no return), one flagged 2 (unusable). The file declares no
 * maximum range, so a no-return ray gives only a direction: its voxels count
 * `noReturn`, never `pass`, and none of them may read as empty.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { buildE57 } from './helpers/e57Writer';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { loadE57 } from '../src/io/loadE57';
import { CellState, cellIndexOf } from '../src/model/OrganizedRange';
import { runObservatoryOverCloud, type ObservatoryCloudInput, type ObservatoryRunOutcome } from '../src/app/observatoryFromCloud';
import { packVoxelKey } from '../src/observation/ledger';

const ROWS = 7;
const COLUMNS = 12;
const RANGE = 10;
const STATION: readonly [number, number, number] = [100, 200, 5];
const azimuthDeg = (column: number): number => 20 + 10 * column;
const elevationDeg = (row: number): number => 30 - 10 * row;

const inBlock = (row: number, column: number, c0: number): boolean => row >= 2 && row <= 4 && column >= c0 && column <= c0 + 2;
/** Centre cell (3, 5): azimuth 70°, elevation 0°. */
const NO_RETURN_BLOCK = 4;
/** Centre cell (3, 9): azimuth 110°, elevation 0°. */
const INVALID_BLOCK = 8;

function direction(row: number, column: number): [number, number, number] {
  const az = (azimuthDeg(column) * Math.PI) / 180;
  const el = (elevationDeg(row) * Math.PI) / 180;
  return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
}

function scanFile(opts: { readonly noReturn: boolean }): ArrayBuffer {
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const rows: number[] = [];
  const columns: number[] = [];
  const state: number[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const d = direction(row, column);
      let s = 0;
      if (opts.noReturn && inBlock(row, column, NO_RETURN_BLOCK)) s = 1;
      if (inBlock(row, column, INVALID_BLOCK)) s = 2;
      // State 1 keeps the direction (magnitude meaningless); state 2 keeps nothing.
      const scale = s === 0 ? RANGE : s === 1 ? 1 : 0;
      x.push(d[0] * scale);
      y.push(d[1] * scale);
      z.push(d[2] * scale);
      rows.push(row);
      columns.push(column);
      state.push(s);
    }
  }
  return buildE57({
    scans: [{
      name: 'station',
      pose: { rotation: [1, 0, 0, 0], translation: STATION },
      indexBounds: { row: [0, ROWS - 1], column: [0, COLUMNS - 1] },
      fields: [
        { name: 'cartesianX', type: 'float', values: x },
        { name: 'cartesianY', type: 'float', values: y },
        { name: 'cartesianZ', type: 'float', values: z },
        { name: 'rowIndex', type: 'integer', minimum: 0, maximum: ROWS - 1, values: rows },
        { name: 'columnIndex', type: 'integer', minimum: 0, maximum: COLUMNS - 1, values: columns },
        { name: 'cartesianInvalidState', type: 'integer', minimum: 0, maximum: 2, values: state },
      ],
    }],
  });
}

const OPTIONS = { voxelEdge: 0.5, declaredStepBudget: 1e9, filename: null, metresPerUnit: 1, buildTag: 'test', planning: false as const };

type Ok = Extract<ObservatoryRunOutcome, { status: 'ok' }>;

function run(cloud: ObservatoryCloudInput): Ok {
  const outcome = runObservatoryOverCloud(cloud, OPTIONS);
  if (outcome.status !== 'ok') throw new Error(`run did not finish: ${outcome.status}`);
  return outcome;
}

/** The same cloud with its acquisition grid taken away. */
function withoutGrid(cloud: ObservatoryCloudInput): ObservatoryCloudInput {
  return {
    positions: cloud.positions,
    sourceOrigin: cloud.sourceOrigin,
    acquisitionStations: cloud.acquisitionStations,
    bounds: () => cloud.bounds(),
  };
}

/** The voxel holding the point `t` along cell (row, column)'s direction from the station. */
function voxelAlong(outcome: Ok, row: number, column: number, t: number): number {
  const d = direction(row, column);
  const { domain, voxelEdge, grid } = outcome;
  const idx = [0, 1, 2].map((a) => Math.floor((STATION[a]! + d[a]! * t - domain.min[a]!) / voxelEdge));
  return packVoxelKey(idx[0]!, idx[1]!, idx[2]!, grid.nx, grid.ny);
}

const stateAt = (outcome: Ok, key: number): string | undefined => outcome.stateByKey.get(key)?.state;

describe('structured E57 invalid states in the acquisition grid', () => {
  it('state 1 is a no-return cell, state 2 is source-invalid', async () => {
    const cloud = await loadE57(scanFile({ noReturn: true }), 'grid.e57');
    const frame = cloud.organizedRange!.frames[0]!;
    expect(frame.cellState[cellIndexOf(3, 5, frame.width)]).toBe(CellState.NO_RETURN);
    expect(frame.cellState[cellIndexOf(3, 9, frame.width)]).toBe(CellState.SOURCE_INVALID);
    expect(frame.cellState[cellIndexOf(0, 0, frame.width)]).toBe(CellState.VALID_RETURN);
    expect(frame.diagnostics.stateCounts[CellState.NO_RETURN]).toBe(9);
    expect(frame.diagnostics.stateCounts[CellState.SOURCE_INVALID]).toBe(9);
    // Neither flagged record becomes a point.
    expect(cloud.pointCount).toBe(ROWS * COLUMNS - 18);
  });
});

describe('Observatory no-return evidence from a structured E57', () => {
  let withEvidence: Ok;
  let residentOnly: Ok;

  beforeAll(async () => {
    const cloud = await loadE57(scanFile({ noReturn: true }), 'grid.e57');
    withEvidence = run(cloud);
    residentOnly = run(withoutGrid(cloud));
  });

  it('a voxel only a no-return ray crosses reads NO_RETURN_PATH', () => {
    const key = voxelAlong(withEvidence, 3, 5, 9.5);
    expect(stateAt(residentOnly, key)).toBe('UNADDRESSED');
    expect(stateAt(withEvidence, key)).toBe('NO_RETURN_PATH');
    const row = withEvidence.rows.find((r) => r.key === key)!;
    expect(row.counters.noReturn).toBeGreaterThan(0);
    expect(row.counters.pass).toBe(0);
    expect(withEvidence.record.stateCounts.NO_RETURN_PATH).toBeGreaterThan(0);
  });

  it('a state-2 cell fires no ray: its voxel stays UNADDRESSED', () => {
    const key = voxelAlong(withEvidence, 3, 9, 9.5);
    expect(stateAt(withEvidence, key)).toBe('UNADDRESSED');
    expect(withEvidence.rows.find((r) => r.key === key)).toBeUndefined();
  });

  it('no-return rays add no hit, pass or behind evidence and mark no voxel empty', () => {
    const counters = (o: Ok) => new Map(o.rows.map((r) => [r.key, [r.counters.hit, r.counters.pass, r.counters.behind]] as const));
    const a = counters(withEvidence);
    for (const [key, triple] of counters(residentOnly)) expect(a.get(key)).toEqual(triple);
    for (const [key, triple] of a) if (!counters(residentOnly).has(key)) expect(triple).toEqual([0, 0, 0]);
    const counts = withEvidence.record.stateCounts;
    const base = residentOnly.record.stateCounts;
    expect(counts.OBSERVED_EMPTY).toBe(base.OBSERVED_EMPTY);
    expect(counts.SURFACE).toBe(base.SURFACE);
    expect(counts.PARTIAL).toBe(base.PARTIAL);
  });

  it('the outcome reports the no-return rays read from the file', () => {
    expect(withEvidence.noReturnEvidence).toEqual({ rayCount: 9, stationCount: 1 });
    expect(residentOnly.noReturnEvidence).toEqual({ rayCount: 0, stationCount: 0 });
    expect(withEvidence.record.limitations.join(' ')).toMatch(/9 no-return ray/);
  });
});

describe('a structured E57 with no no-return records', () => {
  it('keeps the resident-only result exactly', async () => {
    const cloud = await loadE57(scanFile({ noReturn: false }), 'grid.e57');
    const a = run(cloud);
    const b = run(withoutGrid(cloud));
    expect(a.record.fieldDigest).toBe(b.record.fieldDigest);
    expect(a.noReturnEvidence).toEqual({ rayCount: 0, stationCount: 0 });
  });
});

describe('panel wording for no-return evidence', () => {
  beforeAll(() => {
    installRecordingDom();
    const g = globalThis as unknown as Record<string, unknown>;
    g.HTMLInputElement = class HTMLInputElement {};
    g.HTMLAnchorElement = class HTMLAnchorElement {};
  });

  const textOf = (n: RecordingEl): string => [n.textContent ?? '', ...n.children.map(textOf)].join(' ');

  it('says when the file holds no no-return evidence, and counts it when it does', async () => {
    const { renderObservatoryPanel, noReturnEvidenceText } = await import('../src/ui/observatory/observatoryPanel');
    expect(noReturnEvidenceText(undefined)).toBe('No-return evidence: not in the file.');
    expect(noReturnEvidenceText({ rayCount: 0, stationCount: 0 })).toBe('No-return evidence: not in the file.');
    expect(noReturnEvidenceText({ rayCount: 9, stationCount: 1 })).toBe(
      'No-return evidence: 9 fired directions with no return, from 1 station grid in the file. No maximum range is read from the file, so these rays mark directions only and never mark a voxel as empty.',
    );

    const cloud = await loadE57(scanFile({ noReturn: true }), 'grid.e57');
    const outcome = run(cloud);
    const node = renderObservatoryPanel({ phase: 'committed', outcome }, { run: () => {}, onExport: () => {} }) as unknown as RecordingEl;
    expect(textOf(node)).toContain('No-return evidence: 9 fired directions with no return');
  });
});
