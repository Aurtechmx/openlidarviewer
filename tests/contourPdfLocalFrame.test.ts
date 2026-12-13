/**
 * contourPdfLocalFrame.test.ts: the report PDF of a local-frame Complete (ZIP)
 * names the local frame on its CRS line and gives the source CRS as the source
 * only. Its map is drawn at project-frame offsets and no file in the package
 * carries a CRS, so the source CRS is not the map's.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ContourPdfInput } from '../src/terrain/contourStudio/contourDeliverablePdfModel';

const seen: ContourPdfInput[] = [];
vi.mock('../src/terrain/contourStudio/contourDeliverablePdfModel', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/terrain/contourStudio/contourDeliverablePdfModel')>();
  return { ...real, buildContourPdfModel: (input: ContourPdfInput, locale?: Parameters<typeof real.buildContourPdfModel>[1]) => { seen.push(input); return real.buildContourPdfModel(input, locale); } };
});

const { analyseContours } = await import('../src/terrain/contour/analyseContours');
const { buildContourDeliverableFromResultAsync } = await import('../src/terrain/export/contourDeliverableBuild');
const { buildContourPdfModel } = await import('../src/terrain/contourStudio/contourDeliverablePdfModel');
const { DTM_CLAIMS, validatedDecision } = await import('./helpers/exportDecisions');
type Opts = import('../src/terrain/export/contourDeliverableBuild').DeliverableBuildOptions;

const CRS = 'NAD83(2011) / UTM zone 17N (EPSG:6346)';

function points(): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 30; i += 0.5) for (let j = 0; j < 30; j += 0.5) p.push(i, j, 4 * Math.exp(-((i - 15) ** 2 + (j - 15) ** 2) / 80));
  return new Float32Array(p);
}

async function crsLine(worldOrigin: Opts['worldOrigin'], locale?: Opts['locale'], label = /^(CRS|SRC|SCR|KBS)\s?:/): Promise<string> {
  seen.length = 0;
  const result = analyseContours(points(), {
    intervalM: 0.5, cellSizeM: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
    shapeStyle: 'generalized', crs: CRS, horizontalEpsg: 6346, verticalEpsg: 5703, verticalDatum: 'NAVD88 height (EPSG:5703)',
  } as Parameters<typeof analyseContours>[1]);
  await buildContourDeliverableFromResultAsync(result, {
    decision: validatedDecision(DTM_CLAIMS), basename: 'east', worldOrigin, isGeographic: false,
    linearUnit: 'metre', verticalUnitToMetres: 1, softwareVersion: '0.7.2', metricVersion: 'v0.4.4',
    generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null, ...(locale ? { locale } : {}),
  } as Opts);
  expect(seen).toHaveLength(1);
  const model = buildContourPdfModel(seen[0]!, locale);
  const line = model.pages.flatMap((p) => p.lines).find((l) => label.test(l));
  return line!;
}

describe('Contour_Report.pdf CRS line', () => {
  it('names the local frame and gives the source CRS as the source only', async () => {
    const line = await crsLine(null);
    expect(line).not.toBe(`CRS: ${CRS}`);
    expect(line).toBe(`CRS: local frame, not georeferenced (source: ${CRS})`);
  });

  it('keeps the CRS when the package is placed', async () => {
    expect(await crsLine({ x: 548950, y: 4118490, z: 600 })).toBe(`CRS: ${CRS}`);
  });

  it('is translated, not left in English', async () => {
    expect(await crsLine(null, { lang: 'es', numberStyle: 'comma' })).toBe(`SRC: marco local, sin georreferencia (origen: ${CRS})`);
  });
});

describe('Contour_Report.pdf vertical datum line', () => {
  const DATUM = /^(Vertical datum|Datum vertical|Höhendatum)\s?:/;

  it('says the heights are recentred in a local frame and gives the datum as the source only', async () => {
    const line = await crsLine(null, undefined, DATUM);
    expect(line).toBe('Vertical datum: heights recentred in the local frame (source: NAVD88 height (EPSG:5703))');
  });

  it('keeps the datum when the package is placed', async () => {
    expect(await crsLine({ x: 548950, y: 4118490, z: 600 }, undefined, DATUM)).toBe('Vertical datum: NAVD88 height (EPSG:5703)');
  });

  it('is translated, not left in English', async () => {
    expect(await crsLine(null, { lang: 'es', numberStyle: 'comma' }, DATUM))
      .toBe('Datum vertical: alturas recentradas en el marco local (origen: NAVD88 height (EPSG:5703))');
  });
});
