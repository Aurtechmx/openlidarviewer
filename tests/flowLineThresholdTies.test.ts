/**
 * flowLineThresholdTies.test.ts: a contributing area equal to the line
 * threshold's area is drawn, and the map lines and the drainage sheet's network
 * hold the same cells.
 *
 * A setting's minimum area is 3600 / (C · i) m². With C = c/200 for a whole c
 * that is 720000 / (c · i), so the cell counts that land exactly on it can be
 * listed in integers, independent of the floating-point test under test.
 */
import { describe, expect, it } from 'vitest';
import { drainageChannelMask } from '../src/export/flowDrainageSheetPdf';
import { runFlowPulse, FLOW_PULSE_DEFAULTS, type FlowPulseResult } from '../src/simulation/flowPulse/flowPulseRunner';
import { flowDisplayField, minAreaForFlowM2, type RainfallSetting } from '../src/simulation/flowPulse/rationalDischarge';
import { buildFlowNetwork } from '../src/simulation/flowPulse/watershed/flowNetwork';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';

const CELL_SIZES_M = [0.25, 0.3, 0.5, 0.6, 1, 1.2, 2, 5, 10, 20];

/** Every slider setting whose minimum area is a whole number of cells, with that number. */
function ties(cellM: number): { setting: RainfallSetting; cells: number }[] {
  const area10k = Math.round(cellM * cellM * 10_000);
  const out: { setting: RainfallSetting; cells: number }[] = [];
  for (let c = 10; c <= 200; c++) {
    for (let i = 1; i <= 200; i++) {
      const cells = 7_200_000_000 / (c * i * area10k);
      if (Number.isInteger(cells) && cells > 1) out.push({ setting: { runoffC: Number((c * 0.005).toFixed(3)), intensityMmH: i }, cells });
    }
  }
  return out;
}

const field = (areas: readonly number[], s: RainfallSetting) => Array.from(flowDisplayField(Float64Array.from(areas), s).channel);

describe('cells exactly at the 1 L/s line threshold', () => {
  it.each(CELL_SIZES_M)('are drawn at %d m cells, and one cell fewer is not', (cellM) => {
    const cellArea = cellM * cellM;
    const all = ties(cellM);
    expect(all.length).toBeGreaterThan(100);
    const wrong = all.filter(({ setting, cells }) => {
      const got = field([(cells - 1) * cellArea, cells * cellArea, (cells + 1) * cellArea], setting);
      return got.join() !== '0,1,1';
    });
    expect(wrong).toEqual([]);
  });

  it('never draws a non-finite area', () => {
    expect(field([Number.NaN, Infinity, -Infinity, 0, 1e9], { runoffC: 0.2, intensityMmH: 25 })).toEqual([0, 0, 0, 0, 1]);
  });
});

describe('the map mask and the drainage sheet network', () => {
  const run = runFlowPulse(
    flowDtmOf(Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => 10 + r + 0.1 * c))),
    FLOW_PROJECTED_SCALE, FLOW_PULSE_DEFAULTS, FLOW_TEST_IDENTITY,
  );
  if (!run.ok) throw new Error(run.code);

  it.each(CELL_SIZES_M)('hold the same cells at every tie at %d m cells', (cellM) => {
    const cellArea = cellM * cellM;
    const differing = ties(cellM).filter(({ setting, cells }) => {
      const area = new Float64Array(25).map((_, i) => Math.max(0, cells + i - 12) * cellArea);
      const result = { ...run, contributingAreaM2: area } as FlowPulseResult;
      const net = buildFlowNetwork(run.grid, run.routed, area, minAreaForFlowM2(setting));
      return net.onNetwork.join() !== drainageChannelMask(result, setting).mask.join();
    });
    expect(differing).toEqual([]);
  });

  it('leaves non-finite areas off the network', () => {
    const area = new Float64Array(25).fill(5000);
    area[3] = Number.NaN;
    area[4] = Infinity;
    const net = buildFlowNetwork(run.grid, run.routed, area);
    expect([net.onNetwork[2], net.onNetwork[3], net.onNetwork[4]]).toEqual([1, 0, 0]);
  });

  it('prints the minimum area itself, with no rounding margin taken off', () => {
    const setting = { runoffC: 0.2, intensityMmH: 25 };
    const min = minAreaForFlowM2(setting);
    expect(Math.abs(min / 720 - 1)).toBeLessThan(1e-15);
    expect(buildFlowNetwork(run.grid, run.routed, new Float64Array(25), min).thresholdM2).toBe(min);
    expect(drainageChannelMask(run, setting).basis).toContain('each drains at least 720 m²');
  });
});
