/**
 * DEM (ZIP) names the source digest of the scan or scans the run read, as the
 * Complete (ZIP) does. The DEM export writes from a copy of the held result in
 * the selected contour style; that copy keeps the run's recorded inputs, so a
 * run on a scan other than the active one gives that scan's SHA-256, and a run
 * over two scans gives the combined-sources note with no digest marked verified.
 */
import { SIMPLIFIED_LESS_WARNING } from '../src/terrain/contour/contourShapeStyle';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { computeTerrainCore, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { contoursFromCore, registerCoreInputs } from '../src/terrain/contour/terrainCoreCache';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { bindSource, type SourceCredit } from '../src/model/sourceCredit';
import { analysisSourceDigest, MULTIPLE_SOURCES_NOTE } from '../src/export/exportDigests';
import { terrainExportDigests } from '../src/export/terrainExportDigests';
import { buildContourDeliverableFromResult } from '../src/terrain/export/contourDeliverableBuild';
import { validatedDecision } from './helpers/exportDecisions';
import { extractEntry, jsonOf, textOf } from './helpers/zipReader';

const hoisted = vi.hoisted(() => ({ downloads: [] as Blob[] }));
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => { hoisted.downloads.push(blob); }, downloadBytes: () => {} }));

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.downloads.length = 0; });

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const WEST_SHA = sha('west scan bytes');
const EAST_SHA = sha('east scan bytes');

/** A 30 m square hill tile starting at `x0`. */
function tile(x0: number): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 30; x++) for (let y = 0; y < 30; y++) pts.push(x0 + x, y, 6 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 200));
  return new Float32Array(pts);
}

const credit = (name: string): SourceCredit => ({
  requiredCredit: `${name} survey credit`, provider: name, survey: `${name} survey`, tile: null, period: null,
  source: `https://example.org/${name}.las`, terms: 'Open terms', termsUrl: null,
});

// Two loaded scans side by side. East is the active scan in every case below.
const west = { pos: tile(0), layer: {} };
const east = { pos: tile(30), layer: {} };
rememberCloudFile(west.layer, new File(['west scan bytes'], 'west.las'), west.pos);
rememberCloudFile(east.layer, new File(['east scan bytes'], 'east.las'), east.pos);
bindSource(west.layer, null, [credit('West')]);
bindSource(east.layer, null, [credit('East')]);

const host = {
  getActiveScanId: () => 'east',
  getFeatureCloud: (id: string) => (id === 'east' ? east.layer : id === 'west' ? west.layer : null) as never,
  getExportBasename: () => 'west',
  getMapContext: () => ({ worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' as const, crs: null }),
};

/** The result a terrain run lands after reading `scans`, its inputs recorded as the runner records them. */
function runOver(scans: ReadonlyArray<typeof west>): AnalyseContoursResult {
  const total = scans.reduce((n, s) => n + s.pos.length / 3, 0);
  const sample = sampleStridedTerrain(scans.map((s) => ({ pos: s.pos, source: s.layer })), [], total, 1e6, false)!;
  const core = registerCoreInputs(computeTerrainCore(sample.positions, { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 }), sample.positions);
  return contoursFromCore(core, { intervalM: 1 });
}

interface Passport { readonly source: { readonly sha256: string | null; readonly digestStatus: string } }
interface Internals { _contourStyle: string; _exportDemPackage(btn: unknown): Promise<void> }

/** Press DEM (ZIP) with the generalized style the Studio export picks, and read the README and passport. */
async function demPackageOf(held: AnalyseContoursResult): Promise<{ readme: string; passport: Passport; zip: Uint8Array }> {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const panel = new AnalysePanel(host);
  panel.update(held);
  const internals = panel as unknown as Internals;
  internals._contourStyle = 'generalized';
  await internals._exportDemPackage(new FakeEl('button'));
  expect(hoisted.downloads).toHaveLength(1);
  const zip = new Uint8Array(await hoisted.downloads[0]!.arrayBuffer());
  return { readme: textOf(zip, 'west-README.txt'), passport: jsonOf<Passport>(zip, 'west-dtm.tif.olv-passport.json'), zip };
}

/** The source digest fields of the Complete (ZIP) Provenance.json for the same run. */
async function completeProvenanceOf(held: AnalyseContoursResult): Promise<{ sourceSha256: string | null; sourceSha256Note: string | null }> {
  return jsonOf(await completeZipOf(held), 'west_Provenance.json');
}

async function completeZipOf(held: AnalyseContoursResult): Promise<Uint8Array> {
  return buildContourDeliverableFromResult(held, {
    decision: validatedDecision(), basename: 'west', isGeographic: false, softwareVersion: 'v', metricVersion: 'm',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null, digests: await terrainExportDigests(host, held),
  });
}

/** Names of every entry in a store-only ZIP. */
function entryNames(zip: Uint8Array): string[] {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const names: string[] = [];
  let p = 0;
  while (p + 30 <= zip.length && dv.getUint32(p, true) === 0x04034b50) {
    const size = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    names.push(new TextDecoder().decode(zip.subarray(p + 30, p + 30 + nameLen)));
    p += 30 + nameLen + extraLen + size;
  }
  return names;
}

/** The GDAL_METADATA (tag 42112) XML of a classic little-endian TIFF, or null. */
function gdalMetadataOf(tif: Uint8Array): string | null {
  const dv = new DataView(tif.buffer, tif.byteOffset, tif.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (dv.getUint16(e, true) !== 42112) continue;
    const count = dv.getUint32(e + 4, true);
    const at = count <= 4 ? e + 8 : dv.getUint32(e + 8, true);
    return new TextDecoder().decode(tif.subarray(at, at + count)).replace(/\0+$/, '');
  }
  return null;
}

const unescapeOnce = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** GDAL item text is escaped twice; GDAL unescapes it twice on read. */
const unescapeXml = (s: string): string => unescapeOnce(unescapeOnce(s));

/** Dataset-level GDAL_METADATA items (no `sample` attribute): name -> text. */
function datasetItems(tif: Uint8Array): Map<string, string> {
  const xml = gdalMetadataOf(tif) ?? '';
  const out = new Map<string, string>();
  for (const m of xml.matchAll(/<Item name="([^"]+)">([^<]*)<\/Item>/g)) out.set(m[1]!, unescapeXml(m[2]!));
  return out;
}

/** The value the README prints for `key` in its Provenance block. */
function readmeValue(readme: string, key: string): string {
  const line = readme.split('\n').find((l) => l.startsWith(`  ${key}  `));
  if (!line) throw new Error(`README has no ${key} line`);
  return line.slice(2 + key.length).trim();
}

/** Every GeoTIFF in `zip`, by entry name. */
function tiffsOf(zip: Uint8Array): Array<[string, Uint8Array]> {
  return entryNames(zip).filter((n) => n.endsWith('.tif')).map((n) => [n, extractEntry(zip, n)!]);
}

describe('a terrain result copied in another contour style', () => {
  it('keeps the digest of the one scan the run read, not the active scan', async () => {
    const { withExportContourStyle } = await import('../src/ui/AnalysePanel');
    const held = runOver([west]);
    const copy = withExportContourStyle(held, 'generalized', undefined);
    expect(copy).not.toBe(held);
    expect(await analysisSourceDigest(copy, east.layer)).toEqual({ sha256: WEST_SHA, note: null });
  });

  it('leaves out the warning on simplified lines, which is about the style of the run', async () => {
    const { withExportContourStyle } = await import('../src/ui/AnalysePanel');
    const run = runOver([west]);
    const held = { ...run, warnings: ['Sparse ground.', `${SIMPLIFIED_LESS_WARNING}: 27 of 212.`] };
    const style = held.generationParams.contourStyle;
    expect(withExportContourStyle(held, style!, undefined).warnings).toEqual(held.warnings);
    expect(withExportContourStyle(held, style === 'smooth' ? 'crisp' : 'smooth', undefined).warnings).toEqual(['Sparse ground.']);
  });

  it('keeps the combined-sources note of a run over two scans', async () => {
    const { withExportContourStyle } = await import('../src/ui/AnalysePanel');
    const copy = withExportContourStyle(runOver([west, east]), 'crisp', undefined);
    expect(await analysisSourceDigest(copy, east.layer)).toEqual({ sha256: null, note: MULTIPLE_SOURCES_NOTE(2, false) });
  });
});

describe('the CRS origin of a terrain export', () => {
  it('is that of the scan at the press, when another scan becomes active while the file is hashed', async () => {
    let crs: { epsg: number; source: string } = { epsg: 32612, source: 'las-geokeys' };
    const making = terrainExportDigests({ ...host, getMapContext: () => ({ crs: crs as never }) }, runOver([west]));
    crs = { epsg: 3566, source: 'user-override' };
    const digests = await making;
    expect(digests.sourceSha256).toBe(WEST_SHA);
    expect(JSON.stringify(digests.crsOrigin)).toContain('32612');
    expect(JSON.stringify(digests.crsOrigin)).not.toContain('3566');
  });
});

describe('DEM (ZIP) source digest', () => {
  it('names the SHA-256 and credit of the one scan the run read when another scan is active', async () => {
    const held = runOver([west]);
    const { readme, passport } = await demPackageOf(held);
    expect(readme).toContain(`Source SHA-256    ${WEST_SHA}`);
    expect(readme).toMatch(/Source credit +West survey credit\./);
    expect(readme).not.toContain(EAST_SHA);
    expect(readme).not.toContain('East survey credit');
    expect(passport.source).toMatchObject({ sha256: WEST_SHA, digestStatus: 'verified' });
    expect((await completeProvenanceOf(held)).sourceSha256).toBe(WEST_SHA);
  });

  it('gives the combined-sources note and marks no digest verified when the run read two scans', async () => {
    const held = runOver([west, east]);
    const { readme, passport } = await demPackageOf(held);
    const note = MULTIPLE_SOURCES_NOTE(2, false);
    expect(readme).toContain(`Source SHA-256    ${note}`);
    expect(readme).not.toContain(WEST_SHA);
    expect(readme).not.toContain(EAST_SHA);
    expect(passport.source).toMatchObject({ sha256: null, digestStatus: 'unavailable' });
    expect(await completeProvenanceOf(held)).toMatchObject({ sourceSha256: null, sourceSha256Note: note });
  });
});

describe('GeoTIFF dataset metadata', () => {
  it('carries the README source digest, input digest and CRS origin in every DEM (ZIP) raster', async () => {
    const held = runOver([west]);
    const { readme, zip } = await demPackageOf(held);
    const tiffs = tiffsOf(zip);
    expect(tiffs.map(([n]) => n)).toEqual(expect.arrayContaining(['west-dtm.tif', 'west-dsm.tif', 'west-chm.tif']));
    expect(readmeValue(readme, 'Source SHA-256')).toBe(WEST_SHA);
    for (const [name, tif] of tiffs) {
      const items = datasetItems(tif);
      expect(items.get('SOURCE_SHA256'), name).toBe(readmeValue(readme, 'Source SHA-256'));
      expect(items.get('INPUT_SHA256'), name).toBe(readmeValue(readme, 'Input SHA-256'));
      expect(items.get('CRS_ORIGIN'), name).toBe(readmeValue(readme, 'CRS origin'));
    }
  });

  it('states the combined-sources note in every DEM (ZIP) raster of a run over two scans', async () => {
    const held = runOver([west, east]);
    const { readme, zip } = await demPackageOf(held);
    const note = MULTIPLE_SOURCES_NOTE(2, false);
    expect(readmeValue(readme, 'Source SHA-256')).toBe(note);
    const tiffs = tiffsOf(zip);
    expect(tiffs.length).toBeGreaterThanOrEqual(3);
    for (const [name, tif] of tiffs) {
      expect(datasetItems(tif).get('SOURCE_SHA256'), name).toBe(note);
      const xml = gdalMetadataOf(tif)!;
      expect(xml).not.toContain(WEST_SHA);
      expect(xml).not.toContain(EAST_SHA);
    }
  });

  it('carries the Provenance.json source digest in the Complete (ZIP) rasters', async () => {
    for (const scans of [[west], [west, east]]) {
      const held = runOver(scans);
      const zip = await completeZipOf(held);
      const prov = jsonOf<{ sourceSha256: string | null; sourceSha256Note: string | null }>(zip, 'west_Provenance.json');
      const tiffs = tiffsOf(zip);
      expect(tiffs.map(([n]) => n)).toEqual(expect.arrayContaining(['west_DTM.tif', 'west_Support.tif']));
      for (const [name, tif] of tiffs) {
        expect(datasetItems(tif).get('SOURCE_SHA256'), name).toBe(prov.sourceSha256 ?? prov.sourceSha256Note);
      }
    }
  });
});
