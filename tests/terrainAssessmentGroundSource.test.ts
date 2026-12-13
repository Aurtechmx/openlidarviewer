import { describe, it, expect } from 'vitest';
import { GROUND_FROM_SMRF_NOTE, terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { buildExportHealth, buildScanStory } from '../src/intelligence/scanStory';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

const SMRF_CAVEAT = "Ground for this run came from the SMRF filter, not the producer's class 2, so the surface carries lower confidence than one built from producer ground.";

/** A clean, dense, fully measured, georeferenced run; only the ground source varies. */
function run(source: 'class-2' | 'smrf' | undefined): AnalyseContoursResult {
  return {
    quality: { readiness: 'ready', exportReadiness: 'available', reasons: [], groundPointRatio: 0.7, coverageMode: 'full', crsKnown: true, datumKnown: true },
    qualityScore: { score: 82, band: 'good', components: [] },
    cellMetrics: { meanDensity: 6, boundaryMeasuredRatio: 0 },
    accuracyStandards: { rmseZM: 0.08 },
    cellStatusTally: { measured: 96, interpolated: 4, empty: 0, lowConfidence: 0, edgeRisk: 0, total: 100 },
    dtm: { crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', coverageMode: 'full' },
    model: { features: [{}] },
    horizontalScaleResolved: true,
    ...(source ? { execution: { ground: { source } } } : {}),
  } as unknown as AnalyseContoursResult;
}

describe('terrainAssessment: ground source', () => {
  it('keeps Good on producer class 2', () => {
    const a = terrainAssessment(run('class-2'));
    expect(a.status).toBe('Good');
    expect(a.reason).toContain('passes the quality gate');
  });

  it('caps SMRF ground at Preview with the panel caveat', () => {
    const a = terrainAssessment(run('smrf'));
    expect(a.status).toBe('Preview');
    expect(a.reason).toBe(SMRF_CAVEAT);
    expect(a.reason).not.toContain('passes the quality gate');
    expect(a.exportReadiness).not.toBe('Ready');
    expect(a.limiters).toContain(SMRF_CAVEAT.slice(0, -1).replace(/^G/, 'g'));
  });

  it('leaves a run with no execution record as before', () => {
    expect(terrainAssessment(run(undefined)).status).toBe('Good');
  });
});

describe('Dataset Story: ground source', () => {
  it('carries the panel caveat on SMRF ground', () => {
    expect(GROUND_FROM_SMRF_NOTE).toBe(SMRF_CAVEAT);
    const i = { surfaceTier: 'Preview' as const, crsKnown: true, datumKnown: true, coverageMode: 'full' as const, terrainVerdictNote: GROUND_FROM_SMRF_NOTE };
    expect(buildScanStory(i).primaryLimiter).toBe(SMRF_CAVEAT);
    expect(buildExportHealth(i).blockers).toContain(SMRF_CAVEAT);
  });
});

describe('terrainAssessment: a gate-only Preview', () => {
  it('names the gate reason as the limiter, so the panel and the report lead with the same cause', () => {
    const r = run('class-2') as unknown as { quality: Record<string, unknown> };
    const a = terrainAssessment({ ...r, quality: { ...r.quality, readiness: 'previewOnly', exportReadiness: 'previewOnly', reasons: ['Preview only: mean confidence is low.'] } } as unknown as AnalyseContoursResult);
    expect(a.status).toBe('Preview');
    expect(a.reason).toBe('Preview only: mean confidence is low.');
    expect(a.limiters).toEqual(['mean confidence is low']);
  });
});
