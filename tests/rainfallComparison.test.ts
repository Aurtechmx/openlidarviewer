/**
 * rainfallComparison.test.ts: three rainfall intensities at one outlet, side
 * by side, with the same area and runoff coefficient shown once.
 *
 *   3,600 m2 at C 0.5 gives 12.5, 25 and 50 L/s at 25, 50 and 100 mm/h
 *   the two extra rows default to half and double the current intensity
 *   an open catchment keeps "at least" on every row
 *   an unresolved area withholds all three
 *   the rows sit inside the rainfall section, the current one first
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import {
  compareIntensities, peakFlowCompareText, peakFlowEstimate, type RainfallSetting,
} from '../src/simulation/flowPulse/rationalDischarge';

beforeAll(installRecordingDom);

const { buildRainfallControl } = await import('../src/ui/fieldSimulation/flowRainfallControl');

const AT_50: RainfallSetting = { intensityMmH: 50, runoffC: 0.5, presetId: null };

describe('the comparison figures', () => {
  it('gives 12.5, 25 and 50 L/s for 3,600 m2 at C 0.5 and 25, 50 and 100 mm/h', () => {
    const texts = [25, 50, 100].map((i) => peakFlowCompareText(peakFlowEstimate(3600, { ...AT_50, intensityMmH: i })));
    expect(texts).toEqual(['12.5 L/s', '25.0 L/s', '50.0 L/s']);
    const q = [25, 50, 100].map((i) => {
      const e = peakFlowEstimate(3600, { ...AT_50, intensityMmH: i });
      return e.ok ? e.qM3s : NaN;
    });
    expect(q[0]).toBeCloseTo(0.0125, 12);
    expect(q[1]).toBeCloseTo(0.025, 12);
    expect(q[2]).toBeCloseTo(0.05, 12);
  });

  it('defaults the extra rows to half and double the current intensity, within the allowed range', () => {
    expect(compareIntensities(50)).toEqual([25, 100]);
    expect(compareIntensities(25)).toEqual([12.5, 50]);
    expect(compareIntensities(150)).toEqual([75, 200]);
    expect(compareIntensities(1)).toEqual([1, 2]);
  });

  it('keeps "at least" on an open catchment and withholds without an area', () => {
    expect(peakFlowCompareText(peakFlowEstimate(3600, AT_50, true))).toBe('at least 25.0 L/s');
    expect(peakFlowCompareText(peakFlowEstimate(null, AT_50))).toBe('withheld');
  });
});

const isHidden = (n: RecordingEl | null): boolean => (n as unknown as { hidden?: boolean }).hidden === true;

const all = (root: RecordingEl, cls: string): RecordingEl[] => {
  const out: RecordingEl[] = [];
  const walk = (n: RecordingEl) => { if (n.className.split(/\s+/).includes(cls)) out.push(n); for (const c of n.children) walk(c); };
  walk(root);
  return out;
};

describe('the comparison in the rainfall section', () => {
  it('is hidden until an outlet is set', () => {
    const ctl = buildRainfallControl(AT_50, () => {});
    const root = ctl.element as unknown as RecordingEl;
    expect(isHidden(root.find('olv-flow-rain-compare'))).toBe(true);
  });

  it('shows the area and C once, then the current intensity and the two others', () => {
    const ctl = buildRainfallControl(AT_50, () => {});
    ctl.setComparison({
      basis: '3,600.0 m², C 0.5',
      estimate: (i) => peakFlowEstimate(3600, { ...AT_50, intensityMmH: i }),
    });
    const root = ctl.element as unknown as RecordingEl;
    const box = root.find('olv-flow-rain-compare')!;
    expect(isHidden(box)).toBe(false);
    expect(box.find('olv-flow-rain-compare-basis')!.textContent).toBe('Compare rainfall at this outlet: 3,600.0 m², C 0.5.');
    const rows = all(box, 'olv-flow-rain-compare-row');
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.find('olv-flow-rain-compare-q')!.textContent)).toEqual(['25.0 L/s', '12.5 L/s', '50.0 L/s']);
    expect(rows[0]!.find('olv-flow-rain-compare-i')!.textContent).toBe('50 mm/h (current)');
    const inputs = all(box, 'olv-flow-rain-compare-input');
    expect(inputs.map((i) => (i as unknown as { value: string }).value)).toEqual(['25', '100']);
    for (const i of inputs) expect(i.getAttribute('aria-label')).toMatch(/mm\/h/);
    expect(rows.map((r) => Number(r.dataset.qM3s))).toEqual([0.025, 0.0125, 0.05].map((q) => expect.closeTo(q, 12) as unknown as number));
  });

  it('withholds every row when the area is unresolved', () => {
    const ctl = buildRainfallControl(AT_50, () => {});
    ctl.setComparison({ basis: 'Withheld: the horizontal scale is not resolved', estimate: (i) => peakFlowEstimate(null, { ...AT_50, intensityMmH: i }) });
    const box = (ctl.element as unknown as RecordingEl).find('olv-flow-rain-compare')!;
    expect(all(box, 'olv-flow-rain-compare-q').map((q) => q.textContent)).toEqual(['withheld', 'withheld', 'withheld']);
  });

  it('hides again when the outlet is cleared', () => {
    const ctl = buildRainfallControl(AT_50, () => {});
    ctl.setComparison({ basis: 'x', estimate: (i) => peakFlowEstimate(1, { ...AT_50, intensityMmH: i }) });
    ctl.setComparison(null);
    expect(isHidden((ctl.element as unknown as RecordingEl).find('olv-flow-rain-compare'))).toBe(true);
  });
});

describe('the comparison at a Lab outlet', () => {
  const run = async (resolved: boolean) => {
    const { runFlowPulse, FLOW_PULSE_DEFAULTS } = await import('../src/simulation/flowPulse/flowPulseRunner');
    const { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } = await import('./helpers/flowFixtures');
    // 60 x 60 cells of 1 m, all draining to one cell: 3,600 m2 at the outlet.
    const rows = Array.from({ length: 60 }, (_, r) => Array.from({ length: 60 }, (_, c) => r + Math.abs(c - 30) * 0.01));
    const r = runFlowPulse(flowDtmOf(rows), { ...FLOW_PROJECTED_SCALE, resolved }, FLOW_PULSE_DEFAULTS, FLOW_TEST_IDENTITY, 'm');
    if (!r.ok) throw new Error(r.code);
    return r;
  };

  it('states the area and C once and gives 12.5, 25 and 50 L/s at 25, 50 and 100 mm/h', async () => {
    (globalThis as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
    const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
    const r = await run(true);
    const src = lab.rainfallComparisonAt(r, 3600, AT_50, false);
    expect(src.basis).toBe('3,600.0 m², C 0.5');
    expect([25, 50, 100].map((i) => peakFlowCompareText(src.estimate(i)))).toEqual(['12.5 L/s', '25.0 L/s', '50.0 L/s']);
    const open = lab.rainfallComparisonAt(r, 3600, AT_50, true);
    expect(open.basis).toBe('at least 3,600.0 m² (reaches survey edge), C 0.5');
    for (const i of [25, 50, 100]) expect(peakFlowCompareText(open.estimate(i))).toMatch(/^at least /);
  });

  it('withholds every row when the scale is unresolved', async () => {
    const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
    const r = await run(false);
    const src = lab.rainfallComparisonAt(r, 3600, AT_50, false);
    expect(src.basis).toBe('Withheld: the horizontal scale is not resolved');
    for (const i of [25, 50, 100]) expect(src.estimate(i).ok).toBe(false);
  });
});
