/**
 * flowPulsePackage.test.ts: the Flow Pulse deliverable, and its reproduction.
 *
 * Two properties matter more than the file list:
 *
 *   re-running the package's own reproducible config over the same terrain
 *   reproduces the same fieldDigest — the whole point of shipping a config
 *   rather than only a result;
 *
 *   the README never crosses into the language §22/§31 forbid — "flood",
 *   "discharge", "runoff" — because a package is read outside the app, where
 *   nothing else stops an overclaim from standing unchallenged.
 */
import { describe, expect, it } from 'vitest';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';

import { buildFlowPulseConfig, buildFlowPulsePackage } from '../src/export/flowPulsePackage';
import {
  FLOW_PULSE_DEFAULTS,
  catchmentFrom,
  pulseFrom,
  runFlowPulse,
  type FlowPulseParams,
  type FlowPulseResult,
} from '../src/simulation/flowPulse/flowPulseRunner';
import { verifyScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import { verifyProcessingManifest } from '../src/science/processingManifest';
import { sourceInterpretationOf } from '../src/science/sourceInterpretation';
import { sha256Hex } from '../src/terrain/export/sha256';
import {
  FLOW_PROJECTED_SCALE as projected,
  FLOW_TEST_IDENTITY as identity,
  flowDtmOf as dtmOf,
} from './helpers/flowFixtures';
import { extractEntry, textOf, jsonOf } from './helpers/zipReader';
import { flowTerrainCaveat } from '../src/process/flowTerrainCaveat';

const params = (over: Partial<FlowPulseParams> = {}): FlowPulseParams => ({ ...FLOW_PULSE_DEFAULTS, ...over });

/** A notched bowl: gives every optional artifact something real to show — a
 * sink to condition, a path, and a catchment. */
const bowlDtm = () => dtmOf([
  [5, 5, 3, 5, 5],
  [5, 4, 4, 4, 5],
  [5, 4, 0, 4, 5],
  [5, 4, 4, 4, 5],
  [5, 5, 5, 5, 5],
]);

function runOf(over: Partial<FlowPulseParams> = {}): FlowPulseResult {
  const r = runFlowPulse(bowlDtm(), projected, params(over), identity);
  if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
  return r;
}

describe('the package carries every required file', () => {
  it('ships the raw-mode core set', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow' });
    for (const name of [
      'flow-accumulation.asc', 'flow-direction.asc', 'flow-sinks-depressions.csv',
      'flow-summary.csv', 'flow-simulation-run.json', 'flow.olv-field-sim.json',
      'flow-processing-manifest.json', 'flow-README.txt',
      'flow-scientific-artifact-passport.json', 'SHA256SUMS.txt',
    ]) {
      expect(extractEntry(zip, name), name).not.toBeNull();
    }
    // Nothing supplied a path or catchment, so those files are absent rather
    // than written empty.
    expect(extractEntry(zip, 'flow-flow-path.geojson')).toBeNull();
    expect(extractEntry(zip, 'flow-catchment.asc')).toBeNull();
  });

  it('adds the path and catchment files only when the caller supplies them', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const path = { cells: pulseFrom(result, 0) };
    const catchment = { mask: catchmentFrom(result, 12), outletCell: 12 };
    const zip = buildFlowPulsePackage(result, { basename: 'flow', path, catchment });
    expect(extractEntry(zip, 'flow-flow-path.geojson')).not.toBeNull();
    expect(extractEntry(zip, 'flow-catchment.asc')).not.toBeNull();

    const geojson = jsonOf<{ coordinateFrame: string; features: unknown[] }>(zip, 'flow-flow-path.geojson');
    expect(geojson.coordinateFrame).toBe('local-planar-metres');
    expect(geojson.features).toHaveLength(1);
  });

  // The ASCII rasters must carry the REAL lower-left corner in the dataset
  // CRS, not a fixed (0, 0), and a `.prj` sidecar when the CRS resolves.
  // Origin picked in the ~400000, 3600000 range to match a real
  // far-mount UTM placement (see tests/contourWorldOrigin.test.ts).
  it('writes the real lower-left corner when a world origin is supplied', () => {
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow',
      worldOrigin: { x: 400123.5, y: 3600456.25 },
      gridFrame: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    const asc = textOf(zip, 'flow-accumulation.asc');
    expect(asc).toMatch(/xllcorner 400123\.5/);
    expect(asc).toMatch(/yllcorner 3600456\.25/);
  });

  // Two open layers whose origins disagree give the package a WKT and a CRS
  // name but no world origin: the rasters are in local metres.
  it('writes no .prj when the export is not placed, and says the CRS is not applied', () => {
    const wkt = 'PROJCS["NAD83(2011) / UTM zone 13N",...]';
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', crsName: 'UTM zone 13N', wkt, worldOrigin: null });
    expect(extractEntry(zip, 'flow.prj')).toBeNull();
    const readme = textOf(zip, 'flow-README.txt');
    expect(readme).not.toContain('flow.prj');
    expect(readme).toContain('UTM zone 13N (not applied');
  });

  it('pairs only emitted ASCII grids with their horizontal projection', () => {
    const horizontal = wktForEpsg(32610)!;
    const result = runOf();
    const opts = { basename: 'flow', wkt: compoundWkt(horizontal, 5703),
      worldOrigin: { x: 600000, y: 4000000 }, gridFrame: { originH1: 0, originH2: 0, cellSize: 1 } };
    const zip = buildFlowPulsePackage(result, { ...opts, catchment: { mask: catchmentFrom(result, 12), outletCell: 12 } });
    for (const key of ['accumulation', 'direction', 'catchment']) {
      expect(textOf(zip, `flow-${key}.prj`)).toBe(horizontal);
    }
    expect(extractEntry(buildFlowPulsePackage(result, opts), 'flow-catchment.prj')).toBeNull();
    expect(extractEntry(buildFlowPulsePackage(result, { ...opts, worldOrigin: null }), 'flow-direction.prj')).toBeNull();
  });

  it('a placed package with a WKT but no CRS name does not call itself unreferenced', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', wkt: wktForEpsg(32610),
      worldOrigin: { x: 600000, y: 4000000 }, gridFrame: { originH1: 0, originH2: 0, cellSize: 1 } });
    const readme = textOf(zip, 'flow-README.txt');
    expect(readme).not.toContain('not georeferenced');
    expect(readme).not.toContain('(0, 0) origin');
    expect(readme).toContain('the .prj carries the source CRS definition');
    expect(textOf(zip, 'flow.prj')).toBe(wktForEpsg(32610));
  });

  it('builds the .prj from the EPSG code when the source has no WKT', () => {
    const opts = { basename: 'flow', crsName: 'EPSG:32610',
      worldOrigin: { x: 600000, y: 4000000 }, gridFrame: { originH1: 0, originH2: 0, cellSize: 1 } };
    const zip = buildFlowPulsePackage(runOf(), opts);
    expect(textOf(zip, 'flow.prj')).toBe(wktForEpsg(32610));
    expect(textOf(zip, 'flow-accumulation.prj')).toBe(wktForEpsg(32610));
    expect(textOf(zip, 'flow-README.txt')).toContain('flow.prj');
    expect(extractEntry(buildFlowPulsePackage(runOf(), { ...opts, worldOrigin: null }), 'flow.prj')).toBeNull();
  });

  it('writes no .prj from a code whose unit the scan contradicts, and says why', () => {
    const opts = { basename: 'flow', crsName: 'EPSG:2229',
      worldOrigin: { x: 6500000, y: 1900000 }, gridFrame: { originH1: 0, originH2: 0, cellSize: 1 } };
    const zip = buildFlowPulsePackage(runOf(), { ...opts, linearUnit: 'unknown' });
    expect(extractEntry(zip, 'flow.prj')).toBeNull();
    expect(extractEntry(zip, 'flow-accumulation.prj')).toBeNull();
    expect(textOf(zip, 'flow-README.txt')).toContain('.prj           not written. EPSG:2229 is defined in US survey feet, but the source does not confirm that unit');
    const agreed = buildFlowPulsePackage(runOf(), { ...opts, linearUnit: 'us-survey-foot' });
    expect(textOf(agreed, 'flow.prj')).toBe(wktForEpsg(2229));
    expect(textOf(agreed, 'flow-README.txt')).not.toContain('not written. EPSG');
  });

  it('keeps the .prj when the export is placed, and states the raster cell size in CRS units', () => {
    const wkt = 'PROJCS["NAD83(2011) / UTM zone 13N",...]';
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow', crsName: 'UTM zone 13N', wkt,
      worldOrigin: { x: 400123.5, y: 3600456.25 }, gridFrame: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    expect(textOf(zip, 'flow.prj')).toBe(wkt);
    expect(textOf(zip, 'flow-README.txt')).toContain('Raster cell size   1 (CRS units, as written in the .asc files)');
  });

  it('states the raster cell size in local metres when not placed', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow' }), 'flow-README.txt');
    expect(readme).toContain('Raster cell size   1 m (local metres, as written in the .asc files)');
  });

  it('writes a local (0, 0) origin and no .prj when no world origin/CRS is supplied', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow' });
    const asc = textOf(zip, 'flow-accumulation.asc');
    expect(asc).toMatch(/xllcorner 0\n/);
    expect(asc).toMatch(/yllcorner 0\n/);
    expect(extractEntry(zip, 'flow.prj')).toBeNull();
  });

  it('writes a .prj sidecar with the supplied WKT when the CRS resolves', () => {
    const wkt = 'PROJCS["NAD83(2011) / UTM zone 13N",...]';
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow',
      worldOrigin: { x: 400123.5, y: 3600456.25 },
      gridFrame: { originH1: 0, originH2: 0, cellSize: 1 },
      wkt,
    });
    expect(textOf(zip, 'flow.prj')).toBe(wkt);
    expect(textOf(zip, 'flow-README.txt')).toContain('flow.prj');
  });

  // Every fill-depth/elevation figure in the summary/depression CSVs is a
  // raw number with no unit; the README must state which unit applies,
  // failing closed when the caller has not resolved one.
  it('states the vertical unit is unresolved, fail-closed, with no caller-supplied unit', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow' }), 'flow-README.txt');
    expect(readme).toMatch(/Vertical unit\s+unresolved.*source units/);
  });

  it('describes the processing manifest as a self-consistency check, not tamper-evidence', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow' }), 'flow-README.txt');
    expect(readme).toContain('hash-chained (a self-consistency check, not a signature)');
    expect(readme).not.toContain('tamper-evident processing steps');
  });

  it('states the resolved vertical unit when the caller supplies one', () => {
    const readme = textOf(
      buildFlowPulsePackage(runOf(), { basename: 'flow', verticalUnitLabel: 'm' }),
      'flow-README.txt',
    );
    expect(readme).toMatch(/Vertical unit\s+m\n/);
  });

  it('every listed file hashes to what SHA256SUMS.txt records', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow' });
    const manifest = textOf(zip, 'SHA256SUMS.txt');
    const lines = manifest.trim().split('\n').filter((l) => l.length > 0);
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) {
      const [hash, name] = line.split(/\s+\*?/);
      const bytes = extractEntry(zip, name);
      expect(bytes, name).not.toBeNull();
      // Recompute independently rather than trust the manifest's own claim.
      expect(sha256Hex(bytes as Uint8Array)).toBe(hash);
    }
  });

  it('binds a passport that verifies over the accumulation raster it names', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow' });
    const passport = jsonOf(zip, 'flow-scientific-artifact-passport.json') as Parameters<typeof verifyScientificArtifactPassport>[0];
    const accumulationBytes = extractEntry(zip, 'flow-accumulation.asc')!;
    expect(verifyScientificArtifactPassport(passport, { artifactBytes: accumulationBytes })).toBe('VERIFIED');
  });

  it('counts sinks on the raw terrain in the README and summary of a conditioned run', () => {
    const zip = buildFlowPulsePackage(runOf({ conditioning: 'priority-flood' }), { basename: 'flow' });
    expect(textOf(zip, 'flow-README.txt')).toContain('Sinks on raw terrain   1');
    expect(textOf(zip, 'flow-summary.csv')).toContain('\nsinkCount,1\n');
  });

  it('gives the largest raw candidate as one cell in the summary, as the inventory lists it', () => {
    const zip = buildFlowPulsePackage(runOf({ conditioning: 'raw' }), { basename: 'flow' });
    const summary = textOf(zip, 'flow-summary.csv');
    expect(summary).toContain('\ndepressionCount,1\n');
    expect(summary).toContain('\nlargestDepressionCells,1\n');
    expect(summary).toContain('\nlargestDepressionAreaM2,1\n');
  });

  it('states in the passport the vertical datum the README names, or unknown without one', () => {
    const crsOrigin = { source: 'las-vlr', name: 'NAD83(2011) / UTM zone 17N', epsg: 'EPSG:6346', verticalDatum: 'EPSG:5703', verticalSource: 'las-vlr' };
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', sourceInterpretation: { ...sourceInterpretationOf(undefined, undefined), crsOrigin } });
    expect(textOf(zip, 'flow-README.txt')).toContain('vertical datum NAVD88 (EPSG:5703)');
    const passport = jsonOf(zip, 'flow-scientific-artifact-passport.json') as { analysis: { crs: { verticalDatum: string } } };
    expect(passport.analysis.crs.verticalDatum).toBe('NAVD88 (EPSG:5703)');
    expect(verifyScientificArtifactPassport(passport as never, { artifactBytes: extractEntry(zip, 'flow-accumulation.asc')! })).toBe('VERIFIED');
    const bare = jsonOf(buildFlowPulsePackage(runOf(), { basename: 'flow' }), 'flow-scientific-artifact-passport.json') as { analysis: { crs: { verticalDatum: string } } };
    expect(bare.analysis.crs.verticalDatum).toBe('unknown');
  });

  it('writes a processing manifest that verifies intact', () => {
    const zip = buildFlowPulsePackage(runOf({ conditioning: 'priority-flood' }), { basename: 'flow' });
    const manifest = jsonOf(zip, 'flow-processing-manifest.json') as Parameters<typeof verifyProcessingManifest>[0];
    expect(verifyProcessingManifest(manifest).ok).toBe(true);
  });
});

/** Re-run `bowlDtm()` under a `.olv-field-sim.json` config's own parameters. */
function reRunFromConfig(config: Record<string, unknown>, withheldExcluded: boolean | null) {
  return runFlowPulse(bowlDtm(), projected, {
    conditioning: config.conditioning as FlowPulseParams['conditioning'],
    routing: config.routing as FlowPulseParams['routing'],
    interpolated: config.interpolated as FlowPulseParams['interpolated'],
    fillEpsilon: config.fillEpsilon as number,
    fillNoData: config.fillNoData as FlowPulseParams['fillNoData'],
    maxCells: config.maxCells as number,
    withheldExcluded,
  }, identity);
}

describe('the config reproduces the field digest', () => {
  it('re-running the exported config over the same terrain gives the same fieldDigest (raw)', () => {
    const original = runOf({ conditioning: 'raw' });
    const zip = buildFlowPulsePackage(original, { basename: 'flow' });
    const config = jsonOf<Record<string, unknown>>(zip, 'flow.olv-field-sim.json');

    expect(config.kind).toBe('terrain-flow');
    const reRun = reRunFromConfig(config, original.basis.withheldExcluded);
    expect(reRun.ok).toBe(true);
    if (!reRun.ok) return;
    expect(reRun.record.result.fieldDigest).toBe(original.record.result.fieldDigest);
  });

  it('reproduces the field digest for a conditioned run too', () => {
    const original = runOf({ conditioning: 'priority-flood', fillEpsilon: 0.01 });
    const config = buildFlowPulseConfig(original);
    const reRun = reRunFromConfig(config, original.basis.withheldExcluded);
    expect(reRun.ok).toBe(true);
    if (!reRun.ok) return;
    expect(reRun.record.result.fieldDigest).toBe(original.record.result.fieldDigest);
  });

  it('a config that changes the fieldDigest is a real finding, not silently swallowed', () => {
    const raw = runOf({ conditioning: 'raw' });
    const flooded = runOf({ conditioning: 'priority-flood' });
    expect(raw.record.result.fieldDigest).not.toBe(flooded.record.result.fieldDigest);
  });
});

describe('the README never crosses into forbidden hydraulic language', () => {
  it('states SIMULATED and only ever disclaims flood/runoff/discharge, never claims them', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow' });
    const readme = textOf(zip, 'flow-README.txt');
    expect(readme).toMatch(/SIMULATED/);
    // The honest negation must be present...
    expect(readme).toMatch(/not rainfall,?\s*\n?\s*runoff, infiltration or flood modelling/i);
    expect(readme).toMatch(/accumulation counts cells, not water/i);
    // ...and the words that make it dangerous, "flood"/"discharge"/"runoff", must
    // never appear on their own as a positive claim — every SENTENCE carrying one
    // (line breaks collapsed first, so a sentence wrapped across lines is not
    // split apart) is a "not"/"never"/"no" sentence.
    const flat = readme.replace(/\s+/g, ' ');
    const sentences = flat.split(/(?<=[.!?])\s+/);
    const dangerous = /\b(flood|discharge|runoff)\b/i;
    for (const sentence of sentences) {
      if (dangerous.test(sentence)) {
        expect(sentence.toLowerCase(), sentence).toMatch(/\b(not|never|no)\b/);
      }
    }
  });

  it('names every limitation the run carried, verbatim', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const zip = buildFlowPulsePackage(result, { basename: 'flow' });
    const readme = textOf(zip, 'flow-README.txt');
    for (const l of result.limitations) expect(readme).toContain(l);
  });
});

describe('outlet elevations match the Lab readout', () => {
  const depressionRows = (zip: Uint8Array) => textOf(zip, 'flow-sinks-depressions.csv').trim().split('\n');

  it('adds the recentring origin back when the caller knows it', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const local = result.depressions.depressions[0]!.outletElevation!;
    const zip = buildFlowPulsePackage(result, { basename: 'flow', elevationOrigin: 1000 });
    const [header, first] = depressionRows(zip);
    expect(header!.split(',')[4]).toBe('outletElevation');
    expect(Number(first!.split(',')[4])).toBe(local + 1000);
    expect(textOf(zip, 'flow-summary.csv')).toContain(`largestDepressionOutletElevation,${local + 1000}`);
    expect(textOf(zip, 'flow-README.txt')).toContain('the same figure the Lab readout shows');
  });

  it('names the column Local and states the frame when the origin is unknown', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const local = result.depressions.depressions[0]!.outletElevation!;
    const zip = buildFlowPulsePackage(result, { basename: 'flow' });
    const [header, first] = depressionRows(zip);
    expect(header!.split(',')[4]).toBe('outletElevationLocal');
    expect(Number(first!.split(',')[4])).toBe(local);
    expect(textOf(zip, 'flow-summary.csv')).toContain('largestDepressionOutletElevationLocal,');
    expect(textOf(zip, 'flow-README.txt')).toContain('load-time recentred frame');
  });
});

describe('the README states an unusable terrain run', () => {
  it('names the verdict and the interpolated share', () => {
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow', terrainCaveat: { verdict: 'Blocked', interpolatedPercent: 99 },
    });
    const readme = textOf(zip, 'flow-README.txt');
    expect(readme).toContain('TERRAIN RUN NOT USABLE: read this result as illustration only.');
    expect(readme).toContain('Terrain verdict  Blocked');
    expect(readme).toContain('99% of the ground surface is interpolated, not measured');
  });

  it('names the partial basis, not the interpolated share, as the cause on a sampled run', () => {
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow', terrainCaveat: { verdict: 'Preview', interpolatedPercent: 2, partialBasis: true, heldByBasis: true },
    });
    const readme = textOf(zip, 'flow-README.txt');
    expect(readme).toContain('  Cause            only part of the scan was analysed');
    expect(readme).toContain('Terrain verdict    Preview, only part of the scan was analysed; 2% of the ground surface is interpolated, not measured');
    expect(readme).not.toContain('Preview (2% of the ground surface');
  });

  it('keeps the surface grade as the reason on a Blocked run that read part of the scan', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), {
      basename: 'flow', terrainCaveat: flowTerrainCaveat({ readiness: 'blocked', interpolatedOfSurfaceRatio: 0.99 }, true)!,
    }), 'flow-README.txt');
    expect(readme).not.toContain('Cause');
    expect(readme).not.toContain('Blocked, only part');
    expect(readme).toContain('  Coverage         only part of the scan was analysed');
    expect(readme).toContain('Terrain verdict    Blocked (99% of the ground surface is interpolated, not measured); also, only part of the scan was analysed');
  });

  it('keeps the surface grade as the reason on a Preview surface that read part of the scan', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), {
      basename: 'flow', terrainCaveat: flowTerrainCaveat({ readiness: 'previewOnly', interpolatedOfSurfaceRatio: 0.4 }, true)!,
    }), 'flow-README.txt');
    expect(readme).not.toContain('Cause');
    expect(readme).not.toContain('Preview, only part');
    expect(readme).toContain('Terrain verdict    Preview (40% of the ground surface is interpolated, not measured); also, only part of the scan was analysed');
  });

  it('carries no banner for a usable surface', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow' }), 'flow-README.txt');
    expect(readme).not.toContain('NOT USABLE');
  });
});

describe('README figures are rounded', () => {
  it('prints cell size to 3 decimals and contributing area to 1', () => {
    const scale = { ...projected, unitToMetres: 0.1 + 0.2 };
    const r = runFlowPulse(bowlDtm(), scale, params(), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const readme = textOf(buildFlowPulsePackage(r, { basename: 'flow' }), 'flow-README.txt');
    expect(readme).not.toMatch(/\d\.\d{4,}/);
    expect(readme).toMatch(/Cell size\s+0\.3 m/);
  });
});

/** A dome: every border cell is level and drains off the grid, so no drainage enters from the survey edge. */
const domeDtm = () => dtmOf([
  [0, 0, 0, 0, 0],
  [0, 1, 1, 1, 0],
  [0, 1, 2, 1, 0],
  [0, 1, 1, 1, 0],
  [0, 0, 0, 0, 0],
]);

describe('the largest contributing area carries its lower bound', () => {
  const areaLine = (zip: Uint8Array) => textOf(zip, 'flow-README.txt').split('\n').find((l) => l.includes('Largest contributing area'));
  const summaryRow = (zip: Uint8Array, key: string) => textOf(zip, 'flow-summary.csv').split('\n').find((l) => l.startsWith(`${key},`));

  it('reads "at least" in the README and true in summary.csv when the largest drainage reaches the survey edge', () => {
    // The bowl's rim drains inward, so ground outside the survey may also drain to its outlet.
    const zip = buildFlowPulsePackage(runOf({ conditioning: 'priority-flood' }), { basename: 'flow' });
    expect(areaLine(zip)).toBe('  Largest contributing area   at least 25 m2 (reaches the survey edge)');
    expect(summaryRow(zip, 'maxContributingAreaM2')).toBe('maxContributingAreaM2,25');
    expect(summaryRow(zip, 'maxContributingAreaIsLowerBound')).toBe('maxContributingAreaIsLowerBound,true');
  });

  it('keeps the figure plain and writes false when the largest drainage stays inside the survey', () => {
    const r = runFlowPulse(domeDtm(), projected, params(), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const zip = buildFlowPulsePackage(r, { basename: 'flow' });
    expect(areaLine(zip)).toBe('  Largest contributing area   3 m2');
    expect(summaryRow(zip, 'maxContributingAreaIsLowerBound')).toBe('maxContributingAreaIsLowerBound,false');
  });

  it('lists the edge-contamination step in the manifest of a package with no path or catchment', () => {
    const r = runFlowPulse(domeDtm(), projected, params(), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const zip = buildFlowPulsePackage(r, { basename: 'flow' });
    expect(textOf(zip, 'flow-processing-manifest.json')).toContain('olv.simulation.terrain-flow.edge-contamination@1');
  });

  it('leaves the bound empty when the area is withheld', () => {
    const r = runFlowPulse(bowlDtm(), { ...projected, resolved: false }, params(), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const zip = buildFlowPulsePackage(r, { basename: 'flow' });
    expect(areaLine(zip)).toBe('  Largest contributing area   withheld (horizontal scale unresolved)');
    expect(summaryRow(zip, 'maxContributingAreaM2')).toBe('maxContributingAreaM2,');
    expect(summaryRow(zip, 'maxContributingAreaIsLowerBound')).toBe('maxContributingAreaIsLowerBound,');
  });
});

describe('the exported rasters and path sit at their true place', () => {
  // Hand check: world origin (500000, 4000000), DTM corner offset (-120, -80),
  // 1 m cells. The true lower-left corner is (499880, 3999920).
  const georef = {
    basename: 'flow',
    worldOrigin: { x: 500000, y: 4000000 },
    gridFrame: { originH1: -120, originH2: -80, cellSize: 1 },
  } as const;
  const header = (zip: Uint8Array, name: string, key: string): number => {
    const line = textOf(zip, name).split('\n').find((l) => l.toLowerCase().startsWith(key))!;
    return Number(line.trim().split(/\s+/)[1]);
  };

  it('adds the DTM corner offset to every raster corner', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const zip = buildFlowPulsePackage(result, {
      ...georef,
      catchment: { mask: catchmentFrom(result, 12), outletCell: 12 },
    });
    for (const name of ['flow-accumulation.asc', 'flow-direction.asc', 'flow-catchment.asc']) {
      expect(header(zip, name, 'xllcorner'), name).toBe(499880);
      expect(header(zip, name, 'yllcorner'), name).toBe(3999920);
    }
  });

  it('writes path vertices at cell centres', () => {
    const result = runOf();
    const zip = buildFlowPulsePackage(result, { ...georef, path: { cells: Int32Array.from([1 * 5 + 3]) } });
    const geojson = jsonOf<{ coordinateFrame: string; features: { geometry: { coordinates: number[][] } }[] }>(zip, 'flow-flow-path.geojson');
    // Cell (col 3, row 1): east 499880 + 3.5, north 3999920 + 1.5.
    expect(geojson.features[0]!.geometry.coordinates[0]).toEqual([499883.5, 3999921.5]);
    expect(geojson.coordinateFrame).toBe('scan-source-coordinates');
  });

  it('places a Y-up scene the same way: H2 is north, and the overlay alone negates it', async () => {
    const { flowOverlayFrame } = await import('../src/render/flowOverlayGeometry');
    const frame = flowOverlayFrame('y', -120, -80, 1);
    // The overlay puts north on scene -Z; the export keeps H2 as north.
    expect(frame.negateNorthing).toBe(true);
    expect(frame.originH1).toBe(-120);
    expect(frame.originH2).toBe(-80);
    const zip = buildFlowPulsePackage(runOf(), { ...georef, path: { cells: Int32Array.from([0]) } });
    const geojson = jsonOf<{ features: { geometry: { coordinates: number[][] } }[] }>(zip, 'flow-flow-path.geojson');
    expect(geojson.features[0]!.geometry.coordinates[0]).toEqual([499880.5, 3999920.5]);
    expect(header(zip, 'flow-accumulation.asc', 'yllcorner')).toBe(3999920);
  });
});

describe('outlet elevations with an unresolved vertical unit', () => {
  it('keeps the Local columns, since the Lab readout shows no elevation', () => {
    const result = runOf({ conditioning: 'priority-flood' });
    const local = result.depressions.depressions[0]!.outletElevation!;
    const zip = buildFlowPulsePackage(result, { basename: 'flow', elevationOrigin: 1000, verticalResolved: false });
    const [head, first] = textOf(zip, 'flow-sinks-depressions.csv').trim().split('\n');
    expect(head!.split(',')[4]).toBe('outletElevationLocal');
    expect(Number(first!.split(',')[4])).toBe(local);
    expect(textOf(zip, 'flow-README.txt')).not.toContain('the same figure the Lab readout shows');
  });
});

describe('the path frame uses the Terrain Access names', () => {
  const frameOf = (zip: Uint8Array) => jsonOf<{ coordinateFrame: string }>(zip, 'flow-flow-path.geojson').coordinateFrame;
  const path = { cells: Int32Array.from([0]) };
  const gridFrame = { originH1: -120, originH2: -80, cellSize: 1 };

  it('scan-crs with a world origin and a resolved CRS', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', path, gridFrame, worldOrigin: { x: 1, y: 2 }, crsName: 'EPSG:6342', wkt: 'PROJCS["x"]' });
    expect(frameOf(zip)).toBe('scan-crs');
    expect(textOf(zip, 'flow-README.txt')).toContain('coordinateFrame scan-crs');
  });

  it('scan-source-coordinates with a world origin and no CRS', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', path, gridFrame, worldOrigin: { x: 1, y: 2 } });
    expect(frameOf(zip)).toBe('scan-source-coordinates');
  });

  it('local-planar-metres with no world origin, from the (0, 0) corner in metres', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', path, gridFrame });
    expect(frameOf(zip)).toBe('local-planar-metres');
    const g = jsonOf<{ features: { geometry: { coordinates: number[][] } }[] }>(zip, 'flow-flow-path.geojson');
    expect(g.features[0]!.geometry.coordinates[0]).toEqual([0.5, 0.5]);
  });
});

describe('labels never claim more placement than the export applied', () => {
  const path = { cells: Int32Array.from([0]) };
  const frameOf = (zip: Uint8Array) => jsonOf<{ coordinateFrame: string }>(zip, 'flow-flow-path.geojson').coordinateFrame;

  it('a world origin without the raster frame stays local-planar-metres at (0, 0)', () => {
    const zip = buildFlowPulsePackage(runOf(), { basename: 'flow', path, worldOrigin: { x: 500000, y: 4000000 }, crsName: 'EPSG:6342' });
    expect(frameOf(zip)).toBe('local-planar-metres');
    expect(textOf(zip, 'flow-accumulation.asc')).toMatch(/xllcorner 0\b/);
    expect(textOf(zip, 'flow-accumulation.asc')).toMatch(/yllcorner 0\b/);
  });

  it('a WKT without a resolved CRS name reads scan-source-coordinates, as Terrain Access does', () => {
    const zip = buildFlowPulsePackage(runOf(), {
      basename: 'flow', path, worldOrigin: { x: 1, y: 2 }, wkt: 'PROJCS["x"]',
      gridFrame: { originH1: 0, originH2: 0, cellSize: 1 },
    });
    expect(frameOf(zip)).toBe('scan-source-coordinates');
  });

  it('states the raster cell size in source units when no CRS resolved, CRS units when one did', () => {
    const gridFrame = { originH1: 0, originH2: 0, cellSize: 1 };
    const bare = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow', worldOrigin: { x: 1, y: 2 }, gridFrame }), 'flow-README.txt');
    expect(bare).toContain('(source units, as written in the .asc files)');
    const crs = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow', worldOrigin: { x: 1, y: 2 }, gridFrame, crsName: 'EPSG:6342' }), 'flow-README.txt');
    expect(crs).toContain('(CRS units, as written in the .asc files)');
  });
});

describe('the README CRS line', () => {
  it('says the CRS is not applied when the export is not placed', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), { basename: 'flow', worldOrigin: { x: 1, y: 2 }, crsName: 'EPSG:6342' }), 'flow-README.txt');
    expect(readme).toContain('CRS            EPSG:6342 (not applied: rasters are in local metres from (0, 0))');
  });

  it('names the CRS plainly when the export is placed', () => {
    const readme = textOf(buildFlowPulsePackage(runOf(), {
      basename: 'flow', worldOrigin: { x: 1, y: 2 }, crsName: 'EPSG:6342',
      gridFrame: { originH1: 0, originH2: 0, cellSize: 1 },
    }), 'flow-README.txt');
    expect(readme).toMatch(/CRS {12}EPSG:6342\n/);
  });
});

describe('the direction legend names where each code points', () => {
  // Grid row 0 is the southern row and the .asc rasters list the northern row
  // first, so a code that moves to row + 1 points north.
  const planeFalling = (east: number, north: number) => dtmOf(
    Array.from({ length: 5 }, (_, row) => Array.from({ length: 5 }, (_, col) => -(east * col + north * row))),
  );
  const legendOf = (readme: string): Map<number, string> => {
    const line = readme.split('\n').find((l) => l.includes('Direction legend'))!;
    return new Map([...line.matchAll(/(-?\d)=([NSEW]{1,2})\b/g)].map((m) => [Number(m[1]), m[2]!]));
  };
  const compass: readonly [string, number, number][] = [
    ['E', 1, 0], ['NE', 1, 1], ['N', 0, 1], ['NW', -1, 1],
    ['W', -1, 0], ['SW', -1, -1], ['S', 0, -1], ['SE', 1, -1],
  ];

  it.each(compass)('a plane falling %s reads as that direction in the README', (name, east, north) => {
    const r = runFlowPulse(planeFalling(east, north), projected, params({ conditioning: 'raw' }), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const code = r.routed.direction[2 * 5 + 2]!;
    const zip = buildFlowPulsePackage(r, { basename: 'flow' });
    expect(legendOf(textOf(zip, 'flow-README.txt')).get(code)).toBe(name);
  });

  it('a plane falling north accumulates toward the top line of the .asc', () => {
    const r = runFlowPulse(planeFalling(0, 1), projected, params({ conditioning: 'raw' }), identity);
    if (!r.ok) throw new Error(`fixture run refused: ${r.code}`);
    const body = textOf(buildFlowPulsePackage(r, { basename: 'flow' }), 'flow-accumulation.asc')
      .trim().split('\n').slice(6).map((l) => l.trim().split(/\s+/).map(Number));
    expect(body[0]![2]).toBe(5);
    expect(body[4]![2]).toBe(1);
  });
});
