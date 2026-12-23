/**
 * reviewPanelSurveyOrder.test.ts: the review panel's comparison section shows
 * the packaged survey order lines, the reversed-order warning marked, and
 * nothing for a package made without them.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, findContaining } from './support/measurePanelDom';
import type { ReviewManifest } from '../src/review/packageManifest';
import type { ComparisonSummary } from '../src/review/packageComparison';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.URL = Object.assign(URL, { revokeObjectURL: () => {} });
});

const manifest: ReviewManifest = {
  format: 'olv-review-package',
  version: 1,
  title: 'Slope',
  createdAt: '2026-12-14T10:00:00.000Z',
  generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abcdef1234567' },
  project: {},
  session: 'session/review.olvsession',
  reports: [],
  sources: [],
  views: [],
  findings: [],
  artifacts: [],
};

const comparison: ComparisonSummary = {
  format: 'olv-review-comparison',
  version: 1,
  signConvention: 'After minus before.',
  before: { sourceId: 'L1', name: 'a.laz', acquired: null },
  after: { sourceId: 'L2', name: 'b.laz', acquired: null },
  coregistered: true,
  notes: [],
  levelOfDetection: { valueM: 0.05, basis: 'propagated', missingTerms: [], defaultFloor: false },
  coverage: { cells: 10, comparable: 10, comparableFraction: 1, comparableAreaM2: 10, cellSizeM: 1 },
  quantities: null,
  quantitiesWithheld: 'not stated',
  uncertainty: { status: 'unquantified', missingTerms: ['registration'] },
  changeMap: { path: 'comparison/change.png', legend: [] },
  differenceRaster: null,
  beforeViewId: null,
  afterViewId: null,
  resultLines: [],
};

async function make(c: ComparisonSummary) {
  const { createReviewPanel } = await import('../src/ui/reviewPanel');
  const p = createReviewPanel({
    manifest, fileName: 'slope.olvreview', mode: 'review', failedFiles: [], comparison: c,
    imageUrl: async () => null, openArtifact: () => {}, openIncludedScan: () => {}, checkMyCopy: () => {},
    restoreFindings: () => {}, openSavedView: () => {}, onClose: () => {},
  });
  return p.element as unknown as FakeEl;
}

describe('review panel survey order', () => {
  it('shows the recording dates and marks the reversed-order warning', async () => {
    const warning = 'Survey order: the before scan was recorded after the after scan, so gains and losses are reversed relative to the survey dates. Swap Before and After to compare in date order.';
    const root = await make({
      ...comparison,
      surveyOrder: {
        status: 'reversed',
        beforeRecorded: { firstDay: '2024-03-01', lastDay: '2024-03-01' },
        afterRecorded: { firstDay: '2023-02-14', lastDay: '2023-02-14' },
        lines: ['Before scan recorded 2024-03-01 UTC (from the GPS time of its points).', 'After scan recorded 2023-02-14 UTC (from the GPS time of its points).', warning],
      },
    });
    expect(findContaining(root, 'recorded 2024-03-01 UTC (from the GPS time of its points)')).toBeTruthy();
    expect(findContaining(root, 'recorded 2023-02-14 UTC (from the GPS time of its points)')).toBeTruthy();
    const para = (text: string) => root.querySelectorAll('p').find((p) => (p.textContent ?? '').includes(text));
    expect(para('gains and losses are reversed')?.className).toBe('olv-review-bad');
  });

  it('prints the GPS time date once, in the line of its scan, beside a typed date', async () => {
    const lines = ['Before scan recorded 2021-03-17 UTC (from the GPS time of its points).', 'Survey order not checked: the after scan has no GPS time.'];
    const root = await make({
      ...comparison,
      before: { ...comparison.before, acquired: null }, after: { ...comparison.after, acquired: null },
      surveyOrder: { status: 'not-checked', beforeRecorded: { firstDay: '2021-03-17', lastDay: '2021-03-17' }, afterRecorded: null, lines },
    });
    const text = (root.textContent ?? '').replace(/ +/g, ' ');
    expect(text).toContain(`Before: ${comparison.before.name}, recorded 2021-03-17 UTC (from the GPS time of its points)`);
    expect(text).toContain(`After: ${comparison.after.name}, acquisition date not given`);
    expect(text.split('2021-03-17')).toHaveLength(2);
    expect(text).toContain('Survey order not checked: the after scan has no GPS time.');
    const typed = await make({
      ...comparison, before: { ...comparison.before, acquired: '2021-03-18' },
      surveyOrder: { status: 'not-checked', beforeRecorded: { firstDay: '2021-03-17', lastDay: '2021-03-17' }, afterRecorded: null, lines },
    });
    expect(typed.textContent).toContain('acquired 2021-03-18, recorded 2021-03-17 UTC (from the GPS time of its points)');
  });

  it('adds nothing for a package without a survey order', async () => {
    const root = await make(comparison);
    expect(findContaining(root, 'scan recorded')).toBeFalsy();
    expect(findContaining(root, 'Survey order')).toBeFalsy();
  });
});
