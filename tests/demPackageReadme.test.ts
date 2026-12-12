import { describe, it, expect } from 'vitest';
import { buildDemReadme, type DemReadmeOptions } from '../src/terrain/export/demPackage';
import { analysedBasisOf } from '../src/terrain/export/analysedBasis';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

const COLS = 2;
const ROWS = 2;
const Z = new Float32Array([10, 20, 30, 40]);
const COV = new Uint8Array([2, 2, 1, 0]);

/**
 * A COMPLETE 'full' coverage, export-ready analysis result with everything
 * known. buildDemReadme now derives its shared provenance via
 * terrainAssessment(result), so the fixture carries the same fields a real run
 * produces (cellStatusTally, cellMetrics, qualityScore) — a fuller, not weaker,
 * fixture.
 */
function readyResult(): AnalyseContoursResult {
  return {
    dtm: {
      z: Z, coverage: COV, cols: COLS, rows: ROWS, cellSizeM: 1,
      originH1: 0, originH2: 0, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703',
      coverageMode: 'full', meanConfidence: 82,
    },
    intervalM: 1,
    surface: { canopy: { heightM: new Float32Array([0, 5, NaN, NaN]) } },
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
    generationParams: { interpolation: 'geodesic', contourStyle: 'smooth', smoothing: true, despike: true, aggregation: 'median' },
    warnings: [],
  } as unknown as AnalyseContoursResult;
}

/** A resident-only, preview-only result with warnings (the honest-caveat case). */
function previewResult(): AnalyseContoursResult {
  const base = readyResult() as unknown as { dtm: Record<string, unknown>; quality: Record<string, unknown>; warnings: string[] };
  return {
    ...(base as unknown as AnalyseContoursResult),
    dtm: { ...base.dtm, coverageMode: 'resident-only' },
    quality: {
      ...base.quality, readiness: 'previewOnly', exportReadiness: 'previewOnly',
      reasons: ['Preview only: 31% of cells are interpolated and CRS is unknown.'],
    },
    warnings: ['Removed 3 outlier ground cell(s) before building the surface.'],
  } as unknown as AnalyseContoursResult;
}

/**
 * Set the resolved vertical factor (metres per source vertical unit) on a
 * result's DTM. The README's elevation unit now derives from this — the vertical
 * axis — not from the horizontal `linearUnit`. `null` models an unresolved
 * vertical unit (fail-closed → 'unknown').
 */
function withVerticalFactor(
  r: AnalyseContoursResult,
  metresPerUnit: number | null,
): AnalyseContoursResult {
  return {
    ...(r as unknown as Record<string, unknown>),
    dtm: { ...(r.dtm as unknown as Record<string, unknown>), verticalUnitToMetres: metresPerUnit },
  } as unknown as AnalyseContoursResult;
}

const OPTS: Omit<DemReadmeOptions, 'result'> = {
  basename: 'site',
  isGeographic: false,
  boundsMinX: 600000, boundsMinY: 4000000, boundsMaxX: 600002, boundsMaxY: 4000002,
  generationDateIso: '2026-06-05T00:00:00.000Z',
  softwareName: 'OpenLiDARViewer',
  softwareVersion: '9.9.9',
  metricVersion: 'v0.4.1',
};

describe('buildDemReadme — always-on metadata', () => {
  it('includes every required field for a full/ready result', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    // CRS + status — now single-sourced from the unified provenance block, which
    // states the CRS itself (an unknown CRS reads "not georeferenced"), so the
    // README no longer needs a separate "(known)" annotation.
    expect(txt).toContain('EPSG:32610');
    expect(txt).toMatch(/Horizontal CRS\s+EPSG:32610/);
    // Vertical datum + status
    expect(txt).toContain('EPSG:5703');
    // No-data value
    expect(txt).toContain('-9999');
    // Cell size
    expect(txt).toMatch(/Cell size\s+1/);
    // Bounds extent (min/max X/Y)
    expect(txt).toContain('600000');
    expect(txt).toContain('600002');
    expect(txt).toContain('4000000');
    expect(txt).toContain('4000002');
    // Coverage mode
    expect(txt).toMatch(/Coverage mode\s+full/i);
    // Quality-gate section is retained for the per-axis reason lists; the
    // unified VERDICTS now come from the shared provenance block, in the same
    // user-facing vocabulary every export uses (Good / Ready) rather than the
    // gate-internal tokens (ready / available). This is a superset, not a
    // weakening — the README now agrees word-for-word with the other exports.
    expect(txt).toMatch(/Quality check/i);
    expect(txt).toMatch(/Surface quality\s+Good/);
    expect(txt).toMatch(/Export readiness\s+Ready/);
    expect(txt).toMatch(/not survey-grade/i);
    // Generation parameters
    expect(txt).toMatch(/Interpolation\s+geodesic/i);
    expect(txt).toMatch(/Cell aggregation\s+median/i);
    // Contour style is now single-sourced in the provenance block.
    expect(txt).toMatch(/Contour style\s+Smooth/i);
    expect(txt).toMatch(/Despik/i);
    // Generation date (ISO)
    expect(txt).toContain('2026-06-05T00:00:00.000Z');
    // Software name + version + metric version
    expect(txt).toContain('OpenLiDARViewer');
    expect(txt).toContain('9.9.9');
    expect(txt).toContain('v0.4.1');
  });

  it('prints "unknown"/"not provided" rather than fabricating missing fields', () => {
    const r = readyResult() as unknown as { dtm: Record<string, unknown> };
    const noCrs = {
      ...(r as unknown as AnalyseContoursResult),
      dtm: { ...r.dtm, crs: null, verticalDatum: null },
    } as unknown as AnalyseContoursResult;
    const txt = buildDemReadme({
      result: noCrs, basename: 'site', isGeographic: false,
      boundsMinX: null, boundsMinY: null, boundsMaxX: null, boundsMaxY: null,
      generationDateIso: '2026-06-05T00:00:00.000Z',
      softwareName: 'OpenLiDARViewer', softwareVersion: '9.9.9', metricVersion: 'v0.4.1',
    });
    expect(txt).toMatch(/unknown/i);
  });
});

describe('buildDemReadme — generation parameters derive from the run', () => {
  it('reflects the result\'s actual generationParams (crisp contour style)', () => {
    const base = readyResult() as unknown as { generationParams: Record<string, unknown> };
    const crisp = {
      ...(base as unknown as AnalyseContoursResult),
      generationParams: {
        interpolation: 'idw', contourStyle: 'crisp', smoothing: false, despike: false, aggregation: 'mean',
      },
    } as unknown as AnalyseContoursResult;
    const txt = buildDemReadme({ result: crisp, ...OPTS });
    expect(txt).toMatch(/Interpolation\s+idw void fill/i);
    expect(txt).toMatch(/Cell aggregation\s+mean/i);
    expect(txt).toMatch(/Contour style\s+Crisp/i);
    expect(txt).toMatch(/Despike\s+off/i);
    // A different style names itself too.
    const semi = {
      ...(base as unknown as AnalyseContoursResult),
      generationParams: {
        interpolation: 'geodesic', contourStyle: 'semi-geometric', smoothing: true, despike: true, aggregation: 'median',
      },
    } as unknown as AnalyseContoursResult;
    const semiTxt = buildDemReadme({ result: semi, ...OPTS });
    expect(semiTxt).toMatch(/Contour style\s+Semi-geometric/i);
    expect(semiTxt).toMatch(/Despike\s+on/i);
  });

  it('says "unknown" rather than defaulting when generationParams is absent', () => {
    const base = readyResult() as unknown as Record<string, unknown>;
    delete base.generationParams;
    const txt = buildDemReadme({ result: base as unknown as AnalyseContoursResult, ...OPTS });
    expect(txt).toMatch(/Interpolation\s+unknown/i);
    expect(txt).toMatch(/Cell aggregation\s+unknown/i);
    expect(txt).toMatch(/Contour style\s+unknown/i);
    expect(txt).toMatch(/Despike\s+unknown/i);
  });
});

describe('buildDemReadme — unit labels follow the source CRS (label-vs-value)', () => {
  it('labels cell size + elevation in metres for a metric CRS (declared metre vertical)', () => {
    // The elevation unit now derives from the resolved VERTICAL factor, not the
    // horizontal unit: a metre-vertical CRS (verticalUnitToMetres === 1) reads
    // 'metres', matching the GeoTIFF vertical GeoKey (9001) in the same package.
    const txt = buildDemReadme({ result: withVerticalFactor(readyResult(), 1), ...OPTS });
    expect(txt).toMatch(/Cell size\s+1 m\b/);
    expect(txt).toMatch(/Grid cell size 1 m\b/);
    expect(txt).toMatch(/Elevation unit metres/);
  });

  it('labels cell size in FEET on a foot CRS, but an undeclared vertical unit reads "unknown"', () => {
    // The DTM grid stores cellSizeM in SOURCE units, so a foot CRS's cell size
    // reads "ft". The elevation unit is INDEPENDENT of the horizontal one: with
    // no declared vertical factor it fails closed to "unknown" — the horizontal
    // foot must never be copied onto the vertical axis (the compound-CRS drift
    // this fix pins).
    const txt = buildDemReadme({
      result: readyResult(),
      ...OPTS,
      linearUnit: 'us-survey-foot',
    });
    expect(txt).toMatch(/Cell size\s+1 ft\b/);
    expect(txt).toMatch(/Grid cell size 1 ft\b/);
    expect(txt).toMatch(/Elevation unit unknown/);
    // A foot scan must neither assert metres nor blindly inherit the plan foot.
    expect(txt).not.toMatch(/Elevation unit metres/);
    expect(txt).not.toMatch(/Elevation unit feet/);
    expect(txt).not.toMatch(/Cell size\s+1 m\b/);
  });

  it('reads FEET elevation on a metre-plan / foot-height compound CRS', () => {
    // metre horizontal (linearUnit undefined ⇒ 'm' cells) over a foot vertical
    // axis (verticalUnitToMetres === 0.3048). The elevation must read 'feet' from
    // the vertical factor even though the plan unit is metres.
    const txt = buildDemReadme({ result: withVerticalFactor(readyResult(), 0.3048), ...OPTS });
    expect(txt).toMatch(/Cell size\s+1 m\b/);
    expect(txt).toMatch(/Elevation unit feet/);
    expect(txt).not.toMatch(/Elevation unit metres/);
  });

  it('reads METRES elevation on a foot-plan / metre-height compound CRS', () => {
    // foot horizontal (cells read 'ft') over a metre vertical axis
    // (verticalUnitToMetres === 1). The elevation must read 'metres', the reverse
    // of the metre-plan/foot-height case.
    const txt = buildDemReadme({
      result: withVerticalFactor(readyResult(), 1),
      ...OPTS,
      linearUnit: 'foot',
    });
    expect(txt).toMatch(/Cell size\s+1 ft\b/);
    expect(txt).toMatch(/Elevation unit metres/);
    expect(txt).not.toMatch(/Elevation unit feet/);
  });

  it('labels degrees for cells on a geographic CRS while honouring the vertical factor (feet)', () => {
    // A geographic frame's cells/bounds are degrees, but its heights still carry
    // the declared vertical unit: a foot vertical axis reads 'feet' for elevation
    // with the cell size still 'degrees'.
    const txt = buildDemReadme({
      result: withVerticalFactor(readyResult(), 0.3048),
      ...OPTS,
      isGeographic: true,
    });
    expect(txt).toMatch(/Cell size\s+1 degrees/);
    expect(txt).toMatch(/Elevation unit feet/);
    expect(txt).not.toMatch(/Elevation unit metres/);
  });
});

describe('buildDemReadme — honest gating caveat', () => {
  it('carries a prominent PRELIMINARY caveat for a resident-only/preview result', () => {
    const txt = buildDemReadme({ result: previewResult(), ...OPTS });
    expect(txt).toMatch(/PRELIMINARY/);
    expect(txt).toMatch(/resident-only/);
    expect(txt).toMatch(/preview/i);
    // The caveat must appear before the file listing — i.e. at the very top.
    const caveatPos = txt.indexOf('PRELIMINARY');
    const filesPos = txt.indexOf('Files');
    expect(caveatPos).toBeGreaterThanOrEqual(0);
    expect(caveatPos).toBeLessThan(filesPos);
  });

  it('lists analysis warnings in the README', () => {
    const txt = buildDemReadme({ result: previewResult(), ...OPTS });
    expect(txt).toContain('Removed 3 outlier ground cell(s) before building the surface.');
  });

  it('does NOT carry the PRELIMINARY caveat for a full/ready result', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    expect(txt).not.toMatch(/PRELIMINARY/);
  });
});

/**
 * The elevation unit on the live no-CRS path.
 *
 * `deriveCoreParams` supplies the GEOMETRY factor `verticalMetresPerUnit(ctx,
 * 'horizontal') ?? 1`, so a scan with no CRS reaches `analyseContours` with
 * `verticalUnitToMetres: 1` and `verticalScaleKnown: false`. The README's
 * elevation label read that geometry factor and printed "metres", while the
 * same README's Provenance block — built from the CLAIM factor the panel
 * threads in as `verticalUnitToMetres` — printed "(vertical unit unverified)"
 * and the cell size printed "units". The `== null` branch was dead: the live
 * path never produces it.
 *
 * Driven through `analyseContours` rather than a hand-set `null`, so the
 * placeholder is the one production actually passes.
 */
describe('buildDemReadme — elevation unit on the live unresolved-frame path', () => {
  async function unresolvedFrameResult(): Promise<AnalyseContoursResult> {
    const { analyseContours } = await import('../src/terrain/contour/analyseContours');
    const pts: { x: number; y: number; z: number }[] = [];
    for (let x = 0; x <= 30; x++) {
      for (let y = 0; y <= 30; y++) {
        const dx = x - 15; const dy = y - 15;
        pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 140) });
      }
    }
    return analyseContours(pts, {
      cellSizeM: 2,
      // What the runner passes for a scan with no CRS: the inert placeholder
      // factor beside the fact that no vertical scale is known.
      horizontalUnitToMetres: 1,
      verticalUnitToMetres: 1,
      verticalScaleKnown: false,
      horizontalScaleKnown: false,
    } as unknown as Parameters<typeof analyseContours>[1]);
  }

  it('says unknown, not metres, when no vertical scale resolved', async () => {
    const txt = buildDemReadme({
      result: await unresolvedFrameResult(),
      ...OPTS,
      // The panel threads the CLAIM factor; unresolved ⇒ null.
      verticalUnitToMetres: null,
      linearUnit: 'unknown',
    });
    expect(txt).toMatch(/Elevation unit unknown/);
    expect(txt).not.toMatch(/Elevation unit metres/);
  });
});

describe('the surface digest the package ships', () => {
  // A DERIVED-PRODUCT digest: taken over the grid the deliverable emits, not
  // over the source file and not over the analysis inputs. It answers a
  // question the method digest cannot, namely whether two packages carry the
  // same surface.

  it('prints a digest for the emitted surface', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    expect(txt).toContain('Surface digest');
    expect(txt).toMatch(/Surface digest olv-dem-surface\/2 [0-9a-f]{64}/);
    expect(txt).toContain('A digest without the olv-dem-surface/2 tag comes from an earlier export.');
  });

  it('gives the same surface the same digest', () => {
    const a = buildDemReadme({ result: readyResult(), ...OPTS });
    const b = buildDemReadme({ result: readyResult(), ...OPTS });
    const digest = (s: string) => /Surface digest olv-dem-surface\/2 ([0-9a-f]{64})/.exec(s)?.[1];
    expect(digest(a)).toBe(digest(b));
  });

  it('moves the digest when a cell of the surface changes', () => {
    // readyResult() returns a fresh object but shares the module-level Z array,
    // so the digest has to be read before the surface is touched and the cell
    // put back afterwards.
    const digest = (): string | undefined =>
      /Surface digest olv-dem-surface\/2 ([0-9a-f]{64})/.exec(buildDemReadme({ result: readyResult(), ...OPTS }))?.[1];

    const before = digest();
    const original = Z[0];
    try {
      Z[0] = original + 1;
      expect(digest()).not.toBe(before);
    } finally {
      Z[0] = original;
    }
    expect(digest()).toBe(before);
  });
});

describe('the passport that travels with the raster', () => {
  // A tamper-evident provenance record, not a signature. It digests ONE file,
  // the bare-earth raster, rather than the package it rides in: a record
  // digesting the archive that contains it could never verify, because adding
  // it changes what it measured.

  it('is written beside the raster it describes', async () => {
    const { buildDemPackage } = await import('../src/terrain/export/demPackage');
    const zip = buildDemPackage(readyResult(), { basename: 'terrain', linearUnit: 'metre' });
    const text = new TextDecoder().decode(zip);
    expect(text).toContain('terrain-dtm.tif.olv-passport.json');
  });

  it('names the artifact it digested and records no signature claim', async () => {
    const { buildDemPackage } = await import('../src/terrain/export/demPackage');
    const zip = buildDemPackage(readyResult(), { basename: 'terrain', linearUnit: 'metre' });
    const text = new TextDecoder().decode(zip);
    expect(text).toContain('terrain-dtm.tif');
    expect(text.toLowerCase()).not.toContain('digital signature');
    expect(text.toLowerCase()).not.toContain('notaris');
  });
});

describe('the evidence contract the README explains', () => {
  // A read-only view over the one resolver. It says which claim the artifact
  // belongs to, what that claim carries before any study is considered, what it
  // resolved to here, and why. It holds no applicability rules of its own.

  it('names the claim, both levels and the verdict', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    expect(txt).toContain('Evidence contract');
    expect(txt).toContain('Claim');
    expect(txt).toContain('Baseline');
    expect(txt).toContain('Effective');
    expect(txt).toContain('Verdict');
  });

  it('says plainly when no scoped study applies', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    expect(txt).toMatch(/Matched study\s+none applies/);
  });

  it('says none recorded rather than nothing when a level is absent', async () => {
    // The fallback these lines exist for. A README that printed an empty
    // field, or the word undefined, would read as a level that was recorded
    // and happened to be blank.
    const { renderEvidenceContract } = await import('../src/terrain/export/demPackage');
    const lines = renderEvidenceContract({
      claimId: 'olv.test.claim',
      baselineEvidence: null,
      effectiveEvidence: null,
      resolutionState: 'unresolved',
      matchedStudy: null,
      applicabilityVerdict: 'no scoped study applies',
      envelopeChecks: [],
    });
    const text = lines.join('\n');
    expect(text).toMatch(/Baseline\s+none recorded/);
    expect(text).toMatch(/Effective\s+none recorded/);
    expect(text).toMatch(/Matched study\s+none applies/);
    expect(text).not.toMatch(/undefined|null/);
  });

  it('lists each envelope field it was checked against when a study matched', async () => {
    const { renderEvidenceContract } = await import('../src/terrain/export/demPackage');
    const text = renderEvidenceContract({
      claimId: 'olv.test.claim',
      baselineEvidence: 'E3',
      effectiveEvidence: 'E4',
      resolutionState: 'resolved',
      matchedStudy: 'a scoped study',
      applicabilityVerdict: 'applies',
      envelopeChecks: [{
        field: 'pointDensity', expected: 10, observed: 10, status: 'match' as const,
      }],
    }).join('\n');
    expect(text).toContain('Envelope');
    expect(text).toMatch(/pointDensity\s+match/);
  });

  it('agrees with the provenance block beside it', async () => {
    // Both read the same resolver, so the level the contract reports cannot
    // contradict the one the provenance stamps.
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    const { buildEvidenceContractView } = await import('../src/validation/evidenceBoundaryInspector');
    const { dtmArtifactClaims } = await import('../src/terrain/export/exportProvenance');
    const view = buildEvidenceContractView(dtmArtifactClaims(readyResult())[0]);
    if (view.resolutionState === 'external-evidence-out-of-scope') {
      expect(txt).toMatch(/Resolution\s+outside the registered studies/);
      expect(txt).toMatch(/Verdict\s+The registered studies do not cover this surface as a whole/);
    } else {
      expect(txt).toContain(view.applicabilityVerdict);
    }
  });

  it('states levels and the resolution in words, and its verdict agrees with Effective', async () => {
    const { renderEvidenceContract } = await import('../src/terrain/export/demPackage');
    const text = renderEvidenceContract({
      claimId: 'DTM',
      baselineEvidence: 'E4_CROSS_IMPLEMENTATION_VALIDATED',
      effectiveEvidence: null,
      resolutionState: 'external-evidence-out-of-scope',
      matchedStudy: null,
      applicabilityVerdict: 'Not covered by the registered studies: they cover PS-DTM-MEDIAN-CELL1-ORIGIN0, and this artifact was built with PS-DTM-LIVE-MEDIAN-FILL, so no evidence level is inherited.',
      envelopeChecks: [],
    }, { cellSizeM: 2, origin: 'data-minimum' }).join('\n');
    expect(text).toMatch(/Baseline\s+E4 \(Cross-implementation validated\)$/m);
    expect(text).toMatch(/Effective\s+E4 \(Cross-implementation validated\) on measured cells/);
    expect(text).toMatch(/Resolution\s+outside the registered studies$/m);
    expect(text).toMatch(/Verdict\s+.*Its measured cells are covered, at the level under Effective\./);
    expect(text).not.toMatch(/E4_|external-evidence-out-of-scope|PS-DTM-|no evidence level is inherited/);
  });
});

describe('the passport and README in one DEM package agree on evidence', () => {
  it('records the baseline level the README states', async () => {
    const { buildDemPackage } = await import('../src/terrain/export/demPackage');
    const { extractEntry } = await import('./helpers/zipReader');
    const zip = buildDemPackage(readyResult(), { basename: 'terrain', linearUnit: 'metre' });
    const passport = JSON.parse(new TextDecoder().decode(extractEntry(zip, 'terrain-dtm.tif.olv-passport.json')!));
    const readme = new TextDecoder().decode(extractEntry(zip, 'terrain-README.txt')!);
    const baseline = /Baseline\s+(E\d)/.exec(readme)?.[1];
    expect(baseline).toBeDefined();
    expect(String(passport.evidence.baseline)).toMatch(new RegExp(`^${baseline}(_|$)`));
    expect(passport.evidence.effective).toBeNull();
    expect(passport.evidence.resolutionState).not.toBe('unresolved');
  });
});

describe('the README coverage line names its base', () => {
  it('says the shares are of the grid', () => {
    const txt = buildDemReadme({ result: readyResult(), ...OPTS });
    expect(txt).toMatch(/Coverage\s+\d+% measured, \d+% interpolated \(of grid\)/);
  });
});

describe('buildDemReadme: coverage on a sampled basis', () => {
  it('qualifies a full grid built from the analysis subsample', () => {
    const analysedBasis = analysedBasisOf({ coverage: 'full', pointCount: 992_580 }, 248_145, 992_580);
    const txt = buildDemReadme({ result: readyResult(), ...OPTS, analysedBasis });
    expect(txt).toContain('full (every point of the analysis subsample participated)');
    expect(txt).not.toContain('every point handed to the analysis participated');
    expect(txt).toContain('Coverage: full (analysis subsample);');
    expect(txt).not.toMatch(/Coverage: full;/);
  });
});
