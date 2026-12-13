# Measurement export check

Inputs for tests/measurementExportGdal.test.ts, which writes the measurement
CSV, GeoJSON and site KML through the app's export actions and reads them back
with `check.py` (GDAL with the LIBKML driver, and pyproj).

- `feet.wkt`: WGS 84 + NAVD88 height (ftUS), EPSG 4326 + 6360.
- `metres.wkt`: WGS 84 + NAVD88 height, EPSG 4326 + 5703.
- `egm96.wkt`: WGS 84 / UTM zone 12N + EGM96 height, EPSG 32612 + 5773.
- `navd88.wkt`: WGS 84 / UTM zone 12N + NAVD88 height, EPSG 32612 + 5703.

The WKT files were written with `gdalsrsinfo -o wkt1` from the EPSG registry.
The checks follow OGC KML 2.2, sections 10.5 and 10.8.
