import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { canopyMask, packageDsm } from '../src/terrain/surface/topSurface';
import { textOf, extractEntry } from './helpers/zipReader';

const DTM_Z = new Float32Array([10, 10, 10, 10]);
const CANOPY = new Float32Array([2, NaN, 5, NaN]);

describe('packageDsm', () => {
  it('uses the stored top surface and its own mask', () => {
    const out = packageDsm({ z: new Float32Array([12, 9, NaN, 30]), coverage: new Uint8Array([1, 1, 0, 1]) }, DTM_Z, new Uint8Array([2, 2, 2, 0]), CANOPY);
    expect(out.source).toBe('measured');
    expect(Array.from(out.coverage)).toEqual([1, 1, 0, 1]);
    expect([out.z[0], out.z[1], out.z[3]]).toEqual([12, 9, 30]);
  });

  it('reconstructs only a result saved without its tops, and says so', () => {
    const out = packageDsm(undefined, DTM_Z, new Uint8Array([0, 2, 2, 2]), CANOPY);
    expect(out.source).toBe('reconstructed');
    expect(Array.from(out.coverage)).toEqual([0, 0, 1, 0]);
    expect(out.z[2]).toBe(15);
    expect(Array.from(canopyMask(CANOPY))).toEqual([1, 0, 1, 0]);
  });
});

const ND = -9999;
const ORIGIN = { x: 510000, y: 4200000, z: 100 };

function run(pts: number[], codes: number[], extra: Record<string, unknown> = {}) {
  return analyseContours(Float32Array.from(pts), {
    cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, intervalM: 1,
    crs: 'EPSG:26912', verticalDatum: 'NAVD88', classification: Uint8Array.from(codes), trustGroundClassification: true, ...extra,
  });
}

/** Both encodings of one raster, rows from the south. */
function rasters(zip: Uint8Array, kind: string, cols: number, rows: number) {
  const asc = textOf(zip, `t-${kind}.asc`).trim().split(/\r?\n/).slice(6).reverse().flatMap((l) => l.trim().split(/\s+/).map(Number));
  const tif = extractEntry(zip, `t-${kind}.tif`)!;
  const dv = new DataView(tif.buffer, tif.byteOffset, tif.byteLength);
  const ifd = dv.getUint32(4, true);
  let strip = 0;
  for (let k = 0; k < dv.getUint16(ifd, true); k++) if (dv.getUint16(ifd + 2 + 12 * k, true) === 273) strip = dv.getUint32(ifd + 10 + 12 * k, true);
  const at = (c: number, r: number) => dv.getFloat32(strip + 4 * ((rows - 1 - r) * cols + c), true);
  return { asc: (c: number, r: number) => asc[r * cols + c], tif: at };
}

function pack(r: ReturnType<typeof run>) {
  const zip = buildDemPackage(r, { basename: 't', worldOrigin: ORIGIN, linearUnit: 'metre', generationDateIso: '2026-01-01T00:00:00Z' });
  const of = (k: string) => rasters(zip, k, r.dtm.cols, r.dtm.rows);
  return { dsm: of('dsm'), dtm: of('dtm'), chm: of('chm'), readme: textOf(zip, 't-README.txt') };
}

describe('DEM package top surface', () => {
  const pts: number[] = [], codes: number[] = [];
  const add = (x: number, y: number, z: number, c: number) => { pts.push(x, y, z); codes.push(c); };
  for (let y = 0; y < 22; y++) for (let x = 0; x < 36; x++) {
    if (x < 10) add(x + 0.4, y + 0.4, 2, 2);
    // A hole in the ground: its only return lies below the fill around it.
    const hole = x === 5 && y === 11;
    if (hole) { pts.splice(-3); codes.pop(); add(x + 0.4, y + 0.4, 1, 6); } else add(x + 0.4, y + 0.4, 12, 5);
  }
  const r = run(pts, codes, { gridExtent: { minH1: 0, minH2: 0, maxH1: 35, maxH2: 21 } });
  const p = pack(r);

  it('keeps a canopy top where there is no terrain estimate', () => {
    for (const enc of ['asc', 'tif'] as const) {
      expect(p.dsm[enc](30, 10)).toBe(112);
      expect(p.dtm[enc](30, 10)).toBe(ND);
      expect(p.chm[enc](30, 10)).toBe(ND);
    }
    expect(p.readme).toMatch(/DSM cells with no terrain estimate and no CHM: \d+/);
  });

  it('adds the vertical origin once where both layers exist', () => {
    for (const enc of ['asc', 'tif'] as const) {
      expect(p.dsm[enc](2, 10)).toBe(112);
      expect(p.dtm[enc](2, 10)).toBe(102);
      expect(p.chm[enc](2, 10)).toBe(10);
    }
  });

  it('does not raise a top that lies below the terrain estimate', () => {
    for (const enc of ['asc', 'tif'] as const) {
      expect(p.dtm[enc](5, 11)).toBeCloseTo(102, 5);
      expect(p.dsm[enc](5, 11)).toBe(101);
      expect(p.chm[enc](5, 11)).toBe(0);
    }
    expect(p.readme).toMatch(/DSM cells below the terrain estimate, where CHM is 0: 1$/m);
  });
});

describe('a selection with no ground at all', () => {
  const pts: number[] = [], codes: number[] = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 12; x++) { pts.push(x + 0.25, y + 0.25, 9 + x); codes.push(5); }
  it.each([
    ['trusted, on the point bounds', {}],
    ['filtered, on the point bounds', { trustGroundClassification: false }],
    ['auto, on a fixed extent', { trustGroundClassification: undefined, gridExtent: { minH1: 0, minH2: 0, maxH1: 11, maxH2: 7 } }],
  ])('%s: every top is exported and no terrain is', (_n, extra) => {
    const r = run(pts, codes, extra);
    expect([r.dtm.cols, r.dtm.rows]).toEqual([12, 8]);
    expect(r.quality.readiness).toBe('blocked');
    const p = pack(r);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 12; x++) {
      expect(p.dsm.asc(x, y)).toBe(109 + x);
      expect(p.dsm.tif(x, y)).toBe(109 + x);
      expect(p.dtm.tif(x, y)).toBe(ND);
      expect(p.chm.tif(x, y)).toBe(ND);
    }
  });
});
