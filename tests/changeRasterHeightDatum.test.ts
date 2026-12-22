/**
 * A change raster is a relative quantity: its .prj names the horizontal CRS
 * only, and the metadata states the cell unit and each scan's height datum.
 *
 * Two scans in NAD83(2011) / UTM zone 12N metres with NAVD88 heights in US
 * survey feet differ by exactly 10 US ft. The cells hold 3.048006 m. Writing
 * the source compound CRS (vertical axis in US survey feet) beside those cells
 * let a GIS read them as feet, and a reprojection to NAVD88 metres turned each
 * into 0.929 m. A metre-height pair is the control.
 */
import { describe, expect, it } from 'vitest';
import { withheldEpochs, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { runEpochComparison } from '../src/terrain/change/epochComparison';
import { packageChangeRaster, changeRasterSidecars, ChangeRasterRefusal, type ChangeRasterCrs } from '../src/terrain/change/changeRaster';
import { crsFromWkt } from '../src/io/crs';
import { parseWkt, wktChildNodes, type WktNode } from '../src/io/wktParser';

const UTM12N_WKT1 =
  'PROJCS["NAD83(2011) / UTM zone 12N",GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","1116"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","6318"]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","6341"]]';
const NAVD88_FTUS_WKT1 =
  'VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AXIS["Gravity-related height",UP],AUTHORITY["EPSG","6360"]]';
const NAVD88_M_WKT1 =
  'VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Gravity-related height",UP],AUTHORITY["EPSG","5703"]]';
/** EPSG:6341 + EPSG:6360, as PROJ writes it in WKT1. */
const FTUS_COMPOUND_WKT1 = `COMPD_CS["NAD83(2011) / UTM zone 12N + NAVD88 height (ftUS)",${UTM12N_WKT1},${NAVD88_FTUS_WKT1}]`;
/** EPSG:6341 + EPSG:5703. */
const METRE_COMPOUND_WKT1 = `COMPD_CS["NAD83(2011) / UTM zone 12N + NAVD88 height",${UTM12N_WKT1},${NAVD88_M_WKT1}]`;
/** EPSG:6341 + EPSG:6360 in WKT2 (USAGE clauses left out). */
const FTUS_COMPOUND_WKT2 =
  'COMPOUNDCRS["NAD83(2011) / UTM zone 12N + NAVD88 height (ftUS)",PROJCRS["NAD83(2011) / UTM zone 12N",BASEGEOGCRS["NAD83(2011)",DATUM["NAD83 (National Spatial Reference System 2011)",ELLIPSOID["GRS 1980",6378137,298.257222101,LENGTHUNIT["metre",1]],ANCHOREPOCH[2010]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],ID["EPSG",6318]],CONVERSION["UTM zone 12N",METHOD["Transverse Mercator",ID["EPSG",9807]],PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8801]],PARAMETER["Longitude of natural origin",-111,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8802]],PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1],ID["EPSG",8805]],PARAMETER["False easting",500000,LENGTHUNIT["metre",1],ID["EPSG",8806]],PARAMETER["False northing",0,LENGTHUNIT["metre",1],ID["EPSG",8807]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["metre",1]],ID["EPSG",6341]],VERTCRS["NAVD88 height (ftUS)",VDATUM["North American Vertical Datum 1988"],CS[vertical,1],AXIS["gravity-related height (H)",up,LENGTHUNIT["US survey foot",0.304800609601219]],ID["EPSG",6360]]]';

const US_FT = 1200 / 3937;

/** The scan CRS the app resolves from a source WKT. */
function scanCrs(wkt: string): ChangeRasterCrs {
  const c = crsFromWkt(wkt);
  return { kind: 'projected', name: c.name, epsg: c.epsg, wkt, verticalDatum: c.verticalDatum, verticalEpsg: c.verticalEpsg, verticalLinearUnit: c.verticalLinearUnit, verticalUnitToMetres: c.verticalUnitToMetres };
}

/** Every keyword in a parsed WKT tree. */
function keywords(node: WktNode): string[] {
  return [node.keyword, ...wktChildNodes(node).flatMap(keywords)];
}

const VERTICAL_KEYWORDS = ['VERT_CS', 'VERTCRS', 'VERTICALCRS', 'VERT_DATUM', 'VDATUM', 'VERTICALDATUM', 'COMPD_CS', 'COMPOUNDCRS'];

/** The .prj has one horizontal CRS root and no vertical component anywhere. */
function expectHorizontalOnly(prj: string): void {
  const root = parseWkt(prj);
  expect(root).not.toBeNull();
  expect(['PROJCS', 'PROJCRS']).toContain(root!.keyword);
  expect(keywords(root!).filter((k) => VERTICAL_KEYWORDS.includes(k))).toEqual([]);
  const cs = wktChildNodes(root!).find((n) => n.keyword === 'CS');
  if (cs) expect(cs.children.some((c) => c.type === 'number' && c.value === 2)).toBe(true);
  const read = crsFromWkt(prj);
  expect(read.epsg).toBe(6341);
  expect(read.linearUnit).toBe('metre');
  expect(read.verticalEpsg).toBeUndefined();
  expect(read.verticalDatum).toBeUndefined();
  expect(read.verticalUnitToMetres).toBeUndefined();
}

/** A 1 m lattice on a gentle plane at a UTM 12N origin; heights in the scan's own vertical unit. */
function epoch(dz: number, verticalUnitToMetres: number, originZ: number): EpochCloud {
  const out: number[] = [];
  for (let y = 0; y <= 40; y++) for (let x = 0; x <= 40; x++) out.push(x, y, 0.02 * x + 0.01 * y + dz);
  return {
    positions: new Float32Array(out),
    origin: [431000, 4512000, originZ],
    crs: 'EPSG:6341',
    verticalDatum: 'NAVD88',
    linearUnitToMetres: 1,
    verticalUnitToMetres,
  };
}

/** The live compare sequence and the difference package the app offers. */
function compareAndPackage(dz: number, verticalUnitToMetres: number, wkt: string, originZ: number) {
  const before = epoch(0, verticalUnitToMetres, originZ);
  const after = epoch(dz, verticalUnitToMetres, originZ);
  const { span } = withheldEpochs({ beforeCloud: before, afterCloud: after }, {}, {});
  const run = runEpochComparison({
    beforeCloud: before, afterCloud: after, span,
    frames: { isGeographic: false, horizontalUnitKnown: true, horizontalUnitToMetres: 1 },
    verticalUnitToMetres, verticalUnitKnown: true,
  });
  if (!run.ok) throw new Error('no DTMs');
  const { dtms, cmp } = run;
  const crs = scanCrs(wkt);
  const files = packageChangeRaster(
    { diff: cmp.result.diff, ncols: dtms.cols, nrows: dtms.rows, cellSizeM: dtms.cellSizeM, xllCorner: dtms.before.originH1, yllCorner: dtms.before.originH2 },
    { crs, afterCrs: crs, valueUnit: 'metre', beforeScan: 'before.las', afterScan: 'after.las' },
  );
  const asc = files.asc();
  const lines = asc.trim().split('\n');
  const header = lines.filter((l) => /^[a-z]/i.test(l));
  const nodata = Number(header.find((l) => /^nodata_value/i.test(l))!.split(/\s+/)[1]);
  const values = lines.filter((l) => !/^[a-z]/i.test(l)).flatMap((l) => l.trim().split(/\s+/).map(Number)).filter((v) => v !== nodata);
  const side = (suffix: string) => files.sidecars.find((f) => f.suffix === suffix)?.text;
  return { header: header.filter((l) => !/^nodata_value/i.test(l)), values, prj: side('.prj')!, metadata: side('-metadata.txt')! };
}

describe('difference raster keeps the cell unit apart from the source height datum', () => {
  // Survey heights near 1500 US ft. The metre control sits at a zero height
  // origin: heights near 1500 m resolve to float32 steps of 2^-13 m in the
  // comparison, so a 3.048 m offset would read back on the neighbouring steps
  // (3.04797 / 3.04810) for a reason unrelated to units.
  const feet = compareAndPackage(10, US_FT, FTUS_COMPOUND_WKT1, 1500);
  const metres = compareAndPackage(3.048, 1, METRE_COMPOUND_WKT1, 0);

  it('stores a 10 US survey foot change as 3.048006 m in every compared cell', () => {
    expect(feet.values.length).toBeGreaterThan(100);
    for (const v of feet.values) expect(Math.abs(v - 10 * US_FT)).toBeLessThan(0.00001);
    for (const v of metres.values) expect(Math.abs(v - 3.048)).toBeLessThan(0.00001);
  });

  it('places the foot-height and metre-height pairs on the same projected cells', () => {
    expect(feet.header).toEqual(metres.header);
    expect(feet.values.length).toBe(metres.values.length);
  });

  it('writes the horizontal CRS only in the .prj, for both pairs', () => {
    expectHorizontalOnly(feet.prj);
    expectHorizontalOnly(metres.prj);
    expect(feet.prj).toBe(metres.prj);
    expect(feet.prj).toBe(UTM12N_WKT1);
  });

  it('states metres as the cell unit and names both height datums', () => {
    expect(feet.metadata).toContain('Cell value unit: metre');
    expect(feet.metadata).toContain('Before scan height datum: NAVD88 height (ftUS) (EPSG:6360), source heights in US survey ft');
    expect(feet.metadata).toContain('After scan height datum: NAVD88 height (ftUS) (EPSG:6360), source heights in US survey ft');
    expect(feet.metadata).toContain('Horizontal CRS: NAD83(2011) / UTM zone 12N');
    expect(feet.metadata).toContain('Projection file: horizontal CRS only, no vertical CRS');
    expect(metres.metadata).toContain('Before scan height datum: NAVD88 height (EPSG:5703), source heights in metres');
  });
});

describe('changeRasterSidecars height datums', () => {
  const common = { valueUnit: 'metre', beforeScan: 'a.las', afterScan: 'b.las', nodata: -9999 };

  it('takes the horizontal CRS from a WKT2 compound', () => {
    const out = changeRasterSidecars({ ...common, crs: scanCrs(FTUS_COMPOUND_WKT2) });
    expectHorizontalOnly(out.prj!);
    expect(out.prj!.startsWith('PROJCRS["NAD83(2011) / UTM zone 12N"')).toBe(true);
  });

  it('names a different datum for each scan when they differ', () => {
    const out = changeRasterSidecars({ ...common, crs: scanCrs(FTUS_COMPOUND_WKT1), afterCrs: scanCrs(METRE_COMPOUND_WKT1) });
    expect(out.metadata).toContain('Before scan height datum: NAVD88 height (ftUS) (EPSG:6360), source heights in US survey ft');
    expect(out.metadata).toContain('After scan height datum: NAVD88 height (EPSG:5703), source heights in metres');
  });

  it('says when a scan declares no height datum, keeping a declared unit', () => {
    const out = changeRasterSidecars({ ...common, crs: { kind: 'projected', name: 'UTM 12N', wkt: UTM12N_WKT1 }, afterCrs: { kind: 'projected', name: 'UTM 12N', wkt: UTM12N_WKT1, verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: US_FT } });
    expect(out.metadata).toContain('Before scan height datum: not declared\n');
    expect(out.metadata).toContain('After scan height datum: not declared, source heights in US survey ft');
  });

  it('writes the horizontal CRS when only an EPSG code is known', () => {
    const out = changeRasterSidecars({ ...common, crs: { kind: 'projected', name: 'NAD83(2011) / UTM zone 12N', epsg: 6341, verticalEpsg: 6360, verticalDatum: 'NAVD88 height (ftUS)' } });
    expectHorizontalOnly(out.prj!);
  });

  it('writes State Plane from its code, and refuses it when the scan is not in the unit of the code', () => {
    const zone5 = { kind: 'projected', name: 'EPSG:2229', epsg: 2229 } as const;
    const out = changeRasterSidecars({ ...common, crs: { ...zone5, linearUnit: 'us-survey-foot' } });
    expect(crsFromWkt(out.prj!)).toMatchObject({ epsg: 2229, linearUnit: 'us-survey-foot' });
    expect(() => changeRasterSidecars({ ...common, crs: { ...zone5, linearUnit: 'unknown' } })).toThrow(/EPSG:2229 is defined in US survey feet/);
    expect(() => changeRasterSidecars({ ...common, crs: { ...zone5, linearUnit: 'metre' } })).toThrow(/gives its coordinates in metres/);
  });

  it('refuses a CRS whose horizontal part cannot be separated, and keeps the earlier refusals', () => {
    const geographic3d = 'GEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563]],CS[ellipsoidal,3],AXIS["latitude",north],AXIS["longitude",east],AXIS["ellipsoidal height",up,LENGTHUNIT["metre",1]],ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",4979]]';
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'geographic', name: 'WGS 84', wkt: geographic3d } })).toThrow(/horizontal part/);
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'projected', name: 'Height only', wkt: NAVD88_FTUS_WKT1 } })).toThrow(ChangeRasterRefusal);
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'unknown', name: '?' } })).toThrow(/no declared coordinate reference system/);
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'geocentric', name: 'ECEF' } })).toThrow(/geocentric/);
    expect(() => changeRasterSidecars({ ...common, crs: { kind: 'projected', name: 'Odd', epsg: 9990 } })).toThrow(/no projection definition/);
  });
});
