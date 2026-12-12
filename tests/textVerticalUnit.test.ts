/**
 * A vertical unit the source declares travels through an XYZ or ASC export
 * as a `# vertical-unit:` header line, apart from any vertical CRS, and an
 * OLV export reopens with it as a declared unit. A unit the app only assumed
 * (heights read in the horizontal unit) is not written.
 *
 * The sources mirror the elevation-unit controls: WGS 84 / UTM 13N in metres
 * (and one WGS 84 geographic source) whose LAS GeoKeys give a vertical unit
 * (4099) with or without a vertical CRS (4096).
 */
import { describe, it, expect } from 'vitest';
import { writeLas } from '../src/convert/writeLas';
import { writeAsc, writeXyz } from '../src/convert/writeAscii';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud } from '../src/model/PointCloud';
import { crsFromEpsg, type CrsInfo } from '../src/io/crs';
import { spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { verticalUnitDeclared } from '../src/app/measurementExportFrame';
import { workplaneUnits } from '../src/render/workplane/workplaneReadout';

const US_FT = 1200 / 3937;

function buf(u: Uint8Array | string): ArrayBuffer {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

interface Source { readonly verticalUnitCode?: number; readonly verticalEpsg?: number; readonly geographic?: boolean }

/** A three-point LAS 1.2 like the controls: heights 100, 110 and 150 in the declared unit. */
async function sourceLas(s: Source, name = 'control.las'): Promise<PointCloud> {
  const geo = s.geographic === true;
  const g: GlobalPoints = {
    count: 3,
    x: Float64Array.from(geo ? [-105, -104.99995, -104.9999] : [500000, 500010, 500025]),
    y: Float64Array.from(geo ? [40, 40.00002, 40.00005] : [4500000, 4500005, 4500012]),
    z: Float64Array.from([100, 110, 150]),
  };
  const bytes = writeLas(g, {
    epsg: geo ? 4326 : 32613,
    isGeographic: geo,
    linearUnitCode: geo ? null : 9001,
    ...(s.verticalEpsg != null ? { verticalEpsg: s.verticalEpsg } : {}),
    ...(s.verticalUnitCode != null ? { verticalUnitCode: s.verticalUnitCode } : {}),
  });
  return loadLas(buf(bytes), 'las', name);
}

type Mode = { readonly crsMode: 'keep' } | { readonly crsMode: 'reproject'; readonly targetEpsg: number };
const KEEP: Mode = { crsMode: 'keep' };
const TO_3857: Mode = { crsMode: 'reproject', targetEpsg: 3857 };

function exportText(cloud: PointCloud, format: 'xyz' | 'asc', mode: Mode): string {
  const r = convertCloud(cloud, { format, ...mode });
  expect(r.report.ok, r.report.log.map((l) => l.message).join(' | ')).toBe(true);
  return new TextDecoder().decode(r.file!.bytes);
}

function zValues(c: PointCloud): number[] {
  const w: [number, number, number] = [0, 0, 0];
  const out: number[] = [];
  for (let i = 0; i < c.pointCount; i++) { c.worldXYZ(i, w); out.push(Number(w[2].toFixed(3))); }
  return out.sort((a, b) => a - b);
}

function ctxOf(c: PointCloud) {
  return spatialContextFrom(resolvedFromCrsInfo(c.metadata!.crs!, 'las-vlr'));
}

const controls = [
  { name: 'foot-unit', src: { verticalUnitCode: 9003 }, toMetres: US_FT, unit: 'us-survey-foot', vEpsg: undefined, label: 'ft' },
  { name: 'foot-datum', src: { verticalUnitCode: 9003, verticalEpsg: 6360 }, toMetres: US_FT, unit: 'us-survey-foot', vEpsg: 6360, label: 'ft' },
  { name: 'metre-unit', src: { verticalUnitCode: 9001 }, toMetres: 1, unit: 'metre', vEpsg: undefined, label: 'm' },
  { name: 'metre-datum', src: { verticalUnitCode: 9001, verticalEpsg: 5703 }, toMetres: 1, unit: 'metre', vEpsg: 5703, label: 'm' },
  { name: 'angular-foot-unit', src: { verticalUnitCode: 9003, geographic: true }, toMetres: US_FT, unit: 'us-survey-foot', vEpsg: undefined, label: 'ft' },
] as const;

describe('a declared vertical unit survives an XYZ or ASC round trip', () => {
  for (const c of controls) {
    for (const [modeName, mode] of [['keep', KEEP], ['EPSG:3857', TO_3857]] as const) {
      for (const format of ['xyz', 'asc'] as const) {
        it(`${c.name}, ${modeName}, ${format}`, async () => {
          const src = await sourceLas(c.src, `${c.name}.las`);
          expect(src.metadata?.crs?.verticalUnitToMetres).toBe(c.toMetres);
          const text = exportText(src, format, mode);
          expect(text).toMatch(/^# vertical-unit: EPSG:900[13]\b/m);
          const back = await loadXyz(buf(text), `${c.name}.${format}`);
          const crs = back.metadata!.crs!;
          expect(crs.textHeader).toBe(true);
          expect(crs.verticalUnitToMetres).toBe(c.toMetres);
          expect(crs.verticalLinearUnit).toBe(c.unit);
          expect(crs.verticalEpsg).toBe(c.vEpsg);
          if (c.vEpsg === undefined) expect(crs.verticalDatum).toBeUndefined();
          expect(zValues(back)).toEqual([100, 110, 150]);
          const ctx = ctxOf(back);
          expect(verticalMetresPerUnit(ctx, 'none')).toBe(c.toMetres);
          expect(verticalUnitDeclared(ctx, resolvedFromCrsInfo(crs, 'las-vlr'))).toBe(true);
          const units = workplaneUnits(ctx);
          expect(units.vertical).toBe(c.label);
          expect(units.note ?? '').not.toMatch(/assumed/);
        });
      }
    }
  }

  it('the US survey foot line names the unit code and its exact scale', async () => {
    const text = exportText(await sourceLas({ verticalUnitCode: 9003 }), 'xyz', KEEP);
    expect(text).toContain('# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)\n');
    expect(text).not.toContain('vertical-crs');
  });

  it('a unit the app assumed is not written as declared', async () => {
    const src = await sourceLas({});
    expect(src.metadata?.crs?.verticalUnitToMetres).toBeUndefined();
    for (const format of ['xyz', 'asc'] as const) {
      for (const mode of [KEEP, TO_3857]) {
        const text = exportText(src, format, mode);
        expect(text).not.toContain('vertical-unit');
        const back = await loadXyz(buf(text));
        expect(back.metadata?.crs?.verticalUnitToMetres).toBeUndefined();
        expect(workplaneUnits(ctxOf(back)).note ?? '').toMatch(/assumed/);
      }
    }
  });

  it('a vertical CRS whose unit disagrees with the declared unit is still left out', async () => {
    // NAVD88 (5703) is a metre CRS; the heights are declared in US survey feet.
    const crs: CrsInfo = { ...crsFromEpsg(32613, { verticalEpsg: 5703 }), verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: US_FT };
    const src = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 5, 10, 25, 12, 50]),
      origin: [500000, 4500000, 100],
      sourceFormat: 'las',
      name: 'conflict.las',
      metadata: { crs },
    });
    for (const format of ['xyz', 'asc'] as const) {
      const text = exportText(src, format, KEEP);
      expect(text).not.toContain('vertical-crs');
      expect(text).toContain('# vertical-unit: EPSG:9003');
      const back = await loadXyz(buf(text));
      expect(back.metadata!.crs!.verticalUnitToMetres).toBe(US_FT);
      expect(back.metadata!.crs!.verticalEpsg).toBeUndefined();
      expect(back.metadata!.crs!.verticalDatum).toBeUndefined();
    }
  });

  it('a LAS 1.2 export of the reopened foot-unit text declares the foot again, with no vertical CRS', async () => {
    for (const mode of [KEEP, TO_3857]) {
      const text = exportText(await sourceLas({ verticalUnitCode: 9003 }), 'xyz', mode);
      const back = await loadXyz(buf(text), 'foot-unit.xyz');
      const r = convertCloud(back, { format: 'las', crsMode: 'keep' });
      expect(r.report.ok).toBe(true);
      const las = await loadLas(buf(r.file!.bytes), 'las', 'again.las');
      expect(las.metadata!.crs!.verticalUnitToMetres).toBe(US_FT);
      expect(las.metadata!.crs!.verticalEpsg).toBeUndefined();
      expect(geoKey(r.file!.bytes, 4099)).toBe(9003);
      expect(geoKey(r.file!.bytes, 4096)).toBeUndefined();
    }
  });
});

describe('the vertical-unit header line', () => {
  const g: GlobalPoints = { count: 1, x: Float64Array.of(1), y: Float64Array.of(2), z: Float64Array.of(3) };

  it('writes the three named units by EPSG unit code, apart from the vertical CRS', () => {
    expect(writeXyz(g, 3, false, null, null, { epsg: 32613, verticalUnitToMetres: 1 })).toContain('# vertical-unit: EPSG:9001 metre\n');
    expect(writeXyz(g, 3, false, null, null, { epsg: 32613, verticalUnitToMetres: 0.3048 })).toContain('# vertical-unit: EPSG:9002 foot (0.3048 m)\n');
    const asc = writeAsc(g, { epsg: 32613, verticalEpsg: 6360, verticalUnitToMetres: US_FT });
    expect(asc).toContain('# vertical-crs: EPSG:6360\n# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)\n');
  });

  it('writes another length as its exact metres-per-unit factor, and reads it back', async () => {
    const text = writeAsc(g, { epsg: 32613, verticalUnitToMetres: 0.01 });
    expect(text).toContain('# vertical-unit: 0.01 m per unit\n');
    const back = await loadXyz(buf(text));
    expect(back.metadata!.crs!.verticalUnitToMetres).toBe(0.01);
    expect(back.metadata!.crs!.verticalLinearUnit).toBe('unknown');
  });

  it('writes no line when no unit is declared', () => {
    expect(writeXyz(g, 3, false, null, null, { epsg: 32613 })).not.toContain('vertical-unit');
    expect(writeAsc(g, { epsg: 32613, verticalUnitToMetres: null })).not.toContain('vertical-unit');
  });

  it('keeps a declared unit that cannot be read as declared and unreadable', async () => {
    const text = writeAsc(g, { epsg: 32613, verticalUnitToMetres: Number.NaN });
    expect(text).toContain('# vertical-unit: declared, not readable\n');
    const back = await loadXyz(buf(text));
    expect(spatialContextFrom(back.metadata!.crs!).verticalScaleState).toBe('invalid');
  });

  it('reads an unrecognised value in an OLV header as declared and unreadable', async () => {
    const back = await loadXyz(buf('# OpenLiDARViewer XYZ export\n# crs: EPSG:32613\n# vertical-unit: furlong\n1 2 3\n'));
    expect(spatialContextFrom(back.metadata!.crs!).verticalScaleState).toBe('invalid');
    const code = await loadXyz(buf('# OpenLiDARViewer XYZ export\n# crs: EPSG:32613\n# vertical-unit: EPSG:9036\n1 2 3\n'));
    expect(spatialContextFrom(code.metadata!.crs!).verticalScaleState).toBe('invalid');
  });

  it('is not read from a file OLV did not write, nor after the data starts', async () => {
    const plain = await loadXyz(buf('# vertical-unit: EPSG:9003\n1 2 3\n'));
    expect(plain.metadata?.crs).toBeUndefined();
    const late = await loadXyz(buf('# OpenLiDARViewer XYZ export\n# crs: EPSG:32613\n1 2 3\n# vertical-unit: EPSG:9003\n4 5 6\n'));
    expect(late.metadata!.crs!.verticalUnitToMetres).toBeUndefined();
  });

  it('a hand-edited header whose vertical CRS and unit disagree keeps the stated unit and says so', async () => {
    const back = await loadXyz(buf('# OpenLiDARViewer ASC export\n# crs: EPSG:32613\n# vertical-crs: EPSG:5703\n# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)\n# columns: x y z\n1 2 3\n'));
    const crs = back.metadata!.crs!;
    expect(crs.verticalUnitToMetres).toBe(US_FT);
    expect(crs.verticalUnitNote).toMatch(/overrides the unit of EPSG:5703/);
  });

  it('takes the first line, as the writer puts it in the header', async () => {
    const back = await loadXyz(buf('# OpenLiDARViewer XYZ export\n# crs: EPSG:32613\n# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)\n# vertical-unit: EPSG:9001 metre\n1 2 3\n'));
    expect(back.metadata!.crs!.verticalUnitToMetres).toBe(US_FT);
  });
});

/** The value of one GeoKey in the first LASF_Projection 34735 VLR, or undefined. */
function geoKey(bytes: Uint8Array, id: number): number | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nVlr = v.getUint32(100, true);
  let p = v.getUint16(94, true);
  for (let i = 0; i < nVlr; i++) {
    const user = new TextDecoder().decode(bytes.subarray(p + 2, p + 18)).replace(/\0+$/, '');
    const rid = v.getUint16(p + 18, true);
    const len = v.getUint16(p + 20, true);
    const body = p + 54;
    if (user === 'LASF_Projection' && rid === 34735) {
      const n = v.getUint16(body + 6, true);
      for (let k = 0; k < n; k++) {
        const at = body + 8 + k * 8;
        if (v.getUint16(at, true) === id) return v.getUint16(at + 6, true);
      }
      return undefined;
    }
    p = body + len;
  }
  return undefined;
}
