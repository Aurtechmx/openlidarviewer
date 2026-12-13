/**
 * flowOutletSnapCheck.test.ts: after a click snaps the outlet to a stronger
 * channel, one line compares the contributing area at the clicked cell with
 * the area at the outlet. Cell counts when the scale is unknown, the
 * lower-bound wording kept, "original area unavailable" on NoData, and
 * nothing when the outlet is the clicked cell. No percentage change.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installRecordingDom } from './helpers/recordingDom';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';
import { FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowPulseResult } from '../src/simulation/flowPulse/flowPulseRunner';
import { edgeContamination } from '../src/simulation/flowPulse/edgeContamination';
import type { HorizontalScale } from '../src/simulation/flowPulse/dtmFlowGrid';

beforeAll(() => {
  installRecordingDom();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');

/**
 * A channel down column 3 to the south edge, on a block whose rim is the
 * lowest ground, so the rim drains off the survey and the channel's catchment
 * stays inside it.
 */
const ROWS: (number | null)[][] = [
  [0, 0, 0, 0, 0, 0, 0],
  [0, 6, 5, 1, 5, 6, 0],
  [0, 7, 6, 2, 6, 7, 0],
  [0, 8, 7, 3, 7, 8, 0],
  [0, 9, 8, 4, 8, 9, 0],
  [0, 0, 0, 0, 0, 0, 0],
];
/** A bowl whose edge walls drain inward, so every catchment in it reaches the survey edge. */
const BOWL: (number | null)[][] = [
  [9, 9, 9, 0, 9, 9, 9],
  [9, 4, 3, 2, 3, 4, 9],
  [9, 5, 4, 3, 4, 5, 9],
  [9, 6, 5, 4, 5, 6, 9],
  [9, 9, 9, 9, 9, 9, 9],
];

function run(rows = ROWS, scale: HorizontalScale = FLOW_PROJECTED_SCALE): FlowPulseResult {
  const r = runFlowPulse(flowDtmOf(rows), scale, FLOW_PULSE_DEFAULTS, FLOW_TEST_IDENTITY, 'm');
  if (!r.ok) throw new Error(r.code);
  return r;
}

const cell = (col: number, row: number) => ({ col, row });

describe('outlet snap check', () => {
  it('says nothing when the outlet is the clicked cell', () => {
    const r = run();
    expect(lab.outletSnapCheckText(r, cell(3, 1), cell(3, 1), edgeContamination(r.grid, r.routed))).toBeNull();
  });

  it('gives the area at the clicked cell and at the outlet, in square metres', () => {
    const r = run();
    const edge = edgeContamination(r.grid, r.routed);
    const up = r.accumulation.upstreamCells;
    const at = (c: number, row: number) => up[row * r.grid.cols + c]!;
    expect(edge.contaminated[1 * 7 + 3]).toBe(0);
    const text = lab.outletSnapCheckText(r, cell(2, 3), cell(3, 1), edge)!;
    expect(text).toBe(`Area at the clicked cell: ${lab.contributingAreaText(at(2, 3), false)}; at the outlet: ${lab.contributingAreaText(at(3, 1), false)}.`);
    expect(at(3, 1)).toBeGreaterThan(at(2, 3));
    expect(text).not.toContain('%');
  });

  it('gives cell counts when the horizontal scale is unknown', () => {
    const r = run(ROWS, { ...FLOW_PROJECTED_SCALE, resolved: false });
    const up = r.accumulation.upstreamCells;
    const text = lab.outletSnapCheckText(r, cell(2, 3), cell(3, 1), edgeContamination(r.grid, r.routed))!;
    expect(text).toBe(`Area at the clicked cell: ${up[3 * 7 + 2]} cells; at the outlet: ${up[1 * 7 + 3]!.toLocaleString('en-US')} cells.`);
  });

  it('keeps the lower-bound wording where a catchment reaches the survey edge', () => {
    const r = run(BOWL);
    const edge = edgeContamination(r.grid, r.routed);
    expect(edge.contaminated[1 * 7 + 3]).toBe(1);
    const text = lab.outletSnapCheckText(r, cell(2, 3), cell(3, 1), edge)!;
    expect(text).toContain('at the outlet: at least ');
    expect(text).toContain('(reaches survey edge)');
  });

  it('says the original area is unavailable when the clicked cell has no data', () => {
    const holed = ROWS.map((r) => [...r]);
    holed[3]![2] = null;
    const r = run(holed);
    const text = lab.outletSnapCheckText(r, cell(2, 3), cell(3, 1), edgeContamination(r.grid, r.routed))!;
    expect(text.startsWith('Area at the clicked cell: original area unavailable (no data); at the outlet: ')).toBe(true);
  });
});
