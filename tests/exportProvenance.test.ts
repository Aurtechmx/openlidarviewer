/**
 * exportProvenance.test.ts
 *
 * The single provenance object every export stamps. Verifies the builder
 * derives the right fields from an analysis result (CRS known vs unknown,
 * export-ready vs preview, accuracy present vs null, style / interval, software
 * + metric version), that honesty is preserved (no fabrication, always carries
 * the export-readiness verdict + not-survey-grade note), and that the two
 * formatters agree verbatim.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildExportProvenance,
  processingManifestFromProvenance,
  provenanceLines,
  provenanceJson,
  NOT_SURVEY_GRADE_NOTE,
  PARAMS_NOT_CAPTURED_NOTE,
  SOFTWARE_NAME,
  type ExportProvenance,
} from '../src/terrain/export/exportProvenance';
import { verifyProcessingManifest } from '../src/science/processingManifest';
import { CellState, tallyCellStates } from '../src/model/OrganizedRange';
import type { OrganizedRangeSet } from '../src/model/OrganizedRange';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

/** A complete, full-coverage, export-ready analysis result with everything known. */
function readyResult(): AnalyseContoursResult {
  return {
    dtm: {
      crs: 'EPSG:32610',
      verticalDatum: 'EPSG:5703',
      coverageMode: 'full',
      meanConfidence: 82,
    },
    intervalM: 1,
    model: { crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', intervalM: 1, contourStyle: 'smooth', coverageMode: 'full' },
    accuracyStandards: {
      rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 4.2,
      densityReferenceFloorsMet: ['QL2'], densityReferenceNote: 'ref',
    },
    quality: {
      readiness: 'ready', exportReadiness: 'available',
      crsKnown: true, datumKnown: true, coverageMode: 'full', reasons: [], exportReasons: [],
    },
    qualityScore: { score: 85 },
    cellMetrics: { meanDensity: 4.2, boundaryMeasuredRatio: 0.02 },
    cellStatusTally: { measured: 90, interpolated: 5, lowConfidence: 0, edgeRisk: 0, empty: 5, total: 100 },
    execution: {
        ground: { source: 'smrf', trust: null, settings: { slope: 0.2 }, excludedByClassification: 1200, groundReturns: 900_000, marginGroundReturns: 0 },
        surface: { cellSize: 1, aggregation: 'median', despike: true, despikedCells: 0, coverageMode: 'full', fill: { requested: 'geodesic', executed: 'geodesic', voidCells: 5 } },
        validations: { holdout: { seed: 1, fraction: 0.2, sampleSize: 900 }, spatialBlock: null, reliability: null },
      },
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
    warnings: ['Removed 2 outlier ground cell(s) before building the surface.'],
  } as unknown as AnalyseContoursResult;
}

const OPTS = { basename: 'site', generatedAt: '2026-06-05T00:00:00.000Z', softwareVersion: '9.9.9', metricVersion: 'v0.4.1', verticalUnitToMetres: 1 } as const;

it('labels the contour interval in the resolved vertical unit, never a hard-coded metre', () => {
  const metre = provenanceLines(buildExportProvenance(readyResult(), OPTS)).join('\n');
  expect(metre).toMatch(/Contour interval\s+1 m\b/);
  const foot = provenanceLines(buildExportProvenance(readyResult(), { ...OPTS, verticalUnitToMetres: 0.3048 })).join('\n');
  expect(foot).toMatch(/Contour interval\s+1 ft\b/);
  const unknown = provenanceLines(buildExportProvenance(readyResult(), {
    verticalUnitToMetres: null, basename: 'site', softwareVersion: '9.9.9', metricVersion: 'v0.4.1' })).join('\n');
  expect(unknown).toMatch(/Contour interval\s+1 \(vertical unit unverified\)/);
});

describe('buildExportProvenance: field derivation', () => {
  it('derives software + version + metric version + date + source', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.software).toBe(SOFTWARE_NAME);
    expect(p.softwareVersion).toBe('9.9.9');
    expect(p.metricVersion).toBe('v0.4.1');
    expect(p.generated).toBe('2026-06-05T00:00:00.000Z');
    expect(p.source).toBe('site');
  });

  it('stamps the Contour Studio method + purpose when supplied, and carries them into the file JSON', () => {
    const p = buildExportProvenance(readyResult(), {
      ...OPTS,
      contourMethod: 'olv.contour.analytical@2',
      deliverablePurpose: 'survey-review',
    });
    expect(p.contourMethod).toBe('olv.contour.analytical@2');
    expect(p.deliverablePurpose).toBe('survey-review');
    // The serialized provenance the writers embed must carry them too.
    const json = provenanceJson(p) as Record<string, unknown>;
    expect(json.contourMethod).toBe('olv.contour.analytical@2');
    expect(json.deliverablePurpose).toBe('survey-review');
  });

  it('leaves the Contour Studio method + purpose null when not supplied (non-Studio exports)', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.contourMethod).toBeNull();
    expect(p.deliverablePurpose).toBeNull();
  });

  it('reports a known CRS + datum and the ready verdict honestly', () => {
    const base = readyResult();
    const producerGround = { ...base, execution: { ...base.execution!, ground: { ...base.execution!.ground, source: 'class-2', trust: 'requested', settings: null } } } as AnalyseContoursResult;
    const p = buildExportProvenance(producerGround, OPTS);
    expect(p.horizontalCrs).toBe('EPSG:32610');
    expect(p.crsKnown).toBe(true);
    expect(p.verticalDatum).toBe('EPSG:5703');
    expect(p.datumKnown).toBe(true);
    expect(p.surfaceQuality).toBe('Good');
    expect(p.exportReadiness).toBe('Ready');
    expect(p.exportReason).toBe('');
  });

  it('reports style, interval and coverage from the run', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.contourStyle).toBe('smooth');
    expect(p.contourStyleLabel).toBe('Smooth');
    expect(p.contourIntervalM).toBe(1);
    expect(p.coverageMode).toBe('full');
  });

  it('carries the accuracy block when present', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.accuracy).not.toBeNull();
    expect(p.accuracy?.rmseZM).toBeCloseTo(0.14);
    expect(p.accuracy?.usgsDensityReferenceFloor).toBe('QL2');
    expect(p.pointDensityPerM2).toBeCloseTo(4.2);
  });

  it('always carries the not-survey-grade note', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.notSurveyGrade).toBe(NOT_SURVEY_GRADE_NOTE);
    expect(p.notSurveyGrade).toMatch(/not survey-grade/i);
    // v0.4.5 wording — plain "Suitability" language; the "Fitness-for-use"
    // QA jargon confused users and must never come back.
    expect(p.notSurveyGrade).toMatch(/^Suitability:/);
    expect(p.notSurveyGrade).not.toMatch(/fitness/i);
  });

  it('says "not georeferenced" / "unknown" for missing CRS + datum (no fabrication)', () => {
    const base = readyResult() as unknown as { dtm: Record<string, unknown>; model: Record<string, unknown>; quality: Record<string, unknown> };
    const noGeoref = {
      ...(base as unknown as AnalyseContoursResult),
      dtm: { ...base.dtm, crs: null, verticalDatum: null },
      model: { ...base.model, crs: null, verticalDatum: null },
      quality: { ...base.quality, crsKnown: false, datumKnown: false, exportReadiness: 'previewOnly' },
    } as unknown as AnalyseContoursResult;
    const p = buildExportProvenance(noGeoref, OPTS);
    expect(p.horizontalCrs).toBe('not georeferenced');
    expect(p.crsKnown).toBe(false);
    expect(p.verticalDatum).toBe('unknown');
    expect(p.datumKnown).toBe(false);
    // Unknown CRS/datum caps export readiness to Preview with a naming reason.
    expect(p.exportReadiness).toBe('Preview');
    expect(p.exportReason).toMatch(/unknown/i);
  });

  it('null accuracy when the run measured no RMSEz', () => {
    const base = readyResult() as unknown as { accuracyStandards: Record<string, unknown> };
    const noAcc = {
      ...(base as unknown as AnalyseContoursResult),
      accuracyStandards: { rmseZM: null, nvaM: null, vvaM: null, pointDensityPerM2: 0, densityReferenceFloorsMet: [], densityReferenceNote: 'none' },
    } as unknown as AnalyseContoursResult;
    const p = buildExportProvenance(noAcc, OPTS);
    expect(p.accuracy).toBeNull();
    expect(p.pointDensityPerM2).toBeNull();
  });

  it('says contourStyle null + "none" interval when neither is present', () => {
    const base = readyResult() as unknown as Record<string, unknown>;
    delete base.generationParams;
    delete base.model;
    delete base.intervalM;
    const p = buildExportProvenance(base as unknown as AnalyseContoursResult, OPTS);
    expect(p.contourStyle).toBeNull();
    expect(p.contourStyleLabel).toBe('unknown');
    expect(p.contourIntervalM).toBeNull();
  });

  it('defaults software + metric version to "unknown" when not supplied', () => {
    const p = buildExportProvenance(readyResult());
    expect(p.softwareVersion).toBe('unknown');
    expect(p.metricVersion).toBe('unknown');
    expect(p.source).toBeNull();
  });
});

describe('provenanceLines / provenanceJson: shape + identical values', () => {
  const p: ExportProvenance = buildExportProvenance(readyResult(), OPTS);

  it('lines carry every meaningful field with consistent wording', () => {
    const text = provenanceLines(p).join('\n');
    expect(text).toMatch(/Software\s+OpenLiDARViewer 9\.9\.9/);
    expect(text).toMatch(/Metric version\s+v0\.4\.1/);
    expect(text).toMatch(/Generated\s+2026-06-05T00:00:00\.000Z/);
    expect(text).toMatch(/Horizontal CRS\s+EPSG:32610/);
    expect(text).toMatch(/Vertical datum\s+EPSG:5703/);
    expect(text).toMatch(/Coverage\s+full/);
    expect(text).toMatch(/Contour interval\s+1 m/);
    expect(text).toMatch(/Contour style\s+Smooth/);
    // Ground from the SMRF filter caps the surface at Preview.
    expect(text).toMatch(/Surface quality\s+Preview/);
    expect(text).toMatch(/Export readiness\s+Preview/);
    // A density REFERENCE, not a quality-level grade: the stamp names the 3DEP
    // density floor the ground-return density clears, never a determination.
    expect(text).toMatch(/USGS density ref\s+QL2 density floor \(reference\)/);
    // "-style (hold-out)" is equally load-bearing: the stamp must not claim
    // an ASPRS checkpoint assessment for hold-out figures.
    expect(text).toMatch(/NVA-style \(95%, hold-out\)/);
    expect(text).toMatch(/VVA-style \(95th pct, hold-out\)/);
    expect(text).toMatch(/not survey-grade/i);
    // The evidence gate is stamped on the artifact: below required level today,
    // so every terrain export is marked exploratory.
    expect(text).toMatch(/Evidence\s+.*exploratory/i);
  });

  it('json mirrors the line values exactly', () => {
    const j = provenanceJson(p);
    expect(j.software).toBe(SOFTWARE_NAME);
    expect(j.softwareVersion).toBe('9.9.9');
    expect(j.metricVersion).toBe('v0.4.1');
    expect(j.horizontalCrs).toBe('EPSG:32610');
    expect(j.verticalDatum).toBe('EPSG:5703');
    expect(j.contourStyle).toBe('smooth');
    expect(j.contourStyleLabel).toBe('Smooth');
    expect(j.surfaceQuality).toBe('Preview');
    expect(j.exportReadiness).toBe('Preview');
    expect((j.accuracy as { usgsDensityReferenceFloor: string }).usgsDensityReferenceFloor).toBe('QL2');
    expect(j.notSurveyGrade).toBe(NOT_SURVEY_GRADE_NOTE);
    expect(j.evidence).toMatch(/exploratory/i);
    expect(Array.isArray(j.warnings)).toBe(true);
    // The canonical ScientificAnalysisRecord is embedded in the ONE provenance
    // object every terrain exporter (GeoJSON / DXF / SVG / DEM README / PDF)
    // stamps — so it is present in every export's metadata, not just one path.
    const rec = j.record as { contentHash: string; methods: string[]; schemaVersion: number };
    expect(typeof rec.contentHash).toBe('string');
    expect(rec.contentHash.length).toBeGreaterThan(0);
    expect(Array.isArray(rec.methods)).toBe(true);
    expect(rec.methods).toContain('olv.ground.smrf@1');
    expect(rec.schemaVersion).toBeGreaterThanOrEqual(1);
  });

  it('preview / unknown-CRS provenance shows the reason in the readiness line', () => {
    const base = readyResult() as unknown as { dtm: Record<string, unknown>; quality: Record<string, unknown> };
    const preview = {
      ...(base as unknown as AnalyseContoursResult),
      dtm: { ...base.dtm, crs: null },
      quality: { ...base.quality, crsKnown: false },
    } as unknown as AnalyseContoursResult;
    const pv = buildExportProvenance(preview, OPTS);
    const line = provenanceLines(pv).find((l) => l.startsWith('Export readiness'));
    expect(line).toMatch(/Preview:\s+.*unknown/i);
  });
});

describe('provenanceLines: key/value separation', () => {
  it('every line keeps at least two spaces between key and value, even past the key column', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    for (const line of provenanceLines(p)) {
      // A key at or beyond the column width must still get a gutter — never
      // "NVA-style (95%, hold-out)0.27 m" jammed into one token.
      expect(line).toMatch(/^\S.*?\s{2,}\S/);
    }
  });

  it('the hold-out accuracy keys (wider than the column) separate from their values', () => {
    const lines = provenanceLines(buildExportProvenance(readyResult(), OPTS));
    expect(lines.find((l) => l.startsWith('NVA-style'))).toMatch(
      /^NVA-style \(95%, hold-out\)\s{2,}0\.27 m$/,
    );
    expect(lines.find((l) => l.startsWith('VVA-style'))).toMatch(
      /^VVA-style \(95th pct, hold-out\)\s{2,}0\.30 m$/,
    );
  });
});

describe('processingManifestFromProvenance: the verify-only manifest assembly', () => {
  /** readyResult() with the derived-complexity block the VRM/TPI ops bind from. */
  function complexResult(): AnalyseContoursResult {
    return {
      ...(readyResult() as unknown as Record<string, unknown>),
      complexity: {
        band: 'moderate',
        vrmMedian: 0.034, vrmIqr: 0.021, vrmWindowCells: 3, vrmWindowGroundM: 3.2,
        vrmText: 'median 0.0340 [IQR 0.0210], 3×3-cell window (≈3 m), dimensionless',
        tpiRadiusCells: 5, tpiRadiusGroundM: 5.5, tpiDominantClass: 'Flat',
        tpiText: 'Flat, median 0.1 [IQR 0.2] m, 5-cell radius',
        zUnitLabel: 'm', slopeAspectConvention: 'Horn 1981; aspect downslope from north',
        confidence: 80, warnings: [],
      },
    } as unknown as AnalyseContoursResult;
  }

  it('orders one op per method the run actually executed, in pipeline order', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    const m = processingManifestFromProvenance(p);
    expect(m.schemaVersion).toBe(1);
    expect(m.build).toBe(p.build);
    expect(m.source).toBe('site');
    // Accuracy present, complexity absent, no contour method supplied:
    // the source interpretation record leads, then ground → grid → hold-out
    // validation, and nothing fabricated beyond that.
    expect(m.ops.map((op) => op.method)).toEqual([
      'olv.provenance.source-interpretation@1',
      'olv.ground.smrf@1',
      'olv.dtm.geodesic-fill@1',
      'olv.validation.holdout-rmse@3',
    ]);
    expect(m.ops.map((op) => op.seq)).toEqual([0, 1, 2, 3]);
  });

  it('binds the params the provenance actually carries and verifies intact', () => {
    const p = buildExportProvenance(complexResult(), {
      ...OPTS,
      contourMethod: 'olv.contour.analytical@2',
    });
    const m = processingManifestFromProvenance(p);
    const byMethod = new Map(m.ops.map((op) => [op.method, op]));
    // Grid op binds the coverage scope the provenance holds.
    expect(byMethod.get('olv.dtm.geodesic-fill@1')?.params).toMatchObject({ coverageMode: 'full' });
    // Complexity ops bind their window/radius parameters from the run.
    expect(byMethod.get('olv.terrain.vrm@1')?.params).toEqual({ windowCells: 3, windowGroundM: 3.2 });
    expect(byMethod.get('olv.terrain.tpi@1')?.params).toEqual({ radiusCells: 5, radiusGroundM: 5.5, zUnit: 'm' });
    // The contour geometry op is appended last with the interval + style.
    const last = m.ops[m.ops.length - 1];
    expect(last.method).toBe('olv.contour.analytical@2');
    expect(last.params).toEqual({ interval: 1, intervalUnit: 'm', style: 'smooth' });
    expect(verifyProcessingManifest(m)).toEqual({ ok: true });
  });

  it('binds the settings the execution record holds', () => {
    const m = processingManifestFromProvenance(buildExportProvenance(readyResult(), OPTS));
    const op = (id: string) => m.ops.find((o) => o.method === id)!;
    expect(op('olv.ground.smrf@1').params).toMatchObject({ slope: 0.2, groundReturns: 900_000 });
    expect(op('olv.dtm.geodesic-fill@1').params).toMatchObject({ cellSize: 1, fillExecuted: 'geodesic' });
    expect(op('olv.validation.holdout-rmse@3').params).toEqual({ seed: 1, fraction: 0.2, sampleSize: 900 });
    expect(m.ops.every((o) => o.note !== PARAMS_NOT_CAPTURED_NOTE)).toBe(true);
  });

  it('omits complexity ops and the contour op when the run produced neither', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    const m = processingManifestFromProvenance(p);
    const methods = m.ops.map((op) => op.method);
    expect(methods).not.toContain('olv.terrain.vrm@1');
    expect(methods).not.toContain('olv.terrain.tpi@1');
    expect(methods.some((id) => id.startsWith('olv.contour.'))).toBe(false);
  });

  it('is deterministic and survives the JSON round trip every export performs', () => {
    const p = buildExportProvenance(complexResult(), OPTS);
    const a = processingManifestFromProvenance(p);
    const b = processingManifestFromProvenance(p);
    expect(a).toEqual(b);
    const back = JSON.parse(JSON.stringify(a)) as typeof a;
    expect(verifyProcessingManifest(back)).toEqual({ ok: true });
    expect(back.head).toBe(a.head);
  });

  it('provenanceJson embeds the manifest beside the record, and it verifies', () => {
    const p = buildExportProvenance(complexResult(), OPTS);
    const j = provenanceJson(p);
    const m = j.processingManifest as import('../src/science/processingManifest').ProcessingManifest;
    expect(m.schemaVersion).toBe(1);
    expect(m.ops.length).toBeGreaterThan(0);
    expect(verifyProcessingManifest(JSON.parse(JSON.stringify(m)) as typeof m)).toEqual({ ok: true });
    // Beside the record, not replacing it.
    expect(j.record).toBeTruthy();
  });

  it('provenanceLines carries exactly ONE Manifest line with schema, head, count', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    const m = processingManifestFromProvenance(p);
    const manifestLines = provenanceLines(p).filter((l) => l.startsWith('Manifest'));
    expect(manifestLines).toHaveLength(1);
    expect(manifestLines[0]).toBe(
      `Manifest          schema 1 · ${m.head.slice(0, 12)} · 4 ops · verifiable`,
    );
  });

  it('never uses re-execution wording anywhere in the provenance module', () => {
    const src = readFileSync(
      new URL('../src/terrain/export/exportProvenance.ts', import.meta.url),
      'utf8',
    );
    expect(/replay/i.test(src)).toBe(false);
  });
});

describe('provenanceJson: the machine-readable accuracy block states its basis', () => {
  const p: ExportProvenance = buildExportProvenance(readyResult(), OPTS);
  it('carries a basis string beside nvaM / vvaM / usgsDensityReferenceFloor', () => {
    const j = provenanceJson(p);
    const acc = j.accuracy as Record<string, unknown>;
    expect(acc.nvaM).toBeTypeOf('number');
    // Every text surface says "-style (hold-out)" and "(estimated)". The JSON
    // keys carry bare values, so the disclosure has to be a field of its own or
    // a consumer reads nvaM as an ASPRS checkpoint figure.
    expect(acc.basis).toMatch(/hold-out/i);
    expect(acc.basis).toMatch(/not independent survey checkpoints/i);
    expect(acc.basis).toMatch(/not an ASPRS conformance/i);
    expect(acc.basis).toMatch(/not a USGS 3DEP determination/i);
  });
});

describe('the export manifest records what happened to source identity', () => {
  /** A minimal one-frame set whose linkage the caller chooses. */
  function setWith(linkage: OrganizedRangeSet['frames'][number]['linkage']): OrganizedRangeSet {
    const cellState = new Uint8Array(2).fill(CellState.VALID_RETURN);
    return {
      kind: 'organized-range',
      organization: 'organized-grid',
      frames: [
        {
          id: 'setup-1',
          sourceKind: 'ptx-grid',
          width: 2,
          height: 1,
          cellState,
          cellToRecord: new Int32Array([0, 1]),
          linkage,
          diagnostics: tallyCellStates(cellState),
        },
      ],
    };
  }

  it('says nothing at all for a cloud that never carried an acquisition grid', () => {
    // An ordinary LAS has no cell-to-record identity to keep or to lose.
    // Silence is the honest record: absent is not the same as intact.
    const m = processingManifestFromProvenance(buildExportProvenance(readyResult(), OPTS), undefined);
    expect(JSON.stringify(m)).not.toContain('linkage');
  });

  it('records the step that spent the identity, so the artifact carries it', () => {
    // This is the whole point: a reviewer holding only the export can see that
    // the points feeding it were centroids rather than source returns.
    const m = processingManifestFromProvenance(
      buildExportProvenance(readyResult(), OPTS),
      setWith({ kind: 'unavailable', reason: 'voxel-centroids' }),
    );
    const s = JSON.stringify(m);
    expect(s).toContain('voxel-centroids');
    expect(verifyProcessingManifest(m).ok).toBe(true);
  });

  it('distinguishes intact identity from lost identity', () => {
    const exact = JSON.stringify(processingManifestFromProvenance(buildExportProvenance(readyResult(), OPTS), setWith({ kind: 'exact' })));
    expect(exact).toContain('exact');
    expect(exact).not.toContain('voxel-centroids');
  });
});

/**
 * One provenance object, one frame.
 *
 * A contour sheet exported from a scan with no CRS printed "Contour interval
 * 10 (vertical unit unverified)" and, in the same title block, "RMSEz: 0.71 m",
 * "NVA-style: 1.40 m", "VVA-style: 1.47 m" and a USGS density floor. The unit
 * label was gated on the resolved scale; the accuracy block beside it was gated
 * only on a figure existing, and the density was compared against pulses per
 * square metre without asking whether the horizontal scale resolved at all —
 * on that scan the extents are stated in source units.
 *
 * The figures are withheld here rather than relabelled: `rmseZM`, `nvaM` and
 * `vvaM` are metre-named, and a consumer reading those names has no way to
 * discover the number might be feet or scanner units.
 */
describe('provenance accuracy is withheld on a frame that states no scale', () => {
  const unresolved = (over: Record<string, unknown> = {}): AnalyseContoursResult => ({
    ...(readyResult() as unknown as Record<string, unknown>),
    verticalScaleResolved: false,
    // What demAccuracyStandards produces on a frame with no horizontal scale:
    // no density, no floor cleared.
    accuracyStandards: {
      rmseZM: 0.14, nvaM: 0.27, vvaM: 0.3, pointDensityPerM2: 0,
      densityReferenceFloorsMet: [], densityReferenceNote: 'source units',
    },
    dtm: { coverageMode: 'full', meanConfidence: 82 },
    model: { intervalM: 10, contourStyle: 'generalized', coverageMode: 'full' },
    ...over,
  } as unknown as AnalyseContoursResult);

  it('states no metre RMSEz, NVA or VVA when the vertical unit is unverified', () => {
    const p = buildExportProvenance(unresolved(), { ...OPTS, verticalUnitToMetres: null });
    expect(p.verticalUnitLabel).toBe('unknown');
    expect(p.accuracy, 'a metre-named accuracy block survived an unverified frame').toBeNull();
    const text = provenanceLines(p).join('\n');
    expect(text).not.toMatch(/RMSEz\s+[\d.]+ m/);
    expect(text).not.toMatch(/NVA-style[^\n]*[\d.]+ m/);
  });

  it('cites no USGS density floor when the horizontal unit is unverified', () => {
    const p = buildExportProvenance(unresolved(), { ...OPTS, verticalUnitToMetres: null });
    expect(p.pointDensityPerM2, 'a per-square-metre density survived source units').toBeNull();
  });

  it('keeps both when the frame does resolve its scales', () => {
    const p = buildExportProvenance(readyResult(), OPTS);
    expect(p.accuracy?.rmseZM).toBe(0.14);
    expect(p.pointDensityPerM2).toBe(4.2);
  });
});
