/**
 * The Scan quality section on a streamed scan: built from what the streaming
 * source declares and the points it has loaded, with the basis stated, and
 * never a fact the source does not establish.
 */
import { describe, it, expect, vi } from 'vitest';
import { inflateSync } from 'node:zlib';
import { resolveExportDigests } from '../src/export/exportDigests';
import { generateReportPdf, type ReportExportDeps } from '../src/app/reportExport';
import { generateReport, composeReportInputs, type ReportInputs } from '../src/report';
import { scanQualityFromFacts, type ScanQualityFacts } from '../src/report/ReportScanQuality';
import type { Viewer } from '../src/render/Viewer';
import { stubDownloadGlobals } from './helpers/downloadGlobalsStub';

stubDownloadGlobals('blob:streamed-scan-quality-test');

const metreCrs = {
  kind: 'projected', name: 'NAD83 / UTM zone 15N', epsg: 26915,
  linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1,
};

const copc = {
  name: 'remote.copc.laz',
  kind: 'copc' as string,
  dataBounds: () => [0, 0, 0, 30, 20, 5],
  renderOrigin: [0, 0, 0],
  crs: () => null,
  availableColorModes: () => ['rgb', 'intensity', 'elevation', 'classification'],
  sourcePointCount: 5000 as number | null,
  residentPointCount: 1200,
  counts: () => ({ resident: 12, known: 40 }),
} as Record<string, unknown>;

/** Run the real report assembly with a recording engine stub; return what reached the composer. */
async function captured(stream: Record<string, unknown>): Promise<{ scanQualityFacts?: ScanQualityFacts; scanQualityOmitted?: string }> {
  const composeReportInputs = vi.fn((x: unknown) => x);
  const reportStub = {
    normalizeReportTemplateId: (id: string) => id,
    resolveExportDigests,
    DEFAULT_TEMPLATE_ID: 'engineering-inspection',
    getReportTemplate: (id: string) => ({ label: `Template ${id}` }),
    composeReportInputs,
    generateReport: vi.fn(async () => ({ blob: new Blob(['%PDF-1.7']), failedSections: [] })),
  };
  const viewer = {
    streamingCloud: stream,
    annotate: { getAnnotations: () => [] },
    measure: { getMeasurements: () => [], unitSystem: 'metric', unitToMetres: 1 },
  } as unknown as Viewer;
  const deps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewer,
    scans: { activeId: null, activeCloud: () => null },
    crsCurrent: () => metreCrs,
    classScopeStamp: () => '',
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    loadReportEngine: vi.fn(async () => reportStub),
    dropZone: { setError: vi.fn() },
    debug: false,
  } as unknown as ReportExportDeps;
  await generateReportPdf('scan-qa', deps);
  expect(composeReportInputs).toHaveBeenCalledTimes(1);
  return composeReportInputs.mock.calls[0]![0] as { scanQualityFacts?: ScanQualityFacts; scanQualityOmitted?: string };
}

async function renderText(inputs: ReportInputs): Promise<{ text: string; failed: readonly string[] }> {
  const result = await generateReport(inputs);
  const bytes = Buffer.from(await result.blob.arrayBuffer());
  const texts: string[] = [];
  for (const seg of bytes.toString('latin1').split(/stream\r?\n/).slice(1)) {
    const raw = seg.split('endstream')[0];
    let content: string;
    try {
      content = inflateSync(Buffer.from(raw, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    if (!content.includes('BT')) continue;
    for (const m of content.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) texts.push(Buffer.from(m[1], 'hex').toString('latin1'));
  }
  return { text: texts.join('\n'), failed: result.failedSections };
}

const streamedFacts: ScanQualityFacts = {
  crsKnown: true,
  datumKnown: false,
  crsName: 'NAD83 / UTM zone 15N',
  datumName: null,
  hasClassification: true,
  classificationDerived: false,
  attributes: [
    { name: 'RGB colour', present: true },
    { name: 'Intensity', present: true },
    { name: 'Classification', present: true },
    { name: 'GPS time', present: true },
  ],
  streamed: { loadedPoints: 1200, declaredPoints: 5000, colourFromLoadedTiles: false },
};

describe('Scan quality facts on a streamed scan', () => {
  it('builds the facts from the source declarations and the loaded count', async () => {
    const inputs = await captured({ ...copc, hasGpsTime: () => true });
    const f = inputs.scanQualityFacts;
    expect(f).toBeDefined();
    expect(inputs.scanQualityOmitted).toBeUndefined();
    expect(f!.crsKnown).toBe(true);
    expect(f!.crsName).toBe('NAD83 / UTM zone 15N');
    expect(f!.hasClassification).toBe(true);
    // A streamed decode never derives, clears or hand-edits classes.
    expect(f!.classificationDerived).toBe(false);
    expect(f!.classificationCleared).toBeFalsy();
    expect(f!.classificationHandEdited).toBeFalsy();
    expect(f!.attributes).toEqual([
      { name: 'RGB colour', present: true },
      { name: 'Intensity', present: true },
      { name: 'Classification', present: true },
      { name: 'GPS time', present: true },
    ]);
    expect(f!.streamed).toEqual({ loadedPoints: 1200, declaredPoints: 5000, colourFromLoadedTiles: false });
  });

  it('leaves GPS time out when the source cannot say whether it carries it', async () => {
    const f = (await captured(copc)).scanQualityFacts!;
    expect(f.attributes.map((a) => a.name)).not.toContain('GPS time');
  });

  it('lists colour on a tileset only when the loaded tiles carry it, and keeps an unstated total unknown', async () => {
    const tiles = { ...copc, kind: '3dtiles', availableColorModes: () => ['elevation'], sourcePointCount: null, hasGpsTime: () => false };
    const f = (await captured(tiles)).scanQualityFacts!;
    expect(f.attributes.map((a) => a.name)).not.toContain('RGB colour');
    expect(f.attributes).toContainEqual({ name: 'Intensity', present: false });
    expect(f.attributes).toContainEqual({ name: 'Classification', present: false });
    expect(f.streamed).toEqual({ loadedPoints: 1200, declaredPoints: null, colourFromLoadedTiles: true });
    const coloured = (await captured({ ...tiles, availableColorModes: () => ['rgb', 'elevation'] })).scanQualityFacts!;
    expect(coloured.attributes).toContainEqual({ name: 'RGB colour', present: true });
  });
});

describe('Scan quality section text on a streamed scan', () => {
  it('states the basis with loaded and declared counts', () => {
    const q = scanQualityFromFacts(streamedFacts);
    expect(q.basisNote).toContain('1,200 of 5,000 points loaded');
    expect(q.basisNote).toContain('not counted from the loaded points');
  });

  it('says a tileset reads colour from the tiles loaded so far and states no total', () => {
    const q = scanQualityFromFacts({ ...streamedFacts, streamed: { loadedPoints: 1200, declaredPoints: null, colourFromLoadedTiles: true } });
    expect(q.basisNote).toContain('1,200 points loaded; the source states no total');
    expect(q.basisNote).toContain('tiles loaded so far');
  });

  it('does not state the classes as the producer\'s, unchanged, when the source could not read how they arose', () => {
    const q = scanQualityFromFacts(streamedFacts);
    expect(q.classificationNote).not.toContain('carried through unchanged');
    expect(q.classificationNote).toContain('could not be read from the source');
  });

  it('keeps a static scan\'s section as it was', () => {
    const { streamed: _s, ...staticFacts } = streamedFacts;
    const q = scanQualityFromFacts(staticFacts);
    expect(q.basisNote).toBeUndefined();
    expect(q.classificationNote).toBe('Classification supplied by the producer, carried through unchanged.');
  });

  it('prints the section with its basis in the Scan QA PDF', async () => {
    const inputs = composeReportInputs({
      templateId: 'scan-qa',
      title: 'Streamed Scan QA',
      metadata: {
        fileName: 'remote.copc.laz', format: 'COPC', sourcePointCount: 5000,
        width: 30, depth: 20, height: 5, density: 8.3,
        hasRgb: true, hasIntensity: true, hasClassification: true,
        crsName: 'NAD83 / UTM zone 15N', crsUnit: 'metre',
        streamingResident: { points: 1200, nodes: 12, totalNodes: 40 },
      },
      visuals: [], annotations: [], measurements: [], unitSystem: 'metric',
      scanQualityFacts: streamedFacts,
    });
    const { text, failed } = await renderText(inputs);
    const flat = text.replace(/\n/g, ' ');
    expect(failed).toEqual([]);
    expect(flat).toContain('Scan quality');
    expect(flat).toContain('1,200 of 5,000 points loaded');
    expect(flat).toContain('Coordinate reference');
    expect(flat).toContain('GPS time');
    expect(flat).toContain('This report does not establish');
    expect(flat).not.toContain('Left out for a streamed scan');
    expect(flat).not.toContain('Every line below is read off the cloud');
  });
});
