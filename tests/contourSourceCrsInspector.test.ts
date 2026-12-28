/**
 * contourSourceCrsInspector.test.ts: the contours in the source CRS of a scan
 * whose coordinate system is set in the Inspector. The name of such a system
 * carries no code, so the crs member, the name of the file and the README line
 * take the code the system has. The scans are read from LAS bytes, resolved by
 * the CRS service and exported by the Analyse panel.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContourExportPermit } from '../src/export/contourExportPermit';
import { NATIVE_GEOJSON_NO_CRS_DESC, NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC } from '../src/terrain/export/contourDeliverableBuild';
import { installAnalysePanelDom } from './helpers/analysePanelDom';
import { validatedDecision } from './helpers/exportDecisions';
import { jsonOf, textOf } from './helpers/zipReader';
import { METRE, opened, panelOf, SF_M, utm10, type CrsRecord, type Scan } from './support/unitConflictScans';

const hoisted = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob, name: string) => { hoisted.files.push({ blob, name }); }, downloadBytes: () => {} }));

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.files.length = 0; });

const NONE: CrsRecord = { keys: [] };
const UTM_11: CrsRecord = { keys: [[1024, 1], [3072, 26911], [3076, 9001]] };
const UTM_10: CrsRecord = { keys: [[1024, 1], [3072, 26910], [3076, 9001]] };
/** A system with a name, a definition and no code. */
const OWN: CrsRecord = { wkt: utm10(METRE).replace(',AUTHORITY["EPSG","26910"]', '').replace('NAD83 / UTM zone 10N', 'Site grid 7') };

/** A scan with its system set in the Inspector. */
async function set(record: CrsRecord, override: Parameters<Scan['service']['setOverride']>[0]['override']): Promise<Scan> {
  const scan = await opened(record, SF_M);
  scan.service.setOverride({ override, detected: scan.detected, source: 'las-vlr' });
  return scan;
}

interface NativeContours { readonly crs?: { readonly type: string; readonly properties: { readonly name: string } }; readonly metadata: { readonly horizontalCrs: string } }
/** The single file and the file in Complete (ZIP), with the README line of the second. */
async function sourceCrsFiles(scan: Scan) {
  const permit = { ok: true, decision: validatedDecision() } as unknown as ContourExportPermit;
  const panel = await panelOf(scan) as unknown as {
    _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void>;
    _exportCompletePackage(permit: unknown, intent: unknown): Promise<void>;
  };
  await panel._exportContourFormat('geojson-native', undefined, { permit });
  await panel._exportCompletePackage(permit, { shapeStyle: 'smooth', methodTag: 'x', purpose: 'presentation-map' });
  expect(hoisted.files).toHaveLength(2);
  const zip = new Uint8Array(await hoisted.files[1]!.blob.arrayBuffer());
  const readme = textOf(zip, 'site_README.txt');
  const file = '  site_Contours_SourceCRS.geojson: ';
  return {
    name: hoisted.files[0]!.name,
    single: JSON.parse(await hoisted.files[0]!.blob.text()) as NativeContours,
    packaged: jsonOf<NativeContours>(zip, 'site_Contours_SourceCRS.geojson'),
    line: readme.split('\n').find((l) => l.startsWith(file))!.slice(file.length),
  };
}
const OWN_PROJECTED = 'The same lines in the scan’s own projected CRS, declared with the pre-RFC crs member. For GIS that wants the survey grid; not RFC 7946.';
const member = (code: number) => ({ type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${code}` } });

describe('the contours in the source CRS of a scan whose system is set in the Inspector', () => {
  it.each([
    ['a file without a system', NONE],
    ['a file with another system', UTM_11],
  ])('%s: the crs member, the file name and the README line of the system in effect', async (_name, record) => {
    const files = await sourceCrsFiles(await set(record, { epsg: 26910, kind: 'projected' }));
    expect(files.packaged.metadata.horizontalCrs).toBe('NAD83 / UTM zone 10N');
    expect(files.packaged.crs).toEqual(member(26910));
    expect(files.single.crs).toEqual(member(26910));
    expect(files.name).toBe('site-native-EPSG26910.geojson');
    expect(files.line).toBe(OWN_PROJECTED);
  }, 60_000);

  it('the file with that system in its header: the same member, name and line', async () => {
    const files = await sourceCrsFiles(await opened(UTM_10, SF_M));
    expect(files.packaged.metadata.horizontalCrs).toBe('NAD83 / UTM zone 10N (EPSG:26910)');
    expect(files.packaged.crs).toEqual(member(26910));
    expect(files.single.crs).toEqual(member(26910));
    expect(files.name).toBe('site-native-EPSG26910.geojson');
    expect(files.line).toBe(OWN_PROJECTED);
  }, 60_000);

  it('a system without a code: no crs member, no code in the file name', async () => {
    const files = await sourceCrsFiles(await opened(OWN, SF_M));
    expect(files.packaged.metadata.horizontalCrs).toBe('Site grid 7');
    expect(files.packaged).not.toHaveProperty('crs');
    expect(files.single).not.toHaveProperty('crs');
    expect(files.name).toBe('site-native.geojson');
    expect(files.line).toBe(NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC);
  }, 60_000);

  it('local coordinates chosen for a file with a system: no crs member', async () => {
    const files = await sourceCrsFiles(await set(UTM_10, { epsg: null, kind: 'local' }));
    expect(files.packaged).not.toHaveProperty('crs');
    expect(files.single).not.toHaveProperty('crs');
    expect(files.name).toBe('site-native.geojson');
    expect(files.line).toBe(NATIVE_GEOJSON_NO_CRS_DESC);
  }, 60_000);
});
