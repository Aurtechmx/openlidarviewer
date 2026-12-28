/**
 * With open scans that are all hidden or locked out of picking, the gather
 * skips them; the status names which, not a missing scan or a frame to prove.
 */
import { describe, it, expect, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { UNPROVEN_FRAME_REASON } from '../src/terrain/gatherUpAxis';

function statusFor(clouds: string[], locked: boolean | ((id: string) => boolean), visible: (id: string) => boolean = () => true, streaming = false): string[] {
  const statuses: string[] = [];
  const viewer = {
    gatherTerrainPositions: () => null,
    terrainGatherDecline: null,
    clouds: () => clouds,
    isCloudLocked: (id: string) => (typeof locked === 'function' ? locked(id) : locked),
    isCloudVisible: visible,
    hasStreamingCloud: streaming,
    getCloud: () => null,
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  const panel = {
    isVisible: () => true, setBusy: vi.fn(), update: vi.fn(), setContourFrame: vi.fn(),
    setStatus: (t: string) => void statuses.push(t),
  } as unknown as AnalysePanel;
  const crs = { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer, getAnalysePanel: () => panel, getActiveId: () => clouds[0] ?? null, crsService: crs,
  });
  void runner.run();
  return statuses;
}

describe('terrain run with no gatherable scan', () => {
  it('names the lock when the only open scan is locked', () => {
    expect(statusFor(['b'], true)).toEqual(['The open scan is locked out of picking. Unlock it in Data, then run terrain analysis.']);
  });
  it('names the hidden state when the only open scan is hidden', () => {
    expect(statusFor(['b'], false, () => false)).toEqual(['The open scan is hidden. Show it in Data, then run terrain analysis.']);
  });
  it('names both when the only open scan is hidden and locked', () => {
    expect(statusFor(['b'], true, () => false)).toEqual(['The open scan is hidden and locked out of picking. Show and unlock it in Data, then run terrain analysis.']);
  });
  it('names hidden or locked when several scans are open and none is shown and unlocked', () => {
    const every = 'Every open scan is hidden or locked out of picking. Show and unlock one in Data, then run terrain analysis.';
    expect(statusFor(['a', 'b'], (id) => id === 'a', (id) => id === 'a')).toEqual([every]);
    expect(statusFor(['a', 'b'], true)).toEqual([every]);
    expect(statusFor(['a', 'b'], false, () => false)).toEqual([every]);
  });
  it('keeps the frame reason when several scans are shown and unlocked', () => {
    expect(statusFor(['a', 'b'], false)).toEqual([UNPROVEN_FRAME_REASON]);
  });
  it('names the state of a loaded scan beside a stream as it does with that scan alone', () => {
    expect(statusFor(['b'], true, () => false, true)).toEqual(['The open scan is hidden and locked out of picking. Show and unlock it in Data, then run terrain analysis.']);
  });
  it('says nothing of hidden layers while a stream is open alone', () => {
    expect(statusFor([], false, () => true, true)).toEqual(['Load a scan first, then run terrain analysis.']);
  });
  it('still asks for a scan when none is open', () => {
    expect(statusFor([], false)).toEqual(['Load a scan first, then run terrain analysis.']);
  });
});
