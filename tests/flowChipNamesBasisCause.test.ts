/**
 * The Flow Pulse status chip names what holds the run at Preview. When the
 * surface passed the quality gate and only the partial basis holds it, the
 * chip names the partial basis, as the banner and the readiness row do; when
 * the surface grade sets the verdict, it keeps the interpolated share.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installRecordingDom } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';

beforeAll(() => {
  installRecordingDom();
  vi.stubGlobal('HTMLInputElement', class HTMLInputElement {});
  vi.stubGlobal('HTMLButtonElement', class HTMLButtonElement {});
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterAll(() => vi.unstubAllGlobals());

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
type LabInput = Parameters<typeof lab.runLabFlowPulse>[0] & object;

const rows = [
  [7, 6, 5, 6, 7],
  [6, 5, 4, 5, 6],
  [5, 4, 3, 4, 5],
  [4, 3, 2, 3, 4],
  [3, 2, 1, 2, 3],
];

function input(readiness: 'ready' | 'preview', dataBasis: string): LabInput {
  return {
    result: { dtm: dtmOf(rows), horizontalScaleResolved: true, quality: { readiness, interpolatedOfSurfaceRatio: 0.04 } } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1,
    layerId: 'scan-1', filename: 'site', crsName: 'EPSG:6346',
    sourceInterpretation: { level: 'measured', dataBasis } as never,
  };
}

describe('Flow Pulse chip on a partial basis', () => {
  it('names the partial basis when it alone holds the run', () => {
    const inp = input('ready', 'area');
    expect(lab.flowChipFacts(inp, lab.runLabFlowPulse(inp, 'raw')).summary).toBe('Illustration only · only part of the scan analysed');
  });

  it('keeps the interpolated share when the surface grade sets the verdict', () => {
    const inp = input('preview', 'area');
    expect(lab.flowChipFacts(inp, lab.runLabFlowPulse(inp, 'raw')).summary).toBe('Illustration only · 4% interpolated');
  });
});
