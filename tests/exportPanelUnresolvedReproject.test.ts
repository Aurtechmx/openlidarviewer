/**
 * Reproject needs a projection definition for both EPSG codes. The Export
 * panel marks Export unavailable with the reason when one has none, and a
 * press writes no file. A source code typed over the code of the scan is the
 * code the panel checks, names and moves the points from. Coordinates in
 * another unit than the source code are refused before the export.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { unresolvedReprojectProblem } from '../src/convert/epsg';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { crsFromGeoTiff } from '../src/io/crs';
import { loadXyz } from '../src/io/loadXyz';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { PointCloud } from '../src/model/PointCloud';
import { geoKeyPayload } from './helpers/crsTestKit';
import { classifiedCloud, exportNote, exportStatus, installFakeDom, panelFor, pickFormat, pressExport, settleTicks, type FakeEl } from './helpers/exportPanelHarness';

const downloads = vi.hoisted(() => [] as string[]);
const written = vi.hoisted(() => [] as Uint8Array[]);
vi.mock('../src/io/download', () => ({ downloadBytes: (name: string, bytes: Uint8Array) => { downloads.push(name); written.push(bytes); }, triggerDownload: () => {} }));

beforeAll(() => installFakeDom());
beforeEach(() => { downloads.length = 0; written.length = 0; });

function typeEpsg(root: FakeEl, label: string, value: string): void {
  const field = root.findByClass('olv-bc-field').find((f) => f.textContent.startsWith(label));
  expect(field, `field ${label} missing`).toBeDefined();
  const input = field!.findByClass('olv-bc-input')[0];
  input.value = value;
  input.fire('input');
}

async function reprojectPanel(sourceEpsg: number, target: string): Promise<FakeEl> {
  const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => ({ epsg: sourceEpsg, name: 'scan CRS' }) });
  pickFormat(root, 'Reproject');
  typeEpsg(root, 'Target EPSG', target);
  return root;
}

const exportBtn = (root: FakeEl): FakeEl => root.findByClass('olv-export-btn')[0];

describe('Export panel: Reproject with a code OLV has no definition for', () => {
  for (const [what, source, target, code] of [['source', 6609, '6345', 6609], ['target', 26916, '6609', 6609]] as const) {
    it(`marks Export unavailable and writes nothing for the ${what} code`, async () => {
      const root = await reprojectPanel(source, target);
      const reason = `no projection definition for the ${what} EPSG:${code}`;
      expect(exportNote(root).textContent).toContain(reason);
      expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
      await pressExport(root);
      expect(downloads).toEqual([]);
      expect(exportStatus(root).textContent).toContain(reason);
    });
  }

  it('leaves Export available when both codes resolve', async () => {
    const root = await reprojectPanel(26916, '32616');
    expect(exportBtn(root).attrs['aria-disabled']).toBe('false');
  });

  it('has no objection to equal codes or a missing one', () => {
    expect(unresolvedReprojectProblem(6609, 6609)).toBeNull();
    expect(unresolvedReprojectProblem(null, 32616)).toBeNull();
    expect(unresolvedReprojectProblem(26916, null)).toBeNull();
  });
});

/** The CRS of a scan whose header gives a code in metres, with heights in metres. */
const scanCrs = (epsg: number): ResolvedCrs => resolvedFromCrsInfo(crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, epsg], [3076, 9001], [4099, 9001]]), null, null), 'las-vlr')!;
/** The first longitude or easting of the XYZ file written; a .prj comes with it. */
const firstX = (): number => {
  const file = written[downloads.findIndex((name) => name.endsWith('.xyz'))];
  return Number(new TextDecoder().decode(file).split('\n').find((l) => /^-?\d/.test(l))?.split(' ')[0]);
};
const sourceInput = (root: FakeEl): FakeEl =>
  root.findByClass('olv-bc-field').find((f) => f.textContent.startsWith('Override source EPSG'))!.findByClass('olv-bc-input')[0];
const sourceLine = (root: FakeEl): string => root.findByClass('olv-export-crs-source')[0]?.textContent ?? '';
const summary = (root: FakeEl): string => root.findByClass('olv-export-summary').map((e) => e.textContent).join(' ');

describe('Export panel: a source EPSG typed over the code of the scan', () => {
  const FROM_VLR = 'from the georeference record in the file (LAS VLR)';

  it('moves the points from the typed code and says whose place it takes', async () => {
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => scanCrs(32610) });
    pickFormat(root, 'XYZ');
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Override source EPSG', '32611');
    typeEpsg(root, 'Target EPSG', '4326');
    await pressExport(root);
    // Easting 500000 is 123 W in zone 10 and 117 W in zone 11.
    expect(firstX(), exportStatus(root).textContent).toBeCloseTo(-117, 6);
    expect(exportStatus(root).textContent).toContain("reprojected EPSG:32611 \u2192 EPSG:4326 (source code typed in place of the scan's EPSG:32610)");
    expect(root.findByClass('olv-export-notes').map((e) => e.textContent).join(' ')).toContain("The source code typed for this export, EPSG:32611, takes the place of EPSG:32610, the code of this scan.");
  });

  it('is named as the source while it is typed', async () => {
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => scanCrs(32610) });
    pickFormat(root, 'Reproject');
    const own = `WGS 84 / UTM zone 10N (EPSG:32610) ${FROM_VLR}`;
    expect(sourceLine(root)).toBe(`Source: ${own}.`);
    typeEpsg(root, 'Override source EPSG', '32611');
    expect(sourceLine(root)).toBe(`Source: EPSG:32611 as typed, in place of ${own}.`);
    typeEpsg(root, 'Override source EPSG', '32610');
    expect(sourceLine(root)).toBe(`Source: ${own}.`);
    typeEpsg(root, 'Override source EPSG', '');
    expect(sourceLine(root)).toBe(`Source: ${own}.`);
  });

  it('is the code the panel looks for a definition of', async () => {
    const root = await reprojectPanel(26916, '32616');
    typeEpsg(root, 'Override source EPSG', '6609');
    expect(exportNote(root).textContent).toContain('no projection definition for the source EPSG:6609');
    expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
    const other = await reprojectPanel(6609, '32616');
    expect(exportBtn(other).attrs['aria-disabled']).toBe('true');
    typeEpsg(other, 'Override source EPSG', '26916');
    expect(exportBtn(other).attrs['aria-disabled'], exportNote(other).textContent).toBe('false');
  });

  it('decides whether LAS 1.4 can hold the output', async () => {
    // EPSG:6201 has no projection definition and no stored WKT, so a scan in it stays in it and LAS 1.4 is blocked.
    const root = await reprojectPanel(6201, '32616');
    const las14 = (): FakeEl => root.findByClass('olv-bc-pill').find((p) => p.textContent.startsWith('LAS 1.4'))!;
    await settleTicks();
    expect(las14().title).toContain('EPSG:6201');
    expect(las14().disabled).toBe(true);
    typeEpsg(root, 'Override source EPSG', '26916');
    await settleTicks();
    expect(las14().disabled, las14().title).toBe(false);
  });

  it('gives the unit of the 32-bit step the summary states', async () => {
    const cloud = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 1, 1, 1]), origin: [500000, 4100000, 0], sourceFormat: 'e57', name: 'scan.e57',
      metadata: { sourceFloat32: { step: [0.03125, 0.25, 0.00003] } },
    });
    const feet = { kind: 'projected', name: 'EPSG:2225', epsg: 2225, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937, source: 'e57-header', confidence: 'medium', userConfirmed: false } as ResolvedCrs;
    const root = await panelFor(cloud, { getResolvedSourceCrs: () => feet });
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Target EPSG', '4326');
    expect(summary(root)).toContain('up to 0.250 ft (0.0762 m) on the source Y axis');
    typeEpsg(root, 'Override source EPSG', '26910');
    expect(summary(root)).toContain('up to 0.250 m on the source Y axis');
  });

  it('has no effect in Keep and Assign', async () => {
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => scanCrs(32610) });
    pickFormat(root, 'XYZ');
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Override source EPSG', '6609');
    pickFormat(root, 'Assign EPSG');
    typeEpsg(root, 'Target EPSG', '32612');
    expect(exportBtn(root).attrs['aria-disabled'], exportNote(root).textContent).toBe('false');
    await pressExport(root);
    expect(exportStatus(root).textContent).toContain('assigned WGS 84 / UTM zone 12N (coordinates unchanged)');
    pickFormat(root, 'Keep');
    await pressExport(root);
    expect(exportStatus(root).textContent).toContain('kept WGS 84 / UTM zone 10N');
  });

  it('stays with the scan it was typed for', async () => {
    const scan = { id: 'a', epsg: 32610 };
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = classifiedCloud([2]);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null),
      getActiveScanId: () => scan.id, getResolvedSourceCrs: () => scanCrs(scan.epsg),
    });
    const root = panel.element as unknown as FakeEl;
    pickFormat(root, 'XYZ');
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Target EPSG', '4326');
    typeEpsg(root, 'Override source EPSG', '32611');
    Object.assign(scan, { id: 'b', epsg: 32612 });
    panel.setCrsKnown(true);
    expect(sourceLine(root)).toBe(`Source: WGS 84 / UTM zone 12N (EPSG:32612) ${FROM_VLR}.`);
    expect(sourceInput(root).value).toBe('');
    await pressExport(root);
    expect(firstX(), exportStatus(root).textContent).toBeCloseTo(-111, 6);
    expect(exportStatus(root).textContent).not.toContain('typed');
  });

  it('leaves the outcome of one scan off another, and keeps it while the same scan stays in view', async () => {
    const scan = { id: 'a', epsg: 26710 };
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = classifiedCloud([2]);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null),
      getActiveScanId: () => scan.id, getResolvedSourceCrs: () => scanCrs(scan.epsg),
    });
    const root = panel.element as unknown as FakeEl;
    const IDLE = exportStatus(root).textContent;
    const notes = (): string => root.findByClass('olv-export-notes').map((e) => e.textContent).join('');
    pickFormat(root, 'XYZ');
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Target EPSG', '4326');
    // NAD27 is refused.
    await pressExport(root);
    expect(exportStatus(root).textContent).toContain('NAD27');
    for (const redraw of [() => panel.refresh(), () => panel.setCrsKnown(true)]) redraw();
    expect(exportStatus(root).textContent).toContain('NAD27');
    Object.assign(scan, { id: 'b', epsg: 32611 });
    panel.setCrsKnown(true);
    expect(exportStatus(root).textContent).toBe(IDLE);
    expect(exportStatus(root).className).toContain('is-info');
    typeEpsg(root, 'Override source EPSG', '32612');
    await pressExport(root);
    expect(exportStatus(root).textContent).toContain('Exported');
    expect(notes()).toContain('EPSG:32612');
    panel.refresh();
    expect(notes()).toContain('EPSG:32612');
    scan.id = 'c';
    panel.refresh();
    expect(exportStatus(root).textContent).toBe(IDLE);
    expect(notes()).toBe('');
  });

  it('keeps its field when the CRS of the same scan is set again, and draws a new one for another CRS', async () => {
    let epsg = 32610;
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = classifiedCloud([2]);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null),
      getActiveScanId: () => 'a', getResolvedSourceCrs: () => scanCrs(epsg),
    });
    const root = panel.element as unknown as FakeEl;
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Override source EPSG', '3261');
    const field = sourceInput(root);
    // A stream reports its CRS again while it loads: the field typed into is not replaced.
    panel.setCrsKnown(true);
    expect(sourceInput(root)).toBe(field);
    epsg = 32612;
    panel.setCrsKnown(true);
    expect(sourceInput(root)).not.toBe(field);
    expect(sourceLine(root)).not.toContain('32610');
  });

  it('stays while the preview of a large file becomes its finished index, and goes with another scan', async () => {
    const { ExportPanel, typedCodeScan } = await import('../src/ui/ExportPanel');
    const stream = (id: string, file: File): { id: string } => { const s = { id }; rememberCloudFile(s, file); return s; };
    const file = new File([new Uint8Array(4)], 'large.las');
    let open = stream('preview', file);
    const cloud = classifiedCloud([2]);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null),
      getActiveScanId: () => open.id, typedCodeScan: () => typedCodeScan(open.id, open), getResolvedSourceCrs: () => scanCrs(32610),
    });
    const root = panel.element as unknown as FakeEl;
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Override source EPSG', '32611');
    open = stream('index', file);
    panel.setCrsKnown(true);
    expect(sourceInput(root).value).toBe('32611');
    expect(sourceLine(root)).toContain('EPSG:32611 as typed');
    // Another file of the same name is another scan.
    open = stream('other', new File([new Uint8Array(4)], 'large.las'));
    panel.setCrsKnown(true);
    expect(sourceInput(root).value).toBe('');
    // A layer in view beside a stream is known by its own id.
    expect(typedCodeScan('layer', open)).toBe('layer');
    expect(typedCodeScan('layer', null)).toBe('layer');
    expect(typedCodeScan(null, undefined)).toBeNull();
  });
});

describe('Export panel: Reproject of coordinates in another unit than the source code', () => {
  const FEET = resolvedFromCrsInfo(crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32615], [3076, 9003], [4099, 9003]]), null, null), 'las-vlr')!;

  it('marks Export unavailable with both units and writes nothing', async () => {
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => FEET });
    pickFormat(root, 'Reproject');
    const reason = 'EPSG:32615 is defined in metres, but the source gives its coordinates in US survey feet.';
    // The refusal holds for every target but the source code itself, so it is shown with none typed.
    expect(exportNote(root).textContent).toContain(reason);
    typeEpsg(root, 'Target EPSG', '4326');
    expect(exportNote(root).textContent).toContain(reason);
    expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
    await pressExport(root);
    expect(downloads).toEqual([]);
    expect(exportStatus(root).textContent).toContain(reason);
  });

  it('gives the refusal of the converter word for word', async () => {
    const { convertCloud } = await import('../src/convert/convertCloud');
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => FEET });
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Target EPSG', '26915');
    const { report } = convertCloud(classifiedCloud([2]), { format: 'las', crsMode: 'reproject', targetEpsg: 26915, resolvedSourceCrs: FEET });
    expect(exportNote(root).textContent).toBe(report.log.find((l) => l.level === 'error')?.message);
  });

  it('is shown for a typed code in metres over columns named longitude and latitude', async () => {
    const list = await loadXyz(new TextEncoder().encode('lon,lat,z\n-93.1234567,36.7654321,100\n-93.1234,36.7654,101\n').buffer as ArrayBuffer, 'points.csv');
    // The list records no CRS, and WGS 84 is set in the Inspector.
    const wgs84 = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, source: 'user-override', confidence: 'high', userConfirmed: true } as ResolvedCrs;
    const root = await panelFor(list, { getResolvedSourceCrs: () => wgs84 });
    pickFormat(root, 'Reproject');
    typeEpsg(root, 'Target EPSG', '26915');
    expect(exportBtn(root).attrs['aria-disabled'], exportNote(root).textContent).toBe('false');
    typeEpsg(root, 'Override source EPSG', '32615');
    expect(exportNote(root).textContent).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in degrees.');
    expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
  });

  describe('columns named longitude and latitude', () => {
    const LIST = 'lon,lat,z\n-93.1234567,36.7654321,100\n-93.1234,36.7654,101\n';
    const set = (epsg: number, kind: 'projected' | 'geographic'): ResolvedCrs => ({ kind, name: `EPSG:${epsg}`, epsg, ...(kind === 'projected' ? { linearUnit: 'metre' } : { linearUnit: 'unknown' }), linearUnitToMetres: 1, source: 'user-override', confidence: 'high', userConfirmed: true }) as ResolvedCrs;

    it('refuse a typed code in metres for the layer in view while a stream is open', async () => {
      const list = await loadXyz(new TextEncoder().encode(LIST).buffer as ArrayBuffer, 'points.csv');
      const { ExportPanel, exportClassFacts } = await import('../src/ui/ExportPanel');
      const panel = new ExportPanel({
        getCloud: () => list, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null), getResolvedSourceCrs: () => set(4326, 'geographic'),
        summaryInfo: () => ({ pointCount: 2, hasRgb: false, hasGpsTime: false, crsName: 'EPSG:4326', hasWkt: false, ...exportClassFacts(list) }),
      });
      panel.setStreamingMode(true);
      const root = panel.element as unknown as FakeEl;
      pickFormat(root, 'Reproject');
      typeEpsg(root, 'Target EPSG', '26915');
      expect(exportBtn(root).attrs['aria-disabled'], exportNote(root).textContent).toBe('false');
      typeEpsg(root, 'Override source EPSG', '32615');
      expect(exportNote(root).textContent).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in degrees.');
      expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
    });

    it('refuse a code in metres set in the Inspector, in the words of the converter', async () => {
      const list = await loadXyz(new TextEncoder().encode(LIST).buffer as ArrayBuffer, 'points.csv');
      const { convertCloud } = await import('../src/convert/convertCloud');
      const root = await panelFor(list, { getResolvedSourceCrs: () => set(32615, 'projected') });
      pickFormat(root, 'Reproject');
      typeEpsg(root, 'Target EPSG', '26915');
      const { file, report } = convertCloud(list, { format: 'las', crsMode: 'reproject', targetEpsg: 26915, resolvedSourceCrs: set(32615, 'projected') });
      expect(file).toBeNull();
      expect(report.log.at(-1)!.message).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in degrees.');
      expect(exportNote(root).textContent).toBe(report.log.at(-1)!.message);
      expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
    });
  });

  it('asks for the source code of a scan in metres whose record gives the code of its base', async () => {
    const base = resolvedFromCrsInfo(crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4269], [3076, 9001], [4099, 9001]]), null, null), 'las-vlr')!;
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => base });
    pickFormat(root, 'XYZ');
    pickFormat(root, 'Reproject');
    expect(sourceLine(root)).toBe('');
    expect(root.findByClass('olv-bc-field').map((f) => f.textContent.trim())).toContain('Source EPSG (optional)');
    typeEpsg(root, 'Source EPSG (optional)', '26911');
    typeEpsg(root, 'Target EPSG', '4326');
    expect(exportBtn(root).attrs['aria-disabled'], exportNote(root).textContent).toBe('false');
    await pressExport(root);
    expect(firstX(), exportStatus(root).textContent).toBeCloseTo(-117, 6);
  });

  it('has no objection in Keep and Assign, or to the code of the scan as the target', async () => {
    const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => FEET });
    pickFormat(root, 'Assign EPSG');
    typeEpsg(root, 'Target EPSG', '32615');
    expect(exportBtn(root).attrs['aria-disabled'], exportNote(root).textContent).toBe('false');
    pickFormat(root, 'Reproject');
    expect(exportNote(root).textContent).not.toContain('US survey feet');
  });
});
