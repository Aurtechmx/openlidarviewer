/**
 * datasetIntelligence.test.ts
 *
 * Deterministic-output tests for the Dataset Intelligence
 * classifiers + summariser. The Inspector card is purely a
 * presentation wrapper, so the bulk of the surface we need to
 * defend lives here in pure data.
 *
 * Test families requested by the brief:
 *   - Density       (sparse / moderate / dense / very-dense)
 *   - Complexity    (low / moderate / high / very-high)
 *   - Coverage      (full / resident-only / sampled)
 *   - Confidence    (value + colour band)
 *   - Empty state   (renders safely)
 */

import { describe, it, expect } from 'vitest';
import {
  classifyComplexity,
  classifyCoverage,
  classifyDensity,
  densityLabel,
  signalTier,
  classifyGroundVisibility,
  confidenceBand,
  coverageStreamingWarning,
  summariseDataset,
} from '../src/terrain/datasetIntelligence';
import type { TerrainCoverageMeta } from '../src/terrain/TerrainContracts';

// ── Density ──────────────────────────────────────────────────────

describe('classifyDensity', () => {
  it("reads as unknown when neither pointCount nor density is known (not a fabricated 'sparse')", () => {
    expect(classifyDensity({})).toBe('unknown');
  });

  it('uses residentDensity when supplied', () => {
    // 0.5 is a genuine measured low density — it stays 'sparse', not 'unknown'.
    expect(classifyDensity({ residentDensity: 0.5 })).toBe('sparse');
    expect(classifyDensity({ residentDensity: 10 })).toBe('moderate');
    expect(classifyDensity({ residentDensity: 100 })).toBe('dense');
    expect(classifyDensity({ residentDensity: 1000 })).toBe('very-dense');
  });

  it('falls back to pointCount / bboxVolume', () => {
    // ratio = 10 → moderate band (4–40 pts/m³)
    expect(classifyDensity({ pointCount: 10_000, bboxVolume: 1000 })).toBe('moderate');
    // ratio = 1000 → very-dense (> 400 pts/m³)
    expect(classifyDensity({ pointCount: 1_000_000, bboxVolume: 1000 })).toBe('very-dense');
  });

  it('returns unknown (no signal) for non-finite or zero/negative inputs', () => {
    expect(classifyDensity({ pointCount: 1000, bboxVolume: 0 })).toBe('unknown');
    expect(classifyDensity({ residentDensity: Number.NaN })).toBe('unknown');
    expect(classifyDensity({ residentDensity: -1 })).toBe('unknown');
  });

  it('labels the unknown bucket as "—"', () => {
    expect(densityLabel('unknown')).toBe('—');
  });
});

describe('signalTier — honest colour-accent mapping', () => {
  it('maps the quality axes to strong/moderate/weak', () => {
    expect(signalTier('density', 'sparse')).toBe('weak');
    expect(signalTier('density', 'moderate')).toBe('moderate');
    expect(signalTier('density', 'dense')).toBe('strong');
    expect(signalTier('density', 'very-dense')).toBe('strong');
    expect(signalTier('groundVisibility', 'poor')).toBe('weak');
    expect(signalTier('groundVisibility', 'excellent')).toBe('strong');
    expect(signalTier('coverage', 'full')).toBe('strong');
    expect(signalTier('coverage', 'resident-only')).toBe('moderate');
    expect(signalTier('coverage', 'sampled')).toBe('weak');
  });

  it('treats terrain complexity as neutral — never a quality colour', () => {
    for (const b of ['low', 'moderate', 'high', 'very-high']) {
      expect(signalTier('complexity', b)).toBe('neutral');
    }
  });

  it('renders any unknown bucket as the muted unknown tier', () => {
    expect(signalTier('density', 'unknown')).toBe('unknown');
    expect(signalTier('complexity', 'unknown')).toBe('unknown');
    expect(signalTier('groundVisibility', 'unknown')).toBe('unknown');
  });
});

// ── Complexity ───────────────────────────────────────────────────

describe('classifyComplexity', () => {
  it('reads as low for a flat, smooth, uniform-z neighborhood', () => {
    expect(
      classifyComplexity({ meanSlopeDeg: 1, meanRoughness: 0.01, elevationVariance: 0.1 }),
    ).toBe('low');
  });

  it('reads as moderate for rolling terrain', () => {
    expect(
      classifyComplexity({ meanSlopeDeg: 15, meanRoughness: 0.15, elevationVariance: 5 }),
    ).toBe('moderate');
  });

  it('reads as high for steep / rough terrain', () => {
    expect(
      classifyComplexity({ meanSlopeDeg: 28, meanRoughness: 0.3, elevationVariance: 15 }),
    ).toBe('high');
  });

  it('reads as very-high for mountainous terrain', () => {
    expect(
      classifyComplexity({ meanSlopeDeg: 42, meanRoughness: 0.45, elevationVariance: 22 }),
    ).toBe('very-high');
  });

  it('returns unknown when no signal at all is supplied — never fabricates', () => {
    expect(classifyComplexity({})).toBe('unknown');
  });

  it('a single signal is enough to produce a real bucket', () => {
    expect(classifyComplexity({ meanSlopeDeg: 40 })).toBe('moderate');
  });
});

// ── Ground Visibility (lightweight smoke-test of the heuristic) ──

describe('classifyGroundVisibility', () => {
  it('reads as excellent when most points are already ground-classified', () => {
    expect(
      classifyGroundVisibility({
        terrainSuggestion: {
          shouldSuggest: true,
          groundFraction: 0.85,
          vegetationFraction: 0.05,
          buildingFraction: 0.02,
          reason: 'mostly ground',
        },
      }),
    ).toBe('excellent');
  });

  it('returns unknown when no signals are present — never fabricates poor', () => {
    expect(classifyGroundVisibility({})).toBe('unknown');
  });

  it('penalises heavy vegetation cover', () => {
    // High ground-class but a heavy canopy on top — the vegetation
    // half-weight pulls the bucket down from excellent to good.
    const dense = classifyGroundVisibility({
      terrainSuggestion: {
        shouldSuggest: true,
        groundFraction: 0.9,
        vegetationFraction: 0.6,
        buildingFraction: 0.02,
        reason: 'dense canopy',
      },
    });
    const clear = classifyGroundVisibility({
      terrainSuggestion: {
        shouldSuggest: true,
        groundFraction: 0.9,
        vegetationFraction: 0,
        buildingFraction: 0.02,
        reason: 'clear ground',
      },
    });
    expect(clear).toBe('excellent');
    // Heavy veg drops the bucket at least one level.
    expect(dense).not.toBe('excellent');
  });
});

// ── Coverage ─────────────────────────────────────────────────────

describe('classifyCoverage + streaming warning', () => {
  const baseMeta = (mode: TerrainCoverageMeta['coverage']): TerrainCoverageMeta => ({
    coverage: mode,
    sourcePointCount: 1_000_000,
    analyzedPointCount: 800_000,
    confidence: 80,
    warnings: [],
  });

  it('passes through the engine coverage mode 1:1', () => {
    expect(classifyCoverage(baseMeta('full'))).toBe('full');
    expect(classifyCoverage(baseMeta('resident-only'))).toBe('resident-only');
    expect(classifyCoverage(baseMeta('sampled'))).toBe('sampled');
  });

  it('defaults to sampled when no engine output yet — keeps the warning on', () => {
    expect(classifyCoverage(undefined)).toBe('sampled');
  });

  it('drops the streaming callout when the terrain verdict on screen states it, and only that one', () => {
    const stream = { pointCount: 1000, coverageMeta: baseMeta('resident-only') };
    expect(summariseDataset(stream)?.coverage.streamingWarning).toBeDefined();
    expect(summariseDataset({ ...stream, scopeStatedByBanner: true })?.coverage.streamingWarning).toBeUndefined();
    const sample = { pointCount: 1000, coverageMeta: { ...baseMeta('full'), coverage: 'display-sample' as const } };
    expect(summariseDataset({ ...sample, scopeStatedByBanner: true })?.coverage.streamingWarning).toBeDefined();
  });

  it('full coverage has no streaming warning', () => {
    expect(coverageStreamingWarning('full')).toBeUndefined();
  });

  it('only a streaming source talks about points still arriving', () => {
    const streaming = coverageStreamingWarning('resident-only');
    expect(streaming).toMatch(/currently loaded data/);
    expect(streaming).toMatch(/additional points stream/);
    for (const local of [
      coverageStreamingWarning('sampled'),
      coverageStreamingWarning('display-sample'),
      coverageStreamingWarning('display-sample', { shown: 1_448_948, total: 7_000_000 }),
    ]) {
      expect(local).toBeDefined();
      expect(local).not.toMatch(/stream/i);
    }
  });

  it('a local display sample states its numbers', () => {
    expect(coverageStreamingWarning('display-sample', { shown: 1_448_948, total: 7_000_000 })).toBe(
      'Display sample: 1.4 M of 7.0 M points. Figures describe the sample, not every point.',
    );
    expect(coverageStreamingWarning('display-sample')).toBe(
      'Display sample. Figures describe the sample, not every point.',
    );
    expect(coverageStreamingWarning('sampled')).toMatch(/^Analysis read a sample of the loaded points/);
  });
});

// ── Confidence band + value ──────────────────────────────────────

describe('confidenceBand', () => {
  it('green at 75+', () => {
    expect(confidenceBand(75)).toBe('green');
    expect(confidenceBand(99)).toBe('green');
  });

  it('yellow in 50..74', () => {
    expect(confidenceBand(50)).toBe('yellow');
    expect(confidenceBand(74)).toBe('yellow');
  });

  it('red for finite values below 50', () => {
    expect(confidenceBand(49)).toBe('red');
    expect(confidenceBand(0)).toBe('red');
  });

  it('unknown for non-finite or undefined', () => {
    // v0.3.10 honesty pass — `confidenceBand` previously mapped NaN /
    // undefined to `'red'`, but "no measurement" and "low measurement"
    // are different states. The new `'unknown'` branch lets the
    // Dataset Intelligence card render `"—"` for the "no signal" case
    // instead of a fake red bucket. See `ConfidenceBand` for the
    // ordered union.
    expect(confidenceBand(Number.NaN)).toBe('unknown');
    expect(confidenceBand(Number.POSITIVE_INFINITY)).toBe('unknown');
    expect(confidenceBand(undefined)).toBe('unknown');
  });
});

// ── Empty state — summariser returns null when nothing's known ───

describe('summariseDataset — metric stability label', () => {
  it('writes the measured-cell mean score as x/100, not as a share of cells', () => {
    const out = summariseDataset({
      pointCount: 1_000_000,
      bboxVolume: 100_000,
      coverageMeta: { coverage: 'full', sourcePointCount: 1, analyzedPointCount: 1, confidence: 78, warnings: [] },
    });
    expect(out?.confidence.label).toBe('78/100 on measured cells');
  });
});

describe('summariseDataset — empty state', () => {
  it('returns null when no fields at all are supplied', () => {
    expect(summariseDataset({})).toBeNull();
  });

  it('returns a valid summary when at least one field is supplied', () => {
    const out = summariseDataset({ pointCount: 100_000, bboxVolume: 1000 });
    expect(out).not.toBeNull();
    if (out) {
      expect(out.density.label).toBe('Dense');
      expect(out.coverage.bucket).toBe('sampled');
      expect(out.coverage.streamingWarning).toBeDefined();
    }
  });

  it('coverage label matches the engine output', () => {
    const out = summariseDataset({
      pointCount: 1_000_000,
      bboxVolume: 100_000,
      coverageMeta: {
        coverage: 'full',
        sourcePointCount: 1_000_000,
        analyzedPointCount: 1_000_000,
        confidence: 92,
        warnings: [],
      },
    });
    expect(out).not.toBeNull();
    if (out) {
      expect(out.coverage.label).toBe('Full dataset');
      expect(out.confidence.band).toBe('green');
      expect(out.confidence.label).toBe('92/100 on measured cells');
      expect(out.coverage.streamingWarning).toBeUndefined();
      expect(out.details.coverageMode).toBe('Full dataset');
      expect(out.details.engineStatus).toBe('active');
    }
  });

  it('engineStatus reads idle when no engine output is attached', () => {
    const out = summariseDataset({ pointCount: 1, bboxVolume: 1 });
    expect(out?.details.engineStatus).toBe('idle');
  });
});

describe('summariseDataset — engine-derived complexity (VRM/TPI) override, v0.5.4', () => {
  const derived = {
    bucket: 'high' as const,
    label: 'High',
    detail:
      'VRM median 0.0340 [IQR 0.0210], 3×3-cell window (≈3 m), dimensionless; ' +
      'TPI dominant class middle slope (58% of valid cells), median 0.12 [IQR 0.40] m, ' +
      'radius 10 cells (≈10 m); derived, confidence 82/100',
  };

  it('the derived reading overrides the heuristic bucket and carries its detail', () => {
    const out = summariseDataset({
      pointCount: 100_000,
      bboxVolume: 1000,
      meanSlopeDeg: 2, // heuristic alone would read low
      complexityDerived: derived,
    });
    expect(out).not.toBeNull();
    expect(out!.complexity.bucket).toBe('high');
    expect(out!.complexity.label).toBe('High');
    expect(out!.complexity.detail).toBe(derived.detail);
  });

  it('without the derived reading nothing changes (heuristic path intact)', () => {
    const out = summariseDataset({ pointCount: 100_000, bboxVolume: 1000 });
    expect(out!.complexity.bucket).toBe('unknown');
    expect(out!.complexity.label).toBe('—');
    expect(out!.complexity.detail).toBeUndefined();
  });

  it('a derived reading alone is enough signal to summarise', () => {
    const out = summariseDataset({ complexityDerived: derived });
    expect(out).not.toBeNull();
    expect(out!.complexity.label).toBe('High');
  });

  it('complexity stays a NEUTRAL signal tier even when derived', () => {
    expect(signalTier('complexity', 'high')).toBe('neutral');
  });
});

describe('ground visibility reads measured ground evidence', () => {
  const evidence = { returns: 10_000, class2Returns: 100, unclassifiedReturns: 0, occupiedCells: 100, groundCells: 1, cellSize: 1, cellMetres: 1, sampled: false };
  it('has no rating before a terrain run has measured ground', () => {
    expect(summariseDataset({ pointCount: 1_000_000, engineRan: true })!.groundVisibility.bucket).toBe('unknown');
  });
  it('rates the lower of the class 2 share and the supported cells, and states both', () => {
    const out = summariseDataset({ pointCount: 10_000, groundEvidence: evidence })!;
    expect(out.groundVisibility.bucket).toBe('poor');
    expect(out.groundVisibility.detail).toBe('Class 2: 100 of 10,000 returns (1%). Ground in 1 of 100 occupied 1 m cells (1%).');
    const spread = summariseDataset({ pointCount: 10_000, groundEvidence: { ...evidence, groundCells: 100 } })!;
    expect(spread.groundVisibility.bucket).toBe('poor');
    const clustered = summariseDataset({ pointCount: 10_000, groundEvidence: { ...evidence, class2Returns: 9000 } })!;
    expect(clustered.groundVisibility.bucket).toBe('poor');
  });
  it('replaces the load-time classes once a run has measured', () => {
    const out = summariseDataset({ pointCount: 10_000, terrainSuggestion: { groundFraction: 0.9, vegetationFraction: 0 } as never, groundEvidence: evidence })!;
    expect(out.groundVisibility.bucket).toBe('poor');
  });
  it('discloses sampling and unclassified returns', () => {
    const out = summariseDataset({ pointCount: 10_000, groundEvidence: { ...evidence, class2Returns: null, unclassifiedReturns: 10_000, groundCells: 80, cellMetres: null, sampled: true } })!;
    expect(out.groundVisibility.bucket).toBe('excellent');
    expect(out.groundVisibility.detail).toBe('No class 2 returns. Ground in 80 of 100 occupied 1 unit cells (80%). Unclassified: 10,000 returns. Counted on a sample of the points.');
  });
  it('carries no counts for a load-time classification histogram', () => {
    const out = summariseDataset({ pointCount: 1_000_000, terrainSuggestion: { groundFraction: 0.8, vegetationFraction: 0 } as never })!;
    expect(out.groundVisibility.detail).toBeUndefined();
  });
});
