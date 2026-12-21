/**
 * EPSG:2227, NAD83 / California zone 3 (ftUS): a CRS OLV holds no projection
 * definition for. The output of
 *
 *   projinfo -q -o WKT1_GDAL --single-line EPSG:2227
 *
 * from PROJ 9.8.1. At E 6013000.00, N 2113000.00 `proj -V` gives a convergence
 * of -1.16243582, so true north is 1.16243582 deg east of grid north.
 */
export const WKT1_2227 =
  "PROJCS[\"NAD83 / California zone 3 (ftUS)\",GEOGCS[\"NAD83\",DATUM[\"North_American_Datum_1983\",SPHEROID[\"GRS 1980\",6378137,298.257222101,AUTHORITY[\"EPSG\",\"7019\"]],AUTHORITY[\"EPSG\",\"6269\"]],PRIMEM[\"Greenwich\",0,AUTHORITY[\"EPSG\",\"8901\"]],UNIT[\"degree\",0.0174532925199433,AUTHORITY[\"EPSG\",\"9122\"]],AUTHORITY[\"EPSG\",\"4269\"]],PROJECTION[\"Lambert_Conformal_Conic_2SP\"],PARAMETER[\"latitude_of_origin\",36.5],PARAMETER[\"central_meridian\",-120.5],PARAMETER[\"standard_parallel_1\",38.4333333333333],PARAMETER[\"standard_parallel_2\",37.0666666666667],PARAMETER[\"false_easting\",6561666.667],PARAMETER[\"false_northing\",1640416.667],UNIT[\"US survey foot\",0.304800609601219,AUTHORITY[\"EPSG\",\"9003\"]],AXIS[\"Easting\",EAST],AXIS[\"Northing\",NORTH],AUTHORITY[\"EPSG\",\"2227\"]]";

/** OLV's angle of true north from grid north at E 6013000, N 2113000 (PROJ 9.8.1). */
export const TRUE_NORTH_2227_DEG = 1.16243582;
