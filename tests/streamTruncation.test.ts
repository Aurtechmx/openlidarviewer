/**
 * A file streamed from its tile store carries what its header says against
 * what it holds, as the file loaded whole does: the points read, the points
 * declared or held, and which of the two is short. The store keeps it, so a
 * store opened again says the same.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { activeScanBasisOf } from '../src/app/measurementScanHooks';
import { exportGeoContext, generateReportPdf, type ReportExportDeps } from '../src/app/reportExport';
import { lasToLaz } from '../src/convert/lazWrite';
import { resolveExportDigests } from '../src/export/exportDigests';
import { buildExportHealth, buildScanStory, storyCoverageFields } from '../src/intelligence/scanStory';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { OlvTileSource, PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import { buildPreviewSample } from '../src/io/heavy/previewSampler';
import { buildTileStoreFromLas, buildTileStoreFromLaz, openTileStore } from '../src/io/heavy/tileStoreBuilder';
import { loadLas } from '../src/io/loadLas';
import { truncationOf } from '../src/io/truncation';
import { lightProvenance, lightProvenanceLine } from '../src/export/lightProvenance';
import { buildProfileProvenance, describeProfileProvenance } from '../src/render/measure/profileProvenance';
import { createProfileSectionSeam } from '../src/render/measure/profileSectionSeam';
import { buildProfileCsv } from '../src/render/measure/profileSummary';
import { buildDatasetSummary, type MetadataInputs } from '../src/report/ReportMetadataSection';
import { stubDownloadGlobals } from './helpers/downloadGlobalsStub';
import { buildLas } from './helpers/rawLas';
import { memorySpill } from './support/tileStoreFile';

stubDownloadGlobals('blob:stream-truncation-test');

type Kind = 'las' | 'laz';

/** A LAS 1.2 of `held` points whose header declares `declared`. */
function lasOf(held: number, declared: number): Uint8Array {
  const u = buildLas({ version: '1.2', pdrf: 0, points: Array.from({ length: held }, () => ({ cls: 2 })) });
  new DataView(u.buffer).setUint32(107, declared, true);
  return u;
}

/** A LAZ 1.4 of `held` points in chunks of 200 whose header declares `declared`. */
function lazOf(held: number, declared: number): Uint8Array {
  const u = lasToLaz(buildLas({ version: '1.4', pdrf: 6, points: Array.from({ length: held }, () => ({ cls: 2 })) }), 200).slice();
  new DataView(u.buffer).setBigUint64(247, BigInt(declared), true);
  return u;
}

/** The source over a store built from `bytes`, and over the same store opened again from its two files. */
async function opened(bytes: Uint8Array, kind: Kind): Promise<readonly OlvTileSource[]> {
  const spill = memorySpill();
  const build = kind === 'las' ? buildTileStoreFromLas : buildTileStoreFromLaz;
  const built = await build(new ArrayBufferRangeSource(bytes.slice().buffer), spill);
  const source = (store: ReturnType<typeof openTileStore>): OlvTileSource => new OlvTileSource({ id: 'disk', name: `a.${kind}`, store, tiles: built.tiles });
  return [source(built.reader), source(openTileStore(built.manifestJson, built.hierarchy))];
}

/** Put the first `nodes` nodes on screen, or all of them. */
function show(source: OlvTileSource, nodes = Infinity): void {
  source.octree.store.all().slice(0, nodes).forEach((n) => source.octree.store.setState(n, 'resident', n.record.pointCount));
}

const basisOf = (key: object, streamed: boolean): string | undefined => activeScanBasisOf({ key, streamed }, 0)?.pointBasis;

const geoOf = (source: OlvTileSource) => exportGeoContext({
  getViewer: () => ({ streamingCloud: source, getCloud: () => null }), scans: { activeId: null, activeCloud: () => null }, crsCurrent: () => null,
} as unknown as ReportExportDeps).interpretation;

const CASES: readonly (readonly [string, Kind, Uint8Array])[] = [
  ['a LAS whose header declares too few points', 'las', lasOf(300, 100)],
  ['a LAZ whose header declares too few points', 'laz', lazOf(300, 250)],
  ['a LAS cut short', 'las', lasOf(200, 300)],
];

describe('a stream of a file that was not read whole', () => {
  it.each(CASES)('carries the truncation of the loaded file, also from a store opened again: %s', async (_what, kind, bytes) => {
    const loaded = truncationOf(await loadLas(bytes.slice().buffer, kind, `a.${kind}`));
    expect(loaded).not.toBeNull();
    for (const source of await opened(bytes, kind)) expect(source.truncation).toEqual(loaded);
  });

  it.each(CASES)('names the truncated file in the point basis of a measurement export: %s', async (_what, kind, bytes) => {
    const loaded = await loadLas(bytes.slice().buffer, kind, `a.${kind}`);
    for (const source of await opened(bytes, kind)) {
      show(source);
      expect(source.residentPointCount).toBe(source.sourcePointCount);
      expect(basisOf(source, true)).toBe(basisOf(loaded, false));
      expect(basisOf(source, true)).toMatch(/^Point basis: truncated file \(/);
    }
  });

  it('names both facts while a part of the truncated file is on screen', async () => {
    const [source] = await opened(lasOf(3000, 1000), 'las');
    const first = source!.octree.store.all()[0]!;
    source!.octree.store.setState(first, 'resident', 40);
    expect(basisOf(source!, true)).toBe('Point basis: truncated file, display sample (40 held of 1,000 read of 3,000 points)');
  });
});

describe('the other texts about a stream', () => {
  const reportOf = async (source: OlvTileSource): Promise<MetadataInputs> => {
    let metadata: MetadataInputs | null = null;
    await generateReportPdf('survey-summary', {
      viewerReady: Promise.resolve(),
      getViewer: () => ({ streamingCloud: source, getCloud: () => null, annotate: { getAnnotations: () => [] }, measure: { getMeasurements: () => [], unitSystem: 'metric', unitToMetres: 1 } }),
      scans: { activeId: null, activeCloud: () => null },
      crsCurrent: () => null,
      classScopeStamp: () => '',
      baseName: (n: string) => n,
      loadReportEngine: () => Promise.resolve({
        normalizeReportTemplateId: (id: string) => id, resolveExportDigests, DEFAULT_TEMPLATE_ID: 'survey-summary', getReportTemplate: () => ({ label: 'Report' }),
        composeReportInputs: (x: { metadata: MetadataInputs }) => { metadata = x.metadata; return x; },
        generateReport: () => Promise.resolve({ blob: new Blob(['%PDF-1.7']), failedSections: [] }),
      }),
      dropZone: { setError: (e: unknown) => { throw e instanceof Error ? e : new Error(String(e)); } },
      debug: false,
    } as unknown as ReportExportDeps);
    return metadata!;
  };
  const row = (rows: readonly { readonly label: string; readonly value: string }[], label: string): string | undefined => rows.find((r) => r.label === label)?.value;

  it('the report names the points read, and a declared total only when the header declares it', async () => {
    const [low] = await opened(lasOf(300, 100), 'las'), [cut] = await opened(lasOf(200, 300), 'las'), [whole] = await opened(lasOf(300, 300), 'las');
    const lowRows = buildDatasetSummary(await reportOf(low!)), cutRows = buildDatasetSummary(await reportOf(cut!)), wholeRows = buildDatasetSummary(await reportOf(whole!));
    expect(row(lowRows, 'Points')).toBe('100');
    expect(row(lowRows, 'Coverage')).toContain('Truncated: 100 of 300 points read');
    expect(row(cutRows, 'Points')).toBe('200 read of 300 declared');
    expect(row(cutRows, 'Coverage')).toContain('Truncated: 200 of 300 points read');
    expect(row(wholeRows, 'Points')).toBe('300');
    expect(row(wholeRows, 'Coverage')).toBeUndefined();
  });

  it('the report of a preview sample names the truncated file and counts the sample as the sample', async () => {
    const bytes = lasOf(60_000, 80_000);
    const sample = (await buildPreviewSample(new ArrayBufferRangeSource(bytes.slice().buffer), { format: 'las', offsetToPointData: 227 }, { targetPoints: 5_000 }))!;
    const preview = new PreviewCloudSource({ id: 'p', name: 'a.las', sample });
    const rows = buildDatasetSummary(await reportOf(preview as unknown as OlvTileSource));
    expect(row(rows, 'Points')).toBe(sample.pointCount.toLocaleString('en-US'));
    expect(row(rows, 'Coverage')).toContain('Truncated: 60,000 of 80,000 points read');
  });

  it('the record of a product carries the note', async () => {
    const [low] = await opened(lasOf(300, 100), 'las'), [whole] = await opened(lasOf(300, 300), 'las');
    expect(geoOf(low!)).toMatchObject({ dataBasis: 'resident-only', coverageNote: 'Truncated: 100 of 300 points read' });
    expect(geoOf(whole!)).not.toHaveProperty('coverageNote');
  });

  it('the export review does not call a fully loaded stream of it the full cloud', async () => {
    const [low] = await opened(lasOf(300, 100), 'las'), [whole] = await opened(lasOf(300, 300), 'las');
    for (const s of [low!, whole!]) show(s);
    const scope = (s: OlvTileSource) => row(buildExportHealth(storyCoverageFields('resident-only', null, s)).rows, 'Scan scope');
    expect(scope(low!)).toBe('Truncated file');
    expect(scope(whole!)).toBe('Full cloud');
    // The export of its points is refused, so the item does not speak of points written.
    expect(buildExportHealth(storyCoverageFields('resident-only', null, low!)).blockers)
      .toEqual(['Truncated file: figures describe the points read, and no points can be exported at full resolution.']);
    // While a part of the stream is on screen, that is what it says.
    const [part] = await opened(lasOf(300, 100), 'las');
    expect(buildExportHealth(storyCoverageFields('resident-only', null, part!))).toEqual(buildExportHealth({ coverageMode: 'resident-only' }));
    expect(buildScanStory(storyCoverageFields('resident-only', null, part!))).toEqual(buildScanStory({ coverageMode: 'resident-only' }));
  });

  it('the export review does not call a clipped read of it the full file', async () => {
    const [low] = await opened(lasOf(300, 100), 'las'), [cut] = await opened(lasOf(200, 300), 'las'), [whole] = await opened(lasOf(300, 300), 'las');
    // A part of the stream is on screen, and the point export reads the file inside a clip box.
    const scope = (s: OlvTileSource) => row(buildExportHealth({ ...storyCoverageFields('resident-only', null, s), pointExportFullRead: true }).rows, 'Scan scope');
    expect(scope(low!)).toBe('Resident preview');
    expect(scope(cut!)).toBe('Resident preview');
    expect(scope(whole!)).toBe('Full file, clipped');
  });
});

describe('a profile on a stream', () => {
  const seriesOf = (source: OlvTileSource) => {
    const seam = createProfileSectionSeam({
      layers: () => [],
      residentNodes: () => [{ key: '0-0-0-0', positions: new Float32Array([2, 0, 5, 4, 0, 6]), channels: null }],
      streamingMayCombine: () => true,
      worldUp: () => [0, 0, 1],
      streamingCoverage: () => ({ knownNodeCount: 1, residentNodeCount: 1, hierarchyComplete: true }),
      streamingTruncation: () => source.truncation,
    });
    return seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!;
  };
  const recordOf = (source: OlvTileSource) => buildProfileProvenance({ ...seriesOf(source).provenanceInput!, capturedAt: '2026-01-01T00:00:00.000Z' });

  it.each(CASES)('names the truncated file in the series, the CSV and the record: %s', async (_what, kind, bytes) => {
    const cut = truncationOf(await loadLas(bytes.slice().buffer, kind, `a.${kind}`))!;
    const said = `Truncated: ${cut.read} of ${cut.declared} points read`;
    for (const source of await opened(bytes, kind)) {
      const series = seriesOf(source);
      expect(series.coverageNote).toBe(said);
      expect(buildProfileCsv(series.samples, 'metric', 'orthometric', series.coverageNote)).toContain(`# ${said}. Profile sampled from the points read.`);
      const record = recordOf(source);
      expect(record.complete).toBe(false);
      expect(record.sources[0]).toMatchObject({ streaming: true, truncation: { read: cut.read, declared: cut.declared } });
      expect(describeProfileProvenance(record)).toMatch(/^Resident snapshot, incomplete read/);
    }
  });

  it('says nothing of the kind for a whole file', async () => {
    const [whole] = await opened(lasOf(300, 300), 'las');
    expect(seriesOf(whole!)).not.toHaveProperty('coverageNote');
    expect(recordOf(whole!).sources[0]).not.toHaveProperty('truncation');
    expect(describeProfileProvenance(recordOf(whole!))).toMatch(/^Resident snapshot, complete read/);
  });

  it('says nothing in a profile that reads a loaded scan and no point of the stream', async () => {
    const [low] = await opened(lasOf(300, 100), 'las');
    const seam = createProfileSectionSeam({
      layers: () => [{ id: 'loaded', mesh: { visible: true }, positions: new Float32Array([2, 0, 5, 4, 0, 6]), channels: null, bounds: null }],
      residentNodes: () => [{ key: '0-0-0-0', positions: new Float32Array([3, 0, 7]), channels: null }],
      streamingMayCombine: () => false,
      worldUp: () => [0, 0, 1],
      streamingCoverage: () => null,
      streamingTruncation: () => low!.truncation,
    });
    const series = seam.sampleSeries([0, 0, 0], [10, 0, 0], { corridorWidth: 1 })!;
    expect(series.provenanceInput!.sources.map((s) => s.streaming === true)).toEqual([false]);
    expect(series).not.toHaveProperty('coverageNote');
  });

  it('the viewer hands the seam the truncation of the stream on screen', () => {
    const viewer = readFileSync(new URL('../src/render/Viewer.ts', import.meta.url), 'utf8');
    expect(viewer).toContain('streamingTruncation: () => this._streaming?.cloud.truncation ?? null,');
  });
});

describe('the one-line provenance of a KML file', () => {
  it('names the truncated file, streamed or loaded', async () => {
    const [low] = await opened(lasOf(300, 100), 'las'), [whole] = await opened(lasOf(300, 300), 'las');
    const line = (source: OlvTileSource): string => lightProvenanceLine(lightProvenance({ generatedAt: '2026-01-01T00:00:00.000Z', source: 'a.las', crsName: null, crs: null, digests: null, interpretation: geoOf(source) }));
    expect(line(low!)).toContain('; data basis resident-only (Truncated: 100 of 300 points read).');
    expect(line(whole!)).toContain('; data basis resident-only.');
  });
});

describe('a stream of a whole file', () => {
  it.each([['las', lasOf(300, 300)], ['laz', lazOf(300, 300)]] as const)('carries no truncation and keeps its point basis: %s', async (kind, bytes) => {
    for (const source of await opened(bytes, kind)) {
      expect(source.truncation).toBeNull();
      source.octree.store.setState(source.octree.store.all()[0]!, 'resident', 40);
      expect(basisOf(source, true)).toBe('Point basis: display sample (40 of 300 points)');
      show(source);
      expect(basisOf(source, true)).toBe('Point basis: full file (300 points)');
    }
  });
});

describe('the truncation in the manifest of a store', () => {
  const manifestOf = async (bytes: Uint8Array): Promise<{ manifest: Record<string, unknown>; hierarchy: string }> => {
    const built = await buildTileStoreFromLas(new ArrayBufferRangeSource(bytes.slice().buffer), memorySpill());
    return { manifest: JSON.parse(built.manifestJson) as Record<string, unknown>, hierarchy: built.hierarchy };
  };

  it('is written only for a header that declares too few points', async () => {
    expect((await manifestOf(lasOf(300, 300))).manifest).not.toHaveProperty('truncation');
    expect((await manifestOf(lasOf(200, 300))).manifest).not.toHaveProperty('truncation');
    expect((await manifestOf(lasOf(300, 100))).manifest.truncation).toEqual({ read: 100, declared: 300, lowCount: true });
  });

  it('may be absent, and a value that is not a truncation is refused', async () => {
    const { manifest, hierarchy } = await manifestOf(lasOf(300, 100));
    const open = (truncation: unknown): unknown => openTileStore(JSON.stringify({ ...manifest, truncation }), hierarchy).manifest.truncation;
    expect(open(undefined)).toBeUndefined();
    for (const bad of [null, 'cut', {}, { read: 100 }, { read: 300, declared: 300 }, { read: -1, declared: 5 }, { read: 1, declared: 5, lowCount: 'yes' }, { read: 90, declared: 300 }]) {
      expect(() => open(bad), JSON.stringify(bad)).toThrow('truncation');
    }
  });
});
