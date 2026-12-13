/**
 * Grid north is not north.
 *
 * A projected scan's +Y axis is grid north. True north differs from it by the
 * meridian convergence: 1.29 degrees for EPSG:32612 at (-109, 40) by PROJ,
 * 2.27 degrees at a zone edge at 49 N, and at most 2.98 degrees at 84 N. The map sheet arrow says
 * grid unless it is given true north and turned by it; the distance headline's bearing is measured
 * against +Y, so it says grid; and a scan with no CRS has no north of any kind.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFPage } from 'pdf-lib';
import { inflateSync } from 'node:zlib';
import { buildMapSheetPdf } from '../src/render/measure/mapSheetPdf';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { styledSheetInputs, type SheetDtm } from '../src/export/sheetKit/sheetInputs';
import { trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import type { ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
});

const model: ContourFeatureModel = {
  features: [
    { value: 100, isIndex: true, grade: 'solid', meanConfidence: 90, closed: false, coordinates: [[0, 0], [50, 10], [100, 0]] },
  ],
  crs: 'WGS 84 / UTM zone 12N',
  verticalDatum: 'NAVD88',
  intervalM: 10,
  contourStyle: 'smooth',
  bbox: { minX: 0, minY: 0, maxX: 100, maxY: 60 },
  interpolatedFraction: 0,
  coverageMode: 'full',
  warnings: [],
} as unknown as ContourFeatureModel;

/** Every text run drawn into the PDF, decoded from its content streams. */
function drawnText(bytes: Uint8Array): string[] {
  const runs: string[] = [];
  for (const seg of Buffer.from(bytes).toString('latin1').split(/stream\r?\n/).slice(1)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(seg.split('endstream')[0], 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const m of content.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) runs.push(Buffer.from(m[1]!, 'hex').toString('latin1'));
  }
  return runs;
}

describe('map sheet orientation arrow', () => {
  it('labels the georeferenced arrow "Grid N", never a bare "N"', async () => {
    const runs = drawnText(
      await buildMapSheetPdf({ model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: { x: 500000, y: 4400000 } }),
    );
    expect(runs).toContain('Grid N');
    expect(runs).not.toContain('N');
  });

  it('keeps the honest no-CRS label', async () => {
    const runs = drawnText(await buildMapSheetPdf({ model: { ...model, crs: null }, labels: [], crs: null }));
    expect(runs).toContain('local grid up');
    expect(runs).toContain('true north unknown');
    expect(runs).not.toContain('Grid N');
  });
});

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));

describe('Classic map sheet true-north arrow', () => {
  const dtm = { cols: 2, rows: 2, cellSizeM: 1, originH1: 0, originH2: 0, z: [0, 0, 0, 0], coverage: [1, 1, 1, 1], horizontalEpsg: 32612 } as SheetDtm;
  const bbox = model.bbox!;
  // UTM 12N central meridian is -111. Map centres (bbox centre plus origin) west of, on and east of it.
  // In the northern hemisphere meridians lean toward the central meridian, so true north is east of
  // grid north (positive) west of it, and west of grid north (negative) east of it.
  const cases = [
    { name: 'west of the central meridian', origin: { x: 300000, y: 4400000 }, sign: 1 },
    { name: 'on the central meridian', origin: { x: 500000 - 50, y: 4400000 }, sign: 0 },
    { name: 'east of the central meridian', origin: { x: 700000, y: 4400000 }, sign: -1 },
  ];

  for (const c of cases) {
    it(`gives Classic the styled sheet's angle ${c.name}`, () => {
      const classic = styledSheetInputs('classic', dtm, bbox, c.origin).trueNorth;
      const light = styledSheetInputs('light', dtm, bbox, c.origin).trueNorth;
      const direct = trueNorthFromGridDeg(32612, 50 + c.origin.x, 30 + c.origin.y);
      expect(light).not.toBeNull();
      expect(classic).toEqual(light);
      expect(classic!.convergenceDeg).toBeCloseTo(direct!, 12);
      if (c.sign === 0) expect(Math.abs(classic!.convergenceDeg)).toBeLessThan(1e-3);
      else expect(Math.sign(classic!.convergenceDeg)).toBe(c.sign);
    });
  }

  it('draws "True N" and the angle caption on a projected CRS', async () => {
    const origin = cases[0]!.origin;
    const tn = styledSheetInputs('classic', dtm, bbox, origin).trueNorth;
    const runs = drawnText(
      await buildContourSheetPdf({ model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: origin, style: 'classic', orientation: 'portrait', trueNorth: tn }),
    );
    expect(runs).toContain('True N');
    expect(runs).toContain(`${Math.abs(tn!.convergenceDeg).toFixed(2)}° E of grid N`);
    expect(runs).not.toContain('Grid N');
  });

  it('draws a west caption east of the central meridian', async () => {
    const origin = cases[2]!.origin;
    const tn = styledSheetInputs('classic', dtm, bbox, origin).trueNorth;
    const runs = drawnText(await buildMapSheetPdf({ model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: origin, trueNorth: tn }));
    expect(runs).toContain(`${Math.abs(tn!.convergenceDeg).toFixed(2)}° W of grid N`);
  });

  it('keeps "Grid N" with no projection definition', async () => {
    const tn = styledSheetInputs('classic', { ...dtm, horizontalEpsg: null }, bbox, { x: 500000, y: 4400000 }).trueNorth;
    expect(tn).toBeNull();
    const runs = drawnText(await buildMapSheetPdf({ model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: { x: 500000, y: 4400000 }, trueNorth: tn }));
    expect(runs).toContain('Grid N');
    expect(runs).not.toContain('True N');
  });

  it('keeps the local-frame note when north is unknown, even with an angle', async () => {
    const runs = drawnText(await buildMapSheetPdf({ model: { ...model, crs: null }, labels: [], crs: null, trueNorth: { convergenceDeg: 1.5 } }));
    expect(runs).toContain('true north unknown');
    expect(runs).not.toContain('True N');
    expect(runs.some((r) => /of grid N/.test(r))).toBe(false);
  });

  it('keeps "Grid N" on a Y-up scan', async () => {
    const origin = { x: 700000, y: 4400000 };
    const tn = styledSheetInputs('classic', dtm, bbox, origin, 'y').trueNorth;
    expect(tn).toBeNull();
    const runs = drawnText(
      await buildMapSheetPdf({ model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: origin, trueNorth: tn, sceneUpAxis: 'y' }),
    );
    expect(runs).toContain('Grid N');
    expect(runs).not.toContain('True N');
  });

  it('keeps "Grid N" on a Y-up scan on the Light sheet too', async () => {
    const origin = { x: 700000, y: 4400000 };
    const tn = styledSheetInputs('light', dtm, bbox, origin, 'y');
    expect(tn.trueNorth).toBeNull();
    expect(tn.relief).not.toBeNull();
    expect(styledSheetInputs('dark', dtm, bbox, origin, 'y').trueNorth).toBeNull();
    const texts: string[] = [];
    const orig = PDFPage.prototype.drawText;
    const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text: string, o?: unknown) {
      texts.push(text);
      return orig.call(this, text, o as never);
    });
    try {
      await buildContourSheetPdf(
        { model, labels: [], crs: 'WGS 84 / UTM zone 12N', worldOrigin: origin, style: 'light', orientation: 'portrait', trueNorth: tn.trueNorth, sceneUpAxis: 'y' },
        { loadFont },
      );
    } finally {
      spy.mockRestore();
    }
    expect(texts).toContain('Grid N');
    expect(texts).not.toContain('True N');
    expect(texts.some((t) => /of grid N/.test(t))).toBe(false);
  });
});

describe('distance headline bearing', () => {
  const UP_Z: Vec3 = [0, 0, 1];
  const UP_Y: Vec3 = [0, 1, 0];
  const NE = { id: 'd1', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 3.3, 0]] };
  const NE_YUP = { id: 'd2', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 0, 3.3]] };

  async function controller(opts: { crsKnown: boolean; geographic?: boolean; projected?: boolean; up: Vec3 }) {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const m = new MeasureController({
      onExit: () => {},
      getPickRay: () => null,
      getPointAt: () => null,
    } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    m.setContext({ worldUp: opts.up, origin: [0, 0, 0] });
    m.setCrsKnown(opts.crsKnown);
    if (opts.geographic) m.setGeographicCrs(true);
    if (opts.projected) m.setProjectedCrs(true);
    return (x: unknown) => (m as unknown as { _headlineText(x: unknown): string })._headlineText(x);
  }

  it('a georeferenced projected Z-up scan reads "042° grid"', async () => {
    const headline = await controller({ crsKnown: true, projected: true, up: UP_Z });
    expect(headline(NE)).toMatch(/· 042° grid$/);
  });

  it('a local engineering CRS with a metre unit (not projected) reads "(local axes)", not grid', async () => {
    const headline = await controller({ crsKnown: true, projected: false, up: UP_Z });
    expect(headline(NE)).toMatch(/· 042° \(local axes\)$/);
  });

  it('a local / unknown-CRS scan never shows a bare three-digit bearing', async () => {
    const headline = await controller({ crsKnown: false, up: UP_Z });
    const text = headline(NE);
    expect(text).not.toMatch(/\d{3}°$/);
    expect(text).toMatch(/\(local axes\)$/);
  });

  it('a Y-up scan without a CRS is marked local axes', async () => {
    const headline = await controller({ crsKnown: false, up: UP_Y });
    expect(headline(NE_YUP)).not.toMatch(/\d{3}°$/);
    expect(headline(NE_YUP)).toMatch(/\(local axes\)$/);
  });

  it('a Y-up scan with a CRS is also local axes: its north reference is +Z, not grid north', async () => {
    const headline = await controller({ crsKnown: true, projected: true, up: UP_Y });
    expect(headline(NE_YUP)).toMatch(/\(local axes\)$/);
  });

  it('a geographic CRS shows no bearing: degrees of longitude and latitude are not equal lengths', async () => {
    const headline = await controller({ crsKnown: false, geographic: true, up: UP_Z });
    expect(headline(NE)).not.toMatch(/°/);
  });
});
