/**
 * contourDeliverablePdfModel.test.ts
 *
 * The premium multipage contour PDF content model (spec §20/§20.7): page count,
 * title-block fields, geometry-role disclosure, watermark⇔exploratory, the
 * blocked-never-polished rule, forbidden-wording detection, and determinism.
 */

import { CONTOUR_CLAIMS, exploratoryDecision, validatedDecision } from './helpers/exportDecisions';
import { describe, it, expect } from 'vitest';
import {
  buildContourPdfModel,
  validateContourPdfModel,
  type ContourPdfInput,
  type ContourPdfModel,
} from '../src/terrain/contourStudio/contourDeliverablePdfModel';
import type { ScientificExportDecision } from '../src/export/exportManifest';
import { areaBasisLine, type AnalysedArea } from '../src/terrain/export/analysedBasis';
import { STUDIO_STATES } from './helpers/terrainReportStates';
import { AREAS, READ_FAULTS } from './helpers/basisMatrix';

const validated: ScientificExportDecision = validatedDecision(CONTOUR_CLAIMS, ['Suitability: not survey-grade.']);
const exploratory: ScientificExportDecision = exploratoryDecision(CONTOUR_CLAIMS, ['Suitability: not survey-grade.', 'Metric contour support is not claimed.']);
const blocked: ScientificExportDecision = { status: 'blocked', reasons: ['no surface'] };

function input(decision: ScientificExportDecision, over: Partial<ContourPdfInput> = {}): ContourPdfInput {
  return {
    title: 'Site A — Contours',
    provenance: {
      software: 'OpenLiDARViewer', softwareVersion: '0.5.9', gitCommit: 'abc123', generated: '2026-07-09T00:00:00Z',
      crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', horizontalUnit: 'metre', verticalUnit: 'metre',
      grid: '0.25 m', methodIds: ['olv.ground.smrf@1', 'olv.contour.generalize.dp@2'], sourceSha256: 'deadbeef', recordHash: 'abcd1234',
    },
    support: { measuredPct: 83, interpolatedPct: 14, unsupportedPct: 3 },
    validation: { mode: 'Spatial internal', rmseM: 0.09, sampleSize: 1200, independentCheckpoints: false },
    decision,
    geometry: { cartographic: true, analyticalAvailable: true },
    ...over,
  };
}

describe('buildContourPdfModel', () => {
  it('builds the four standard pages with a complete title block', () => {
    const m = buildContourPdfModel(input(validated));
    expect(m.pages.map((p) => p.title)).toEqual(['Contour summary', 'Surface support', 'Validation', 'Method and provenance']);
    expect(validateContourPdfModel(m).problems).toEqual([]);
    const title = m.titleBlock.join('\n');
    expect(title).toContain('OpenLiDARViewer 0.5.9');
    expect(title).toContain('Generated');
    expect(title).toMatch(/not survey-grade/i);
  });

  it('validated model carries no watermark', () => {
    const m = buildContourPdfModel(input(validated));
    expect(m.watermark).toBeNull();
    expect(m.evidenceBadge).toBe('Internal validation only');
  });

  it('exploratory model carries the watermark + badge and still validates', () => {
    const m = buildContourPdfModel(input(exploratory));
    expect(m.watermark).toBe('EXPLORATORY');
    expect(m.evidenceBadge).toBe('Exploratory');
    expect(validateContourPdfModel(m).ok).toBe(true);
    expect(m.pages[0].lines.join(' ')).toMatch(/EXPLORATORY/);
  });

  it('discloses the geometry role on the map page', () => {
    const m = buildContourPdfModel(input(validated));
    expect(m.pages[0].lines.join(' ')).toMatch(/analytical geometry is available/i);
  });

  it('a blocked decision never yields a polished deliverable', () => {
    expect(() => buildContourPdfModel(input(blocked))).toThrow(/blocked/i);
  });

  it('adds the optional standards-traceability page without asserting compliance', () => {
    const m = buildContourPdfModel(input(validated, { standardsTraceability: true }));
    expect(m.pages).toHaveLength(5);
    expect(m.pages[4].title).toBe('Standards traceability');
    expect(validateContourPdfModel(m).ok).toBe(true);
  });

  it('is deterministic for the same input', () => {
    expect(buildContourPdfModel(input(validated))).toEqual(buildContourPdfModel(input(validated)));
  });
});

describe('validateContourPdfModel', () => {
  it('flags forbidden asserted wording', () => {
    const bad: ContourPdfModel = {
      titleBlock: ['T', 'Generated x', 'Evidence: ok', 'not survey-grade'],
      evidenceBadge: 'Internal validation only',
      watermark: null,
      pages: [
        { title: 'Contour map', lines: ['analytical geometry', 'This product is certified accurate.'] },
        { title: 'Surface support', lines: [] },
        { title: 'Validation', lines: [] },
        { title: 'Method and provenance', lines: [] },
      ],
    };
    const r = validateContourPdfModel(bad);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => /certified/.test(p))).toBe(true);
  });

  it('flags an exploratory badge with no watermark', () => {
    const m: ContourPdfModel = {
      titleBlock: ['T', 'Generated x', 'Evidence: Exploratory', 'not survey-grade'],
      evidenceBadge: 'Exploratory',
      watermark: null,
      pages: [
        { title: 'Contour map', lines: ['cartographic'] },
        { title: 'b', lines: [] }, { title: 'c', lines: [] }, { title: 'd', lines: [] },
      ],
    };
    expect(validateContourPdfModel(m).problems.some((p) => /watermark/.test(p))).toBe(true);
  });
});

describe('Contour summary page analysis lines', () => {
  it('states the interval, the analysed basis and the readiness', () => {
    const basis = '400,000 of 2,000,000 points (analysis subsample of the fully loaded scan); whole-dataset support not claimed';
    const m = buildContourPdfModel(input(exploratory, {
      analysis: { basis, readiness: 'Preview', readinessReason: '', interval: '0.5 m' },
    }));
    const text = m.pages[0]!.lines.join('\n');
    expect(text).toContain('Contour interval: 0.5 m');
    expect(text).toContain(`Analysed basis: ${basis}`);
    expect(text).toContain('Export readiness: Preview');
  });
});

describe('Contour summary page of a drawn-area run in another language', () => {
  const area: AnalysedArea = {
    name: 'Area 1', polygon: [[0, 0], [10, 0], [10, 10]], pointsInside: 5_000, pointsUsed: 4_990, withheldExcluded: 10,
    marginPoints: 1_200, marginCells: 3, marginDistance: 6, source: { name: 'site.copc.laz', digest: null, pointCount: 90_000 },
    bounds: [0, 0, 10, 10], pastSource: false, excludedClasses: [7], edgeTolerance: 0.001, gridOrigin: [0, 0], cellSize: 2,
    nodesRequired: 4, nodesRead: 4, complete: true, problems: [],
  };
  const analysis = {
    basis: areaBasisLine(area), area, readiness: 'Preview',
    readinessReason: 'Only the drawn area was analysed, so whole-dataset support is not claimed.', interval: '2 ft',
  };
  // Every other text of the input has a row, so only the analysis lines are under test.
  const translatable = (over: Partial<ContourPdfInput>): ContourPdfInput => ({ ...STUDIO_STATES.cartographic!, ...over });

  it('writes the basis and the reason in Spanish, with the document number style', () => {
    const m = buildContourPdfModel(translatable({ analysis }), { lang: 'es', numberStyle: 'comma' });
    const text = m.pages[0]!.lines.join('\n');
    expect(m.titleBlock.join('\n')).not.toContain('English');
    expect(text).toMatch(/^Base analizada: Leído de la fuente dentro de Area 1: 5\D000 puntos, 4\D990 usados, 10 Withheld excluidos; puntos en el borde del polígono incluidos; clases 7 excluidas antes del filtrado del terreno; 1\D200 puntos en un margen de 3 celdas usados para el filtrado del terreno y el relleno de huecos, no informados; no se afirma respaldo de todo el conjunto de datos$/m);
    expect(text).toContain('Aptitud para exportar: Vista previa (Solo se analizó el área dibujada, así que no se afirma respaldo de todo el conjunto de datos.)');
    expect(text).not.toMatch(/Read from the source|Only the drawn area/);
  });

  it('labels the lines from catalogue rows, with the French colon', () => {
    const m = buildContourPdfModel(translatable({ analysis }), { lang: 'fr', numberStyle: 'comma' });
    const text = m.pages[0]!.lines.join('\n');
    expect(text).toContain('Équidistance : 2 ft');
    expect(text).toMatch(/^Base analysée : Lu à la source dans Area 1 : /m);
  });

  it('names the clip box in the language, and copies what the file reader said of an incomplete read', () => {
    for (const [name, a] of Object.entries(AREAS)) for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
      const m = buildContourPdfModel(translatable({ analysis: { ...analysis, basis: areaBasisLine(a), area: a } }), { lang, numberStyle: 'point' });
      expect(m.titleBlock.join('\n'), `${lang} ${name}`).not.toContain('English');
      const line = m.pages[0]!.lines[2]!;
      expect(line, `${lang} ${name}`).not.toMatch(/clip box|nodes read|Points may be missing/);
      if (!a.complete) expect(line).toContain(`(${READ_FAULTS[0]}`);
    }
    const part = buildContourPdfModel(translatable({ analysis: { ...analysis, basis: areaBasisLine(AREAS.clipBoxPart!), area: AREAS.clipBoxPart } }), { lang: 'de', numberStyle: 'comma' });
    expect(part.pages[0]!.lines[2]).toMatch(/^Analysierte Grundlage: Aus der Quelle innerhalb der Zuschnittbox zwischen den Höhen 12,5 und 1\s234,567 gelesen: .*\. Fläche unvollständig gelesen: 11 von 12 Knoten gelesen \(node 3-1-2-0 could not be read: HTTP 503\)\. In der Zuschnittbox können Punkte fehlen\.$/);
  });

  it('an untranslatable basis puts the whole model in English', () => {
    const odd = { ...analysis, area: undefined, basis: 'A basis with no row' };
    const m = buildContourPdfModel(translatable({ analysis: odd }), { lang: 'de', numberStyle: 'point' });
    expect(m.titleBlock.at(-1)).toMatch(/^Language: English/);
    expect(m.pages[0]!.lines.join('\n')).toContain('Analysed basis: A basis with no row');
  });
});
