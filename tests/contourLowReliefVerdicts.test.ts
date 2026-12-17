/**
 * contourLowReliefVerdicts.test.ts
 *
 * A dense, well-covered scan whose relief is smaller than the finest contour
 * interval offered draws no contour lines. The surface is not blocked for it,
 * so every view that grades contours must say why no lines exist, and the
 * views that grade the surface must not blame sparseness or error for it.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { computeTerrainCore, contoursFromCore, type TerrainCoreParams } from '../src/terrain/contour/analyseContours';
import { recommendedWorkflows, type WorkflowItem } from '../src/terrain/contour/recommendedWorkflow';
import { terrainAssessment, type TerrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { terrainProducts } from '../src/terrain/contour/terrainProducts';
import { computeTerrainReadiness } from '../src/terrain/contour/terrainReadiness';
import { NO_CONTOUR_LINES } from '../src/terrain/contour/contourCopy';
import { productReasonFor } from '../src/terrain/quality/readinessEngine';
import type { DtmQualityReport } from '../src/terrain/quality/dtmQualityGate';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { reportWords } from '../src/terrain/export/reportWords';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { isSampledBasis, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { contourStudioLaunchStateFromResult, type LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { evaluateContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { renderContourStudioWorkspace } from '../src/ui/contourStudioWorkspace';
import { createContourStudioController } from '../src/terrain/contourStudio/contourStudioController';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

const RELIEF = /^The relief \(.+\) is too small for the finest contour interval offered \(0\.1 m\), so no contours are drawn\.$/;

/** A `size` by `size` plane on a 1 m spacing rising `rise` along x from exactly 100. */
function plane(size: number, rise: number): Float32Array {
  const pts: number[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) pts.push(x, y, 100 + (rise * x) / (size - 1));
  }
  return new Float32Array(pts);
}

/** Every point of a `size` by `size` plane as producer class 2, so the run builds on trusted ground. */
const producerGround = (size: number): Uint8Array => new Uint8Array(size * size).fill(2);

const METRES: TerrainCoreParams = {
  cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
};

/** The flat parking lot: 120 m by 120 m, 0.08 m of relief, known CRS and datum. */
const lot = contoursFromCore(computeTerrainCore(plane(120, 0.08), { ...METRES, classification: producerGround(120) }));
/** The small flat patch: 30 m by 30 m, 0.06 m of relief, a high boundary share. */
const patch = contoursFromCore(computeTerrainCore(plane(30, 0.06), { ...METRES, classification: producerGround(30) }));

const byLabel = <T extends { label: string }>(rows: ReadonlyArray<T>, label: string): T =>
  rows.find((r) => r.label === label)!;

function assess(o: Partial<TerrainAssessment> = {}): TerrainAssessment {
  return {
    status: 'Good', exportReadiness: 'Ready', exportReason: '', score: 84, scoreKnown: true,
    reason: '100% measured ground: the surface passes the quality gate.',
    bestFor: '', useCaution: '', notRecommendedFor: '', supportingMetrics: [], ...o,
  };
}

describe('the fixtures', () => {
  it('the lot is a ready, georeferenced surface with no contour lines', () => {
    expect(lot.gate.reliefTooSmall).toMatch(RELIEF);
    expect(lot.quality.readiness).toBe('ready');
    expect(lot.quality.exportReadiness).toBe('available');
    expect(lot.model.features).toHaveLength(0);
    expect(terrainAssessment(lot).exportReadiness).toBe('Ready');
  });
});

describe('contour and map sheet rows when no lines are drawn', () => {
  it('the quality report carries the relief sentence for the contour products', () => {
    expect(lot.quality.noContourReason).toBe(lot.gate.reliefTooSmall);
  });

  it('blocks Contour generation and Map sheet with the relief sentence, and keeps DEM export', () => {
    const gate = { coverageMode: 'full', noContourReason: lot.gate.reliefTooSmall } as unknown as DtmQualityReport;
    const rows = recommendedWorkflows(assess(), gate);
    expect(byLabel(rows, 'DEM export')).toEqual({ label: 'DEM export', status: 'good' });
    for (const label of ['Contour generation', 'Map sheet (PDF)']) {
      expect(byLabel(rows, label)).toEqual({ label, status: 'blocked', note: lot.gate.reliefTooSmall });
    }
  });

  it('blocks them with the export sentence when the run traced no lines for another cause', () => {
    const rows = recommendedWorkflows(assess(), undefined, { linesDrawn: false });
    expect(byLabel(rows, 'Contour generation')).toMatchObject({ status: 'blocked', note: NO_CONTOUR_LINES });
    expect(byLabel(rows, 'Map sheet (PDF)')).toMatchObject({ status: 'blocked', note: NO_CONTOUR_LINES });
    expect(byLabel(rows, 'DEM export').status).toBe('good');
    // Lines drawn: nothing changes.
    const drawn = recommendedWorkflows(assess(), undefined, { linesDrawn: true });
    expect(drawn.every((r: WorkflowItem) => r.status === 'good')).toBe(true);
  });

  it('a blocked surface keeps its own reason on every deliverable row', () => {
    const blocked = assess({ status: 'Blocked', exportReadiness: 'Blocked', reason: 'Too little coverage to form a surface.' });
    const rows = recommendedWorkflows(blocked, undefined, { linesDrawn: false });
    const products = terrainProducts(blocked, rows);
    expect(byLabel(products, 'Contours').reason).toBe('Too little coverage to form a surface.');
  });

  it('a row blocked on a surface that is not Blocked gives its own note, not the surface line', () => {
    expect(productReasonFor({
      status: 'blocked', productClass: 'deliverable', surfaceTier: 'Good',
      surfaceReason: '100% measured ground: the surface passes the quality gate.',
      exportReason: '', note: NO_CONTOUR_LINES,
    })).toBe(NO_CONTOUR_LINES);
  });

  it('the Products list and the report say Blocked with the relief sentence on the flat lot', () => {
    const a = terrainAssessment(lot);
    const products = terrainProducts(a, recommendedWorkflows(a, lot.quality, { linesDrawn: false }));
    for (const label of ['Contours', 'Map sheet']) {
      expect(byLabel(products, label)).toMatchObject({ statusWord: 'Blocked', reason: lot.gate.reliefTooSmall });
    }
    expect(byLabel(products, 'DTM/DEM export').statusWord).toBe('Ready');

    const report = buildTerrainReportContent(lot, {
      verticalUnitToMetres: 1, basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z',
      softwareVersion: '9.9.9', metricVersion: 'v0.4.1', linearUnit: 'metre', isGeographic: false,
    });
    expect(byLabel(report.products, 'Contours')).toMatchObject({ availability: 'Blocked', note: lot.gate.reliefTooSmall });
    expect(byLabel(report.products, 'Map sheet')).toMatchObject({ availability: 'Blocked', note: lot.gate.reliefTooSmall });
    expect(byLabel(report.products, 'DTM/DEM export').availability).toBe('Available');
  });

  it('the export sentence has a row in every report language', () => {
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const got = reportWords({ lang, numberStyle: 'point' }).translate(NO_CONTOUR_LINES);
      expect(got, lang).not.toBeNull();
      expect(got).not.toBe(NO_CONTOUR_LINES);
    }
  });
});

describe('the contour readiness card', () => {
  it('names the low relief, not sparseness or vertical error', () => {
    const card = computeTerrainReadiness(lot).contourReadiness;
    expect(card.value).toBe('Not ready');
    expect(card.detail).toBe(lot.gate.reliefTooSmall);
    expect(card.detail).not.toMatch(/sparse|vertical error/);
  });
});

describe('the Preview reason on a capped ready surface', () => {
  it('names the cap that set Preview, not the relief sentence', () => {
    expect(patch.quality.readiness).toBe('ready');
    expect(patch.quality.reasons).toEqual([patch.gate.reliefTooSmall]);
    const a = terrainAssessment(patch);
    expect(a.status).toBe('Preview');
    expect(a.reason).not.toBe(patch.gate.reliefTooSmall);
    expect(a.reason).toMatch(/of measured cells lie within a few cells of the data boundary/);
  });
});

describe('the run warnings', () => {
  it('do not call the interval unreliable when the relief is the cause', () => {
    expect(lot.warnings).not.toContain('no reliable contour interval for this scan');
    expect(patch.warnings).not.toContain('no reliable contour interval for this scan');
  });
});

describe('the Analyse panel recommendation row', () => {
  async function recoTexts(result: typeof lot): Promise<string[]> {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const p = new AnalysePanel({ getActiveScanId: () => 'scan-a', getExportBasename: () => 'site' });
    p.update(result);
    const row = (p as unknown as { _recommendRow: { children: Array<{ textContent: string }> } })._recommendRow;
    return row.children.map((c) => c.textContent);
  }

  it('shows no contour interval when the gate offers none', async () => {
    expect(patch.gridRecommendation?.contourIntervalM).toBe(0.1);
    const texts = await recoTexts(patch);
    expect(texts.some((t) => t.startsWith('Recommended grid:'))).toBe(true);
    expect(texts.some((t) => t.startsWith('Recommended contour interval'))).toBe(false);
  });

  it('still shows it when the gate offers an interval', async () => {
    const hill = contoursFromCore(computeTerrainCore(plane(30, 6), { ...METRES, classification: producerGround(30) }));
    expect(hill.gate.recommendedM).not.toBeNull();
    const texts = await recoTexts(hill);
    expect(texts.some((t) => t.startsWith('Recommended contour interval:'))).toBe(true);
  });
});

/** A projected frame with known units, full coverage and producer ground. */
const FRAME: LaunchFrameContext = {
  streaming: false, crsProjected: true, crsKind: 'projected', coverage: 'full',
  verticalUnitsKnown: true, verticalUnitToMetres: 1, groundIsDerived: false, precision: null,
};

describe('the Terrain Products launcher when no lines are drawn', () => {
  it('says no contour lines exist and gives the relief sentence, not the interval reason', () => {
    const s = contourStudioLaunchStateFromResult(lot, FRAME);
    // Still exploratory, so the DEM export permit does not change.
    expect(s.status).toBe('exploratory');
    if (s.status !== 'exploratory') return;
    expect(s.title).toBe('No contour lines for this surface');
    expect(s.message).not.toMatch(/Contours can be created/);
    expect(s.reasons).toEqual([lot.gate.reliefTooSmall]);
    expect(s.actionLabel).toBe('Open Contour Studio');
    expect(s.noContourLines).toBe(true);
  });

  it('gives the export sentence when lines are missing for another cause', () => {
    const noReason = { ...lot, quality: { ...lot.quality, noContourReason: undefined } } as typeof lot;
    const s = contourStudioLaunchStateFromResult(noReason, FRAME);
    expect(s.status === 'exploratory' && s.reasons).toEqual([NO_CONTOUR_LINES]);
  });

  it('keeps the launcher as it was when lines are drawn', () => {
    const hill = contoursFromCore(computeTerrainCore(plane(30, 6), { ...METRES, classification: producerGround(30) }));
    expect(hill.model.features.length).toBeGreaterThan(0);
    const s = contourStudioLaunchStateFromResult(hill, FRAME);
    expect('noContourLines' in s).toBe(false);
    expect(s.title).not.toBe('No contour lines for this surface');
  });

  it('the Studio evidence check for Contours is blocked, not met', () => {
    const launch = contourStudioLaunchStateFromResult(lot, FRAME);
    const root = renderContourStudioWorkspace({ controller: createContourStudioController(), launch }) as unknown as {
      querySelectorAll?: unknown;
    };
    const rows = collect(root, 'olv-cs-ladder-row');
    const contours = rows.find((r) => text(r).includes('Contours'))!;
    expect(contours.className).toContain('is-blocked');
    const pkg = rows.find((r) => text(r).includes('Package'))!;
    expect(pkg.className).toContain('is-met');
  });

  it('the Contours check is blocked on an available run that drew no lines too', () => {
    const launch = evaluateContourStudioLaunchState({
      scanLoaded: true, analysisComplete: true, streaming: false, terrainSurfaceAvailable: true,
      groundSourceAvailable: true, intervalRecommended: true, verticalUnitsKnown: true, crsProjected: true,
      unsupportedFraction: 0, supportSufficient: true, noContourReason: NO_CONTOUR_LINES,
    });
    expect(launch.status === 'available' && launch.noContourLines).toBe(true);
    const root = renderContourStudioWorkspace({ controller: createContourStudioController(), launch }) as unknown as {
      querySelectorAll?: unknown;
    };
    const rows = collect(root, 'olv-cs-ladder-row');
    expect(rows.find((r) => text(r).includes('Contours'))!.className).toContain('is-blocked');
    expect(rows.find((r) => text(r).includes('Support'))!.className).toContain('is-met');
  });
});

describe('the terrain report Best for line when no lines are drawn', () => {
  it('names the DEM, not terrain products, and reads in every report language', () => {
    expect(terrainAssessment(lot).bestFor).toBe('DEM export, measurement and inspection');
    const report = buildTerrainReportContent(lot, {
      verticalUnitToMetres: 1, basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z',
      softwareVersion: '9.9.9', metricVersion: 'v0.4.1', linearUnit: 'metre', isGeographic: false,
    });
    const summary = report.sections.find((x) => x.title === 'Executive Summary')!;
    const best = summary.rows.find((r) => r.label === 'Best for')!;
    expect(best.value).not.toMatch(/terrain products/);
    for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const got = reportWords({ lang, numberStyle: 'point' }).translate(best.value);
      expect(got, lang).not.toBeNull();
      expect(got).not.toBe(best.value);
    }
  });

  it('still names terrain products when lines are drawn', () => {
    const hill = contoursFromCore(computeTerrainCore(plane(120, 6), { ...METRES, classification: producerGround(120) }));
    expect(hill.model.features.length).toBeGreaterThan(0);
    const a = terrainAssessment(hill);
    expect(a.exportReadiness).toBe('Ready');
    expect(a.bestFor).toBe('terrain products, DEM export, measurement and inspection');
  });
});

interface Node { className?: string; textContent?: string | null; children?: ArrayLike<Node> | Node[]; childNodes?: ArrayLike<Node> }
function kids(n: Node): Node[] { return Array.from((n.children ?? n.childNodes ?? []) as ArrayLike<Node>); }
function collect(n: unknown, cls: string, out: Node[] = []): Node[] {
  const node = n as Node;
  if (typeof node.className === 'string' && node.className.split(/\s+/).includes(cls)) out.push(node);
  for (const c of kids(node)) collect(c, cls, out);
  return out;
}
function text(n: Node): string { return (n.textContent ?? '') + kids(n).map(text).join(' '); }

describe('the Analyse panel fitness verdict when no lines are drawn', () => {
  /** The lot with producer ground and a resolved unit, so only the missing lines could limit it. */
  async function panelFor(result: typeof lot) {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const p = new AnalysePanel({
      getActiveScanId: () => 'scan-a',
      getExportBasename: () => 'site',
      getMapContext: () => ({ resolvedUnitToMetres: 1 }),
      getFeatureCloud: () => ({ producerClassesIntact: true }) as never,
    });
    p.update({ ...result, groundClassPresent: true, unclassifiedFraction: 0 });
    return p;
  }

  it('names the DEM and the relief sentence, not terrain products', async () => {
    const p = await panelFor(lot);
    const u = p.runUsability()!;
    expect(u.tier).toBe('Good');
    expect(u.verdict).not.toMatch(/terrain products/);
    expect(u.verdict).toBe(`Ready for DEM export, measurement and inspection: coverage, density and hold-out residuals all pass. ${lot.gate.reliefTooSmall}`);
    expect(p.runNoContourReason()).toBe(lot.gate.reliefTooSmall);
  });

  it('keeps the terrain products verdict when lines are drawn', async () => {
    const hill = contoursFromCore(computeTerrainCore(plane(120, 6), { ...METRES, classification: producerGround(120) }));
    const p = await panelFor(hill);
    expect(p.runUsability()!.verdict).toBe('Ready for terrain products: coverage, density and hold-out residuals all pass.');
    expect(p.runNoContourReason()).toBeNull();
  });
});

describe('the no-lines verdict, export readiness and Best for agree on every analysed basis', () => {
  const area = {
    name: 'Polygon 1', polygon: [[0, 0], [9, 0], [9, 9]], pointsInside: 12_345, pointsUsed: 12_300, withheldExcluded: 45,
    excludedClasses: [7], edgeTolerance: 0.0005, gridOrigin: [0, 0], cellSize: 0.25, nodesRequired: 1, nodesRead: 1,
    marginPoints: 700, marginCells: 40, marginDistance: 10, source: { name: 's.copc.laz', digest: null, pointCount: 99_000 },
    bounds: [0, 0, 9, 9], pastSource: false, complete: true, problems: [],
  } as unknown as NonNullable<AnalysedBasis['area']>;
  const bases: ReadonlyArray<readonly [string, AnalysedBasis | null]> = [
    ['no basis', null],
    ['a full read', { analysedPointCount: 14_400, declaredPointCount: 14_400, coverage: 'full', loadStride: null }],
    ['a display sample', { analysedPointCount: 14_400, declaredPointCount: 2_000_000, coverage: 'sampled', loadStride: null }],
    ['a full load analysed as a sample', { analysedPointCount: 14_400, declaredPointCount: 400_000, coverage: 'full', loadStride: null }],
    ['a clip box', { analysedPointCount: 14_400, declaredPointCount: 14_400, coverage: 'full', loadStride: null, clip: { kept: 14_400, total: 30_000, mode: 'keep-inside' } }],
    ['a drawn area', { analysedPointCount: 12_300, declaredPointCount: 4_000_000, coverage: 'sampled', loadStride: null, area }],
  ];
  const noDatum = contoursFromCore(computeTerrainCore(plane(120, 0.08), { ...METRES, classification: producerGround(120), verticalDatum: undefined }));
  const noCrs = contoursFromCore(computeTerrainCore(plane(120, 0.08), { ...METRES, classification: producerGround(120), crs: undefined }));
  const surfaces: ReadonlyArray<readonly [string, typeof lot]> = [
    ['a known CRS and datum', lot], ['no vertical datum', noDatum], ['no CRS', noCrs],
  ];

  async function views(result: typeof lot, basis: AnalysedBasis | null) {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const p = new AnalysePanel({
      getActiveScanId: () => 'scan-a',
      getExportBasename: () => 'site',
      getMapContext: () => ({ resolvedUnitToMetres: 1 }),
      getFeatureCloud: () => ({ producerClassesIntact: true }) as never,
    });
    p.update({ ...result, groundClassPresent: true, unclassifiedFraction: 0 });
    if (basis) p.setContourFrame({ analysedBasis: basis } as never);
    const root = p.element as unknown as FakeEl;
    const readiness = root.querySelectorAll('.olv-analyse-assess-export-verdict').map((e) => e.textContent);
    const report = buildTerrainReportContent(result, {
      verticalUnitToMetres: 1, basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z',
      softwareVersion: '9.9.9', metricVersion: 'v0.4.1', linearUnit: 'metre', isGeographic: false,
      analysedBasis: basis ?? undefined,
    });
    const best = report.sections.find((x) => x.title === 'Executive Summary')!.rows.find((r) => r.label === 'Best for')!.value;
    return { verdict: p.runUsability()!.verdict, readiness, best };
  }

  for (const [surfaceName, result] of surfaces) {
    for (const [basisName, basis] of bases) {
      it(`${surfaceName}, ${basisName}`, async () => {
        const v = await views(result, basis);
        expect(v.readiness).toHaveLength(1);
        const ready = v.readiness[0] === 'Ready';
        expect(ready).toBe(result === lot && !isSampledBasis(basis));
        expect(v.best).toBe(ready ? 'DEM export, measurement and inspection' : 'measurement, inspection and terrain analysis');
        expect(v.verdict.startsWith(`Ready for ${v.best}:`)).toBe(true);
        expect(v.verdict.includes('DEM export')).toBe(ready);
      });
    }
  }
});
