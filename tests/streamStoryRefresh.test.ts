/**
 * streamStoryRefresh.test.ts
 *
 * The Analyse panel's Dataset Story card is rebuilt on the streamed-node tick
 * when the stream in view becomes fully loaded, so its next step matches the
 * Export review and the palette Dataset Story. Other ticks leave it alone.
 */
import { describe, it, expect, vi } from 'vitest';

// The card renderer needs a DOM; the test reads the story it is given instead.
vi.mock('../src/ui/scanStoryViews', () => ({ renderDatasetStoryCard: (story: unknown) => story }));

import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { storyCoverageFields, type ScanStory, type StreamCounts } from '../src/intelligence/scanStory';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';

const TOTAL = 160_000;

function setup() {
  const stream: StreamCounts & { residentPointCount: number } = { residentPointCount: 37_000, sourcePointCount: TOTAL, octree: { isComplete: true } };
  const viewer: { streamingCloud: StreamCounts | null } = { streamingCloud: stream };
  const stories: ScanStory[] = [];
  const panel = { setDatasetStory: (card: unknown) => { stories.push(card as ScanStory); } } as unknown as AnalysePanel;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer as unknown as Viewer,
    getAnalysePanel: () => panel,
    getActiveId: () => null,
    crsService: {} as CrsService,
    onResult: () => {},
    // A terrain run on part of the stream is on screen.
    buildStoryInputs: () => storyCoverageFields('resident-only', null, viewer.streamingCloud, 'resident-only'),
  });
  return { stream, viewer, stories, runner };
}

describe('the Dataset Story card on a streamed scan', () => {
  it('is not rebuilt while the stream is still loading', () => {
    const { runner, stories } = setup();
    runner.onStreamingNodeReady();
    runner.onStreamingNodeReady();
    expect(stories).toEqual([]);
  });

  it('is rebuilt once, with the re-run step, when every record has streamed in', () => {
    const { runner, stories, stream } = setup();
    runner.onStreamingNodeReady();
    stream.residentPointCount = TOTAL;
    runner.onStreamingNodeReady();
    runner.onStreamingNodeReady();
    expect(stories).toHaveLength(1);
    expect(stories[0].nextStep).toBe('Run Analyse again now that the full cloud is loaded.');
  });

  it('is rebuilt for a new stream that opens already loaded', () => {
    const { runner, stories, viewer } = setup();
    runner.onStreamingNodeReady();
    viewer.streamingCloud = { residentPointCount: 10, sourcePointCount: 10, octree: { isComplete: true } };
    runner.onStreamingNodeReady();
    expect(stories).toHaveLength(1);
  });

  it('is not rebuilt for a preview sample whose hierarchy is not whole', () => {
    const { runner, stories, viewer } = setup();
    viewer.streamingCloud = { residentPointCount: TOTAL, sourcePointCount: TOTAL, octree: { isComplete: false } };
    runner.onStreamingNodeReady();
    expect(stories).toEqual([]);
  });

  it('does nothing with no stream in view', () => {
    const { runner, stories, viewer } = setup();
    viewer.streamingCloud = null;
    runner.onStreamingNodeReady();
    expect(stories).toEqual([]);
  });

  it('is what the streamed-node hook in main.ts calls', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const hook = main.slice(main.indexOf('viewer.onStreamingNodeReady = () => {'));
    expect(hook.slice(0, hook.indexOf('\n  };'))).toMatch(/terrainRunner\.onStreamingNodeReady\(\)/);
  });
});
