/**
 * streamedStoryCoverage.test.ts
 *
 * The dataset summary marks a streamed scan 'resident-only' when it attaches.
 * Once every declared record is resident, the Export panel's point basis reads
 * "full file", so the export review must not also ask the user to let the full
 * cloud stream in.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { buildExportHealth, buildScanStory, storyCoverage, storyCoverageFields, storyCoverageFor, streamFullyLoaded, streamIsReducedView } from '../src/intelligence/scanStory';
import { buildExportSummary } from '../src/export/exportSummary';
import { pointBasisOfCloud } from '../src/export/exportProvenanceLines';

const STREAMED_ITEM = /Streamed-in part only/;
const WHOLE = { isComplete: true };
const RERUN_ITEM = 'Terrain result covers the streamed-in part only: run Analyse again now that the full cloud is loaded.';

describe('storyCoverage', () => {
  it('reads a stream with every record resident as the full cloud', () => {
    expect(storyCoverage('resident-only', { residentPointCount: 160_000, sourcePointCount: 160_000, octree: WHOLE })).toBe('full');
  });

  it('keeps resident-only while part of the stream is missing or the total is unknown', () => {
    expect(storyCoverage('resident-only', { residentPointCount: 37_000, sourcePointCount: 160_000, octree: WHOLE })).toBe('resident-only');
    expect(storyCoverage('resident-only', { residentPointCount: 37_000, sourcePointCount: null, octree: WHOLE })).toBe('resident-only');
    expect(storyCoverage('resident-only', { residentPointCount: 0, sourcePointCount: 0, octree: WHOLE })).toBe('resident-only');
    expect(storyCoverage('resident-only', null)).toBe('resident-only');
  });

  it('leaves any other bucket alone', () => {
    expect(storyCoverage('display-sample', { residentPointCount: 10, sourcePointCount: 10, octree: WHOLE })).toBe('display-sample');
    expect(storyCoverage(undefined, { residentPointCount: 10, sourcePointCount: 10, octree: WHOLE })).toBeUndefined();
  });
});

describe('storyCoverageFor', () => {
  const whole = { residentPointCount: 160_000, sourcePointCount: 160_000, octree: WHOLE };

  it('keeps the bucket when a static cloud is active', () => {
    expect(storyCoverageFor('resident-only', {}, whole)).toBe('resident-only');
  });

  it('reads a fully resident stream as the full cloud when no static cloud is active', () => {
    expect(storyCoverageFor('resident-only', null, whole)).toBe('full');
    expect(storyCoverageFor('resident-only', undefined, { residentPointCount: 5, sourcePointCount: 160_000, octree: WHOLE })).toBe('resident-only');
  });

  it('keeps resident-only while the terrain result was computed on part of the stream', () => {
    expect(storyCoverageFor('resident-only', null, whole, 'resident-only')).toBe('resident-only');
    expect(storyCoverageFor('resident-only', undefined, whole, 'resident-only')).toBe('resident-only');
  });

  it('reads the full cloud once the terrain run used every resident record', () => {
    expect(storyCoverageFor('resident-only', null, whole, 'full')).toBe('full');
    expect(storyCoverageFor('resident-only', null, whole, undefined)).toBe('full');
  });

  it('is what the scan story uses for its coverage, with the run coverage', () => {
    const gather = readFileSync(new URL('../src/app/scanSummaryFacts.ts', import.meta.url), 'utf8');
    expect(gather).toMatch(/\.\.\.storyCoverageFields\(di\?\.coverage\.bucket,\s*cloud,\s*streaming,\s*facts\?\.runCoverage\)/);
  });

  it('gets the run coverage from the Analyse panel story facts', () => {
    const panel = readFileSync(new URL('../src/ui/AnalysePanel.ts', import.meta.url), 'utf8');
    expect(panel).toMatch(/runCoverage:\s*this\._result\.dtm\.coverageMode/);
  });
});

describe('storyCoverageFields', () => {
  const whole = { residentPointCount: 160_000, sourcePointCount: 160_000, octree: WHOLE };
  const part = { residentPointCount: 37_000, sourcePointCount: 160_000, octree: WHOLE };

  it('marks the stream complete when a partial terrain run is on screen and every record is resident', () => {
    expect(storyCoverageFields('resident-only', null, whole, 'resident-only')).toEqual({ coverageMode: 'resident-only', streamComplete: true });
  });

  it('does not mark it complete while the stream is still loading or its total is unknown', () => {
    expect(storyCoverageFields('resident-only', null, part, 'resident-only')).toEqual({ coverageMode: 'resident-only' });
    expect(storyCoverageFields('resident-only', null, { residentPointCount: 5, sourcePointCount: null, octree: WHOLE }, 'resident-only')).toEqual({ coverageMode: 'resident-only' });
  });

  it('does not mark it complete for a full run, no run, or an active static cloud', () => {
    expect(storyCoverageFields('resident-only', null, whole, 'full')).toEqual({ coverageMode: 'full' });
    expect(storyCoverageFields('resident-only', null, whole)).toEqual({ coverageMode: 'full' });
    expect(storyCoverageFields('resident-only', {}, whole, 'resident-only')).toEqual({ coverageMode: 'resident-only' });
  });
});

describe('a terrain run on part of a stream', () => {
  const whole = { residentPointCount: 160_000, sourcePointCount: 160_000, octree: WHOLE };
  const part = { residentPointCount: 37_000, sourcePointCount: 160_000, octree: WHOLE };
  const run = { surfaceTier: 'Preview' as const, terrainExportReadiness: 'Preview' as const };
  const loading = { ...run, ...storyCoverageFields('resident-only', null, part, 'resident-only') };
  const loaded = { ...run, ...storyCoverageFields('resident-only', null, whole, 'resident-only') };

  it('asks the export review to let the cloud stream in while the stream is still loading', () => {
    const health = buildExportHealth(loading);
    expect(health.blockers).toEqual(['Streamed-in part only: let the full cloud stream in before hand-off.']);
    expect(health.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Resident preview');
  });

  it('asks the export review for a re-run once every record is resident', () => {
    const health = buildExportHealth(loaded);
    expect(health.blockers).toEqual([RERUN_ITEM]);
    expect(health.blockers.some((b) => STREAMED_ITEM.test(b))).toBe(false);
    expect(health.verdict).toBe('caution');
    expect(health.rows.find((r) => r.label === 'Scan scope')).toMatchObject({ value: 'Terrain run on part of the stream', tier: 'caution', restatesItem: true });
  });

  it('keeps the streaming-preview limiter in the Dataset Story in both states', () => {
    expect(buildScanStory(loading).primaryLimiter).toMatch(/streaming preview/);
    expect(buildScanStory(loaded).primaryLimiter).toMatch(/streaming preview/);
  });

  it('asks the Dataset Story to wait for the stream, then for a re-run once it has loaded', () => {
    expect(buildScanStory(loading).nextStep).toBe('Let the full cloud stream in, then re-run the analysis for a settled result.');
    expect(buildScanStory(loaded).nextStep).toBe('Run Analyse again now that the full cloud is loaded.');
  });
});

describe('the export review on a streamed scan', () => {
  it('drops the streamed-in item once every record is resident', () => {
    const partial = buildExportHealth({ coverageMode: storyCoverage('resident-only', { residentPointCount: 5, sourcePointCount: 160_000, octree: WHOLE }) });
    expect(partial.blockers.some((b) => STREAMED_ITEM.test(b))).toBe(true);
    const whole = buildExportHealth({ coverageMode: storyCoverage('resident-only', { residentPointCount: 160_000, sourcePointCount: 160_000, octree: WHOLE }) });
    expect(whole.blockers.some((b) => STREAMED_ITEM.test(b))).toBe(false);
    expect(whole.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Full cloud');
  });
});

describe('a preview sample shown while a file is indexed', () => {
  // One node over the sample: every record it declares is resident, but its
  // hierarchy is never whole, so a terrain run on it is always stamped
  // 'resident-only' and a re-run cannot clear that.
  const preview = { residentPointCount: 160_000, sourcePointCount: 160_000, octree: { isComplete: false } };
  const run = { surfaceTier: 'Preview' as const, terrainExportReadiness: 'Preview' as const };

  it('is not called fully loaded', () => {
    expect(streamFullyLoaded(preview)).toBe(false);
    expect(streamFullyLoaded({ ...preview, octree: WHOLE })).toBe(true);
  });

  it('does not ask for a re-run after a terrain run on it', () => {
    const fields = storyCoverageFields('resident-only', null, preview, 'resident-only');
    expect(fields).toEqual({ coverageMode: 'resident-only' });
    const health = buildExportHealth({ ...run, ...fields });
    expect(health.blockers).toEqual(['Streamed-in part only: let the full cloud stream in before hand-off.']);
    expect(health.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Resident preview');
    expect(buildScanStory({ ...run, ...fields }).nextStep).toBe('Let the full cloud stream in, then re-run the analysis for a settled result.');
  });

  it('is not read as the full cloud before any run', () => {
    expect(storyCoverage('resident-only', preview)).toBe('resident-only');
    expect(storyCoverageFields('resident-only', null, preview)).toEqual({ coverageMode: 'resident-only' });
  });
});

describe('the export panel reduced-view check on a stream', () => {
  const preview = { residentPointCount: 160_000, sourcePointCount: 160_000, octree: { isComplete: false } };

  it('reads a preview sample as reduced, like the story', () => {
    expect(streamIsReducedView(preview)).toBe(true);
    expect(storyCoverage('resident-only', preview)).toBe('resident-only');
  });

  it('reads a stream as reduced until every record is resident in a whole hierarchy', () => {
    expect(streamIsReducedView({ residentPointCount: 37_000, sourcePointCount: 160_000, octree: WHOLE })).toBe(true);
    expect(streamIsReducedView({ residentPointCount: 37_000, sourcePointCount: null, octree: WHOLE })).toBe(true);
    expect(streamIsReducedView({ ...preview, octree: WHOLE })).toBe(false);
    expect(streamIsReducedView(null)).toBe(false);
    expect(streamIsReducedView(undefined)).toBe(false);
  });

  it('gives a preview sample a display-sample point basis in the summary and the file record', () => {
    const viewDecimated = streamIsReducedView(preview);
    const summary = buildExportSummary({ pointCount: 160_000, format: 'las', crsMode: 'keep', viewDecimated });
    expect(summary.basisLabel).toBe('Point basis: display sample (160,000 points)');
    expect(pointBasisOfCloud({ pointCount: 160_000 }, viewDecimated)).toBe('Point basis: display sample (160,000 points)');
  });

  it('is the check main.ts hands the Export panel', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const start = main.indexOf('  isReduced: () => {');
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf('\n  },', start));
    expect(body).toMatch(/return streamIsReducedView\(viewer\?\.streamingCloud\);/);
    expect(body).not.toMatch(/residentPointCount/);
  });
});
