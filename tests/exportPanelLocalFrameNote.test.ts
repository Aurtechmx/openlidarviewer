import { beforeAll, describe, it, expect } from 'vitest';
import { viewedExportCrs } from '../src/app/exportCrsResolver';
import { crsIsKnown } from '../src/app/kmlActions';
import { declaredLocalFrameName } from '../src/export/lonLatMapper';
import { formatSpecificationCrs, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { crsFromEpsg, crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { crsLocalNoteText, exportClassFacts } from '../src/ui/ExportPanel';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';
import { classifiedCloud, installFakeDom, pickFormat, type FakeEl } from './helpers/exportPanelHarness';

describe('Export panel note for a scan without a usable CRS', () => {
  it('names a declared local frame instead of saying no CRS is recorded', () => {
    const t = crsLocalNoteText(false, 'Site grid 7');
    expect(t).toContain('local frame Site grid 7');
    expect(t).not.toContain('No CRS recorded');
    expect(crsLocalNoteText(true, 'Site grid 7')).toContain('rotated to Z-up');
  });
  it('keeps the no-CRS wording for a file with no CRS record', () => {
    expect(crsLocalNoteText(false)).toBe('No CRS recorded in the file. The export applies no shift and no reprojection.');
  });
});

describe('Export panel note for a scan whose CRS is neither projected nor geographic', () => {
  beforeAll(() => installFakeDom());

  const resolve = (detected: CrsInfo | undefined, override?: Parameters<CrsService['setOverride']>[0]['override']): ResolvedCrs | null => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'survey.las', detected, source: 'las-vlr' });
    if (override) svc.setOverride({ override, detected, source: 'las-vlr' });
    return svc.current();
  };
  /** The panel as the app sets it up: the host passes what it resolved. */
  const panelOn = async (crs: ResolvedCrs | null): Promise<FakeEl> => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const cloud = classifiedCloud([2]);
    const { name, wkt } = viewedExportCrs(crs, cloud, null);
    const panel = new ExportPanel({
      getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null), getResolvedSourceCrs: () => crs,
      summaryInfo: () => ({ pointCount: 1, hasRgb: false, hasGpsTime: false, crsName: name, hasWkt: wkt !== null, ...exportClassFacts(cloud) }),
    });
    panel.setCrsKnown(crsIsKnown(crs), declaredLocalFrameName(crs));
    return panel.element as unknown as FakeEl;
  };
  const noteFor = async (crs: ResolvedCrs | null, rotateYUp = false): Promise<string> => {
    const root = await panelOn(crs);
    if (rotateYUp) {
      const box = root.findByClass('olv-export-fullres-label').find((l) => /Y-up/.test(l.textContent))!.children[0];
      box.checked = true;
      box.fire('change');
    }
    const note = root.findByClass('olv-export-crs-note')[0];
    expect(note.style.display).toBe('');
    return note.textContent;
  };
  const TAIL = ' The export applies no shift and no reprojection.';
  const UNNAMED_ECEF = 'GEOCCS["unknown",DATUM["International_Terrestrial_Reference_Frame_2014",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["metre",1]]';

  it('names a geocentric CRS', async () => {
    expect(await noteFor(resolve(crsFromEpsg(4978)))).toBe(`The CRS of this scan, EPSG:4978, is geocentric: X, Y and Z are measured from the Earth's centre.${TAIL}`);
    const wkt = 'GEOCCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["metre",1],AUTHORITY["EPSG","4978"]]';
    expect(await noteFor(resolve(crsFromWkt(wkt)))).toBe(`The CRS of this scan, WGS 84 (EPSG:4978), is geocentric: X, Y and Z are measured from the Earth's centre.${TAIL}`);
    expect(await noteFor(resolve(crsFromWkt(UNNAMED_ECEF)))).toBe(`The CRS of this scan is geocentric: X, Y and Z are measured from the Earth's centre.${TAIL}`);
  });

  it('says that a local frame of the file has no name', async () => {
    expect(await noteFor(resolve(crsFromWkt('LOCAL_CS["",LOCAL_DATUM["Site",32767],UNIT["metre",1]]')))).toBe(`The file records an unnamed local frame, with no tie to the Earth.${TAIL}`);
  });

  it('agrees with the CRS line of the summary', async () => {
    const line = async (crs: ResolvedCrs | null, format: string): Promise<string | undefined> => {
      const root = await panelOn(crs);
      pickFormat(root, format);
      return root.findByClass('olv-export-summary-line').map((l) => l.textContent).find((t) => t.startsWith('CRS'));
    };
    const file = crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4269], [3076, 9001]]), null, null);
    const site = resolve(crsFromWkt('PROJCS["Site grid 7",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["central_meridian",-93],UNIT["metre",1]]'));
    const frame = resolve(crsFromWkt('LOCAL_CS["Plant north",LOCAL_DATUM["Site",32767],UNIT["metre",1]]'));
    const NOT_IN_LAS12 = 'not written (LAS 1.2 records a CRS by EPSG code only)';
    for (const [crs, xyz, las] of [
      [resolve(crsFromEpsg(4978)), 'CRS: EPSG:4978, kept', 'CRS: EPSG:4978, kept'],
      [resolve(crsFromWkt(UNNAMED_ECEF.replace('unknown', 'ITRF2014'))), 'CRS: ITRF2014, kept', `CRS: ITRF2014, ${NOT_IN_LAS12}`],
      [resolve(crsFromWkt('not a coordinate system')), 'CRS: none (no usable horizontal CRS)', 'CRS: none (no usable horizontal CRS)'],
      [resolve(file, { epsg: 4269, kind: 'projected' }), 'CRS: none (no usable horizontal CRS)', 'CRS: none (no usable horizontal CRS)'],
      [resolve(crsFromEpsg(32611), { epsg: null, kind: 'local' }), 'CRS: none (local coordinates)', 'CRS: none (local coordinates)'],
      [resolve(formatSpecificationCrs('E57')), 'CRS: none (local coordinates)', 'CRS: none (local coordinates)'],
      [null, 'CRS: none (local coordinates)', 'CRS: none (local coordinates)'],
      [frame, 'CRS: local frame Plant north, kept', `CRS: local frame Plant north, ${NOT_IN_LAS12}`],
      [site, 'CRS: Site grid 7, kept', `CRS: Site grid 7, ${NOT_IN_LAS12}`],
      [resolve(crsFromEpsg(32611)), 'CRS: EPSG:32611, kept', 'CRS: EPSG:32611, kept'],
      // The scan of the panel is in metres, so the code of these records is the base of a projection they do not name.
      [resolve(file), 'CRS: none (no usable horizontal CRS)', 'CRS: none (no usable horizontal CRS)'],
      [resolve({ ...file, name: 'NAD83 / County grid (EPSG:4269)' }), 'CRS: NAD83 / County grid, kept', `CRS: NAD83 / County grid, ${NOT_IN_LAS12}`],
      [resolve(crsFromEpsg(4326)), 'CRS: none (no usable horizontal CRS)', 'CRS: none (no usable horizontal CRS)'],
      [resolve(crsFromGeoTiff(geoKeyPayload([[1024, 1], [3076, 9001]]), null, null)), 'CRS: none (no usable horizontal CRS)', 'CRS: none (no usable horizontal CRS)'],
    ] as const) {
      expect(await line(crs, 'XYZ'), `XYZ ${crs?.name}`).toBe(xyz);
      expect(await line(crs, 'LAS 1.2'), `LAS 1.2 ${crs?.name}`).toBe(las);
    }
  });

  it('says that the CRS record of the file names no horizontal CRS', async () => {
    for (const wkt of ['VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AXIS["Up",UP]]', 'not a coordinate system']) {
      expect(await noteFor(resolve(crsFromWkt(wkt))), wkt).toBe(`The file has a CRS record, and no horizontal CRS could be identified in it.${TAIL}`);
    }
  });

  it('names local coordinates set in the Inspector for a file with a code', async () => {
    const file = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32611], [3076, 9001]]), null, null);
    for (const localUnit of [undefined, 'metre'] as const) {
      expect(await noteFor(resolve(file, { epsg: null, kind: 'local', ...(localUnit ? { localUnit } : {}) }))).toBe(`This scan is set to local coordinates in the Inspector.${TAIL}`);
    }
  });

  it('names a CRS set in the Inspector that cannot be used', async () => {
    const file = crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4269], [3076, 9001]]), null, null);
    expect(await noteFor(resolve(file, { epsg: 4269, kind: 'projected' }))).toBe(`The CRS set in the Inspector cannot be used: EPSG:4269 (the code is a geographic CRS, not projected).${TAIL}`);
  });

  it('says that an E57 file with no CRS records none: the metres are a rule of the format', async () => {
    expect(await noteFor(resolve(formatSpecificationCrs('E57')))).toBe(`No CRS recorded in the file.${TAIL}`);
  });

  it('keeps the wording of a file with a local frame, and of one with no CRS record', async () => {
    expect(await noteFor(resolve(crsFromWkt('LOCAL_CS["Site grid 7",LOCAL_DATUM["Site",32767],UNIT["metre",1]]')))).toBe(`The file records the local frame Site grid 7, with no tie to the Earth.${TAIL}`);
    for (const crs of [null, resolve(undefined)]) expect(await noteFor(crs)).toBe(`No CRS recorded in the file.${TAIL}`);
  });

  it('keeps the end of the note for a rotated Y-up model', async () => {
    expect(await noteFor(resolve(crsFromEpsg(32611), { epsg: null, kind: 'local' }), true)).toBe('This scan is set to local coordinates in the Inspector. The Y-up model is rotated to Z-up as requested below; the file and the report record the rotation.');
  });
});
