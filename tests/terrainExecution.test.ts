/** Human and machine records of a DEM package name the branch the run took. */
import { describe, expect, it } from 'vitest';
import { analyseContours, type AnalyseContoursParams, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { buildExportProvenance, processingManifestFromProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { verifyProcessingManifest } from '../src/science/processingManifest';
import { verifyScientificArtifactPassport, type ScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import { readyResult } from './support/readyContourResult';
import { textOf, extractEntry } from './helpers/zipReader';

const BASE: AnalyseContoursParams = {
  cellSizeM: 1, verticalAxis: 'z', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, crs: 'EPSG:26912', verticalDatum: 'NAVD88', intervalM: 0.5,
};

/** A gentle slope, four returns a metre, with an enclosed 12 m void. */
function scene() {
  const pts: number[] = [];
  for (let y = 0; y < 40; y += 0.5) for (let x = 0; x < 40; x += 0.5) {
    if (x > 14 && x < 26 && y > 14 && y < 26) continue;
    pts.push(x + 0.1, y + 0.1, Math.fround(x * 0.1 + y * 0.05));
  }
  return Float32Array.from(pts);
}

function records(r: AnalyseContoursResult) {
  const zip = buildDemPackage(r, { basename: 't', worldOrigin: { x: 500000, y: 4000000, z: 0 }, linearUnit: 'metre', generationDateIso: '2026-01-01T00:00:00Z', verticalUnitToMetres: 1 });
  const passport = JSON.parse(textOf(zip, 't-dtm.tif.olv-passport.json')) as ScientificArtifactPassport;
  const manifest = processingManifestFromProvenance(buildExportProvenance(r, { basename: 't', verticalUnitToMetres: 1 }));
  expect(manifest.head).toBe(passport.processing.manifestHead);
  return { readme: textOf(zip, 't-README.txt'), passport, manifest, tif: extractEntry(zip, 't-dtm.tif')! };
}
const line = (readme: string, key: string): string => readme.split('\n').find((l) => l.startsWith(`  ${key}`)) ?? '';

describe('the DEM package records the branch the run took', () => {
  const xyz = scene();
  const n = xyz.length / 3;
  const cases: Array<[string, Partial<AnalyseContoursParams>, string, string, RegExp, RegExp]> = [
    ['class 2', { classification: new Uint8Array(n).fill(2) }, 'olv.ground.asprs-class2', 'olv.dtm.geodesic-fill', /class 2 returns .*SMRF did not run/, /geodesic void fill/],
    ['SMRF', { classification: new Uint8Array(n).fill(1) }, 'olv.ground.smrf', 'olv.dtm.geodesic-fill', /SMRF filter \([\d,]+ returns accepted\)/, /geodesic void fill/],
    ['a fill that fell back', { classification: new Uint8Array(n).fill(2), geodesicNodeBudget: 1 }, 'olv.ground.asprs-class2', 'olv.dtm.idw-void-fill', /class 2 returns/, /idw void fill \(geodesic was requested; its pass was (projected to pass|stopped at) its search-step ceiling\)/],
  ];
  it.each(cases)('%s', (_name, extra, ground, fill, groundText, fillWords) => {
    const r = analyseContours(xyz, { ...BASE, ...extra });
    const rec = records(r);
    const expected = [ground, fill, 'olv.validation.holdout-rmse', 'olv.validation.spatial-block', 'olv.validation.reliability-wilson'];
    expect(rec.passport.method.ids.slice(0, 5)).toEqual(expected);
    const ops = rec.manifest.ops;
    const names = ops.map((o) => o.method.replace(/@\d+$/, ''));
    expect(names.filter((m) => expected.includes(m))).toEqual(expected);
    for (const other of ['olv.ground.smrf', 'olv.ground.asprs-class2', 'olv.dtm.geodesic-fill', 'olv.dtm.idw-void-fill']) {
      if (!expected.includes(other)) {
        expect(names).not.toContain(other);
        expect(rec.readme).not.toContain(`${other}@`);
      }
    }
    expect(line(rec.readme, 'Ground source')).toMatch(groundText);
    expect(line(rec.readme, 'Interpolation')).toMatch(fillWords);
    expect(line(rec.readme, 'Validations')).toContain('hold-out, spatial-block hold-out, measured-cell reliability');
    expect(line(rec.readme, 'Methods')).toContain(`${ground}@1, ${fill}@1`);
    const byName = (m: string) => ops.find((o) => o.method.startsWith(`${m}@`))!.params;
    expect(byName(fill)).toMatchObject({ cellSize: 1, aggregation: 'median', despike: ground === 'olv.ground.smrf', fillRequested: 'geodesic', fillExecuted: fill === 'olv.dtm.idw-void-fill' ? 'idw' : 'geodesic' });
    expect(byName('olv.validation.holdout-rmse')).toMatchObject({ seed: 1, sampleSize: r.validation.sampleSize, classificationScope: r.validation.classificationScope, fillExecuted: byName(fill).fillExecuted });
    if (ground === 'olv.ground.smrf') {
      expect(byName(ground)).toMatchObject({ slope: 0.2, elevationThreshold: 0.5, floorPercentile: 5, openingMode: 'cut-surface' });
      expect(line(rec.readme, 'SMRF settings')).toContain('slope 0.2');
    } else expect(byName(ground)).toMatchObject({ groundClass: 2, trust: 'automatic', groundReturns: n });
    expect(r.generationParams.interpolation).toBe(byName(fill).fillExecuted);
  });

  it.each(cases)('%s: the records verify', (_name, extra) => {
    const { passport, manifest, tif } = records(analyseContours(xyz, { ...BASE, ...extra }));
    expect(verifyProcessingManifest(manifest)).toEqual({ ok: true });
    expect(verifyScientificArtifactPassport(passport, { artifactBytes: tif, processing: manifest })).toBe('VERIFIED');
  });
});

it('a drawn area states its own ground returns and its margin', () => {
  const xyz = scene();
  const inside = new Uint8Array(xyz.length / 3);
  for (let i = 0; i < inside.length; i++) inside[i] = xyz[3 * i] < 10 && xyz[3 * i + 1] < 10 ? 1 : 0;
  const r = analyseContours(xyz, {
    ...BASE, classification: new Uint8Array(inside.length).fill(2), gridExtent: { minH1: 0, minH2: 0, maxH1: 10, maxH2: 10 },
    areaReport: { ring: Float64Array.of(0, 0, 10, 0, 10, 10, 0, 10), inside, marginCells: AREA_MARGIN_CELLS, edgeTolerance: 1e-6 },
  });
  expect(r.execution!.ground).toMatchObject({ source: 'class-2', groundReturns: 400, marginGroundReturns: inside.length - 400 });
  expect(line(records(r).readme, 'Ground source')).toContain('(400, ');
});

it('a run with no ground names no ground or surface method', () => {
  const r = analyseContours(Float32Array.of(0, 0, 5, 1, 1, 6, 2, 2, 7), { ...BASE, classification: Uint8Array.of(5, 5, 5), trustGroundClassification: true });
  expect(r.execution!.ground.source).toBe('none');
  const rec = records(r);
  expect(rec.passport.method.ids).toEqual([]);
  expect(verifyScientificArtifactPassport(rec.passport, { artifactBytes: rec.tif, processing: rec.manifest })).toBe('VERIFIED');
  expect(line(rec.readme, 'Ground source')).toContain('none');
  expect(line(rec.readme, 'Methods')).toContain('none ran');
});

it('a result saved without its execution record names no method it cannot show ran', () => {
  const bare = readyResult();
  delete (bare as unknown as Record<string, unknown>).execution;
  const lines = provenanceLines(buildExportProvenance(bare, { verticalUnitToMetres: 1 })).join('\n');
  expect(lines).toMatch(/Methods\s+not recorded/);
  expect(lines).not.toContain('olv.ground');
});
