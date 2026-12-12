/**
 * The Dataset Story and Export health name what the scan really is. A
 * truncated file is called truncated, never a sample, and its next step is to
 * open the complete file. A drawn-area run on a streamed scan names the drawn
 * area and does not ask the user to wait for more streaming.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildExportHealth, buildScanStory, storyCoverageFields, type ScanStoryInputs } from '../src/intelligence/scanStory';
import { TRUNCATED_REASON } from '../src/io/truncation';

const truncatedCloud = { metadata: { truncation: { read: 120_000, declared: 200_000 } } };

describe('a truncated file in the story', () => {
  it('carries the truncation from the active scan', () => {
    expect(storyCoverageFields('sampled', truncatedCloud, null)).toEqual({ coverageMode: 'sampled', coverageTruncated: true });
    expect(storyCoverageFields('sampled', { metadata: {} }, null)).toEqual({ coverageMode: 'sampled' });
  });

  const before: ScanStoryInputs = { ...storyCoverageFields('sampled', truncatedCloud, null), crsKnown: true, datumKnown: true };

  it('names the truncated file before a run, with the step that fixes it', () => {
    const story = buildScanStory(before);
    expect(story.primaryLimiter).toBe('Truncated file: figures describe the points read, not the whole file');
    expect(story.nextStep).toBe('Open the complete file, then run Analyse on it for a whole-dataset result.');
    const health = buildExportHealth(before);
    expect(health.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Truncated file');
    expect(health.blockers.join(' ')).not.toMatch(/sample/i);
    expect(health.blockers[0]).toBe('Truncated file: only the points read are written. Open the complete file for the whole dataset.');
  });

  it('names the truncated file after a run held by the truncated basis', () => {
    const after: ScanStoryInputs = {
      ...before, surfaceTier: 'Good', terrainExportReadiness: 'Preview',
      terrainBasisNote: TRUNCATED_REASON, terrainBasisHold: 'truncated',
    };
    const story = buildScanStory(after);
    expect(story.primaryLimiter).not.toMatch(/sample/i);
    expect(story.nextStep).toBe('Open the complete file, then run Analyse on it for a whole-dataset result.');
    expect(buildExportHealth(after).rows.find((r) => r.label === 'Terrain products')?.value).toBe('Preview only');
  });

  it('states both facts when the truncated file is also a display sample', () => {
    const both: ScanStoryInputs = { ...storyCoverageFields('display-sample', truncatedCloud, null) };
    expect(buildScanStory(both).primaryLimiter).toBe('Truncated file, display sample: figures describe a sample of the points read');
    const health = buildExportHealth(both);
    expect(health.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Truncated file, display sample');
    expect(health.items[0]).toEqual({
      text: 'Truncated file, display sample: tick Convert at full resolution to write every point read.',
      wrong: false, remedy: 'full-resolution',
    });
  });

  it('keeps the sample wording for a sample of a complete file', () => {
    expect(buildScanStory({ coverageMode: 'sampled' }).primaryLimiter).toBe('Sampled analysis: figures describe a sample of the points');
  });
});

describe('a drawn-area run on a streamed scan', () => {
  const stream = { residentPointCount: 1_700_000, sourcePointCount: 10_653_336, octree: { isComplete: false } };
  const base: ScanStoryInputs = { ...storyCoverageFields('resident-only', null, stream, 'full'), surfaceTier: 'Good' };

  it('names the drawn area, not a streaming preview', () => {
    const note = 'Only the drawn area was analysed, so whole-dataset support is not claimed.';
    const story = buildScanStory({ ...base, terrainBasisNote: note, terrainBasisHold: 'area', terrainBasisStream: 'copc' });
    expect(story.primaryLimiter).toBe(note);
    expect(story.nextStep).toBe('Export the area you need at full resolution, then open that file and run Analyse on it for a result on every point.');
    expect(`${story.primaryLimiter} ${story.nextStep}`).not.toMatch(/stream/i);
  });

  it('names the drawn area when the run was not held by its basis alone', () => {
    const story = buildScanStory({ ...base, surfaceTier: 'Preview', terrainBasisHold: 'area', terrainBasisStream: 'copc' });
    expect(story.primaryLimiter).toBe('Drawn area only: the analysis read the drawn area, not the whole scan');
    expect(story.nextStep).not.toMatch(/stream in/i);
  });

  it('gets the drawn area from the Analyse panel on any grade', () => {
    // storyFacts passes the area hold even when the basis did not change the readiness.
    const panel = readFileSync(new URL('../src/ui/AnalysePanel.ts', import.meta.url), 'utf8');
    expect(panel).toMatch(/: \(\(h\) => \(h === 'area' \|\| h === 'clip' \? \{ basisHold: h \} : \{\}\)\)\(basisHoldOf\(this\._contourFrame\?\.analysedBasis\)\)\)/);
  });

  it('keeps the streaming wording before any run', () => {
    expect(buildScanStory(base).primaryLimiter).toBe('Partial coverage: the analysis is a streaming preview');
  });

  // A COPC-like scan: 10.7M points in a 1.48 km² box; the run covered 1.47 ha.
  const scan: ScanStoryInputs = { ...base, pointCount: 10_653_336, areaM2: 1_480_000, dataAreaM2: 14_700 };
  const note = 'Only the drawn area was analysed, so whole-dataset support is not claimed.';

  it('states the drawn area apart from the scan box and count in the headline', () => {
    const story = buildScanStory({ ...scan, terrainBasisHold: 'area', terrainBasisNote: note, terrainBasisStream: 'copc' });
    expect(story.headline).toBe('Point cloud: 1.48 km² bounding box, 10.7M points; 1.47 ha data area in the drawn area analysed');
  });

  it('states the clip box apart from the scan box and count in the headline', () => {
    const story = buildScanStory({ ...scan, surfaceTier: 'Preview', terrainBasisHold: 'clip' });
    expect(story.headline).toBe('Point cloud: 1.48 km² bounding box, 10.7M points; 1.47 ha data area in the clip box analysed');
  });

  it('keeps the data area beside the box after a plain re-run on resident points', () => {
    expect(buildScanStory(scan).headline).toBe('Point cloud: 1.47 ha data area (1.48 km² bounding box), 10.7M points');
  });

  it('names the drawn area as the limit of the terrain products in Export health', () => {
    const health = buildExportHealth({ ...scan, terrainBasisHold: 'area', terrainBasisNote: note, terrainBasisStream: 'copc', terrainExportReadiness: 'Preview' });
    expect(health.blockers).toContain(note);
    const tpr = health.rows.find((r) => r.label === 'Terrain products');
    expect(tpr?.value).toBe('Preview only');
    expect(tpr?.restatesItem).toBeUndefined();
    const stream = health.blockers.filter((b) => /stream/i.test(b));
    expect(stream).toEqual(['Point exports of this scan hold the streamed-in points only: let the full cloud stream in before a point export.']);
  });

  it('names the drawn area in Export health when the basis alone did not hold the run', () => {
    const health = buildExportHealth({ ...scan, surfaceTier: 'Preview', terrainBasisHold: 'area', terrainExportReadiness: 'Preview' });
    expect(health.blockers).toContain('Drawn area only: the terrain products cover the drawn area, not the whole scan.');
  });

  it('keeps the streaming item for a plain re-run on resident points', () => {
    const health = buildExportHealth({ ...scan, terrainExportReadiness: 'Preview' });
    expect(health.blockers).toEqual(['Streamed-in part only: let the full cloud stream in before hand-off.']);
    expect(health.rows.find((r) => r.label === 'Terrain products')?.restatesItem).toBe(true);
  });
});
