/**
 * reliabilityIntervalWording.test.ts
 *
 * The measured-cell reliability interval failed its held-out coverage study
 * (docs/validation/evidence/holdout-interval-coverage-heldout.json). Wherever
 * the interval is printed, the Terrain panel, the terrain report in each export
 * language and the method record, it is called a diagnostic and carries the
 * measured coverage from that record. None of them calls it a 95% CI or
 * calibrated.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readyResult } from './support/readyContourResult';
import { buildTerrainReportContent, type TerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { localizeTerrainReport } from '../src/terrain/export/localizeTerrainReport';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';
import { METHOD_REGISTRY } from '../src/science/methodRegistry';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

const evidence = JSON.parse(readFileSync(
  fileURLToPath(new URL('../docs/validation/evidence/holdout-interval-coverage-heldout.json', import.meta.url)), 'utf8',
)) as { result: string; covered: number; trials: number };
const COVERAGE = `${evidence.covered} of ${evidence.trials}`;
const NOT_A_CI = /95% CI|95 % CI|nominal 95% CI|IC del 95|IC de 95|IC à 95|95-%-KI|calibrated|calibrad|calibré|kalibriert/i;

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

describe('the held-out coverage record', () => {
  it('is the failed study the wording quotes', () => {
    expect(evidence.result).toBe('FAIL');
    expect(COVERAGE).toBe('350 of 600');
  });
});

describe('the Terrain panel reliability line', () => {
  function hillScene(): TerrainPoint[] {
    const pts: TerrainPoint[] = [];
    for (let x = 0; x <= 40; x++) {
      for (let y = 0; y <= 40; y++) {
        const dx = x - 20;
        const dy = y - 20;
        pts.push({ x, y, z: 8 * Math.exp(-(dx * dx + dy * dy) / 220) + ((x * 7 + y * 3) % 5) * 0.01 });
      }
    }
    return pts;
  }

  it('names a diagnostic interval with its measured coverage', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({});
    const res = analyseContours(hillScene(), {
      cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
    });
    panel.update({
      ...res,
      reliabilitySplit: {
        measured: { n: 500, reliability: 0.51, ciLow: 0.48, ciHigh: 0.54, tolerance: 0.66, ciLevel: 0.95 },
        interpolated: null,
      },
    } as unknown as AnalyseContoursResult);
    const root = panel.element as unknown as FakeEl;
    const at = root.textContent.indexOf('Measured reliability');
    const line = root.textContent.slice(at, root.textContent.indexOf('|Δz|', at));
    expect(root.textContent).toContain(
      `Measured reliability: 51% (diagnostic interval 48%–54%; held the true share in ${COVERAGE} held-out synthetic trials) at |Δz|\u00a0≤\u00a00.66\u00a0m`,
    );
    expect(line).not.toMatch(NOT_A_CI);
    const hint = root.hints().find((h) => h.startsWith('Of the held-out ground points on measured cells'));
    expect(hint, 'no reliability hint was rendered').toBeDefined();
    expect(hint).toContain('diagnostic');
    expect(hint).toContain(`${COVERAGE} held-out trials`);
    expect(hint).not.toMatch(NOT_A_CI);
  });
});

describe('the terrain report reliability row', () => {
  const OPTS = {
    verticalUnitToMetres: 1,
    basename: 'site-42',
    generatedAt: '2026-06-05T00:00:00.000Z',
    softwareVersion: '9.9.9',
    metricVersion: 'v0.4.1',
    linearUnit: 'metre',
  } as const;
  const content = (): TerrainReportContent => buildTerrainReportContent({
    ...readyResult(),
    reliabilitySplit: {
      measured: { n: 500, reliability: 0.76, ciLow: 0.75, ciHigh: 0.76, tolerance: 0.66 },
      interpolated: null,
    },
  } as unknown as AnalyseContoursResult, OPTS);
  const relRow = (c: TerrainReportContent): string | undefined =>
    c.sections.flatMap((s) => s.rows).find((r) => /RMSEz \(0[.,]66 m\)/.test(r.label))?.value;

  it('carries the measured coverage in English', () => {
    const v = relRow(content());
    expect(v).toContain('diagnostic interval 75%-76%');
    expect(v).toContain(`held the true share in ${COVERAGE} held-out synthetic trials`);
    expect(v).not.toMatch(NOT_A_CI);
  });

  it('carries the same numbers and placeholders in every export language', () => {
    const row = TERRAIN_REPORT_TEXT.relValue;
    const tokens = (s: string): string[] => (s.match(/\{\w+\}|\d+/g) ?? []).sort();
    for (const text of row) {
      expect(tokens(text)).toEqual(tokens(row[0]));
      expect(text).not.toMatch(NOT_A_CI);
    }
  });

  it.each(['es', 'pt', 'fr', 'de'] as const)('is translated, with the coverage, in %s', (lang) => {
    const { content: t, missed } = localizeTerrainReport(content(), { lang, numberStyle: 'point' });
    expect(missed).toBeNull();
    const all = t.sections.flatMap((s) => s.rows.map((r) => r.value)).join(' | ');
    expect(all).toMatch(/350 (de|von|des) 600/);
    expect(all).toMatch(/diagn/i);
    expect(all).not.toMatch(NOT_A_CI);
  });
});

describe('the method record', () => {
  it('calls the interval a diagnostic and states its measured coverage', () => {
    const summary = METHOD_REGISTRY['olv.validation.reliability-wilson']!.summary;
    expect(summary).toContain('diagnostic');
    expect(summary).toContain(`${COVERAGE} held-out synthetic trials`);
    expect(summary).not.toMatch(/confidence interval|calibrated/i);
  });
});
