/**
 * gdaHelmert.ts: GDA94 to GDA2020 by EPSG:8048 "GDA94 to GDA2020 (1)".
 *
 * The conformal 7-parameter Helmert on geocentric coordinates, coordinate
 * frame rotation convention (EPSG method 9607), stated accuracy 0.01 m. The
 * distortion model (EPSG:8447) is not applied. Parameters as the pinned PROJ
 * 9.8.1 database gives them, `projinfo -o PROJ EPSG:8048`:
 *
 *   +step +proj=cart +ellps=GRS80
 *   +step +proj=helmert +x=0.06155 +y=-0.01087 +z=-0.04019 +rx=-0.0394924
 *         +ry=-0.0327221 +rz=-0.0328979 +s=-0.009994 +convention=coordinate_frame
 *   +step +inv +proj=cart +ellps=GRS80
 *
 * Translations in metres, rotations in arc-seconds, scale in parts per
 * million (-9.994 ppb). Geodetic to geocentric is on GRS80 at height 0; the
 * height that comes back is dropped, as PROJ's push/pop of the third
 * coordinate does for a 2D point. The rotation matrix is the small-angle one
 * PROJ's helmert uses, and the reverse direction applies its transpose, as
 * PROJ does.
 */

/** GRS80 semi-major axis, metres. */
const GRS80_A = 6378137;
/** GRS80 inverse flattening. */
const GRS80_INV_F = 298.257222101;
const F = 1 / GRS80_INV_F;
const E2 = F * (2 - F);
const B = GRS80_A * (1 - F);

const ARCSEC = Math.PI / (180 * 3600);
const DEG = Math.PI / 180;

/** EPSG:8048 as PROJ 9.8.1 gives it (see the file header). */
export const GDA94_TO_GDA2020 = {
  epsg: 8048,
  name: 'GDA94 to GDA2020 (1)',
  accuracyMetres: 0.01,
  tx: 0.06155,
  ty: -0.01087,
  tz: -0.04019,
  rxArcsec: -0.0394924,
  ryArcsec: -0.0327221,
  rzArcsec: -0.0328979,
  scalePpm: -0.009994,
} as const;

type Vec3 = [number, number, number];

function geodeticToEcef(lonDeg: number, latDeg: number): Vec3 {
  const lon = lonDeg * DEG;
  const lat = latDeg * DEG;
  const sl = Math.sin(lat);
  const n = GRS80_A / Math.sqrt(1 - E2 * sl * sl);
  const cl = Math.cos(lat);
  return [n * cl * Math.cos(lon), n * cl * Math.sin(lon), n * (1 - E2) * sl];
}

function ecefToGeodetic([x, y, z]: Vec3): [number, number] {
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  // Bowring's start, then fixed-point steps on latitude until it settles.
  const ep2 = (GRS80_A * GRS80_A - B * B) / (B * B);
  const theta = Math.atan2(z * GRS80_A, p * B);
  let lat = Math.atan2(z + ep2 * B * Math.sin(theta) ** 3, p - E2 * GRS80_A * Math.cos(theta) ** 3);
  for (let k = 0; k < 5; k++) {
    const sl = Math.sin(lat);
    const n = GRS80_A / Math.sqrt(1 - E2 * sl * sl);
    const next = Math.atan2(z + E2 * n * sl, p);
    if (Math.abs(next - lat) < 1e-15) { lat = next; break; }
    lat = next;
  }
  return [lon / DEG, lat / DEG];
}

const P = GDA94_TO_GDA2020;
const RX = P.rxArcsec * ARCSEC;
const RY = P.ryArcsec * ARCSEC;
const RZ = P.rzArcsec * ARCSEC;
const SCALE = 1 + P.scalePpm * 1e-6;
// Coordinate frame rotation, small-angle form (rows of R).
const R: readonly [Vec3, Vec3, Vec3] = [
  [1, RZ, -RY],
  [-RZ, 1, RX],
  [RY, -RX, 1],
];

function forward([x, y, z]: Vec3): Vec3 {
  return [
    SCALE * (R[0][0] * x + R[0][1] * y + R[0][2] * z) + P.tx,
    SCALE * (R[1][0] * x + R[1][1] * y + R[1][2] * z) + P.ty,
    SCALE * (R[2][0] * x + R[2][1] * y + R[2][2] * z) + P.tz,
  ];
}

function reverse([X, Y, Z]: Vec3): Vec3 {
  const x = (X - P.tx) / SCALE;
  const y = (Y - P.ty) / SCALE;
  const z = (Z - P.tz) / SCALE;
  return [
    R[0][0] * x + R[1][0] * y + R[2][0] * z,
    R[0][1] * x + R[1][1] * y + R[2][1] * z,
    R[0][2] * x + R[1][2] * y + R[2][2] * z,
  ];
}

/** GDA94 longitude and latitude (degrees) to GDA2020 by EPSG:8048. */
export function gda94ToGda2020(lonDeg: number, latDeg: number): [number, number] {
  return ecefToGeodetic(forward(geodeticToEcef(lonDeg, latDeg)));
}

/** GDA2020 longitude and latitude (degrees) to GDA94 by the reverse of EPSG:8048. */
export function gda2020ToGda94(lonDeg: number, latDeg: number): [number, number] {
  return ecefToGeodetic(reverse(geodeticToEcef(lonDeg, latDeg)));
}
