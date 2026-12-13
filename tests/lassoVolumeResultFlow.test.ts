/**
 * lassoVolumeResultFlow.test.ts
 *
 * What happens between a lasso commit and the Measurements list:
 *  - a result measured on streamed points keeps its resident-only flag when saved;
 *  - a commit that resolves after the tool was disarmed or re-armed stages nothing;
 *  - the dock button, the L key and the palette toggle the lasso the same way;
 *  - the result sentence reads cleanly and groups the footprint area.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  lassoPendingSave,
  lassoVolumeToastText,
  toggleLasso,
  type LassoArmingDeps,
} from '../src/ui/LassoVolumeTool';
import { contributeToolActions } from '../src/app/actions/toolActions';
import type { VolumeRecord } from '../src/render/measure/types';

const volume = { fill: 1, cut: 0, net: 1 } as unknown as VolumeRecord;
const out = (streamingContributed: boolean, polygon = 4) => ({
  polygon3D: Array.from({ length: polygon }, (_, i) => [i, i, 0] as [number, number, number]),
  selectedCount: 42,
  stockpileInputs: { options: { streamingContributed } },
});

describe('staging a lasso result for Save', () => {
  it('marks a result with streamed points as resident-only', () => {
    expect(lassoPendingSave(out(true), volume)?.residentOnly).toBe(true);
    expect(lassoPendingSave(out(false), volume)?.residentOnly).toBe(false);
  });
  it('stages nothing for a degenerate footprint', () => {
    expect(lassoPendingSave(out(false, 2), volume)).toBeNull();
  });
});

function arming(enabled: boolean) {
  const tool = { enabled, enable: vi.fn(() => { tool.enabled = true; }), disable: vi.fn(() => { tool.enabled = false; }) };
  const viewer = { setLassoMode: vi.fn(), clearSelectionHighlight: vi.fn() };
  const d: LassoArmingDeps = { tool, viewer: () => viewer, syncButton: vi.fn(), clearPending: vi.fn() };
  return { d, tool, viewer };
}

describe('one lasso toggle', () => {
  it('disarming clears the old result tint and says the same thing everywhere', () => {
    const t = arming(true);
    const toast = vi.fn();
    toggleLasso(t.d, () => true, toast);
    expect(t.tool.enabled).toBe(false);
    expect(t.viewer.clearSelectionHighlight).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Lasso off. Back to navigation.');
  });
  it('refuses to arm without a scan', () => {
    const t = arming(false);
    const toast = vi.fn();
    toggleLasso(t.d, () => false, toast);
    expect(t.tool.enabled).toBe(false);
    expect(toast).toHaveBeenCalledWith('Open a scan first.');
  });
  it('arms with a scan', () => {
    const t = arming(false);
    const toast = vi.fn();
    toggleLasso(t.d, () => true, toast);
    expect(t.tool.enabled).toBe(true);
    expect(t.viewer.setLassoMode).toHaveBeenCalledWith(true);
    expect(toast).toHaveBeenCalledWith('Lasso volume: drag around the area, release to measure. Esc cancels. Measures all depths along the ray.');
  });
  it('the palette entry uses the same toggle', () => {
    const t = arming(true);
    const toast = vi.fn();
    const actions = contributeToolActions({ getViewer: () => t.viewer as never, workflowController: {} as never, lassoVolumeTool: t.tool as never, syncLassoButton: vi.fn(), runDeriveClassification: vi.fn(), runFillUnclassified: vi.fn(), showLassoToast: toast, runTool: vi.fn(), hasScan: () => true } as never);
    actions.find((a) => a.id === 'tool.lasso-volume')!.run();
    expect(toast).toHaveBeenCalledWith('Lasso off. Back to navigation.');
  });
});

describe('the lasso result sentence', () => {
  const text = lassoVolumeToastText({
    headline: 'Volume · net 10 m³',
    footprintAreaM2: 12345.64,
    selectedCount: 18402,
    budgetCaption: '',
    crsCaveat: '',
    clause: 'all depths along the ray',
    suffix: ' · Stockpile: 1,200 m³ (lowest ground, ±0.12 m, not in the term)',
  });
  it('groups the footprint area like the other figures', () => {
    expect(text).toContain('footprint 12,345.6 m²');
    expect(text).toContain('18,402 points');
  });
  it('ends the basis and stockpile clauses with one full stop', () => {
    expect(text).toContain('all depths along the ray · Stockpile:');
    expect(text).toContain('not in the term). Estimate from the point cloud, not survey-grade.');
  });
});

describe('saving the last lasso volume after its toast is gone', () => {
  const base = { getViewer: () => ({}) as never, workflowController: {} as never, lassoVolumeTool: { enabled: false } as never, syncLassoButton: vi.fn(), runDeriveClassification: vi.fn(), runFillUnclassified: vi.fn(), showLassoToast: vi.fn(), runTool: vi.fn(), hasScan: () => true };
  it('the palette offers Save while a result waits, and runs it', () => {
    const save = vi.fn();
    let pending = true;
    const actions = contributeToolActions({ ...base, hasPendingLassoSave: () => pending, saveLassoVolume: save } as never);
    const a = actions.find((x) => x.id === 'tool.lasso-volume-save')!;
    expect(a.unavailable).toBeUndefined();
    a.run();
    expect(save).toHaveBeenCalledTimes(1);
    pending = false;
    expect(a.unavailable).toBe('Draw a lasso first.');
  });
});

describe('a lasso over streamed points', () => {
  it('says the streamed points are not highlighted', () => {
    const base = { headline: 'Volume · net 10 m³', footprintAreaM2: 10, selectedCount: 5, budgetCaption: '', crsCaveat: '', clause: 'all depths along the ray', suffix: '' };
    expect(lassoVolumeToastText({ ...base, streamed: true })).toContain('5 points · streamed points not highlighted');
    expect(lassoVolumeToastText(base)).not.toContain('highlighted');
  });
});

describe('a lasso whose drawn shape crosses itself', () => {
  it('says the footprint comes from the selection outline', () => {
    const base = { headline: 'Volume · net 10 m³', footprintAreaM2: 10, selectedCount: 5, budgetCaption: '', crsCaveat: '', clause: 'all depths along the ray', suffix: '' };
    expect(lassoVolumeToastText({ ...base, hullFootprint: true })).toContain('footprint 10.0 m² from the selection outline');
    expect(lassoVolumeToastText(base)).not.toContain('selection outline');
  });
});
