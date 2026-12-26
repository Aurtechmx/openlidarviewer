/** A 2 by 2 DEM package of a scan in EPSG:32610 with the vertical reference it states. */
import { assembleDemPackage } from '../../src/terrain/export/demPackage';
import type { DtmGrid } from '../../src/terrain/ground/cellConfidence';
import { DEM_PKG_OPTS, demResultAround, demResultFor } from './demPackageFixture';

export interface GeoidStatement {
  readonly verticalEpsg: number;
  readonly verticalDatum: string;
  readonly verticalGeoid?: string;
}

/** The analysis result of that scan. */
export function geoidResult(scan: GeoidStatement, unit = 1): ReturnType<typeof demResultAround> {
  const flat = {
    z: new Float32Array(4).fill(5), coverage: new Uint8Array(4).fill(2), counts: new Uint32Array(4).fill(2),
    confidence: new Float32Array(4).fill(90), interpDistanceCells: new Float32Array(4), originH1: 0, originH2: 0, cols: 2, rows: 2, cellSizeM: 1,
  };
  return demResultAround({ ...demResultFor(flat, unit).dtm, verticalEpsg: scan.verticalEpsg, verticalDatum: scan.verticalDatum } as DtmGrid);
}

export function geoidPackage(scan: GeoidStatement, unit = 1): ReadonlyMap<string, Uint8Array> {
  const { entries } = assembleDemPackage(geoidResult(scan, unit), {
    ...DEM_PKG_OPTS, linearUnit: 'metre', verticalUnitToMetres: unit, verticalGeoid: scan.verticalGeoid ?? null,
  });
  return new Map(entries.map((e) => [e.name, e.bytes]));
}
