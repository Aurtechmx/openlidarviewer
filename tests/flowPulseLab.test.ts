/**
 * flowPulseLab.test.ts — the Flow Pulse view shows what the runner said.
 *
 * Rendered through the recording DOM stub, as the Dataset Story card is. The
 * view owns no wording of its own about the run, so these tests compare the
 * rendered text against the runner's limitations rather than against copies
 * of them.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';

beforeAll(installRecordingDom);

const digestModule = await import('../src/science/dtmProductDigest');
const { buildIdentityProvenance } = await import('../src/build/buildIdentity');
const { renderFlowPulseLab, runLabFlowPulse, flowScaleOf } = await import('../src/ui/fieldSimulation/flowPulseLab');
const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
type LabInput = Parameters<typeof runLabFlowPulse>[0] & object;

function input(over: Partial<LabInput> = {}, resolved = true): LabInput {
  return {
    result: { dtm: dtmOf([[3, 2, 1], [3, 2, 1]]), horizontalScaleResolved: resolved } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: resolved ? 1 : null,
    layerId: 'scan-1', filename: 'site', ...over,
  };
}

const textOf = (node: HTMLElement) => (node as unknown as RecordingEl).textContent;

describe('a completed run', () => {
  it('shows every limitation the runner produced, verbatim', () => {
    const outcome = runLabFlowPulse(input({}, false));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.limitations.length).toBeGreaterThan(1);
    const text = textOf(renderFlowPulseLab(outcome));
    for (const sentence of outcome.limitations) expect(text).toContain(sentence);
  });

  it('withholds square metres when the horizontal scale is unresolved', () => {
    const outcome = runLabFlowPulse(input({}, false));
    const text = textOf(renderFlowPulseLab(outcome));
    expect(text).not.toContain('m²');
    expect(text).toContain('Withheld: the horizontal scale');
    // Cell counts survive, because direction does not depend on the unit.
    expect(text).toContain('3 cells');
  });

  it('records a sampled scan as sampled, with the sample caveat', () => {
    // A display sample's DTM spans the extent, so its grid alone reads 'full'.
    const sampled = runLabFlowPulse(input({ sourceInterpretation: { dataBasis: 'sampled' } as never }));
    expect(sampled.ok).toBe(true);
    if (!sampled.ok) return;
    expect(sampled.record.source.basis.coverage).toBe('sampled');
    expect(sampled.record.source.basis.complete).toBe(false);
    expect(sampled.limitations.some((l) => /built from a sample of the source/.test(l))).toBe(true);
    const whole = runLabFlowPulse(input());
    if (!whole.ok) throw new Error('the fixture must route');
    expect(whole.record.source.basis.coverage).not.toBe('sampled');
  });

  it('reports square metres once the scale is resolved', () => {
    const text = textOf(renderFlowPulseLab(runLabFlowPulse(input())));
    expect(text).toContain('m²');
    expect(text).not.toContain('Withheld: the horizontal scale');
  });
});

describe('a refusal is a plain message', () => {
  it('names the missing analysis when no surface is on the panel', () => {
    const outcome = runLabFlowPulse(null);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const text = textOf(renderFlowPulseLab(outcome));
    expect(text).toContain('did not run');
    expect(text).toContain(outcome.reason);
  });

});

describe('a geographic frame with no world origin', () => {
  it.each([null, undefined, Number.NaN])('refuses with UNITS_UNRESOLVED when the origin is %s', (origin) => {
    const outcome = runLabFlowPulse(input({ isGeographic: true, worldOriginY: origin as never }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('UNITS_UNRESOLVED');
    expect(textOf(renderFlowPulseLab(outcome))).toContain(outcome.reason);
  });

  it('still runs a projected frame with no origin', () => {
    expect(runLabFlowPulse(input({ worldOriginY: null })).ok).toBe(true);
  });
});

describe('the frame the run reads', () => {
  it('takes latitude from the grid centre in world coordinates, as the analysis did', () => {
    const scale = flowScaleOf(input({ isGeographic: true, worldOriginY: 40 }));
    expect(scale.latitudeDeg).toBe(41); // 40 + 0 + (2 rows / 2) * 1
    expect(scale.resolved).toBe(true);
  });

  it('leaves a projected frame without a latitude', () => {
    expect(flowScaleOf(input()).latitudeDeg).toBeNull();
  });
});

describe('the record build field', () => {
  it('names the canonical build identity, not the bare version', () => {
    const outcome = runLabFlowPulse(input());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.record.build).toBe(buildIdentityProvenance());
    expect(outcome.record.build).toContain('·');
  });
});

describe('the grid digest', () => {
  it('is computed only for a run the runner accepts', () => {
    const spy = vi.spyOn(digestModule, 'dtmProductDigestSteps');
    runLabFlowPulse(input({ isGeographic: true, worldOriginY: null }));
    expect(spy).toHaveBeenCalledTimes(0);
    runLabFlowPulse(input());
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('the conditioning control', () => {
  it('defaults to Priority-Flood — an unspecified second argument matches an explicit one', () => {
    const withDefault = runLabFlowPulse(input());
    const explicit = runLabFlowPulse(input(), 'priority-flood');
    expect(withDefault.ok).toBe(true);
    expect(explicit.ok).toBe(true);
    if (!withDefault.ok || !explicit.ok) return;
    expect(withDefault.record.parameters.conditioning).toBe('priority-flood');
    expect(withDefault.record.digest).toBe(explicit.record.digest);
  });

  it('names the method actually used: raw omits Priority-Flood, conditioned includes it', () => {
    const raw = runLabFlowPulse(input(), 'raw');
    const conditioned = runLabFlowPulse(input(), 'priority-flood');
    expect(raw.ok).toBe(true);
    expect(conditioned.ok).toBe(true);
    if (!raw.ok || !conditioned.ok) return;
    expect(raw.record.methods.some((m) => m.includes('priority-flood'))).toBe(false);
    expect(conditioned.record.methods.some((m) => m.includes('priority-flood'))).toBe(true);
    expect(conditioned.record.parameters.conditioning).toBe('priority-flood');
  });

  it('shows the run record\'s own methods in the rendered card', () => {
    const outcome = runLabFlowPulse(input(), 'priority-flood');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const text = textOf(renderFlowPulseLab(outcome));
    for (const method of outcome.record.methods) expect(text).toContain(method);
  });
});

describe('an unusable terrain run', () => {
  const withQuality = (readiness: 'ready' | 'previewOnly' | 'blocked', ratio: number): LabInput => {
    const base = input();
    return { ...base, result: { ...base.result, quality: { readiness, interpolatedOfSurfaceRatio: ratio } } as never };
  };

  it('shows a banner with the verdict and interpolated share on a Blocked surface', () => {
    const banner = lab.flowTerrainBanner(withQuality('blocked', 0.994));
    expect(banner).not.toBeNull();
    expect(textOf(banner!)).toBe(
      'Terrain run not usable: read this as illustration only. Terrain verdict: Blocked; 99% of the ground surface is interpolated, not measured.',
    );
  });

  it('shows the banner on a Preview surface', () => {
    expect(textOf(lab.flowTerrainBanner(withQuality('previewOnly', 0.4))!)).toContain('Terrain verdict: Preview; 40%');
  });

  it('shows no banner on a ready surface', () => {
    expect(lab.flowTerrainBanner(withQuality('ready', 0.99))).toBeNull();
  });

  it('carries the verdict and interpolated share into the export georef', () => {
    const georef = lab.flowPulseGeorefOf(withQuality('blocked', 0.99), null);
    expect(georef.terrainCaveat).toEqual({ verdict: 'Blocked', interpolatedPercent: 99 });
  });

  // The terrain report holds a sampled run at Preview whatever its surface
  // grade; the lab states the same verdict and names the cause.
  const sampledRun = (readiness: 'ready' | 'blocked', dataBasis: 'sampled' | 'area' | 'full'): LabInput => ({
    ...withQuality(readiness, 0.12),
    sourceInterpretation: { interpretationLevel: 'VERIFIED', dataBasis },
  });

  it('states Preview for a ready surface built from a sample of the scan', () => {
    expect(lab.flowPulseGeorefOf(sampledRun('ready', 'sampled'), null).terrainCaveat)
      .toEqual({ verdict: 'Preview', interpolatedPercent: 12, partialBasis: true, heldByBasis: true });
    expect(textOf(lab.flowTerrainBanner(sampledRun('ready', 'area'))!)).toBe(
      'Terrain run not usable: read this as illustration only. Terrain verdict: Preview, only part of the scan was analysed; 12% of the ground surface is interpolated, not measured.',
    );
  });

  it('keeps Blocked over the sample hold and no banner on a full read', () => {
    expect(lab.flowPulseGeorefOf(sampledRun('blocked', 'sampled'), null).terrainCaveat?.verdict).toBe('Blocked');
    // Blocked comes from the surface, so the banner gives the share as the reason and the partial basis as a further fact.
    expect(textOf(lab.flowTerrainBanner(sampledRun('blocked', 'sampled'))!)).toBe(
      'Terrain run not usable: read this as illustration only. Terrain verdict: Blocked; 12% of the ground surface is interpolated, not measured; also, only part of the scan was analysed.',
    );
    expect(lab.flowTerrainBanner(sampledRun('ready', 'full'))).toBeNull();
  });
});

describe('the export georef', () => {

  it('passes the resolved WKT through, so the ZIP carries a .prj', () => {
    const georef = lab.flowPulseGeorefOf(input({ wkt: 'PROJCS["fixture"]', crsName: 'EPSG:6342' }), null);
    expect(georef.wkt).toBe('PROJCS["fixture"]');
    expect(georef.crsName).toBe('EPSG:6342');
  });

  it('passes the vertical origin through for the outlet elevations', () => {
    expect(lab.flowPulseGeorefOf(input({ worldOriginZ: 1200 }), null).elevationOrigin).toBe(1200);
    expect(lab.flowPulseGeorefOf(input(), null).elevationOrigin).toBeNull();
  });

  it('passes the ground and the vertical scale through, for the main-channel stations', () => {
    const base = input();
    const dtm = { ...base.result.dtm, verticalUnitToMetres: 0.3048 };
    const georef = lab.flowPulseGeorefOf({ ...base, result: { ...base.result, dtm } as never }, null);
    expect(georef.ground?.z).toBe(dtm.z);
    expect(georef.ground?.coverage).toBe(dtm.coverage);
    expect(georef.verticalToMetres).toBe(0.3048);
    const unknown = lab.flowPulseGeorefOf({ ...base, result: { ...base.result, dtm, verticalScaleResolved: false } as never }, null);
    expect(unknown.verticalToMetres).toBeNull();
  });

  it('runs with the vertical scale, so depression storage is in cubic metres', () => {
    const base = input();
    const dtm = dtmOf([[5, 5, 5, 5], [5, 3, 3, 5], [5, 5, 5, 5]]);
    const run = runLabFlowPulse({ ...base, result: { ...base.result, dtm: { ...dtm, verticalUnitToMetres: 0.3048 } } as never });
    if (!run.ok) throw new Error(run.reason);
    expect(run.depressions.depressions[0]!.storageM3).toBeCloseTo(2 * 2 * 0.3048, 9);
  });
});

describe('the conditioning copy', () => {

  it('says D8 drains to the neighbour with the steepest drop', () => {
    expect(lab.FLOW_HOW_TO_READ[0]).toContain('the neighbour with the steepest drop');
    expect(lab.FLOW_HOW_TO_READ.join(' ')).not.toContain('lowest neighbour');
  });

  it('says when to use Raw and when to use Priority-Flood', () => {
    expect(lab.FLOW_CONDITIONING_HINT).toMatch(/Raw/);
    expect(lab.FLOW_CONDITIONING_HINT).toMatch(/Priority-Flood/);
  });

  it('announces that a switch cleared the trace or catchment', () => {
    const run = lab.runLabFlowPulse(input(), 'priority-flood');
    expect(lab.rerunAnnouncement(run, true)).toBe('Flow Pulse run complete. The traced path and catchment were cleared.');
    expect(lab.rerunAnnouncement(run, false)).toBe('Flow Pulse run complete.');
  });
});

describe('the export georef carries the DTM raster frame', () => {
  it('passes the DTM corner offset and cell size', () => {
    const base = input();
    const dtm = { ...(base.result as { dtm: object }).dtm, originH1: -120, originH2: -80, cellSizeM: 0.5 };
    const georef = lab.flowPulseGeorefOf({ ...base, result: { ...base.result, dtm } as never }, null);
    expect(georef.gridFrame).toEqual({ originH1: -120, originH2: -80, cellSize: 0.5 });
  });
});
