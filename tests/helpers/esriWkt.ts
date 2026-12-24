/** Coordinate systems in the WKT that Esri software and GDAL's ASCII grid driver write to a .prj file. */
const geographic = (name: string, datum: string, spheroid: string): string =>
  `GEOGCS["${name}",DATUM["${datum}",SPHEROID[${spheroid}]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]`;

/** EPSG:32613. */
export const UTM_13N = `PROJCS["WGS_1984_UTM_Zone_13N",${geographic('GCS_WGS_1984', 'D_WGS_1984', '"WGS_1984",6378137.0,298.257223563')},PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-105.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]`;
/** EPSG:32610. */
export const UTM_10N = UTM_13N.replace('Zone_13N', 'Zone_10N').replace('-105.0', '-123.0');

/** EPSG:2227, with the standard parallels the other way round and the false easting of ArcGIS. */
export const CALIFORNIA_3 = `PROJCS["NAD_1983_StatePlane_California_III_FIPS_0403_Feet",${geographic('GCS_North_American_1983', 'D_North_American_1983', '"GRS_1980",6378137.0,298.257222101')},PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",6561666.666666666],PARAMETER["False_Northing",1640416.666666667],PARAMETER["Central_Meridian",-120.5],PARAMETER["Standard_Parallel_1",37.06666666666667],PARAMETER["Standard_Parallel_2",38.43333333333333],PARAMETER["Latitude_Of_Origin",36.5],UNIT["Foot_US",0.3048006096012192]]`;

export const vertical = (name: string, o: { shift?: number; direction?: number; unit?: string } = {}): string =>
  `VERTCS["${name}",VDATUM["North_American_Vertical_Datum_1988"],PARAMETER["Vertical_Shift",${(o.shift ?? 0).toFixed(1)}],PARAMETER["Direction",${(o.direction ?? 1).toFixed(1)}],UNIT[${o.unit ?? '"Meter",1.0'}]]`;
export const NAVD88 = vertical('NAVD_1988');
