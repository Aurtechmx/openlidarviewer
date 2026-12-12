/**
 * classProvenanceOnScanSwitch.test.ts
 *
 * 200 source records, 100 ground and 100 unclassified; the held sample keeps
 * the 100 ground points. Auto-classify left them derived ground, and the legend
 * and the Scan Report both read 100 % ground. Switching to another scan and
 * back reseeded the legend as the source's: it read 50 % off the load sample
 * and dropped the Derived caption, while the report still read 100 %.
 *
 * The derive caption was also kept by the codes alone, so a second scan with
 * the same derived codes showed the first scan's support and warning.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { classSampleOf, cloudClassShareBasis } from '../src/model/classShareBasis';
import { legendProvenance, seedClassLegend } from '../src/app/classLegendRefresh';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ fragment: true });
});

function cloudOf(codes: (i: number) => number, n: number): PointCloud {
  const cls = new Uint8Array(n);
  for (let i = 0; i < n; i++) cls[i] = codes(i);
  return new PointCloud({ positions: new Float32Array(n * 3), classification: cls, origin: [0, 0, 0], sourceFormat: 'laz', name: 'a.laz', loadStride: 2, declaredPointCount: 200 });
}

/** The shell's refreshClassLegend seed for a layer, as the active-layer refresh calls it. */
function reseed(legend: ClassLegendPanel, cloud: PointCloud, scan?: string): void {
  seedClassLegend(legend, cloud.classification, { loaded: cloud.pointCount, declared: cloud.declaredPointCount, shares: cloud.classSample, scan }, cloud.classificationProvenance);
}

const captionOf = (legend: ClassLegendPanel) => (legend as unknown as { _provenance: { textContent: string } })._provenance.textContent;

/** A layer whose source classes were replaced by derived codes equal to them. */
function derivedLayer(): PointCloud {
  const c = cloudOf(() => 2, 100);
  const source = c.classification!.slice();
  c.setClassificationState('cleared', undefined, source);
  c.attachDerivedClassification(source.slice(), 'm@1');
  return c;
}

const groundShare = (legend: ClassLegendPanel) => legend.classSummary().find((r) => r.code === 2)?.share;

describe('class provenance after switching scans', () => {
  it('keeps derived ground at 100 % on the legend and the report across A, B, A', () => {
    const decoded = cloudOf((i) => (i < 100 ? 2 : 1), 200);
    const a = cloudOf(() => 2, 100);
    a.classSample = classSampleOf(decoded, a);
    const source = a.classification!.slice();
    a.setClassificationState('cleared', undefined, source);
    a.attachDerivedClassification(source.slice(), 'm@1');
    expect(a.classificationProvenance).toBe('derived');

    const legend = new ClassLegendPanel();
    reseed(legend, a);
    expect(groundShare(legend)).toBeCloseTo(100, 6);
    expect(legend.classificationIsDerived()).toBe(true);

    const b = cloudOf((i) => (i % 2 ? 2 : 6), 100);
    reseed(legend, b);
    expect(legend.classificationIsDerived()).toBe(false);

    reseed(legend, a);
    expect(legend.classificationIsDerived()).toBe(true);
    expect(legend.shareNote()).toBe('Shares of the loaded display sample.');
    expect(groundShare(legend)).toBeCloseTo(100, 6);
    const report = cloudClassShareBasis(a)!;
    expect(report.fromSample).toBe(false);
    expect((report.counts.get(2)! / report.total) * 100).toBeCloseTo(100, 6);
  });

  it('keeps the cleared caption and the held basis for a cleared layer', () => {
    const decoded = cloudOf((i) => (i < 100 ? 2 : 1), 200);
    const a = cloudOf(() => 2, 100);
    a.classSample = classSampleOf(decoded, a);
    const source = a.classification!.slice();
    a.setClassificationState('cleared', undefined, source);
    a.classification!.fill(1);

    const legend = new ClassLegendPanel();
    reseed(legend, a);
    expect(legend.classificationIsDerived()).toBe(false);
    expect(legend.shareNote()).toBe('Shares of the loaded display sample.');
    expect(cloudClassShareBasis(a)!.fromSample).toBe(false);
  });

  it('shows the Auto-classify caption again, support and warning included', () => {
    const a = cloudOf(() => 2, 100);
    const source = a.classification!.slice();
    a.setClassificationState('cleared', undefined, source);
    a.attachDerivedClassification(source.slice(), 'm@1');
    const legend = new ClassLegendPanel();
    reseed(legend, a);
    legend.setDerivedProvenance(true, { confidencePct: 62, warnings: ['Sparse ground'] });
    const caption = captionOf(legend);
    expect(caption).toContain('Ground support 0.62');
    expect(caption).toContain('Sparse ground');
    reseed(legend, cloudOf((i) => (i % 2 ? 2 : 6), 100));
    reseed(legend, a);
    expect(captionOf(legend)).toBe(caption);
  });

  it('keeps a fill labelled as a fill that kept the file\'s classes when its scan is active again', () => {
    const a = cloudOf((i) => (i % 2 ? 2 : 1), 100);
    const filled = a.classification!.slice().map((c) => (c === 1 ? 3 : c));
    a.attachDerivedClassification(filled, 'm@1', { filled: true });
    expect(legendProvenance(a)).toBe('filled');
    expect(legendProvenance(derivedLayer())).toBe('derived');
    expect(legendProvenance(undefined)).toBeUndefined();
    const legend = new ClassLegendPanel();
    seedClassLegend(legend, a.classification, { loaded: a.pointCount, declared: a.declaredPointCount, shares: a.classSample }, legendProvenance(a));
    expect(legend.classesProvenance()).toBe('filled');
    expect(captionOf(legend)).toContain("The other classes are the file's own");
  });

  it('does not give a scan another scan\'s caption when their derived codes match', () => {
    const a = derivedLayer();
    const b = derivedLayer();
    const legend = new ClassLegendPanel();
    reseed(legend, a, 'a');
    legend.setDerivedProvenance(true, { confidencePct: 62, warnings: ['Sparse ground'] });
    const captionA = captionOf(legend);
    reseed(legend, b, 'b');
    expect(legend.classificationIsDerived()).toBe(true);
    expect(captionOf(legend)).not.toContain('Ground support 0.62');
    expect(captionOf(legend)).not.toContain('Sparse ground');
    reseed(legend, a, 'a');
    expect(captionOf(legend)).toBe(captionA);
  });

  it('returns a source layer to the even-sample basis', () => {
    const decoded = cloudOf((i) => (i < 100 ? 2 : 1), 200);
    const a = cloudOf(() => 2, 100);
    a.classSample = classSampleOf(decoded, a);
    const legend = new ClassLegendPanel();
    reseed(legend, a);
    expect(legend.shareNote()).toBe('Shares of an even sample of 200 points.');
    expect(groundShare(legend)).toBeCloseTo(50, 6);
    expect(cloudClassShareBasis(a)!.fromSample).toBe(true);
  });
});
