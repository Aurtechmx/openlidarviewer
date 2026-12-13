/**
 * truncatedClassShares.test.ts
 *
 * A truncated file holds fewer records than its header declares. The loader
 * keeps every record there is, so a truncated file that is not reduced for
 * display holds all of its points read: no display sample exists. The class
 * shares are of all of those points, and every surface that names the basis
 * says so (the Data tab caption, the Classes legend, the Scan Report and the
 * report export). A truncated file reduced for display, and a complete file
 * reduced for display, keep their sample wording.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PointCloud } from '../src/model/PointCloud';
import { classSampleOf, cloudClassShareBasis, LOADED_SAMPLE_PHRASE } from '../src/model/classShareBasis';
import { scanReport } from '../src/analysis/modules/scanReport';
import { ClassLegendPanel, type ClassCountSample } from '../src/ui/ClassLegendPanel';
import { classCountSampleOf, seedClassLegend } from '../src/app/classLegendRefresh';
import { refreshActiveLayerSurfaces, type ActiveLayerSurfaceDeps } from '../src/app/ScanService';
import { classificationShare } from '../src/app/reportExport';
import { buildDatasetSummary, type MetadataInputs } from '../src/report/ReportMetadataSection';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ fragment: true });
});

/** Classes 30 % unclassified (1), 70 % ground (2), over `n` points. */
function codes(n: number): Uint8Array {
  const cls = new Uint8Array(n);
  for (let i = 0; i < n; i++) cls[i] = i < n * 0.3 ? 1 : 2;
  return cls;
}

function cloud(n: number, opts: Partial<ConstructorParameters<typeof PointCloud>[0]> = {}): PointCloud {
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions[i * 3] = i;
  return new PointCloud({ positions, classification: codes(n), origin: [0, 0, 0], sourceFormat: 'las', name: 'cut.las', ...opts });
}

/** 1,200 records read of 1,800 declared, every one held. */
function truncatedWhole(): PointCloud {
  return cloud(1200, { declaredPointCount: 1800, metadata: { truncation: { read: 1200, declared: 1800 } } as never });
}

/** 1,600 records read of 2,000 declared, voxel-reduced to 400 held for display. */
function truncatedReduced(): PointCloud {
  const read = cloud(1600, { declaredPointCount: 2000, decodedPointCount: 1600, metadata: { truncation: { read: 1600, declared: 2000 } } as never });
  const held = cloud(400, {
    declaredPointCount: 2000, decodedPointCount: 1600, pointReduction: 'voxel-centroids',
    metadata: { truncation: { read: 1600, declared: 2000 } } as never,
  });
  held.classSample = classSampleOf(read, held);
  return held;
}

/** The legend seeded the way the app seeds it when a layer becomes active. */
function seededLegend(c: PointCloud): ClassLegendPanel {
  let sample: ClassCountSample | undefined;
  const d: ActiveLayerSurfaceDeps<PointCloud> = {
    refreshCrs: vi.fn(), refreshProvenance: vi.fn(), refreshDatasetIntelligence: vi.fn(),
    refreshClassLegend: (_cls, s) => { sample = s; },
    syncColorMode: vi.fn(), setDetail: vi.fn(), setReport: vi.fn(), refreshDatasetStory: vi.fn(),
  };
  refreshActiveLayerSurfaces(d, c, 'cut');
  const panel = new ClassLegendPanel();
  seedClassLegend(panel, c.classification, sample);
  return panel;
}

/** The visible counts-basis caption of the legend, or '' when hidden. */
function countsCaption(panel: ClassLegendPanel): string {
  const note = (panel.element as unknown as FakeEl).querySelector('.olv-cl-samplenote');
  return note && !note.classList.contains('olv-hidden') ? note.textContent : '';
}

function datasetRow(share: ReturnType<typeof classificationShare>): string {
  const rows = buildDatasetSummary({
    fileName: 'cut.las', format: 'LAS', sourcePointCount: 1200, width: 1, depth: 1, height: 1,
    density: Number.NaN, hasRgb: false, hasIntensity: false, hasClassification: true, ...share,
  } as MetadataInputs);
  return rows.find((r) => r.label === 'Classification')?.value ?? '';
}

describe('class shares on a truncated file held whole', () => {
  it('are of all the points read, not the loaded display sample', () => {
    const b = cloudClassShareBasis(truncatedWhole());
    expect(b?.phrase).toBe('all 1,200 points read');
    expect(b?.total).toBe(1200);
  });

  it('the Data tab caption and the legend say so', () => {
    const panel = seededLegend(truncatedWhole());
    expect(panel.shareNote()).toBe('Shares of all 1,200 points read.');
    expect(panel.isSampled()).toBe(false);
    const caption = countsCaption(panel);
    expect(caption).not.toContain('display sample');
    expect(caption).toContain('points read');
  });

  it('the legend is told the points read on open, on a layer switch and after a classify run', () => {
    expect(classCountSampleOf(truncatedWhole())).toMatchObject({ loaded: 1200, declared: 1800, read: 1200 });
    expect(classCountSampleOf(cloud(10, { declaredPointCount: 10 })).read).toBeUndefined();
    for (const file of ['openScan.ts', 'ScanService.ts', 'classifyActions.ts']) {
      const src = readFileSync(join(import.meta.dirname, '..', 'src', 'app', file), 'utf8');
      expect(src, file).toContain('classCountSampleOf(');
    }
  });

  it('the Scan Report names all the points read', () => {
    const v = scanReport.run(truncatedWhole()).rows.find((r) => r.label === 'Classification')?.value ?? '';
    expect(v).toContain('30.0 % unclassified (code 1), of all 1,200 points read');
    expect(v).not.toContain('display sample');
  });

  it('the report export names all the points read', () => {
    const share = classificationShare(truncatedWhole());
    expect(share.unclassifiedFraction).toBeCloseTo(0.3, 6);
    expect(share.unclassifiedOfDisplaySample).toBe(false);
    expect(datasetRow(share)).toBe('Yes: 30.0 % ASPRS code 0/1 (unclassified, of all 1,200 points read)');
  });
});

describe('class shares on a file reduced for display keep their wording', () => {
  it('a truncated file reduced for display: the decoded records, then the loaded display sample after an edit', () => {
    const c = truncatedReduced();
    expect(cloudClassShareBasis(c)?.phrase).toBe('all 1,600 points read');
    const panel = seededLegend(c);
    expect(panel.shareNote()).toBe('Shares of all 1,600 points read.');
    expect(countsCaption(panel)).toContain('Counts, Solo and hide act on the loaded display sample');
    c.classification![0] = 2; // a lasso edit moves one point
    expect(cloudClassShareBasis(c)?.phrase).toBe(LOADED_SAMPLE_PHRASE);
    expect(datasetRow(classificationShare(c))).toContain('(unclassified, of display sample)');
  });

  it('a complete file reduced for display: the loaded display sample', () => {
    const c = cloud(400, { declaredPointCount: 2000, loadStride: 5 });
    expect(cloudClassShareBasis(c)?.phrase).toBe(LOADED_SAMPLE_PHRASE);
    expect(seededLegend(c).shareNote()).toBe('Shares of the loaded display sample.');
    expect(scanReport.run(c).rows.find((r) => r.label === 'Classification')?.value).toContain('(code 1) of display sample');
    const share = classificationShare(c);
    expect(share.unclassifiedOfDisplaySample).toBe(true);
    expect(datasetRow(share)).toContain('(unclassified, of display sample)');
  });

  it('a complete file held whole: no basis named', () => {
    const c = cloud(400, { declaredPointCount: 400 });
    expect(cloudClassShareBasis(c)?.phrase).toBeNull();
    expect(seededLegend(c).shareNote()).toBeNull();
    expect(countsCaption(seededLegend(c))).toBe('');
  });
});
