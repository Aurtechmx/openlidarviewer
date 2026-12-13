# New York ground windows for the DEM package tests

`windows.json` holds four 2 m x 2 m windows of ground (class 2) returns: an id,
the checkpoint easting and northing, and the points as easting, northing and
height. The frame is NAD83(2011) / UTM zone 18N (EPSG:6347) with NAVD88 heights
in metres (EPSG:5703). NVA22031 and NVA22065 leave cells without points, so the
packages built from them carry NoData cells.

The points are excerpts of public New York State lidar.

- Points: New York State Southeast Four County 2022 lidar, LAS tiles from the
  New York State tile index,
  https://orthos.its.ny.gov/arcgis/rest/services/vector/las_indexes/MapServer/4
  (tiles u_5415066500_2022, u_5355057950_2022, u_5865057950_2022 and
  u_5220065300_2022 at https://gisdata.ny.gov/elevation/LIDAR/NYS_Southeast4County2022/).
- Project and CRS: USGS project index for NY_SouthEast4County_A22,
  https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/LPC/Projects/NY_SouthEast4County_A22/NY_SE4County_1_A22/NY_SE4County_1_A22.vpc
- Window locations: the checkpoint ids from the Southern Region survey report,
  https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/metadata/NY_SouthEast4County_A22/NY_SE4County_1_A22/reports/lidar_mapping_report/survey_reports/G22AC00442_NYSDEP_Lidar_2022_SurveyReport_SouthernRegion.pdf

Used by tests/demPackageRasters.test.ts and tests/demPackageGdal.test.ts.
