/**
 * provenanceNoLines.test.ts: a run that drew no contour lines (relief below the
 * finest interval) states no interval and no contour style. Its empty feature
 * model carries a placeholder interval of 0, which printed "Contour interval
 * 0 m" and the requested style in the DEM README and the terrain report.
 */
import { describe, expect, it } from 'vitest';
import { buildExportProvenance, contourIntervalText, provenanceLines } from '../src/terrain/export/exportProvenance';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { demResultFor } from './helpers/demPackageFixture';
import { reportWords } from '../src/terrain/export/reportWords';

const grid = () => ({
  cols: 2, rows: 2, cellSizeM: 1, originH1: 0, originH2: 0,
  z: new Float32Array([1, 1.1, 1.05, 1.16]), coverage: new Uint8Array([2, 2, 2, 2]),
  confidence: new Float32Array(4).fill(90), counts: new Uint32Array(4).fill(1),
  interpDistanceCells: new Float32Array(4), meanConfidence: 90,
});

function provenanceOf(over: Partial<AnalyseContoursResult>) {
  const result = { ...demResultFor(grid()), ...over } as AnalyseContoursResult;
  return buildExportProvenance(result, {
    basename: 'flat', generatedAt: new Date('2026-01-01T00:00:00.000Z'),
    softwareVersion: '0.7.2', metricVersion: 'v0.4.4', exportPermit: null, verticalUnitToMetres: 1,
  });
}

const line = (lines: string[], key: string): string | undefined => lines.find((l) => l.startsWith(key));

describe('provenance of a run with no contour lines', () => {
  const empty = { features: [], intervalM: 0, contourStyle: 'generalized' } as unknown as AnalyseContoursResult['model'];

  it('states interval none and contour style none', () => {
    const p = provenanceOf({ intervalM: null, model: empty } as unknown as Partial<AnalyseContoursResult>);
    expect(p.contourIntervalM).toBeNull();
    expect(contourIntervalText(p)).toBe('none');
    const lines = provenanceLines(p);
    expect(line(lines, 'Contour interval')).toMatch(/^Contour interval +none$/);
    expect(line(lines, 'Contour style')).toMatch(/^Contour style +none$/);
    expect(reportWords({ lang: 'es', numberStyle: 'comma' }).word('ST', 'none')).toBe('ninguno');
  });

  it('a run with lines keeps its interval and style', () => {
    const drawn = { features: [{}], intervalM: 0.5, contourStyle: 'generalized' } as unknown as AnalyseContoursResult['model'];
    const p = provenanceOf({ intervalM: null, model: drawn, generationParams: { contourStyle: 'generalized' } } as unknown as Partial<AnalyseContoursResult>);
    expect(p.contourIntervalM).toBe(0.5);
    expect(line(provenanceLines(p), 'Contour style')).toMatch(/^Contour style +Generalized$/);
  });
});
