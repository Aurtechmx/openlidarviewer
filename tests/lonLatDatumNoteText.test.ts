/**
 * lonLatDatumNoteText.test.ts: the full datum note the KML and GeoJSON exports
 * carry, for one point on each EPSG transformation to WGS 84 OLV carries and
 * for points outside every area of use. The image layer shares the sentence
 * parts (`src/geo/datumNotes.ts`), so this pins the export text word for word.
 */
import { describe, it, expect } from 'vitest';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const crs = (kind: 'geographic' | 'projected', epsg: number): ResolvedCrs => ({
  kind, name: `EPSG:${epsg}`, epsg, linearUnit: kind === 'geographic' ? 'unknown' : 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
});

const NOTES: [kind: 'geographic' | 'projected', epsg: number, x: number, y: number, note: string][] = [
  ["geographic", 4269, -100, 40,
    "Approximate positions (about 1 to 2 m): the source CRS is on NAD83. Datum transformation applied: NAD83 to WGS 84 (1) (EPSG:1188), a null transformation with a published accuracy of 4 m, so the longitude and latitude are unchanged. NAD83 and WGS 84 differ by about 1 to 2 m (0.9 to 1.6 m for NAD83(2011) against WGS 84 in the conterminous United States in 2026). Each point takes the transformation PROJ selects where it lies, so points elsewhere in the scan can take another one or none."],
  ["geographic", 4269, -157.86, 21.31,
    "Approximate positions (up to 4 m): the source CRS is on NAD83. Datum transformation applied: NAD83 to WGS 84 (3) (EPSG:1252), a geocentric translation with a published accuracy of 4 m. Each point takes the transformation PROJ selects where it lies, so points elsewhere in the scan can take another one or none."],
  ["geographic", 4269, 178, 52,
    "Approximate positions (up to 8 m): the source CRS is on NAD83. Datum transformation applied: NAD83 to WGS 84 (2) (EPSG:1251), a geocentric translation with a published accuracy of 8 m. Each point takes the transformation PROJ selects where it lies, so points elsewhere in the scan can take another one or none."],
  ["geographic", 4269, -66.1, 18.4,
    "Approximate positions (up to 8 m): the source CRS is on NAD83. No EPSG transformation to WGS 84 applies at the scan origin, so positions there are unchanged. NAD83 and WGS 84 differ by about 1 to 2 m (0.9 to 1.6 m for NAD83(2011) against WGS 84 in the conterminous United States in 2026). A point inside the area of use of NAD83 to WGS 84 (3) (EPSG:1252, 4 m) or NAD83 to WGS 84 (2) (EPSG:1251, 8 m) is moved by that geocentric translation."],
  ["geographic", 6318, -100, 40,
    "Approximate positions (about 1 to 2 m): the source CRS is on NAD83. Datum transformation applied: NAD83(2011) to WGS 84 (1) (EPSG:9774), a null transformation with a published accuracy of 2 m, so the longitude and latitude are unchanged. NAD83 and WGS 84 differ by about 1 to 2 m (0.9 to 1.6 m for NAD83(2011) against WGS 84 in the conterminous United States in 2026)."],
  ["geographic", 6318, 10, 50,
    "Approximate positions (about 1 to 2 m): the source CRS is on NAD83. NAD83 is treated here as identical to WGS 84, but the two differ by about 1 to 2 m (0.9 to 1.6 m for NAD83(2011) against WGS 84 in the conterminous United States in 2026); no NAD83 to WGS 84 transformation was applied."],
  ["geographic", 4258, 10, 50,
    "Approximate positions (about 1 m): the source CRS is on ETRS89. Datum transformation applied: ETRS89 to WGS 84 (1) (EPSG:1149), a null transformation with a published accuracy of 1 m, so the longitude and latitude are unchanged. ETRS89 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["geographic", 4258, -30, 20,
    "Approximate positions (about 1 m): the source CRS is on ETRS89, which is treated here as identical to WGS 84. ETRS89 is fixed to its tectonic plate, so the difference grows each year; no ETRS89 to WGS 84 transformation was applied."],
  ["projected", 3794, 462000, 101000,
    "Approximate positions (about 1 m): the source CRS is on ETRS89. Datum transformation applied: Slovenia 1996 to WGS 84 (1) (EPSG:15976), a null transformation with a published accuracy of 1 m, so the longitude and latitude are unchanged. ETRS89 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["geographic", 4283, 151.2, -33.87,
    "Approximate positions (about 2 m): the source CRS is on GDA94. Datum transformation applied: GDA94 to WGS 84 (1) (EPSG:1150), a null transformation with a published accuracy of 3 m, so the longitude and latitude are unchanged. GDA94 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["geographic", 4283, 175, -41,
    "Approximate positions (about 2 m): the source CRS is on GDA94, which is treated here as identical to WGS 84. GDA94 is fixed to its tectonic plate, so the difference grows each year; no GDA94 to WGS 84 transformation was applied."],
  ["geographic", 7844, 151.2, -33.87,
    "Approximate positions (about 0.4 m): the source CRS is on GDA2020. Datum transformation applied: GDA2020 to WGS 84 (2) (EPSG:8450), a null transformation with a published accuracy of 3 m, so the longitude and latitude are unchanged. GDA2020 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["geographic", 4167, 174.78, -41.29,
    "Approximate positions (about 1 m): the source CRS is on NZGD2000. Datum transformation applied: NZGD2000 to WGS 84 (1) (EPSG:1565), a null transformation with a published accuracy of 1 m, so the longitude and latitude are unchanged. NZGD2000 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["geographic", 4171, 2.35, 48.85,
    "Approximate positions (about 1 m): the source CRS is on RGF93. Datum transformation applied: RGF93 v1 to WGS 84 (1) (EPSG:1671), a null transformation with a published accuracy of 1 m, so the longitude and latitude are unchanged. RGF93 is fixed to its tectonic plate, so its difference from WGS 84 grows each year."],
  ["projected", 26904, 618000, 2357000,
    "Approximate positions (up to 4 m): the source CRS is on NAD83. Datum transformation applied: NAD83 to WGS 84 (3) (EPSG:1252), a geocentric translation with a published accuracy of 4 m. Each point takes the transformation PROJ selects where it lies, so points elsewhere in the scan can take another one or none."],
];

describe('export datum note text', () => {
  it.each(NOTES)('%s EPSG:%i at (%d, %d)', (kind, epsg, x, y, note) => {
    const r = resolveLocalToLonLat(crs(kind, epsg), [x, y, 0]);
    expect(r.ok).toBe(true);
    expect(r.ok && r.datumCaveat).toBe(note);
  });
});
