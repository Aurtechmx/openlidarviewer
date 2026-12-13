// What these tests would catch:
//
//  - Removing the active layer promoting a survivor while the class legend,
//    the colour chips, the point-count detail and the Scan Report kept
//    describing the removed layer.
//  - The report running in the removed layer's class filter: the legend is
//    reseeded before the report reads its scope.
//  - The shell's activateLayer bypassing the shared refresh.
//  - A switch back to a layer with derived classes reseeding the legend as
//    the source's, so its shares fell back to the load sample while the Scan
//    Report, which reads the cloud's provenance, still counted the held codes.
//  - A layer-row switch leaving the Terrain page's Dataset Story card on the
//    previous scan's verdict, or refreshing it before the new CRS resolved.
//  - A class edit on a scan that fed a combined terrain run leaving that run
//    without a caveat, or caveating a run that never read the edited scan.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { refreshActiveLayerSurfaces, refreshStreamSurfaces, type ActiveLayerSurfaceDeps, type StreamSurfaceDeps } from '../src/app/ScanService';
import { CLASS_EDIT_STALE_NOTICE, CLASS_FRAME_STALE_NOTICE, noteClassEditOnPanel, noteFrameChangeOnPanel } from '../src/app/classLegendRefresh';
import { FRESHNESS_STANDING } from '../src/science/analysisFreshness';

type Cloud = { pointCount: number; declaredPointCount?: number; decodedPointCount?: number; classification?: Uint8Array; classificationProvenance?: string };

function deps() {
  const order: string[] = [];
  const spy = (name: string) => vi.fn(() => { order.push(name); });
  const d: ActiveLayerSurfaceDeps<Cloud> = {
    refreshCrs: spy('crs'),
    refreshProvenance: spy('provenance'),
    refreshDatasetIntelligence: spy('dataset'),
    refreshClassLegend: spy('legend'),
    syncColorMode: spy('colour'),
    setDetail: spy('detail'),
    setReport: spy('report'),
    refreshDatasetStory: spy('story'),
  };
  return { d, order };
}

describe('refreshActiveLayerSurfaces', () => {
  it('describes the promoted layer on every per-scan surface', () => {
    const { d } = deps();
    const cls = new Uint8Array([2, 2, 6]);
    const cloud: Cloud = { pointCount: 3, declaredPointCount: 10, decodedPointCount: 8, classification: cls, classificationProvenance: 'derived' };
    refreshActiveLayerSurfaces(d, cloud, 'cloud-2');
    expect(d.refreshCrs).toHaveBeenCalledWith(cloud);
    expect(d.refreshProvenance).toHaveBeenCalledWith(cloud, 'cloud-2');
    expect(d.refreshDatasetIntelligence).toHaveBeenCalledWith(cloud);
    expect(d.refreshClassLegend).toHaveBeenCalledWith(cls, { loaded: 3, declared: 10, scan: 'cloud-2' }, 'derived');
    expect(d.syncColorMode).toHaveBeenCalledTimes(1);
    // The denominator is the file's count, as the open showed it, not the records the decoder read.
    expect(d.setDetail).toHaveBeenCalledWith(3, 10);
    expect(d.setReport).toHaveBeenCalledWith(cloud);
  });

  it('refreshes the Dataset Story card last, once the new layer CRS is resolved', () => {
    const { d, order } = deps();
    refreshActiveLayerSurfaces(d, { pointCount: 1 }, 'c');
    expect(d.refreshDatasetStory).toHaveBeenCalledTimes(1);
    expect(order[order.length - 1]).toBe('story');
    expect(order.indexOf('crs')).toBeLessThan(order.indexOf('story'));
  });

  it('does not read a truncated file as a sample of its declared count', () => {
    const { d } = deps();
    refreshActiveLayerSurfaces(d, { pointCount: 6, declaredPointCount: 10, metadata: { truncation: { read: 6, declared: 10 } } } as Cloud, 'c');
    expect(d.setDetail).toHaveBeenCalledWith(6, 6);
    // Reduced for display as well: the total is what the decoder read, not the header.
    refreshActiveLayerSurfaces(d, { pointCount: 2, declaredPointCount: 10, decodedPointCount: 6, metadata: { truncation: { read: 6, declared: 10 } } } as Cloud, 'c');
    expect(d.setDetail).toHaveBeenCalledWith(2, 6);
  });

  it('seeds the legend before the report, which reads the legend for its class scope', () => {
    const { d, order } = deps();
    refreshActiveLayerSurfaces(d, { pointCount: 1 }, 'c');
    expect(order.indexOf('legend')).toBeLessThan(order.indexOf('report'));
    expect(order.indexOf('legend')).toBeLessThan(order.indexOf('colour'));
  });

  it('shows the whole count when the file was not reduced, and hands the legend no classes', () => {
    const { d } = deps();
    refreshActiveLayerSurfaces(d, { pointCount: 5 }, 'c');
    expect(d.setDetail).toHaveBeenCalledWith(5, 5);
    expect(d.refreshClassLegend).toHaveBeenCalledWith(undefined, { loaded: 5, declared: undefined, scan: 'c' }, undefined);
  });

  it('is what the shell runs when a layer becomes active', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const start = main.indexOf('function activateLayer(id: string): void {');
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf('\nfunction ', start + 1));
    expect(body).toContain('refreshActiveLayerSurfaces(');
    expect(body).toContain('refreshDatasetStory: () => { if (analysePanel) terrainRunner.refreshDatasetStory(analysePanel); }');
  });

  describe('a class edit on a scan', () => {
    /** A panel holding a result stamped on `scanId` that read `sources` (null: not recorded). */
    const held = (scanId: string | null, sources: readonly string[] | null) => {
      const calls: string[] = [];
      const panel = {
        resultRef: () => ({ scanId, sources }),
        setStaleNotice: (t: string | null) => { calls.push(`notice:${t}`); },
        refreshFeatures: () => { calls.push('features'); },
      };
      return { panel, calls };
    };

    it('caveats a run on A that also read B when B is edited', () => {
      const { panel, calls } = held('a', ['a', 'b']);
      noteClassEditOnPanel(panel, 'b', CLASS_EDIT_STALE_NOTICE);
      expect(calls).toEqual([`notice:${CLASS_EDIT_STALE_NOTICE}`]);
    });

    it('leaves a run that read only A without the caveat, and re-keys the Feature candidates', () => {
      const { panel, calls } = held('a', ['a']);
      noteClassEditOnPanel(panel, 'b', CLASS_EDIT_STALE_NOTICE);
      expect(calls).toEqual(['features']);
    });

    it('caveats the edited scan\'s own run, and a run whose sources were not recorded', () => {
      const own = held('a', []);
      noteClassEditOnPanel(own.panel, 'a', CLASS_EDIT_STALE_NOTICE);
      expect(own.calls).toEqual([`notice:${CLASS_EDIT_STALE_NOTICE}`]);
      const unknown = held('a', null);
      noteClassEditOnPanel(unknown.panel, 'b', CLASS_EDIT_STALE_NOTICE);
      expect(unknown.calls).toEqual([`notice:${CLASS_EDIT_STALE_NOTICE}`]);
    });

    it('still re-keys the Feature candidates when no result is held', () => {
      const calls: string[] = [];
      noteClassEditOnPanel({ resultRef: () => null, setStaleNotice: (t) => { calls.push(`notice:${t}`); }, refreshFeatures: () => { calls.push('features'); } }, 'b', CLASS_EDIT_STALE_NOTICE);
      // setStaleNotice with text re-keys them; with no result it shows nothing.
      expect(calls).toEqual([`notice:${CLASS_EDIT_STALE_NOTICE}`]);
    });
  });

  describe('a frame change over derived classes', () => {
    const held = (scanId: string | null, sources: readonly string[] | null) => {
      const notices: Array<string | null> = [];
      return { panel: { resultRef: () => ({ scanId, sources }), setStaleNotice: (t: string | null) => { notices.push(t); }, refreshFeatures: () => {} }, notices };
    };

    it('puts the derived-class notice on a run that read one of the scans', () => {
      const { panel, notices } = held('a', ['a', 'b']);
      noteFrameChangeOnPanel(panel, ['b'], CLASS_FRAME_STALE_NOTICE);
      expect(notices).toEqual([CLASS_FRAME_STALE_NOTICE]);
    });

    it('puts only the frame notice on a run that read none of them', () => {
      const { panel, notices } = held('a', ['a']);
      noteFrameChangeOnPanel(panel, ['b'], CLASS_FRAME_STALE_NOTICE);
      expect(notices).toEqual([FRESHNESS_STANDING.frame]);
    });
  });

  it('restores the layer provenance on the legend before Process Studio reads it', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const start = main.indexOf('function refreshClassLegend(');
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf('\n}\n', start));
    const sync = body.indexOf('seedClassLegend(classLegendPanel, classification, sample, provenance)');
    expect(sync).toBeGreaterThan(-1);
    expect(sync).toBeLessThan(body.indexOf('processStudio.refresh()'));
  });
});

describe('refreshStreamSurfaces', () => {
  it('describes the stream once the last static layer beside it is removed', () => {
    const tally = new Map([[2, 10], [6, 4]]);
    const d: StreamSurfaceDeps<{ name: string }> = {
      refreshCrs: vi.fn(),
      refreshProvenance: vi.fn(),
      refreshDatasetIntelligence: vi.fn(),
      streamClasses: () => tally,
      reseedLegend: vi.fn(),
      refreshReport: vi.fn(),
      refreshDatasetStory: vi.fn(),
    };
    const stream = { name: 'big.laz' };
    refreshStreamSurfaces(d, stream);
    expect(d.refreshCrs).toHaveBeenCalledWith(stream);
    expect(d.refreshProvenance).toHaveBeenCalledWith(stream);
    expect(d.refreshDatasetIntelligence).toHaveBeenCalledWith(stream);
    expect(d.reseedLegend).toHaveBeenCalledWith(tally);
    expect(d.refreshReport).toHaveBeenCalledTimes(1);
    expect(d.refreshDatasetStory).toHaveBeenCalledTimes(1);
  });

  it('is what the shell runs when a removal leaves only the stream, instead of the empty state', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const start = main.indexOf('function removeCloud(id: string): void {');
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf('\n}\n', start));
    expect(body).toContain('viewer.clouds().length === 0 && !viewer.hasStreamingCloud) resetToEmptyState()');
    expect(body).toContain('refreshStreamSurfaces(');
  });
});
