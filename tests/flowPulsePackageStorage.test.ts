/**
 * flowPulsePackageStorage.test.ts: the depression table in the Flow Pulse
 * package carries terrain storage to spill as a new last column, so the
 * existing columns keep their positions; the README names it and says why it
 * is empty when it is.
 */
import { describe, expect, it } from 'vitest';

import { buildFlowPulsePackage } from '../src/export/flowPulsePackage';
import { FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowConditioning } from '../src/simulation/flowPulse/flowPulseRunner';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';
import { textOf } from './helpers/zipReader';

/** A 12 x 12 grid: a 10 x 10 floor at 0 inside a rim at 1. */
function basinRows(): number[][] {
  const rows: number[][] = [];
  for (let r = 0; r < 12; r++) {
    const row: number[] = [];
    for (let c = 0; c < 12; c++) row.push(r === 0 || c === 0 || r === 11 || c === 11 ? 1 : 0);
    rows.push(row);
  }
  return rows;
}

function zipOf(conditioning: FlowConditioning, unit: 'm' | 'ft' | 'units', rows = basinRows()) {
  const r = runFlowPulse(flowDtmOf(rows), FLOW_PROJECTED_SCALE, { ...FLOW_PULSE_DEFAULTS, conditioning }, FLOW_TEST_IDENTITY, unit);
  if (!r.ok) throw new Error(r.code);
  return buildFlowPulsePackage(r, { basename: 'flow', verticalUnitLabel: unit });
}

const rowsOf = (zip: Uint8Array) => textOf(zip, 'flow-sinks-depressions.csv').trim().split('\n').map((l) => l.split(','));

describe('terrain storage to spill in the depression table', () => {
  it('adds the column last, keeping the existing columns where they were', () => {
    const [head, first] = rowsOf(zipOf('priority-flood', 'm'));
    expect(head!.slice(0, 7)).toEqual(['rank', 'cells', 'areaM2', 'maxFillDepth', 'outletElevationLocal', 'seedCol', 'seedRow']);
    expect(head![7]).toBe('terrainStorageToSpillM3');
    expect(Number(first![7])).toBeCloseTo(100, 6);
  });

  it('converts a vertical unit in feet', () => {
    const [, first] = rowsOf(zipOf('priority-flood', 'ft'));
    expect(Number(first![7])).toBeCloseTo(100 * 0.3048, 6);
  });

  it('leaves it empty with the reason in raw mode', () => {
    // A pit in the floor gives raw mode a sink to list.
    const rows = basinRows();
    rows[5]![5] = -1;
    const zip = zipOf('raw', 'm', rows);
    expect(rowsOf(zip).length).toBeGreaterThan(1);
    for (const row of rowsOf(zip).slice(1)) expect(row[7]).toBe('');
    expect(textOf(zip, 'flow-README.txt')).toContain('Terrain storage   empty: raw mode fills no hollow');
  });

  it('leaves it empty with the reason when the vertical unit is unresolved', () => {
    const zip = zipOf('priority-flood', 'units');
    expect(rowsOf(zip)[1]![7]).toBe('');
    expect(textOf(zip, 'flow-README.txt')).toContain('Terrain storage   empty: the vertical unit is not known in metres');
  });

  it('says what the figure is and what it assumes when given', () => {
    const readme = textOf(zipOf('priority-flood', 'm'), 'flow-README.txt');
    expect(readme).toContain('terrainStorageToSpillM3 is the terrain storage to spill (m3)');
    expect(readme).toContain('a culvert or buried drain can change what ponds');
  });
});
