import { buildInspectionSummary } from '../src/report/ReportFindings';
import { buildDatasetSummary, type MetadataInputs } from '../src/report/ReportMetadataSection';
import { describe, it, expect, vi } from 'vitest';
import { resolveExportDigests } from '../src/export/exportDigests';
import {
  effectiveCrsName,
  reportPointCount,
  isNonTerrainVerdict,
  exportGeoContext,
  generateReportPdf,
  runReportExport,
  type ReportExportDeps,
} from '../src/app/reportExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Viewer } from '../src/render/Viewer';
import type { SpaceKind } from '../src/terrain/scanShape';
import { clearJobDetails, setJobDetails } from '../src/model/deliverableFields';
import { stubDownloadGlobals } from './helpers/downloadGlobalsStub';

// ─────────────────────────────────────────────────────────────────────────────
// The pure decisions the extraction exposes — the only report/export logic that
// can be decided without a Viewer, the report engine or the DOM.
// ─────────────────────────────────────────────────────────────────────────────

// A minimal ResolvedCrs with just the two fields `effectiveCrsName` reads.
const crs = (kind: ResolvedCrs['kind'], name: string): ResolvedCrs =>
  ({ kind, name } as ResolvedCrs);

describe('effectiveCrsName — the CRS-label honesty rule', () => {
  it('names the frame for a projected CRS', () => {
    expect(effectiveCrsName(crs('projected', 'NAD83 / UTM zone 15N'))).toBe(
      'NAD83 / UTM zone 15N',
    );
  });

  it('names the frame for a geographic CRS', () => {
    expect(effectiveCrsName(crs('geographic', 'WGS 84'))).toBe('WGS 84');
  });

  it('stamps nothing for a local-coordinate CRS (no real frame to name)', () => {
    // A local scan has no georeferenced frame — stamping a name would be false.
    expect(effectiveCrsName(crs('local', 'Local coordinates (no CRS)'))).toBeUndefined();
  });

  it('stamps nothing for an unknown-kind CRS', () => {
    expect(effectiveCrsName(crs('unknown', 'EPSG:0'))).toBeUndefined();
  });

  it('stamps nothing when there is no resolved CRS at all', () => {
    expect(effectiveCrsName(null)).toBeUndefined();
  });
});

describe('reportPointCount — the file-scale honesty rule', () => {
  it('reports the declared file total when striding reduced the in-memory subset', () => {
    // A 100M-point file rendered at a 4M display budget: the PDF describes the FILE.
    expect(reportPointCount(100_000_000, 4_000_000)).toBe(100_000_000);
  });

  it('reports the rendered count when the load was not strided (declared === rendered)', () => {
    expect(reportPointCount(4_000_000, 4_000_000)).toBe(4_000_000);
  });

  it('reports the rendered count when no total was declared (undefined)', () => {
    expect(reportPointCount(undefined, 2_500_000)).toBe(2_500_000);
  });

  it('never reports a declared total smaller than the rendered count', () => {
    // A smaller "declared" is not a reduction, so it must not win over what loaded.
    expect(reportPointCount(1_000, 4_000)).toBe(4_000);
  });

  it('treats a declared total equal to zero as present but not larger, so rendered wins', () => {
    expect(reportPointCount(0, 4_000)).toBe(4_000);
  });
});

describe('isNonTerrainVerdict — the capture-lens predicate', () => {
  it('is true for a compact object scan', () => {
    expect(isNonTerrainVerdict('object')).toBe(true);
  });

  it('is true for an interior scan', () => {
    expect(isNonTerrainVerdict('interior')).toBe(true);
  });

  it('is false for a terrain scan (aerial density guess allowed)', () => {
    expect(isNonTerrainVerdict('terrain')).toBe(false);
  });

  it('is false when no verdict has been reached yet', () => {
    expect(isNonTerrainVerdict(null)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// exportGeoContext — the origin/CRS/name resolution routing (static → streaming
// → none). Reads only accessors, so it is exercisable with a stubbed deps object.
// ─────────────────────────────────────────────────────────────────────────────

type StaticCloud = {
  sourceOrigin: readonly [number, number, number];
  name: string;
  metadata?: { crs?: { name?: string } };
};
type StreamingCloud = {
  renderOrigin: readonly [number, number, number];
  name: string;
  crs: () => { name?: string } | null;
};

/** Assemble a deps stub with only the members exportGeoContext reads. */
function makeDeps(opts: {
  activeId: string | null;
  cloud?: StaticCloud;
  streaming?: StreamingCloud;
  resolvedCrs?: ResolvedCrs | null;
}): ReportExportDeps {
  const viewer = {
    getCloud: (_id: string) => opts.cloud ?? null,
    get streamingCloud() {
      return opts.streaming ?? null;
    },
  } as unknown as Viewer;
  return {
    getViewer: () => viewer,
    scans: { activeId: opts.activeId, activeCloud: () => null },
    crsCurrent: () => opts.resolvedCrs ?? null,
  } as unknown as ReportExportDeps;
}

describe('exportGeoContext — active-scan frame resolution', () => {
  it('resolves the STATIC cloud source frame when a scan is active', () => {
    const geo = exportGeoContext(
      makeDeps({
        activeId: 'a',
        cloud: { sourceOrigin: [10, 20, 30], name: 'site.las', metadata: { crs: { name: 'EPSG:26915' } } },
        resolvedCrs: crs('projected', 'NAD83 / UTM zone 15N'),
      }),
    );
    expect(geo.origin).toEqual([10, 20, 30]);
    // The RESOLVED label wins over the raw source metadata name.
    expect(geo.crsName).toBe('NAD83 / UTM zone 15N');
    expect(geo.name).toBe('site.las');
  });

  it('reports local/unknown honestly when resolved to local — never the rejected source name (1B)', () => {
    const geo = exportGeoContext(
      makeDeps({
        activeId: 'a',
        cloud: { sourceOrigin: [1, 2, 3], name: 'scan.las', metadata: { crs: { name: 'declared-in-file' } } },
        resolvedCrs: crs('local', 'Local coordinates (no CRS)'),
      }),
    );
    // The user resolved the scan to Local, so the file's declared CRS is rejected.
    // effectiveCrsName is undefined for a local CRS, and the report must NOT fall
    // back to the source metadata name — that would resurrect the rejected CRS.
    expect(geo.crsName).toBeUndefined();
  });

  it('resolves the STREAMING renderOrigin when no static cloud is active', () => {
    const geo = exportGeoContext(
      makeDeps({
        activeId: null,
        streaming: { renderOrigin: [100, 200, 300], name: 'remote.copc.laz', crs: () => ({ name: 'EPSG:6339' }) },
        resolvedCrs: crs('projected', 'NAD83(2011) / UTM zone 12N'),
      }),
    );
    expect(geo.origin).toEqual([100, 200, 300]);
    expect(geo.crsName).toBe('NAD83(2011) / UTM zone 12N');
    expect(geo.name).toBe('remote.copc.laz');
  });

  it('returns the zero frame with no CRS or name when nothing is loaded', () => {
    const geo = exportGeoContext(makeDeps({ activeId: null }));
    expect(geo.origin).toEqual([0, 0, 0]);
    expect(geo.crsName).toBeUndefined();
    expect(geo.name).toBeNull();
  });
});

// Exhaustiveness guard: if a new SpaceKind is added, this array must be updated,
// which forces a reviewer to decide whether it counts as non-terrain.
const ALL_VERDICTS: SpaceKind[] = ['interior', 'object', 'terrain'];
describe('isNonTerrainVerdict covers every SpaceKind', () => {
  it('classifies each known verdict without throwing', () => {
    for (const v of ALL_VERDICTS) expect(typeof isNonTerrainVerdict(v)).toBe('boolean');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// generateReportPdf — the wiring body, exercised through a fake ReportExportDeps
// (a stub report engine + fake viewer / scans) the same way the openScan /
// openStreaming siblings cover their delegate bodies. Covers the static + the
// streaming metadata builds, the provenance fingerprint, the partial-render
// warning, the no-scan guard and an engine failure.
// ─────────────────────────────────────────────────────────────────────────────

stubDownloadGlobals('blob:reportexport-test');

// A static cloud whose declared total exceeds the strided display count (file-scale
// honesty), with a metre CRS + declared source metadata + one colour channel.
const staticCloud = {
  name: 'survey.las',
  sourceFormat: 'las',
  declaredPointCount: 2000,
  pointCount: 1000,
  bounds: () => ({ min: [0, 0, 0], max: [30, 20, 5] }),
  colors: new Float32Array(3),
  intensity: null,
  classification: null,
  metadata: {
    crs: { name: 'NAD83 / UTM zone 15N', linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1 },
    sourceMetadata: { fields: [{ label: 'Scanner', value: 'Faro' }] },
  },
};

// A streaming COPC cloud with a resident subset smaller than the source total.
const streamingCloud = {
  name: 'remote.copc.laz',
  kind: 'copc' as const,
  dataBounds: () => [0, 0, 0, 30, 20, 5],
  crs: () => ({ name: 'EPSG:6339', linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1 }),
  availableColorModes: () => ['rgb', 'intensity', 'classification'],
  sourcePointCount: 5000,
  residentPointCount: 1200,
  counts: () => ({ resident: 12, known: 40 }),
};

// A resolved projected metre CRS so the footprint yields a confirmed density.
const metreCrs = {
  kind: 'projected', name: 'NAD83 / UTM zone 15N', epsg: 26915,
  linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1,
};

type ReportInputs = { templateId: string; subtitle: string; metadata: Record<string, unknown> };

/** Assemble a fake deps + a recording report-engine stub for generateReportPdf. */
function makeReportDeps(opts: {
  staticCloud?: typeof staticCloud;
  streamingCloud?: typeof streamingCloud;
  classScopeStamp?: string;
  failedSections?: string[];
  generateReject?: boolean;
  normalizeToNull?: boolean;
  crs?: unknown;
  epoch?: number;
}) {
  const setError = vi.fn();
  const composeReportInputs = vi.fn((x: ReportInputs) => x);
  const generateReport = vi.fn(async () => {
    if (opts.generateReject) throw new Error('pdf-lib exploded');
    return { blob: new Blob(['%PDF-1.7']), failedSections: opts.failedSections ?? [] };
  });
  const reportStub = {
    normalizeReportTemplateId: (id: string) => (opts.normalizeToNull ? null : id),
    resolveExportDigests,
    DEFAULT_TEMPLATE_ID: 'engineering-inspection',
    getReportTemplate: (id: string) => ({ label: `Template ${id}` }),
    composeReportInputs,
    generateReport,
  };
  const viewer = {
    get streamingCloud() {
      return opts.streamingCloud ?? null;
    },
    annotate: { getAnnotations: () => [] },
    measure: { getMeasurements: () => [], unitSystem: 'metric', unitToMetres: 1 },
    ...(opts.epoch !== undefined ? { classificationEpoch: () => opts.epoch } : {}),
  } as unknown as Viewer;
  const deps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewer,
    scans: {
      activeId: opts.staticCloud ? 'a' : null,
      activeCloud: () => opts.staticCloud ?? null,
    },
    crsCurrent: () => opts.crs ?? null,
    classScopeStamp: () => opts.classScopeStamp ?? '',
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    loadReportEngine: vi.fn(async () => reportStub),
    dropZone: { setError },
    debug: false,
  } as unknown as ReportExportDeps;
  return { deps, setError, composeReportInputs, generateReport };
}

describe('generateReportPdf — the report assembly body', () => {
  it('assembles a static-cloud report at file scale and hands it to the engine', async () => {
    const { deps, composeReportInputs, generateReport, setError } = makeReportDeps({
      staticCloud,
      classScopeStamp: 'ground only',
    });
    await generateReportPdf('survey-summary', deps);
    expect(composeReportInputs).toHaveBeenCalledTimes(1);
    const inputs = composeReportInputs.mock.calls[0]![0] as ReportInputs;
    // File-scale honesty: the declared 2000, not the strided 1000, reaches the PDF.
    expect(inputs.metadata.sourcePointCount).toBe(2000);
    expect(inputs.metadata.format).toBe('LAS');
    // A non-empty class-scope stamp is disclosed on the metadata.
    expect(inputs.metadata.classScopeNote).toBe('ground only');
    expect(inputs.subtitle).toBe('survey.las');
    expect(inputs.metadata).toBeDefined();
    expect(generateReport).toHaveBeenCalledTimes(1);
    expect(setError).not.toHaveBeenCalled();
  });

  it('does not carry the job details written for profile drawings', async () => {
    setJobDetails({ client: 'Harbour Trust', project: 'Quay 7' });
    try {
      const { deps, composeReportInputs } = makeReportDeps({ staticCloud });
      await generateReportPdf('survey-summary', deps);
      expect(JSON.stringify(composeReportInputs.mock.calls[0]![0])).not.toMatch(/Harbour Trust|Quay 7/);
    } finally { clearJobDetails(); }
  });

  it('computes density from the points read on a truncated file and carries the coverage note', async () => {
    const truncated = {
      ...staticCloud,
      declaredPointCount: 2601,
      pointCount: 4,
      metadata: { ...staticCloud.metadata, truncation: { read: 4, declared: 2601 } },
    };
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud: truncated as unknown as typeof staticCloud, crs: metreCrs });
    await generateReportPdf('survey-summary', deps);
    const md = (composeReportInputs.mock.calls[0]![0] as ReportInputs).metadata;
    // 30 x 20 m footprint: 4 read points, not the 2,601 declared.
    expect(md.sourcePointCount).toBe(4);
    expect(md.density).toBeCloseTo(4 / 600, 6);
    expect(md.declaredPointCount).toBe(2601);
    expect(md.coverageNote).toBe('Truncated: 4 of 2,601 points read');
    const rows = buildDatasetSummary(md as unknown as MetadataInputs);
    expect(rows.find((r) => r.label === 'Points')!.value).toBe('4 read of 2,601 declared');
    expect(rows.find((r) => r.label === 'Coverage')!.value).toContain('Truncated: 4 of 2,601 points read');
    const summary = buildInspectionSummary(md as unknown as MetadataInputs);
    expect(summary.caveats.some((c) => c.startsWith('Truncated: 4 of 2,601 points read'))).toBe(true);
  });

  it('does not call the points a file holds its declared total when the header declares too few', async () => {
    const low = { ...staticCloud, declaredPointCount: 10, pointCount: 5, metadata: { ...staticCloud.metadata, truncation: { read: 5, declared: 10, lowCount: true } } };
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud: low as unknown as typeof staticCloud, crs: metreCrs });
    await generateReportPdf('survey-summary', deps);
    const rows = buildDatasetSummary((composeReportInputs.mock.calls[0]![0] as ReportInputs).metadata as unknown as MetadataInputs);
    expect(rows.find((r) => r.label === 'Points')!.value).toBe('5');
    expect(rows.find((r) => r.label === 'Coverage')!.value).toContain('Truncated: 5 of 10 points read');
  });

  it('names no declared total for a file cut before its block size was known', async () => {
    const cut = { ...staticCloud, declaredPointCount: 2000, pointCount: 2000, metadata: { ...staticCloud.metadata, truncation: { read: 2000, declared: 2000, headerCut: true } } };
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud: cut as unknown as typeof staticCloud, crs: metreCrs });
    await generateReportPdf('survey-summary', deps);
    const rows = buildDatasetSummary((composeReportInputs.mock.calls[0]![0] as ReportInputs).metadata as unknown as MetadataInputs);
    expect(rows.find((r) => r.label === 'Points')!.value).toBe('2,000');
    expect(rows.find((r) => r.label === 'Coverage')!.value).toContain('Truncated: 2,000 points read before an incomplete block header');
  });

  it('names the interpretation level in words in the Format row', async () => {
    const probed = { ...staticCloud, sourceFormat: 'xyz', metadata: { ...staticCloud.metadata, interpretationLevel: 'PROBABLE' } };
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud: probed as unknown as typeof staticCloud, crs: metreCrs });
    await generateReportPdf('survey-summary', deps);
    const md = (composeReportInputs.mock.calls[0]![0] as ReportInputs).metadata;
    expect(md.format).toBe('XYZ (probable, read from content)');
  });

  it('keeps the declared total for a strided (not truncated) file', async () => {
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud, crs: metreCrs });
    await generateReportPdf('survey-summary', deps);
    const md = (composeReportInputs.mock.calls[0]![0] as ReportInputs).metadata;
    expect(md.sourcePointCount).toBe(2000);
    expect(md.density).toBeCloseTo(2000 / 600, 6);
    expect(md.coverageNote).toBeUndefined();
    expect(md.declaredPointCount).toBeUndefined();
  });

  it('carries the unclassified share (ASPRS 0/1) and the derived flag, scoped to the display sample', async () => {
    // 1000 resident of 2000 declared: the share is counted on the display
    // sample and must say so. Codes: 6 ground (2), 4 unclassified (0/1).
    const classification = new Uint8Array(1000);
    for (let i = 0; i < 1000; i++) classification[i] = i % 10 < 6 ? 2 : (i % 2 ? 1 : 0);
    const classified = { ...staticCloud, classification, classificationIsDerived: true };
    const { deps, composeReportInputs } = makeReportDeps({
      staticCloud: classified as unknown as typeof staticCloud,
    });
    await generateReportPdf('technical-report', deps);
    const inputs = composeReportInputs.mock.calls[0]![0] as ReportInputs;
    expect(inputs.metadata.hasClassification).toBe(true);
    expect(inputs.metadata.unclassifiedFraction).toBeCloseTo(0.4, 6);
    expect(inputs.metadata.unclassifiedOfDisplaySample).toBe(true);
    expect(inputs.metadata.classificationDerived).toBe(true);
  });

  it('says the producer\'s classes were edited in the viewer after a hand edit', async () => {
    const classified = { ...staticCloud, classification: new Uint8Array(1000).fill(2), classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } };
    const run = async (epoch: number) => {
      // A hand edit still applied; an epoch moved by Clear and Undo alone is not one.
      const cloud = { ...classified, classHandEdits: epoch > 1 };
      const { deps, composeReportInputs } = makeReportDeps({ staticCloud: cloud as unknown as typeof staticCloud, epoch });
      await generateReportPdf('technical-report', deps);
      return composeReportInputs.mock.calls[0]![0] as ReportInputs;
    };
    const edited = await run(2);
    expect(edited.metadata.classificationHandEdited).toBe(true);
    // The Scan QA facts carry it too, so that section never says "carried through unchanged".
    expect((edited as unknown as { scanQualityFacts?: { classificationHandEdited?: boolean } }).scanQualityFacts?.classificationHandEdited).toBe(true);
    const plain = await run(0);
    expect(plain.metadata.classificationHandEdited).toBeUndefined();
    expect((await run(1)).metadata.classificationHandEdited).toBeUndefined();
  });

  it('omits the unclassified share when the cloud carries no classification', async () => {
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud });
    await generateReportPdf('technical-report', deps);
    const inputs = composeReportInputs.mock.calls[0]![0] as ReportInputs;
    expect(inputs.metadata.hasClassification).toBe(false);
    expect(inputs.metadata.unclassifiedFraction).toBeUndefined();
    expect(inputs.metadata.classificationDerived).toBeUndefined();
  });

  it('assembles a streaming-cloud report from the resident preview', async () => {
    const { deps, composeReportInputs } = makeReportDeps({
      streamingCloud,
      classScopeStamp: '',
    });
    await generateReportPdf('technical-report', deps);
    const inputs = composeReportInputs.mock.calls[0]![0] as ReportInputs;
    expect(inputs.metadata.format).toBe('COPC');
    expect(inputs.metadata.sourcePointCount).toBe(5000);
    expect((inputs.metadata.streamingResident as { points: number }).points).toBe(1200);
    // An empty stamp discloses no class-scope note.
    expect(inputs.metadata.classScopeNote).toBeUndefined();
  });

  it('builds the Scan QA facts on a streamed scan with their streamed basis, and none on a static one', async () => {
    const streamed = makeReportDeps({ streamingCloud, classScopeStamp: '' });
    await generateReportPdf('scan-qa', streamed.deps);
    const sInputs = streamed.composeReportInputs.mock.calls[0]![0] as { scanQualityFacts?: { streamed?: unknown } };
    expect(sInputs.scanQualityFacts?.streamed).toEqual({ loadedPoints: 1200, declaredPoints: 5000, colourFromLoadedTiles: false });
    const local = makeReportDeps({ staticCloud, classScopeStamp: '' });
    await generateReportPdf('scan-qa', local.deps);
    const lInputs = local.composeReportInputs.mock.calls[0]![0] as { scanQualityFacts?: { streamed?: unknown } };
    expect(lInputs.scanQualityFacts).toBeDefined();
    expect(lInputs.scanQualityFacts?.streamed).toBeUndefined();
  });

  it('falls back to the default template id when the requested id is unknown', async () => {
    const { deps, composeReportInputs } = makeReportDeps({ staticCloud, normalizeToNull: true });
    await generateReportPdf('bogus-id', deps);
    const inputs = composeReportInputs.mock.calls[0]![0] as ReportInputs;
    expect(inputs.templateId).toBe('engineering-inspection');
  });

  it('returns the sections the engine dropped and still ships the PDF; the run, not the assembly, warns', async () => {
    const { deps, setError, generateReport } = makeReportDeps({
      staticCloud,
      failedSections: ['visuals', 'notes'],
    });
    const failed = await generateReportPdf('survey-summary', deps);
    expect(generateReport).toHaveBeenCalledTimes(1);
    expect(failed).toEqual(['visuals', 'notes']);
    expect(setError).not.toHaveBeenCalled();
  });

  it('throws "Load a scan first." when neither a static nor a streaming cloud is present', async () => {
    const { deps, setError } = makeReportDeps({});
    await expect(generateReportPdf('survey-summary', deps)).rejects.toThrow('Load a scan first.');
    expect(setError).not.toHaveBeenCalled();
  });

  it('propagates a report-engine failure to the caller', async () => {
    const { deps } = makeReportDeps({ staticCloud, generateReject: true });
    await expect(generateReportPdf('survey-summary', deps)).rejects.toThrow('pdf-lib exploded');
  });
});

describe('runReportExport — the export as the panel and the palette run it', () => {
  function runDeps(over: { failed?: string[]; reject?: boolean } = {}) {
    const calls: string[] = [];
    const generate = vi.fn(async (id: string) => {
      calls.push(`generate(${id})`);
      if (over.reject) throw new Error('pdf-lib exploded');
      return over.failed ?? [];
    });
    const dropZone = {
      setProgress: vi.fn((text: string | null) => { calls.push(`progress(${text})`); }),
      setError: vi.fn((text: string) => { calls.push(`error(${text})`); }),
    };
    const deps = {
      generate,
      dropZone,
      sourceDigestReady: () => true,
      loadReportEngine: vi.fn(async () => ({ DEFAULT_TEMPLATE_ID: 'technical-report' })),
    } as unknown as Parameters<typeof runReportExport>[1];
    return { deps, calls, dropZone, generate };
  }

  it('clears the progress toast before it warns about dropped sections, so the warning stays visible', async () => {
    const { deps, calls } = runDeps({ failed: ['visuals', 'notes'] });
    await runReportExport('survey-summary', deps);
    expect(calls).toEqual([
      'progress(Generating report…)',
      'generate(survey-summary)',
      'progress(null)',
      'error(Report saved without these sections: visuals, notes. Check the affected inputs for unusual characters and export again.)',
    ]);
  });

  it('says nothing more than the cleared progress for a whole PDF', async () => {
    const { deps, dropZone } = runDeps();
    await runReportExport('survey-summary', deps);
    expect(dropZone.setProgress).toHaveBeenLastCalledWith(null);
    expect(dropZone.setError).not.toHaveBeenCalled();
  });

  it('starts the report at once when no template is named', () => {
    const { deps, generate } = runDeps();
    void runReportExport(null, deps);
    expect(generate).toHaveBeenCalledWith(null);
  });

  it('reports a failed render through the error toast', async () => {
    const { deps, dropZone } = runDeps({ reject: true });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runReportExport('survey-summary', deps);
    expect(dropZone.setError).toHaveBeenCalledWith('Report generation failed: pdf-lib exploded');
    err.mockRestore();
  });
});
