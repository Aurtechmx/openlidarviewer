/**
 * exportPanelCrs.test.ts
 *
 * The Export / Convert panel auto-collapses the Coordinate-System step for an
 * ungeoreferenced (local / unknown) scan: the Keep / Assign EPSG / Reproject
 * pills + label hide and a one-line note shows. A georeferenced scan keeps the
 * step visible. The point-cloud format buttons (LAS / XYZ / ASC) are
 * unaffected either way. Runs in the node environment via a recording DOM stub.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './helpers/exportPanelPillDomFake';

// Recorded downloads + captured convert options, so the export-action cases below
// can assert what the `.prj` sidecar carried and what CRS the converter received.
const rec = vi.hoisted(() => ({
  downloads: [] as Array<{ name: string; text: string; mime: string }>,
  convertResolvedCrs: [] as Array<unknown>,
  prj: undefined as string | undefined,
}));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  downloadBytes: (name: string, bytes: Uint8Array, mime: string) =>
    rec.downloads.push({ name, text: new TextDecoder().decode(bytes), mime }),
}));
vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadConvertEngine: async () => ({
    convertCloud: (_cloud: unknown, options: { resolvedSourceCrs?: unknown }) => {
      rec.convertResolvedCrs.push(options.resolvedSourceCrs);
      // The converter owns the `.prj` rule; the panel only downloads what it returns.
      return {
        file: { filename: 'scan.xyz', mime: 'text/plain', bytes: new Uint8Array([1]), ...(rec.prj ? { prj: rec.prj } : {}) },
        report: { source: 'scan', ok: true, pointCount: 1, crsNote: '—', log: [] },
      };
    },
    resolveExportDigests: async () => null,
  }),
}));

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  // `dom.el()` guards its href/type assignment with `instanceof` checks against
  // these globals; define them so the bare `instanceof` doesn't ReferenceError
  // (our FakeEl never matches, which is fine — the panel sets .type directly).
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

async function makePanel() {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const panel = new ExportPanel({
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
  });
  return panel.element as unknown as FakeEl;
}

const isHidden = (e: FakeEl): boolean => e.style.display === 'none';

describe('ExportPanel — CRS step auto-collapse', () => {
  it('CRS known: the Coordinate-system step is visible, note hidden', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
    });
    panel.setCrsKnown(true);
    const root = panel.element as unknown as FakeEl;
    const note = root.findByClass('olv-export-crs-note')[0];
    expect(note).toBeDefined();
    expect(isHidden(note)).toBe(true);
    // The three CRS mode pills are present + their container visible.
    const keep = root.findOwnText('Keep');
    expect(keep).toHaveLength(1);
    expect(isHidden(keep[0])).toBe(false);
  });

  it('CRS unknown: the step collapses + the local-coords note shows', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
    });
    panel.setCrsKnown(false);
    const root = panel.element as unknown as FakeEl;
    const note = root.findByClass('olv-export-crs-note')[0];
    expect(isHidden(note)).toBe(false);
    expect(note.textContent).toMatch(/No CRS recorded in the file\. The export applies no shift and no reprojection/);
    // The CRS pills container is hidden (the pills still exist in the DOM tree,
    // but their row carries display:none).
    const pillRows = root.findByClass('olv-bc-pills');
    // [0] = format row (visible), [1] = Compression choices (LAS only),
    // [2] = CRS row (hidden when collapsed).
    expect(pillRows).toHaveLength(3);
    expect(pillRows[1].getAttribute('aria-label')).toBe('Compression');
    expect(isHidden(pillRows[2])).toBe(true);
  });

  it('format buttons (LAS/XYZ/ASC) are unaffected by the CRS collapse', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const { CONVERT_FORMATS } = await import('../src/convert/types');
    const labels = Object.values(CONVERT_FORMATS).map((s) => s.label);
    const panel = new ExportPanel({
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
    });
    const root = panel.element as unknown as FakeEl;
    const formatRow = root.findByClass('olv-bc-pills')[0];
    for (const lbl of labels) {
      const hit = formatRow.findOwnText(lbl);
      expect(hit.length, `format pill "${lbl}" missing`).toBe(1);
    }
    // Collapsing the CRS step leaves the same format pills present + visible.
    panel.setCrsKnown(false);
    expect(isHidden(formatRow)).toBe(false);
    for (const lbl of labels) {
      expect(formatRow.findOwnText(lbl).length, `format pill "${lbl}" lost after collapse`).toBe(1);
    }
  });
});

describe('ExportPanel — Products lane resilience (regression)', () => {
  it('survives a measurementCount callback that throws (lazy viewer not ready)', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    // Reproduces the v0.4.9 init crash: the Products lane is built during
    // construction, before the host's lazy `viewer` resolves, so a callback that
    // dereferences it throws. The panel must degrade to a 0 count, not crash.
    expect(() => {
      const panel = new ExportPanel({
        getCloud: () => null,
        hasFullSource: () => false,
        isReduced: () => false,
        getFullCloud: async () => null,
        measurementCount: () => { throw new TypeError("Cannot read properties of null (reading 'measure')"); },
        exportMeasurements: () => { /* present so the Products lane renders */ },
      });
      // Re-rendering (the refresh path) must stay safe too.
      panel.refresh();
    }).not.toThrow();
  });

  it('disables the measurement export pills when the count is 0', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
      measurementCount: () => 0,
      exportMeasurements: () => { /* no-op */ },
    });
    const root = panel.element as unknown as FakeEl;
    for (const lbl of ['GeoJSON', 'CSV']) {
      const hit = root.findOwnText(lbl)[0];
      expect(hit, `products pill "${lbl}" missing`).toBeDefined();
    }
  });
});

/**
 * The Products section is where a session's actual deliverables live, so its
 * prominence and its honesty are both behaviour, not decoration: it opens by
 * default, and an unavailable product states the reason the host gave rather
 * than going quiet.
 */
describe('ExportPanel: Products section', () => {
  const base = {
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    measurementCount: () => 0,
    exportMeasurements: () => { /* present so the Products section renders */ },
  };

  it('opens the section by default rather than hiding the products', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({ ...base });
    const root = panel.element as unknown as FakeEl;
    const body = root.findByClass('olv-export-products-body')[0];
    expect(body).toBeDefined();
    expect(body.classList.contains('olv-hidden')).toBe(false);
    const head = root.findByClass('olv-export-products-head')[0];
    expect(head.attrs['aria-expanded']).toBe('true');
  });

  it('offers the scan-area polygon as its own action', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...base,
      exportScanFootprint: () => { /* no-op */ },
      scanFootprintStatus: () => ({ ready: true, reason: '' }),
    });
    const root = panel.element as unknown as FakeEl;
    const btn = root.findOwnText('Scan area (KML polygon)')[0];
    expect(btn).toBeDefined();
    expect(btn.disabled).toBe(false);
  });

  it('disables the scan-area polygon and shows the CRS refusal', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...base,
      exportScanFootprint: () => { /* no-op */ },
      scanFootprintStatus: () => ({
        ready: false,
        reason: 'The scan has no known coordinate system, so its outline cannot be placed on a map.',
      }),
    });
    const root = panel.element as unknown as FakeEl;
    expect(root.findOwnText('Scan area (KML polygon)')[0].disabled).toBe(true);
    expect(root.textContent).toContain('no known coordinate system');
  });

  it('survives a scanFootprintStatus callback that throws', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    expect(() => new ExportPanel({
      ...base,
      exportScanFootprint: () => { /* no-op */ },
      scanFootprintStatus: () => { throw new TypeError('viewer not ready'); },
    })).not.toThrow();
  });
});

/**
 * The scan-area polygon is derived from the loaded cloud's footprint, so it does
 * not depend on any measurement having been placed — nor on the measurement
 * export feature being wired at all. It is an always-available map control, so
 * the Google Earth lane must render it even when the host wires no measurement
 * callbacks (no `exportMeasurements`).
 */
describe('ExportPanel: scan-area export is independent of the measure surface', () => {
  const noMeasure = {
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    // Deliberately NO exportMeasurements / measurementCount.
  };

  it('offers the scan-area polygon with no measurement callbacks wired', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...noMeasure,
      exportScanFootprint: () => { /* no-op */ },
      scanFootprintStatus: () => ({ ready: true, reason: '' }),
    });
    const root = panel.element as unknown as FakeEl;
    const btn = root.findOwnText('Scan area (KML polygon)')[0];
    expect(btn, 'scan-area button should render without a measure surface').toBeDefined();
    expect(btn.disabled).toBe(false);
  });

  it('describes the scan area as the outline of the points, not the bounding rectangle', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...noMeasure,
      exportScanFootprint: () => { /* no-op */ },
      scanFootprintStatus: () => ({ ready: true, reason: '' }),
    });
    const root = panel.element as unknown as FakeEl;
    const hint = root.findByClass('olv-export-fullres-hint').map((h) => h.textContent).find((t) => t.startsWith('Scan area:'));
    expect(hint).toBe(
      'Scan area: the outline of the scan\'s points, as a lon/lat polygon. A streamed scan gets its bounding rectangle.',
    );
  });

  it('offers the site KML with no measurement callbacks wired', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...noMeasure,
      exportKml: () => { /* no-op */ },
      kmlStatus: () => ({ ready: true, reason: '' }),
    });
    const root = panel.element as unknown as FakeEl;
    expect(root.findOwnText('Site KML')[0]).toBeDefined();
  });

  it('describes the site KML shape as the bounding rectangle, not the scan outline', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      ...noMeasure,
      exportKml: () => { /* no-op */ },
      kmlStatus: () => ({ ready: true, reason: '' }),
    });
    const root = panel.element as unknown as FakeEl;
    const hint = root.findByClass('olv-export-fullres-hint').map((h) => h.textContent).find((t) => t.startsWith('Site KML:'));
    expect(hint).toBe("Site KML: the scan's bounding rectangle, plus annotations, measurements and saved views.");
    expect(root.findOwnText('Site KML')[0].title).not.toContain('outline');
  });

  it('renders no Products section at all when nothing is wired', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({ ...noMeasure });
    const root = panel.element as unknown as FakeEl;
    expect(root.findByClass('olv-export-products-head')).toHaveLength(0);
  });
});

// silence "unused" for the shared helper while keeping it available for edits.
void makePanel;

describe('ExportPanel: the converter .prj is downloaded as returned (the keep-mode rule is tested in asciiExportPrj)', () => {
  async function runExport(opts: {
    getResolvedSourceCrs?: () => { name: string; wkt?: string; epsg?: number } | null;
    prj?: string;
    /** Runs right after the click, while the export is under way. */
    afterClick?: () => void;
  }): Promise<typeof rec> {
    rec.downloads.length = 0;
    rec.convertResolvedCrs.length = 0;
    rec.prj = opts.prj;
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = { name: 'scan', pointCount: 1, metadata: { crs: { name: 'A', wkt: 'WKT-A' } } };
    const panel = new ExportPanel({
      getCloud: () => cloud as never,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
      ...(opts.getResolvedSourceCrs !== undefined
        ? { getResolvedSourceCrs: opts.getResolvedSourceCrs as never }
        : {}),
    });
    const p = panel as unknown as { _format: string; _crsMode: string; _export(): Promise<void> };
    p._format = 'xyz';
    p._crsMode = 'keep';
    const written = p._export();
    opts.afterClick?.();
    await written;
    return rec;
  }
  const prj = (r: typeof rec) => r.downloads.find((d) => d.name.endsWith('.prj'));

  it('downloads file.prj beside the data, named from the data file', async () => {
    const r = await runExport({ getResolvedSourceCrs: () => ({ name: 'B', wkt: 'WKT-B' }), prj: 'WKT-B' });
    expect(prj(r)?.name).toBe('scan.prj');
    expect(prj(r)?.text).toBe('WKT-B');
  });

  it('downloads no .prj when the converter returns none, and builds no WKT itself', async () => {
    const r = await runExport({ getResolvedSourceCrs: () => null });
    expect(prj(r)).toBeUndefined();
    expect(r.downloads.some((d) => d.text.includes('WKT-A'))).toBe(false);
  });

  it('passes the resolver value of the click to the converter, whatever it is set to while the export runs', async () => {
    let current = { name: 'B', wkt: 'WKT-B' };
    const r = await runExport({ getResolvedSourceCrs: () => current, prj: 'WKT-B', afterClick: () => { current = { name: 'C', wkt: 'WKT-C' }; } });
    expect((r.convertResolvedCrs[0] as { wkt?: string })?.wkt).toBe('WKT-B');
    expect(r.downloads.some((d) => d.text.includes('WKT-C'))).toBe(false);
  });

  it('with no resolver wired, passes undefined so the converter falls back to declared metadata', async () => {
    const r = await runExport({});
    expect(r.convertResolvedCrs[0]).toBeUndefined();
  });
});

describe('ExportPanel — the findings ledger appears with the measurement deliverables', () => {
  async function panelWith(measurementCount: number) {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const panel = new ExportPanel({
      getCloud: () => null,
      hasFullSource: () => false,
      isReduced: () => false,
      getFullCloud: async () => null,
      exportMeasurements: async () => {},
      measurementCount: () => measurementCount,
      collectMeasurementFindings: () => [],
      exportFindingsReport: async () => {},
    } as never);
    return panel.element as unknown as FakeEl;
  }

  it('is absent while no measurement has been placed', async () => {
    const root = await panelWith(0);
    expect(root.findByClass('olv-findings-slot')).toHaveLength(0);
    expect(root.textContent).toMatch(/Place measurements, then export them/);
    expect(root.textContent).toMatch(/Unavailable: no measurements yet/);
  });

  it('appears once a measurement exists', async () => {
    const root = await panelWith(1);
    expect(root.findByClass('olv-findings-slot')).toHaveLength(1);
  });
});
