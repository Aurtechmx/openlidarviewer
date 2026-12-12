/**
 * terrainFileWording.test.ts
 *
 * The DEM package, terrain report and contour deliverable state their figures
 * in words and rounded numbers: no internal tokens, no float tails, no
 * negative zero, counts grouped like their neighbours, and one answer per fact.
 */
import { describe, it, expect } from 'vitest';
import { contoursAt } from '../src/terrain/contour/contoursAt';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { summariseTerrainComplexity } from '../src/terrain/complexity/complexitySummary';
import { hornSlopeAspect } from '../src/terrain/ground/terrainDerivatives';
import { settingText } from '../src/terrain/ground/terrainExecution';
import { interpretationLevelText, sourceInterpretationLines } from '../src/science/sourceInterpretation';
import { buildIdentityProvenance } from '../src/build/buildIdentity';
import { reportWords } from '../src/terrain/export/reportWords';
import { buildContourPdfModel, type ContourPdfInput } from '../src/terrain/contourStudio/contourDeliverablePdfModel';
import { validatedDecision } from './helpers/exportDecisions';

function flatGrid(z0: number, z1: number, cols = 4, rows = 4): DtmGrid {
  const n = cols * rows;
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) z[i] = i === n - 1 ? z1 : z0;
  return {
    z, confidence: new Float32Array(n).fill(100), coverage: new Uint8Array(n).fill(2), counts: new Uint32Array(n).fill(1),
    interpDistanceCells: new Float32Array(n), cols, rows, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32613', verticalDatum: null, coverageMode: 'full', sourcePointCount: n, analyzedPointCount: n, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

describe('contour warnings', () => {
  it('states the elevation range rounded, in world elevation', () => {
    const set = contoursAt(flatGrid(0, 0.1599999964237213), { intervalM: 10, levelOriginZ: 100 });
    const w = set.warnings.find((x) => x.includes('falls between adjacent levels'));
    expect(w).toBe('elevation range 100.00…100.16 falls between adjacent levels: no contours');
  });

  it('states a flat surface rounded', () => {
    const set = contoursAt(flatGrid(3, 3), { intervalM: 1, levelOriginZ: 1234 });
    expect(set.warnings).toContain('flat surface (z = 1,237.00): no contours');
  });
});

describe('complexity figures', () => {
  // A level surface with a faint ripple: the TPI median is a tiny negative.
  const cols = 300;
  const rows = 300;
  const z = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) z[r * cols + c] = 0.0004 * Math.sin(1.7 * r + 0.9 * c) - 0.0001;
  const d = hornSlopeAspect(z, cols, rows, 1);
  const s = summariseTerrainComplexity({
    z, coverage: new Uint8Array(cols * rows).fill(2), cols, rows, slope: d.slope, aspect: d.aspect,
    cellMetresX: 1, cellMetresY: 1, verticalUnitToMetres: 1,
    meta: { coverage: 'full', sourcePointCount: cols * rows, analyzedPointCount: cols * rows },
  })!;

  it('never prints a negative zero', () => {
    expect(s.tpiText).toMatch(/median 0\.00 /);
    expect(s.tpiText).not.toMatch(/-0\.00/);
  });

  it('groups the truncated-window counts', () => {
    const vrm = s.warnings.find((w) => w.includes('edge VRM'));
    const tpi = s.warnings.find((w) => w.includes('edge TPI'));
    expect(vrm).toMatch(/^1,196 of 90,000 windows truncated/);
    expect(tpi).toMatch(/^\d{1,3}(,\d{3})+ of 90,000 windows truncated/);
  });
});

describe('README settings and source interpretation', () => {
  it('rounds a float tail to six decimals, keeps exact short decimals and words', () => {
    expect(settingText(18.161369240543365)).toBe('18.161369');
    expect(settingText(1.6404166666666669)).toBe('1.640417');
    expect(settingText(0.2)).toBe('0.2');
    expect(settingText(1.55859375)).toBe('1.55859375');
    expect(settingText('cut-surface')).toBe('cut-surface');
  });

  it('names the interpretation level in words', () => {
    expect(interpretationLevelText('not-probed')).toBe('not probed');
    expect(interpretationLevelText('not-recorded')).toBe('not recorded');
    expect(interpretationLevelText('PREVIEW_ONLY')).toBe('preview only');
    expect(sourceInterpretationLines({ interpretationLevel: 'VERIFIED', dataBasis: 'full' })[0]).toBe('  Interpretation level  verified');
  });

  it('every level word has a row in each export language', () => {
    for (const level of ['VERIFIED', 'COMPATIBLE', 'PROBABLE', 'RECOVERED', 'PREVIEW_ONLY', 'OPAQUE', 'NOT_POINT_CLOUD', 'not-probed', 'not-recorded']) {
      for (const lang of ['es', 'pt', 'fr', 'de'] as const) {
        expect(reportWords({ lang, numberStyle: 'comma' }).word('IL', interpretationLevelText(level)), `${level} ${lang}`).not.toBeNull();
      }
    }
  });
});

describe('build line', () => {
  const id = { version: '0.7.2', commit: 'f55b5f1', dirty: false, builtAt: '2026-12-08T05:25:14.422Z', node: 'v22', channel: 'plain' };

  it('does not print the plain channel token', () => {
    expect(buildIdentityProvenance(id)).toBe('0.7.2 (f55b5f1) · built 2026-12-08T05:25:14.422Z');
  });

  it('still translates in every export language', () => {
    const line = buildIdentityProvenance(id);
    expect(reportWords({ lang: 'de', numberStyle: 'comma' }).translate(line)).toBe('0.7.2 (f55b5f1) · erstellt 2026-12-08T05:25:14.422Z');
    expect(reportWords({ lang: 'es', numberStyle: 'comma' }).translate('0.7.2 (f55b5f1) · built unknown')).toBe('0.7.2 (f55b5f1) · compilación desconocida');
  });
});

describe('contour deliverable report', () => {
  const input: ContourPdfInput = {
    title: 'Site',
    provenance: {
      software: 'OpenLiDARViewer', softwareVersion: '0.7.2', gitCommit: '0.7.2 (f55b5f1) · built 2026-12-08T05:25:14.422Z', generated: '2026-12-08T00:00:00.000Z',
      crs: 'EPSG:32613', verticalDatum: null, horizontalUnit: 'm', verticalUnit: 'm', grid: '257x257 @ 1.56 m',
      methodIds: ['olv.contour.analytical@2'], sourceSha256: 'deadbeefcafe', recordHash: 'abcd1234',
    },
    support: { measuredPct: 79.649, interpolatedPct: 20.351, unsupportedPct: 0 },
    validation: { mode: 'holdout-cross-validation', rmseM: 0.06, sampleSize: 32028, independentCheckpoints: false },
    decision: validatedDecision(),
    geometry: { cartographic: false, analyticalAvailable: true },
  } as unknown as ContourPdfInput;

  it('states the support shares as the README does and groups the sample size', () => {
    const text = buildContourPdfModel(input).pages.flatMap((p) => p.lines).join('\n');
    expect(text).toContain('Measured: 79.6%');
    expect(text).toContain('Interpolated: 20.4%');
    expect(text).toContain('Sample size: 32,028');
    expect(text).not.toMatch(/· plain ·/);
  });

  it('names the validation mode in words, in English and translated', () => {
    const text = buildContourPdfModel(input).pages.flatMap((p) => p.lines).join('\n');
    expect(text).toContain('Mode: hold-out cross-validation');
    expect(text).not.toMatch(/holdout-cross-validation/);
    const de = buildContourPdfModel(input, { lang: 'de', numberStyle: 'comma' }).pages.flatMap((p) => p.lines).join('\n');
    expect(de).toContain('Verfahren: Hold-out-Kreuzvalidierung');
  });
});
