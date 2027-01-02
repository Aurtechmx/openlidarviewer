/**
 * groundPointsExport.test.ts: whole-file ground selection from a LAS file and
 * the CSV, metadata.json and README.md written from it.
 */
import { describe, it, expect } from 'vitest';
import { writeLas, writeLas14 } from '../src/convert/writeLas';
import { lasToLaz } from '../src/convert/lazWrite';
import { wktForEpsg } from '../src/io/epsgWkt';
import { readLasFileHeader } from '../src/io/lasRecordWalk';
import { GEOCENTRIC_ADVICE, GEOCENTRIC_REASON } from '../src/geo/CrsValidation';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { buildGroundPointsOutput, GroundSelectionRefusal, recordCeil, selectGroundPoints, type GroundSelection } from '../src/terrain/export/groundPointsExport';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';

const SCALE: [number, number, number] = [0.01, 0.01, 0.01];
const OFFSET: [number, number, number] = [500000, 4100000, 0];

/** Seeded generator. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Pt {
  x: number;
  y: number;
  z: number;
  c: number;
  f?: number;
}

function lasFile(points: Pt[], opts: { epsg?: number; geographic?: boolean } = {}): File {
  const g: GlobalPoints = {
    count: points.length,
    x: Float64Array.from(points.map((p) => p.x)),
    y: Float64Array.from(points.map((p) => p.y)),
    z: Float64Array.from(points.map((p) => p.z)),
    classification: Uint8Array.from(points.map((p) => p.c)),
    classificationFlags: Uint8Array.from(points.map((p) => p.f ?? 0)),
  };
  const bytes = writeLas(g, {
    epsg: opts.epsg ?? 32612,
    isGeographic: opts.geographic ?? false,
    linearUnitCode: opts.geographic ? null : 9001,
    quantisation: opts.geographic ? undefined : { scale: SCALE, offset: OFFSET },
  });
  return new File([bytes as Uint8Array<ArrayBuffer>], 'synthetic.las');
}

/** A 200 m square survey: ground on a gentle slope, some vegetation, some flagged returns. */
function survey(seed = 1): Pt[] {
  const r = rng(seed);
  const pts: Pt[] = [];
  for (let k = 0; k < 4000; k++) {
    const x = 500000 + Math.round(r() * 20000) / 100;
    const y = 4100000 + Math.round(r() * 20000) / 100;
    const ground = r() < 0.6;
    const z = Math.round((100 + (x - 500000) * 0.05 + (ground ? 0 : 3 + r() * 10)) * 100) / 100;
    const f = ground && r() < 0.03 ? 4 : ground && r() < 0.03 ? 1 : 0;
    pts.push({ x, y, z, c: ground ? 2 : 5, f });
  }
  // A return exactly on a 10 m cell edge, and two duplicates of one position.
  pts.push({ x: 500050, y: 4100050, z: 102.5, c: 2 }, { x: 500123.45, y: 4100067.89, z: 106, c: 2 }, { x: 500123.45, y: 4100067.89, z: 106.5, c: 2 });
  return pts;
}

const software = { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'test' };

async function output(sel: GroundSelection, frame: 'survey' | 'local') {
  return buildGroundPointsOutput({ selection: sel, frame, sourceName: 'synthetic.las', sourceSha256: null, sourceSha256Note: 'not computed in this test', createdAt: '2026-12-14T00:00:00.000Z', software });
}

describe('recordCeil', () => {
  it('is the exact smallest record integer at or above a value', () => {
    expect(recordCeil(500050, 0.01, 500000)).toBe(5000);
    expect(recordCeil(500050.001, 0.01, 500000)).toBe(5001);
    expect(recordCeil(499999.995, 0.01, 500000)).toBe(0);
    expect(recordCeil(0.3, 0.1, 0)).toBe(3);
  });
});

describe('selectGroundPoints', () => {
  it('counts every exclusion and keeps one return per occupied cell', async () => {
    const pts = survey();
    const sel = await selectGroundPoints({ file: lasFile(pts), spacing: 10 });
    const ground = pts.filter((p) => p.c === 2);
    expect(sel.counts.records).toBe(pts.length);
    expect(sel.counts.ground).toBe(ground.length);
    expect(sel.counts.withheld).toBe(ground.filter((p) => p.f === 4).length);
    expect(sel.counts.synthetic).toBe(ground.filter((p) => p.f === 1).length);
    expect(sel.counts.eligible).toBe(ground.filter((p) => !p.f).length);
    expect(sel.counts.withheld).toBeGreaterThan(0);
    expect(sel.counts.synthetic).toBeGreaterThan(0);
    const cells = new Set(sel.rows.map((r) => `${r.i},${r.j}`));
    expect(cells.size).toBe(sel.rows.length);
    expect(sel.rows.length).toBeLessThanOrEqual(400);
    expect(sel.grid).toMatchObject({ sx: 1000, sy: 1000 });
  });

  it('selects the same records, rows and CSV digest for any read part size', async () => {
    const file = lasFile(survey(2));
    const a = await selectGroundPoints({ file, spacing: 5 });
    const b = await selectGroundPoints({ file, spacing: 5, partBytes: 20 * 7 });
    const c = await selectGroundPoints({ file, spacing: 5, partBytes: 20 * 1000 });
    expect(b.rows).toEqual(a.rows);
    expect(c.rows).toEqual(a.rows);
    const [oa, ob] = [await output(a, 'survey'), await output(b, 'survey')];
    expect((ob.metadata.csv as { sha256: string }).sha256).toBe((oa.metadata.csv as { sha256: string }).sha256);
  });

  it('refuses a file with no ground-classified returns', async () => {
    const pts = survey().map((p) => ({ ...p, c: 1 }));
    await expect(selectGroundPoints({ file: lasFile(pts), spacing: 10 })).rejects.toThrow(/no returns classified as ground/);
  });

  it('refuses a file that ends before its declared records', async () => {
    const full = lasFile(survey());
    const cut = new File([full.slice(0, full.size - 20 * 10)], 'cut.las');
    await expect(selectGroundPoints({ file: cut, spacing: 10 })).rejects.toThrow(GroundSelectionRefusal);
    await expect(selectGroundPoints({ file: cut, spacing: 10 })).rejects.toThrow(/ends after/);
  });

  it('refuses a LAS or LAZ that holds more records than its header declares', async () => {
    const bytes = new Uint8Array(await lasFile(survey()).arrayBuffer());
    const low = (u: Uint8Array, name: string, count: number): File => {
      const out = u.slice();
      new DataView(out.buffer).setUint32(107, count, true);
      return new File([out as Uint8Array<ArrayBuffer>], name);
    };
    const passes: number[] = [];
    const select = (file: File): Promise<GroundSelection> => selectGroundPoints({ file, spacing: 10, onProgress: (pass) => passes.push(pass) });
    const step = 'Correct the point count in the header to open them. Nothing was written.';
    await expect(select(low(bytes, 'low.las', 3000))).rejects.toThrow(
      new GroundSelectionRefusal(`The LAS header declares 3,000 points, but the file holds 4,003. The last 1,003 were not read. ${step}`));
    await expect(select(low(lasToLaz(bytes, 1000), 'low.laz', 3000))).rejects.toThrow(
      new GroundSelectionRefusal(`The LAZ header declares 3,000 points, but the file holds at least 4,000. The points past the declared count were not read. ${step}`));
    expect(passes).toEqual([]);
    // Bytes of another kind behind the points are not records.
    const followed = new File([bytes as Uint8Array<ArrayBuffer>, new Uint8Array(333).map((_, i) => (i * 37) % 251)], 'followed.las');
    expect((await select(followed)).counts.records).toBe(4003);
    expect((await select(new File([lasToLaz(bytes, 1000) as Uint8Array<ArrayBuffer>], 'whole.laz'))).counts.records).toBe(4003);
  });

  it('refuses geographic coordinates', async () => {
    const pts = survey().map((p) => ({ ...p, x: -110 + (p.x - 500000) * 1e-5, y: 40 + (p.y - 4100000) * 1e-5 }));
    await expect(selectGroundPoints({ file: lasFile(pts, { epsg: 4326, geographic: true }), spacing: 10 })).rejects.toThrow(/geographic/);
  });

  describe('a geocentric file', () => {
    /** Ground on a line along Z at the equator: 33 m apart end to end, and one X, Y position. */
    const line = (x: number, y: number): GlobalPoints => ({
      count: 33,
      x: new Float64Array(33).fill(x),
      y: new Float64Array(33).fill(y),
      z: Float64Array.from({ length: 33 }, (_, i) => i),
      classification: new Uint8Array(33).fill(2),
      classificationFlags: new Uint8Array(33),
    });
    const wktLas = (epsg: number | null, wkt: string, x: number, y: number): Uint8Array =>
      writeLas14(line(x, y), { epsg, wkt, linearUnitCode: 9001, quantisation: { scale: SCALE, offset: [x, y, 0] } });
    const wkt4978 = wktForEpsg(4978)!;
    /** GeoTIFF keys for EPSG:4978, with GTModelType 3 and the code in GeographicType, or as this app's LAS 1.2 writer stores a code. */
    const keyLas = (modelType3: boolean): Uint8Array => {
      const b = writeLas(line(6378137, 0), { epsg: 4978, linearUnitCode: 9001, quantisation: { scale: SCALE, offset: [6378137, 0, 0] } });
      if (!modelType3) return b;
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      let at = 227;
      while (!(v.getUint16(at, true) === 1024 && v.getUint16(at + 8, true) === 3072)) at++;
      v.setUint16(at + 6, 3, true);
      v.setUint16(at + 8, 2048, true);
      return b;
    };
    const fileOf = (b: Uint8Array, name: string): File => new File([b as Uint8Array<ArrayBuffer>], name);

    it.each<[string, () => File]>([
      ['LAS, WKT with a code', () => fileOf(wktLas(4978, wkt4978, 6378137, 0), 'a.las')],
      ['LAS, WKT with no code', () => fileOf(wktLas(null, wkt4978.replace(/,AUTHORITY\["EPSG","4978"\]/, ''), 6378137, 0), 'b.las')],
      ['LAZ, WKT with a code', () => fileOf(lasToLaz(wktLas(4978, wkt4978, 6378137, 0)), 'c.laz')],
      ['LAS, GeoTIFF model type 3', () => fileOf(keyLas(true), 'd.las')],
      ['LAS, code in the projected GeoTIFF key', () => fileOf(keyLas(false), 'e.las')],
    ])('is refused with the reason and what to do: %s', async (_name, file) => {
      const want = new GroundSelectionRefusal(`${GEOCENTRIC_REASON} ${GEOCENTRIC_ADVICE}`);
      await expect(selectGroundPoints({ file: file(), spacing: 1 })).rejects.toThrow(want);
      await expect(selectGroundPoints({ file: file(), budget: 20 })).rejects.toThrow(want);
    });

    it('with no code in its WKT is still read as geocentric', async () => {
      const { header } = await readLasFileHeader(fileOf(wktLas(null, wkt4978.replace(/,AUTHORITY\["EPSG","4978"\]/, ''), 6378137, 0), 'b.las'));
      expect(header.crs).toMatchObject({ geocentric: true });
      expect(header.crs!.epsg).toBeUndefined();
    });

    it('names tools that read a geocentric file, not the Reproject option that refuses it', () => {
      expect(GEOCENTRIC_ADVICE).toBe('Reproject with PROJ, GDAL or PDAL to a projected CRS with a vertical datum, then open the result.');
    });

    it.each([['LAS', false], ['LAZ', true]] as const)('is told apart from a projected %s file, which is selected', async (_name, laz) => {
      const las = wktLas(32612, wktForEpsg(32612)!, 500000, 4000000);
      const sel = await selectGroundPoints({ file: fileOf(laz ? lasToLaz(las) : las, laz ? 'u.laz' : 'u.las'), spacing: 1 });
      expect(sel.counts.eligible).toBe(33);
      expect(sel.rows).toHaveLength(1);
    });
  });

  it('refuses a spacing that is not a whole number of coordinate steps', async () => {
    await expect(selectGroundPoints({ file: lasFile(survey()), spacing: 0.005 })).rejects.toThrow(/whole number/);
  });

  it('applies a footprint with minimum edges inclusive and maximum edges exclusive', async () => {
    const pts: Pt[] = [
      { x: 500010, y: 4100010, z: 1, c: 2 },
      { x: 500020, y: 4100010, z: 1, c: 2 },
      { x: 500015, y: 4100015, z: 1, c: 2 },
    ];
    const sel = await selectGroundPoints({ file: lasFile(pts), spacing: 1, footprint: { minX: 500010, minY: 4100010, maxX: 500020, maxY: 4100020 } });
    expect(sel.counts.outsideFootprint).toBe(1);
    expect(sel.counts.eligible).toBe(2);
  });

  it('chooses the smallest ladder spacing within a point budget and records the ladder', async () => {
    const sel = await selectGroundPoints({ file: lasFile(survey()), budget: 500 });
    const fits = sel.ladder!.filter((l) => l.cells !== null && l.cells <= 500);
    expect(sel.spacing).toBe(fits[0]!.spacing);
    expect(sel.rows.length).toBe(sel.ladder!.find((l) => l.spacing === sel.spacing)!.cells);
    for (const l of sel.ladder!) if (l.cells === null) expect(l.moreThan).toBe(500);
  });
});

describe('buildGroundPointsOutput', () => {
  it('writes survey coordinates exactly as stored', async () => {
    const pts: Pt[] = [{ x: 500123.45, y: 4100067.89, z: 106.07, c: 2 }];
    const out = await output(await selectGroundPoints({ file: lasFile(pts), spacing: 1 }), 'survey');
    expect(new TextDecoder().decode(out.csv)).toBe('x,y,z\n500123.45,4100067.89,106.07\n');
  });

  it('recovers every survey coordinate from the local frame and its origin', async () => {
    const sel = await selectGroundPoints({ file: lasFile(survey(3)), spacing: 2 });
    const local = await output(sel, 'local');
    const surveyOut = await output(sel, 'survey');
    const origin = ((local.metadata.coordinates as { localOrigin: string[] }).localOrigin).map((v) => BigInt(v.replace('.', '')));
    const L = new TextDecoder().decode(local.csv).trim().split('\n').slice(1);
    const S = new TextDecoder().decode(surveyOut.csv).trim().split('\n').slice(1);
    expect(L.length).toBe(S.length);
    const cents = (v: string) => BigInt(v.replace('.', ''));
    for (let k = 0; k < L.length; k++) {
      const l = L[k]!.split(',').map(cents);
      const s = S[k]!.split(',').map(cents);
      expect(l.map((v, a) => v + origin[a]!)).toEqual(s);
    }
    const checks = (local.metadata.coordinates as { checks: Array<{ survey: string[]; local: string[] }> }).checks;
    expect(checks).toHaveLength(3);
  });

  it('records the CSV digest and packs three files', async () => {
    const out = await output(await selectGroundPoints({ file: lasFile(survey()), spacing: 10 }), 'survey');
    const digest = await crypto.subtle.digest('SHA-256', out.csv as Uint8Array<ArrayBuffer>);
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    expect((out.metadata.csv as { sha256: string }).sha256).toBe(hex);
    const blob = new Blob([out.zip as Uint8Array<ArrayBuffer>]);
    const dir = await readZipDirectory(blob);
    expect(dir.map((e) => e.name)).toEqual(['ground-points.csv', 'metadata.json', 'README.md']);
    const meta = JSON.parse(new TextDecoder().decode(await readZipEntry(blob, dir[1]!)));
    expect(meta.counts.selected).toBe(out.csv.length > 0 ? new TextDecoder().decode(out.csv).trim().split('\n').length - 1 : 0);
    expect(meta.coordinateReference).toMatchObject({ horizontal: 'EPSG:32612', horizontalUnit: 'metre', vertical: 'unknown' });
    expect(meta.limitations).toContain('The vertical datum is not recorded in the source file.');
  });

  it('records the source WKT when the file names no EPSG code', async () => {
    const sel = await selectGroundPoints({ file: lasFile(survey()), spacing: 10 });
    const wkt = 'PROJCS["Local grid",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]';
    const noCode = { ...sel, crs: { ...sel.crs, epsg: undefined, name: 'Local grid', source: 'wkt' as const, wkt } };
    const out = await output(noCode, 'survey');
    const cr = out.metadata.coordinateReference as Record<string, string>;
    expect(cr.horizontal).toBe('Local grid');
    expect(cr.horizontalWkt).toBe(wkt);
    expect(out.readme).toMatch(/coordinateReference\.horizontalWkt/);
    const withCode = await output(sel, 'survey');
    expect((withCode.metadata.coordinateReference as Record<string, string>).horizontalWkt).toBeUndefined();
  });

  it('writes a README that names the method, counts and frame', async () => {
    const out = await output(await selectGroundPoints({ file: lasFile(survey()), spacing: 10 }), 'local');
    expect(out.readme).toMatch(/one per grid cell of 10 metres:/);
    expect(out.readme).not.toMatch(/EPSG:32612 \(EPSG:32612\)/);
    expect(out.readme).toMatch(/- Not rounded: each value/);
    expect(out.readme).toMatch(/local \+ localOrigin/);
    expect(out.readme).not.toMatch(/undefined|NaN/);
  });
});

describe('controlRows', () => {
  it('picks three rows that are not collinear and sit at three elevations when the rows allow', async () => {
    const { controlRows } = await import('../src/terrain/export/groundPointsExport');
    const row = (index: number, X: number, Y: number, Z: number) => ({ index, X, Y, Z, i: 0, j: 0 });
    // First, middle and last share Z and lie on one line; better rows exist.
    const rows = [row(0, 0, 0, 5), row(1, 10, 0, 7), row(2, 50, 0, 5), row(3, 20, 40, 9), row(4, 100, 0, 5)];
    const [a, b, c] = controlRows(rows);
    expect(new Set([a!.Z, b!.Z, c!.Z]).size).toBe(3);
    expect((b!.X - a!.X) * (c!.Y - a!.Y) - (b!.Y - a!.Y) * (c!.X - a!.X)).not.toBe(0);
    expect(controlRows(rows.slice(0, 2))).toHaveLength(2);
  });
});
