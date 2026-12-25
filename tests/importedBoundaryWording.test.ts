/**
 * importedBoundaryWording.test.ts: results of a boundary file say "boundary
 * area" on the panels and in the exports. Nobody drew that outline. The wording
 * of a drawn area is pinned by the tests of each text.
 */
import { describe, it, expect } from 'vitest';
import { assessmentOnBasis, dataBasisOf, previewReasons, readinessOnBasis, readyStep, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { mapSheetFacts } from '../src/render/measure/mapSheetPdf';
import { reportWords } from '../src/terrain/export/reportWords';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { drainageWords } from '../src/export/localizeDrainage';
import { scanScopeOf } from '../src/terrain/contour/terrainAssessment';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import { buildExportHealth, buildScanStory, storyCoverageFields, type ScanStoryInputs } from '../src/intelligence/scanStory';
import { contourStudioPrerequisitesFromResult } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { evaluateContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { buildContourPackageManifest } from '../src/terrain/contourStudio/contourPackageManifest';
import { capabilityFor, evaluateCapabilities } from '../src/process/processCapabilities';
import { labRunCoverageOf, labSourceInterpretation, partialTerrainBasis } from '../src/process/flowTerrainCaveat';
import { basisLimitations, simulationInputBasis } from '../src/simulation/simulationInputBasis';
import { buildDrainageSheetModel } from '../src/export/flowDrainageSheetPdf';
import { FLOW_PULSE_DEFAULTS, runFlowPulse } from '../src/simulation/flowPulse/flowPulseRunner';
import { FLOW_PROJECTED_SCALE, FLOW_TEST_IDENTITY, flowDtmOf } from './helpers/flowFixtures';
import { validatedDecision } from './helpers/exportDecisions';
import { readSightline } from '../src/app/profileSightline';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { traceVisibility } from '../src/terrain/profileVisibility';
import { noiseScene } from './helpers/noiseSurfaceScene';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

const outline = {
  name: 'North pad', polygon: [[0, 0], [9, 0], [9, 9]], pointsInside: 900, pointsUsed: 900, withheldExcluded: 0,
  excludedClasses: [7], edgeTolerance: 0.0005, gridOrigin: [0, 0], cellSize: 0.25, nodesRequired: 1, nodesRead: 1,
  marginPoints: 7, marginCells: 40, marginDistance: 10, source: { name: 's.copc.laz', digest: null, pointCount: 9000 },
  bounds: [0, 0, 9, 9], pastSource: false, complete: true, problems: [],
  imported: { geometrySha256: 'a'.repeat(64), from: 'WGS 84 longitude and latitude (OGC:CRS84)', toEpsg: 32613, fileVertices: 3, transform: { method: 'krueger-6', maxDeviation: 0.01, maxSegment: 1000, maxDepth: 16 } },
} as unknown as NonNullable<AnalysedBasis['area']>;
const basis: AnalysedBasis = { analysedPointCount: 900, declaredPointCount: 9000, coverage: 'sampled', loadStride: null, area: outline };
const NOT_CLAIMED = 'Only the boundary area was analysed, so whole-dataset support is not claimed.';

const result = {
  dtm: { crs: 'EPSG:32613', verticalDatum: 'EPSG:5703', coverageMode: 'full', meanConfidence: 82 },
  intervalM: 1,
  model: { crs: 'EPSG:32613', verticalDatum: 'EPSG:5703', intervalM: 1, contourStyle: 'smooth', coverageMode: 'full', features: [] },
  accuracyStandards: { rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 5.45, densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref' },
  quality: { readiness: 'ready', exportReadiness: 'available', crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [] },
  qualityScore: { score: 85 },
  cellMetrics: { meanDensity: 5.45, boundaryMeasuredRatio: 0.02 },
  cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
  generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
  warnings: [],
} as unknown as AnalyseContoursResult;
const OPTS = { basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z', softwareVersion: '9.9.9', metricVersion: 'v0.4.1', verticalUnitToMetres: 1, analysedBasis: basis } as const;
const LANGS = ['es', 'pt', 'fr', 'de'] as const;
const DRAWN = /drawn/i;

describe('the readiness lines', () => {
  it('name the boundary area', () => {
    expect(readinessOnBasis('Ready', '', basis, 'full').reason).toBe(NOT_CLAIMED);
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '' }, basis, 'full')).toMatchObject({ exportReason: NOT_CLAIMED, deliverableNote: 'boundary area only, whole dataset not analysed' });
    expect(previewReasons('Preview', { exportReadiness: 'Preview', exportReason: 'CRS unknown' }, 'full', basis)[0]).toBe('Only the boundary area was analysed.');
    expect(readyStep('Ready', { exportReadiness: 'Preview', exportReason: NOT_CLAIMED }, 'full', basis)).toBe('To mark them Ready, analyse the whole scan, not a boundary area.');
    expect(scanScopeOf(basis)).toBe('boundary area');
  });

  it('and Scan fitness does', () => {
    const inputs: FitnessInputs = {
      status: 'Good', score: 90, crsKnown: true, datumKnown: true, crsName: 'WGS 84 / UTM zone 13N', datumName: 'NAVD88', measuredFraction: 0.9,
      groundDensityPerM2: 5.45, verticalRmse: 0.05, notSurveyGrade: true, unit: 'm', unitToMetres: 1, unclassifiedFraction: 0.1, hasGroundClass: true, coverageMode: 'full',
      densityOnSample: true, densityOnArea: true, areaImported: true, densityReferenceFloor: 'QL1',
      gradedBasis: { sampled: false, gradedPointCount: null, areaPointsRead: 900 } as FitnessInputs['gradedBasis'],
    };
    const f = buildScanFitness(inputs);
    const all = JSON.stringify(f);
    expect(all).toContain('5.5 ground pts/m² in the boundary area; not compared with QL figures, as only the boundary area was analysed.');
    expect(all).toContain('Graded on the boundary area only (900 points read from the source).');
    expect(f.verdict).toContain('Ground density is stated for the boundary area only');
    expect(JSON.stringify(buildScanFitness({ ...inputs, gradedBasis: { ...inputs.gradedBasis!, sampled: true } }))).toContain('a sample of the boundary area');
    expect(all).not.toMatch(DRAWN);
  });

  it('and the story and export health do', () => {
    const stream = { residentPointCount: 100, sourcePointCount: 9000, octree: { isComplete: false } };
    const i: ScanStoryInputs = { ...storyCoverageFields('resident-only', null, stream, 'full'), surfaceTier: 'Good', terrainBasisHold: 'area', terrainAreaImported: true, terrainBasisStream: 'copc', densityPerM2: 5, density: 'moderate' } as ScanStoryInputs;
    const story = buildScanStory(i);
    expect(story.primaryLimiter).toBe('Boundary area only: the analysis read the boundary area, not the whole scan');
    const health = buildExportHealth(i);
    expect(health.blockers.join(' ')).toContain('Boundary area only: the terrain products cover the boundary area, not the whole scan.');
    expect(JSON.stringify([story, health])).not.toMatch(DRAWN);
  });

  it('and Contour Studio and the product verdicts do', () => {
    const ran = { cellStatusTally: { total: 10, empty: 0, measured: 10, interpolated: 0, lowConfidence: 0, edgeRisk: 0 }, quality: { readiness: 'ready' }, gate: { recommendedM: 1 } } as never;
    const st = evaluateContourStudioLaunchState(contourStudioPrerequisitesFromResult(ran, {
      streaming: false, coverage: 'sampled', analysedBasis: basis, crsProjected: true, verticalUnitsKnown: true, precision: null,
    } as never));
    expect(JSON.stringify(st)).toContain('Only the boundary area was read; a whole-dataset deliverable cannot be claimed from it.');
    expect(JSON.stringify(st)).not.toMatch(DRAWN);
    const scan = { kind: 'static', coverage: 'sampled', drawnArea: true, importedArea: true, crs: { name: 'WGS 84 / UTM zone 13N', epsg: 32613, isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 }, pointCount: 9000, groundClassified: true } as never;
    expect(capabilityFor(evaluateCapabilities({ scans: [scan] }), 'dtm')!.reason).toMatch(/^Only the boundary area was analysed, so a surface can be built/);
  });
});

describe('the exports', () => {
  const prov = buildExportProvenance(result, OPTS);

  it('provenance, the map sheet and the terrain report name it', () => {
    expect(prov.accuracy).toMatchObject({ accuracyOnArea: true, accuracyOnBoundary: true });
    expect(prov.sourceInterpretation.dataBasis).toBe('boundary-area');
    const text = provenanceLines(prov).join('\n');
    expect(text).toContain('not stated for a boundary area');
    const facts = mapSheetFacts({ model: result.model, labels: [], provenance: prov } as never, 1000);
    expect(facts.accuracyRows.find(([label]) => label === 'Ground-return density ref')![1]).toBe('not stated for a boundary area');
    expect(facts.accuracySampleNote).toBe('Figures are from the boundary area only');
    const report = buildTerrainReportContent(result, OPTS as never);
    expect(report.sections.flatMap((s) => s.rows).find((r) => r.label === 'USGS density reference')!.value).toBe('not stated for a boundary area');
    expect([text, JSON.stringify(facts), JSON.stringify(report)].join('\n')).not.toMatch(/drawn area|drawn-area/i);
  });

  it('each sentence has its words in every language', () => {
    for (const lang of LANGS) {
      const loc = { lang, numberStyle: 'point' } as const;
      const missed: string[] = [];
      const said = [
        reportWords(loc).translate(NOT_CLAIMED), reportWords(loc).translate('not stated for a boundary area'),
        mapSheetWords(loc).translate('not stated for a boundary area'), mapSheetWords(loc).translate('Figures are from the boundary area only'),
        drainageWords(loc, (t) => missed.push(t)).line('Only the boundary area was analysed, so results describe the ground inside it, not the whole scan.'),
        drainageWords(loc, (t) => missed.push(t)).line('Data basis: every point of a boundary area'),
      ];
      expect(missed, lang).toEqual([]);
      for (const s of said) expect(s, lang).not.toMatch(/boundary area|dibujad|desenhad|dessin|gezeichnet/);
    }
  });

  it('the contour package describes its support raster and shares', () => {
    const m = buildContourPackageManifest({
      projectName: 'P', decision: validatedDecision(), provenance: { crs: 'EPSG:32613', horizontalUnit: 'm', verticalUnit: 'm', verticalDatum: null },
      available: { pdf: false, analyticalGeojson: true, cartographicGeojson: false, cartographicDxf: false, dtm: true, hillshade: false, support: true, uncertainty: false, validationJson: false, provenanceJson: true, studioJson: false },
      supportCoverage: { measuredPct: 90, interpolatedPct: 5, unsupportedPct: 5, ofSelection: true, ofBoundary: true },
    } as never);
    expect(m.readme).toContain('255 (NoData) marks cells outside a boundary area.');
    expect(m.readme).toContain('Cells outside the boundary area are NoData (255)');
    expect(m.readme).not.toMatch(DRAWN);
  });

  it('the line of sight says which area was read in part', async () => {
    const crs = resolvedFromCrsInfo({ source: 'wkt', name: 'WGS 84 / UTM zone 10N', epsg: 32610, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalUnitToMetres: 1 }, 'las-vlr')!;
    const heights = { observerOffsetM: 2, targetOffsetM: 2, observerSurface: 'bare-earth', targetSurface: 'bare-earth', obstruction: 'bare-earth' } as const;
    const said = async (imported: boolean): Promise<string> => {
      const area = { ...outline, complete: false, ...(imported ? {} : { imported: undefined }) };
      const terrain = { result: noiseScene([], {}), sceneUpAxis: 'z' as const, basis: { ...basis, area } };
      return JSON.stringify(await readSightline({ profile: () => ({ a: [2.5, 4.5, 100], b: [17.5, 4.5, 100], corridorWidth: 1 }), terrain: () => terrain, crs: () => crs, heightDatum: () => 0 }, 'p', heights, new AbortController().signal, (q) => Promise.resolve(traceVisibility(q))));
    };
    expect(await said(true)).toContain('part of the boundary area could not be read from the file');
    expect(await said(true)).not.toMatch(DRAWN);
    expect(await said(false)).toContain('part of the drawn area could not be read from the file');
  });

  it('the labs state it, and it still holds a run at Preview', () => {
    expect(dataBasisOf(basis)).toBe('boundary-area');
    const record = labSourceInterpretation(basis, 'full');
    expect(record.dataBasis).toBe('boundary-area');
    expect(partialTerrainBasis(record.dataBasis, 'full')).toBe(true);
    const coverage = labRunCoverageOf(record.dataBasis, 'full');
    expect(coverage).toBe('boundary-area');
    const limits = basisLimitations(simulationInputBasis({ coverage: coverage!, horizontalScaleResolved: true, measuredCells: 9, totalCells: 9 })).join(' ');
    expect(limits).toContain('Only the boundary area was analysed, so results describe the ground inside it, not the whole scan.');
    const r = runFlowPulse(flowDtmOf([[5, 5, 5], [5, 1, 5], [5, 4, 5]]), FLOW_PROJECTED_SCALE, { ...FLOW_PULSE_DEFAULTS, inputCoverage: coverage }, FLOW_TEST_IDENTITY);
    if (!r.ok) throw new Error(r.code);
    const sheet = buildDrainageSheetModel(r, { sourceInterpretation: record } as never).summary!.join('\n');
    expect(sheet).toContain('Data basis: every point of a boundary area');
    expect(sheet).not.toMatch(/drawn area/);
  });
});
