/**
 * Terrain from a scan whose file stores its coordinates as 32-bit floats: a
 * step over 10 mm caps the surface at Preview, states the step in the scan's
 * unit and in metres, and is written in the DEM package. A finer step changes
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { PARTIAL_STREAM_REASON, terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { contourStudioLaunchStateFromResult } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { assembleDemPackage } from '../src/terrain/export/demPackage';
import { buildExportProvenance, provenanceJson } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { readyStep } from '../src/terrain/export/analysedBasis';
import { recommendedWorkflows } from '../src/terrain/contour/recommendedWorkflow';
import { terrainProducts } from '../src/terrain/contour/terrainProducts';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { gentlePlane, METRE_GRID, scanFacts, terrainRunnerHarness } from './helpers/terrainRunnerHarness';
import { installAnalysePanelDom } from './helpers/analysePanelDom';
import { REPORT_OPTS, REPORT_STATES, terrainState } from './helpers/terrainReportStates';

const FEET = { kind: 'projected', name: 'Test / foot grid', linearUnit: 'foot', linearUnitToMetres: 0.3048 };
const METRE_NAVD_FEET = { ...METRE_GRID, verticalUnitToMetres: 0.3048 };
const MERCATOR = { kind: 'projected', name: 'WGS 84 / Pseudo-Mercator', epsg: 3857, linearUnit: 'metre', linearUnitToMetres: 1 };
const DEGREES = { kind: 'geographic', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1 };

type Steps = Readonly<Record<string, readonly [number, number, number]>>;
interface Setup {
  readonly crs?: object | null; readonly upAxis?: 'z' | 'y'; readonly loaded?: Steps;
  readonly stream?: readonly [number, number, number]; readonly scale?: number; readonly hill?: true;
  readonly sourceOrigin?: readonly [number, number, number];
}

/** A 60 m square hill at 0.2 m spacing, which the quality gate passes. */
function hill(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 60; x += 0.2) for (let y = 0; y < 60; y += 0.2) pts.push(x, y, 12 * Math.exp(-((x - 30) ** 2 + (y - 30) ** 2) / 500));
  return Float32Array.from(pts);
}

function harness(steps: Steps, o: Setup = {}) {
  const positions = (o.hill ? hill() : gentlePlane()).map((v) => v * (o.scale ?? 1));
  const layers = { ...steps, ...o.loaded };
  return terrainRunnerHarness({
    getScanFacts: () => scanFacts('full'),
    ...(o.crs !== undefined ? { crs: o.crs } : {}),
    gather: () => ({
      positions, classification: new Uint8Array(positions.length / 3).fill(2),
      groundIsDerived: false, residentOnly: false, sampled: false, totalPoints: positions.length / 3,
      sourceUpAxis: o.upAxis ?? 'z', sourceEpochs: Object.fromEntries(Object.keys(steps).map((id) => [id, 0])),
    }) as never,
    layers: Object.fromEntries(Object.entries(layers).map(([id, step]) => [id, { pointCount: 400, metadata: { sourceFloat32: { step } }, ...(o.sourceOrigin ? { sourceOrigin: o.sourceOrigin } : {}) }])),
    ...(o.stream ? { streamingCloud: { sourcePointCount: 400, sourceFloat32: { step: o.stream }, renderOrigin: [0, 0, 0] } as never } : {}),
  });
}

async function runOver(steps: Steps, o: Setup = {}): Promise<AnalyseContoursResult> {
  const h = harness(steps, o);
  await h.runner.run(0.1);
  expect(h.results).toHaveLength(1);
  return h.results[0]!;
}

/** The step sentence among the run's warnings. */
const stated = (r: AnalyseContoursResult): string | undefined => r.warnings.find((w) => w.includes('32-bit'));
const limited = (r: AnalyseContoursResult): string[] => (terrainAssessment(r).limiters ?? []).filter((l) => l.includes('32-bit'));

beforeEach(() => { clearTerrainCoreCache(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

// Each case runs the whole terrain pipeline, which takes about ten times longer under coverage.
describe('terrain on 32-bit source coordinates', { timeout: 240_000 }, () => {
  it('caps a step of 0.25 m at Preview and states it', async () => {
    expect(terrainAssessment(await runOver({ 'scan-1': [0.001, 0.001, 0] }, { hill: true }))).toMatchObject({ status: 'Good', limiters: [] });
    clearTerrainCoreCache();
    const r = await runOver({ 'scan-1': [0.03125, 0.25, 0.00003] }, { hill: true });
    expect(stated(r)).toBe('The source coordinates are 32-bit floats in steps of up to 0.250 m, coarser than the 10 mm limit for terrain products.');
    expect(limited(r)).toEqual(['the source coordinates are 32-bit floats in steps of up to 0.250 m, coarser than the 10 mm limit for terrain products']);
    expect(terrainAssessment(r).status).toBe('Preview');
    expect(terrainAssessment(r).exportReadiness).toBe('Preview');
  });

  it('a step at the budget changes nothing', async () => {
    const fine = await runOver({ 'scan-1': [0.01, 0.01, 0.01] });
    clearTerrainCoreCache();
    const none = await runOver({ 'scan-1': [0, 0, 0] });
    expect(fine.warnings).toEqual(none.warnings);
    expect(Object.keys(fine)).toEqual(Object.keys(none));
    expect(terrainAssessment(fine)).toEqual(terrainAssessment(none));
  });

  it('states feet with metres', async () => {
    expect(stated(await runOver({ 'scan-1': [0.25, 0.25, 0.00003] }, { crs: FEET }))).toContain('up to 0.250 ft (0.0762 m), coarser');
  });

  it('a step of 0.02 ft is within 10 mm', async () => {
    expect(stated(await runOver({ 'scan-1': [0.02, 0.02, 0] }, { crs: FEET }))).toBeUndefined();
  });

  it('reads the height axis in the vertical unit, on Z or on Y', async () => {
    expect(stated(await runOver({ 'scan-1': [0, 0, 0.0625] }, { crs: METRE_NAVD_FEET }))).toContain('up to 0.0625 ft (0.0191 m)');
    clearTerrainCoreCache();
    const yUp = await runOver({ 'scan-1': [0, 0.0625, 0] }, { crs: METRE_NAVD_FEET, upAxis: 'y' });
    expect(stated(yUp)).toContain('up to 0.0625 ft (0.0191 m)');
    clearTerrainCoreCache();
    expect(stated(await runOver({ 'scan-1': [0, 0, 0.0625] }, { crs: METRE_NAVD_FEET, upAxis: 'y' }))).toContain('up to 0.0625 m,');
  });

  it('states degrees with their largest size on the ground', async () => {
    const r = await runOver({ 'scan-1': [0.00000763, 0.00000381, 0.00003] }, { crs: DEGREES, scale: 1e-3, sourceOrigin: [10, 45, 0] });
    expect(stated(r)).toContain('up to 0.00000763 degrees (at most about 0.847 m), coarser');
  });

  it('states Web Mercator units with ground metres at the latitude of the scan', async () => {
    const r = await runOver({ 'scan-1': [0.5, 0.5, 0] }, { crs: MERCATOR, sourceOrigin: [-11_700_000, 4_865_942, 0] });
    expect(stated(r)).toContain('up to 0.500 units (0.383 m), coarser');
  });

  it('gives no metres for an unknown unit', async () => {
    const s = stated(await runOver({ 'scan-1': [0.25, 0.25, 0.00003] }, { crs: null }))!;
    expect(s).toBe('The source coordinates are 32-bit floats in steps of up to 0.250 units, which cannot be checked against the 10 mm limit because the size of the unit in metres is not known.');
  });

  it('takes the coarsest layer read, and no layer that was not read', async () => {
    const two = await runOver({ 'scan-1': [0.03125, 0.03125, 0], 'scan-2': [0.0625, 0.5, 0] });
    expect(stated(two)).toContain('up to 0.500 m');
    clearTerrainCoreCache();
    expect(stated(await runOver({ 'scan-1': [0.001, 0.001, 0] }, { loaded: { 'scan-2': [0.5, 0.5, 0] } }))).toBeUndefined();
  });

  it('reads the step of a stream', async () => {
    expect(stated(await runOver({}, { stream: [0.03125, 0.25, 0] }))).toContain('up to 0.250 m');
  });

  it('keeps the statement when the interval changes for an export', async () => {
    const h = harness({ 'scan-1': [0.03125, 0.25, 0] });
    await h.runner.run(0.1);
    expect(stated(await h.runner.buildResultAtInterval(0.05))).toContain('up to 0.250 m');
  });

  it('states the step in an export built before any run', async () => {
    const coarse = await harness({ 'scan-1': [0.03125, 0.25, 0] }).runner.buildResultAtInterval(0.1);
    expect(stated(coarse)).toContain('up to 0.250 m');
    expect(coarse).toMatchObject({ sourceStep: { axis: 'Y', step: 0.25 } });
    clearTerrainCoreCache();
    const fine = await harness({ 'scan-1': [0.001, 0.001, 0] }).runner.buildResultAtInterval(0.1);
    expect(stated(fine)).toBeUndefined();
  });

  it('exports are exploratory, not refused', async () => {
    const h = harness({ 'scan-1': [0.03125, 0.25, 0] });
    await h.runner.run(0.1);
    const frame = h.frames[0]!;
    expect(frame.precision?.ok).toBe(true);
    expect(frame.capabilities?.dtm).toMatchObject({ readiness: 'review', reason: stated(h.results[0]!) });
    const { sourceStep } = h.results[0] as { sourceStep?: object };
    const ready = terrainState({ gate: { recommendedM: 1 }, sourceStep });
    const facts = { ...frame, groundIsDerived: false };
    expect(contourStudioLaunchStateFromResult(terrainState({ gate: { recommendedM: 1 } }), facts).status).toBe('available');
    expect(contourStudioLaunchStateFromResult(ready, facts)).toMatchObject({ status: 'exploratory', actionEnabled: true, reasons: [stated(h.results[0]!)] });
  });

  it('writes the step in the DEM README, the GeoTIFF metadata and the JSON provenance', async () => {
    const r = await runOver({ 'scan-1': [0.03125, 0.25, 0] });
    const { entries } = assembleDemPackage(r, { basename: 'site', softwareVersion: 'v', metricVersion: 'm', worldOrigin: { x: 0, y: 0, z: 0 } } as never);
    const text = (name: RegExp): string => new TextDecoder('latin1').decode(entries.find((e) => name.test(e.name))!.bytes);
    expect(text(/README/)).toContain(`  - ${stated(r)}`);
    expect(text(/README/)).toMatch(/Source step {2,}up to 0\.250 m on the source Y axis \(32-bit source coordinates\)/);
    expect(text(/dtm\.tif$/)).toContain('<Item name="SOURCE_COORDINATE_STEP">up to 0.250 m on the source Y axis (32-bit source coordinates)</Item>');
    const json = provenanceJson(buildExportProvenance(r, { basename: 'site', softwareVersion: 'v', metricVersion: 'm' } as never));
    expect(json.sourceCoordinateStep).toEqual({ axis: 'Y', step: 0.25, unit: 'm', metres: 0.25, text: 'up to 0.250 m on the source Y axis (32-bit source coordinates)' });
  });
});

describe('a surface that would otherwise read Good', () => {
  const step = { axis: 'Y', step: 0.25, unit: 'ft', metres: 0.0762 };
  const CAP = 'the source coordinates are 32-bit floats in steps of up to 0.250 ft (0.0762 m), coarser than the 10 mm limit for terrain products';
  const NOTE = `T${CAP.slice(1)}.`;
  const good = (over: object = {}): AnalyseContoursResult => terrainState({ ...over });

  it('is Preview, with the step as its one reason and a next step that can lift it', () => {
    expect(terrainAssessment(good()).status).toBe('Good');
    const a = terrainAssessment(good({ sourceStep: step }));
    expect(a.status).toBe('Preview');
    expect(a.reason).toBe('The source coordinates are 32-bit floats in steps of up to 0.250 ft (0.0762 m), coarser than the 10 mm limit for terrain products.');
    expect(readyStep(a.exportReadiness, a, 'full', null)).toBe('To mark them Ready, open a source whose coordinates are stored in steps of 10 mm or finer.');
  });

  it('is not best for measurement, in the report and in the Dataset Story', async () => {
    expect(terrainAssessment(good({ quality: { readiness: 'previewOnly', reasons: ['Preview only: mean confidence is low.'] } })).bestFor).toContain('measurement');
    const r = good({ sourceStep: step });
    expect(terrainAssessment(r).bestFor).toBe('profile review and terrain inspection');
    installAnalysePanelDom({ ns: true });
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const { buildScanStory } = await import('../src/intelligence/scanStory');
    const { gatherScanStoryInputs } = await import('../src/app/scanSummaryFacts');
    const panel = new AnalysePanel({ getActiveScanId: () => 'scan-1' });
    Object.assign(panel, { _result: r, _resultScanId: 'scan-1' });
    const facts = panel.storyFacts()!;
    expect(facts.products.filter((p) => p.status === 'Ready').map((p) => p.label)).toEqual(['Profiles', 'Terrain review']);
    const inputs = gatherScanStoryInputs({
      cloud: null, streaming: null, facts: () => facts, datasetIntelligence: () => null, crs: () => null, streamDecoderOnly: () => false,
    });
    expect(buildScanStory(inputs).bestFor).toEqual(['Profile review', 'Terrain inspection']);
    expect(buildScanStory(inputs).useCaution).toContain('Measurements');
  });

  it('grades measurement with caution in the workflow and the products, with the reason, in every language', () => {
    const plain = terrainAssessment(good({ quality: { readiness: 'previewOnly', reasons: ['Preview only: mean confidence is low.'] } }));
    expect(recommendedWorkflows(plain).find((w) => w.label === 'Measurement review')).toEqual({ label: 'Measurement review', status: 'good' });
    const a = terrainAssessment(good({ sourceStep: step }));
    const workflows = recommendedWorkflows(a);
    expect(workflows.slice(0, 3)).toEqual([
      { label: 'Profile analysis', status: 'good' },
      { label: 'Measurement review', status: 'caution', note: 'source coordinates too coarse for some figures' },
      { label: 'Surface sampling / inspection', status: 'good' },
    ]);
    expect(terrainProducts(a, workflows).find((p) => p.label === 'Measurements')).toMatchObject({ status: 'preview', statusWord: 'Preview', reason: NOTE });
    const content = buildTerrainReportContent(good({ sourceStep: step }), REPORT_OPTS);
    expect(content.workflows.find((w) => w.label === 'Measurement review')).toMatchObject({ mark: '⚠' });
    expect(content.products.find((p) => p.label === 'Measurements')).toMatchObject({ availability: 'Preview' });
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const out = localizeTerrainReport(content, { lang, numberStyle: 'comma' });
      expect(out.missed, lang).toBeNull();
      expect(JSON.stringify(out.content.sections), lang).not.toContain('source coordinates too coarse');
    }
  });

  it('a partial stream with a coarse step keeps the partial stream note', () => {
    const quality = { readiness: 'ready', reasons: [], coverageMode: 'resident-only' };
    const r = good({ dtm: { coverageMode: 'resident-only' }, sourceStep: step });
    expect(recommendedWorkflows(terrainAssessment(r), quality as never)[1]).toMatchObject({ status: 'caution', note: 'preliminary: partial stream' });
  });

  it('names the step in a sentence of its own beside a gate reason, and keeps the gate cause', () => {
    const quality = { readiness: 'previewOnly', reasons: ['Preview only: mean confidence is low.'] };
    const a = terrainAssessment(good({ quality, sourceStep: step }));
    expect(a.reason).toBe(`Preview only: mean confidence is low. ${NOTE}`);
    expect(a.limiters).toEqual(['mean confidence is low', CAP]);
    expect(a.exportGaps).toEqual(['surface', 'step']);
  });

  it('the Dataset Story takes the gate cause and the step, or the step alone', async () => {
    installAnalysePanelDom({ ns: true });
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const verdict = (r: AnalyseContoursResult): string | undefined => {
      const panel = new AnalysePanel({ getActiveScanId: () => 'scan-1' });
      Object.assign(panel, { _result: r, _resultScanId: 'scan-1' });
      return panel.storyFacts()?.verdictNote;
    };
    const quality = { readiness: 'previewOnly', reasons: ['Preview only: mean confidence is low.'] };
    expect(verdict(good({ quality, sourceStep: step }))).toBe(`Preview only: mean confidence is low. ${NOTE}`);
    expect(verdict(good({ sourceStep: step }))).toBe(NOTE);
    expect(verdict(good())).toBeUndefined();
  });

  it('leads with the streamed part on a stream still loading', () => {
    const a = terrainAssessment(good({ dtm: { coverageMode: 'resident-only' }, sourceStep: step }));
    expect(a.reason).toBe(`${PARTIAL_STREAM_REASON} ${NOTE}`);
  });

  it.each(['limitedBare', 'capsOne', 'capsTwo'])('%s keeps the surface gap and its own reason', (name) => {
    const { r } = REPORT_STATES[name]!;
    const without = terrainAssessment(r);
    const a = terrainAssessment({ ...r, sourceStep: step } as AnalyseContoursResult);
    expect(a.status).toBe(without.status);
    expect(a.reason).toBe(`${without.reason} ${NOTE}`);
    expect(a.exportGaps).toEqual(['surface', 'step']);
    expect(readyStep(a.exportReadiness, a, 'full', null)).toContain('build the surface from more measured ground');
  });

  it.each(['limited', 'limitedBare', 'capsOnly', 'capsOne', 'gatePreview', 'resident'])('%s with a step has every sentence in every language', (name) => {
    const { r, o } = REPORT_STATES[name]!;
    const content = buildTerrainReportContent({ ...r, sourceStep: step, warnings: [NOTE, ...r.warnings] } as AnalyseContoursResult, { ...REPORT_OPTS, ...o });
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) expect(localizeTerrainReport(content, { lang, numberStyle: 'comma' }).missed, lang).toBeNull();
  });

  it.each([
    ['feet', step],
    ['metres', { axis: 'Y', step: 0.25, unit: 'm', metres: 0.25 }],
    ['degrees', { axis: 'X', step: 0.00000763, unit: 'degrees', metres: 0.847 }],
    ['an unknown unit', { axis: 'X', step: 0.25, unit: 'units', metres: null }],
  ])('the terrain report states %s in every language', async (_name, sourceStep) => {
    const { sourceStepNote } = await import('../src/io/sourceCoordinateStep');
    const r = good({ sourceStep, warnings: [sourceStepNote(sourceStep as never)] });
    const content = buildTerrainReportContent(r, REPORT_OPTS);
    expect(content.provenanceLines.some((l) => l.startsWith('Source step'))).toBe(true);
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const out = localizeTerrainReport(content, { lang, numberStyle: 'comma' });
      expect(out.missed, lang).toBeNull();
      const c = out.content;
      const all = JSON.stringify([c.sections, c.warnings, c.provenanceLines]);
      expect(all, lang).not.toMatch(/source coordinates|Source step|in steps of/);
      expect(all, lang).toContain('32');
      expect(all, lang).toContain(sourceStep.unit === 'degrees' ? '0,00000763' : '0,250');
    }
  });
});
