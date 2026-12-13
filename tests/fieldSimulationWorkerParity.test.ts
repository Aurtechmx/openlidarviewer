/**
 * fieldSimulationWorkerParity.test.ts: a Flow Pulse or Terrain Access job
 * gives the same bytes through the worker's handler as the kernel called
 * directly. The request and the reply each pass through `structuredClone`
 * (the reply with its transfer list), which is what `postMessage` does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  handleFieldSimulationJob, packStrings, terrainAccessPreviewOf, terrainAccessResultOf, unpackStrings,
  type FieldSimulationJob, type FieldSimulationJobState, type FieldSimulationReply, type FlowPulseJob,
  type TerrainAccessPreviewJob, type TerrainAccessRouteJob,
} from '../src/app/fieldSimulation/fieldSimulationJobs';
import { FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowConditioning } from '../src/simulation/flowPulse/flowPulseRunner';
import { runTerrainAccess, TERRAIN_ACCESS_DEFAULTS } from '../src/simulation/terrainAccess/terrainAccessRunner';
import { prepareTerrainAccessPreview } from '../src/simulation/terrainAccess/terrainAccessPreview';
import {
  TERRAIN_ACCESS_INPUT_DIGEST_SCHEME, terrainAccessSimulationInputDigest,
} from '../src/simulation/terrainAccess/terrainAccessInputDigest';
import { resolveEvidenceGapPolicy, type TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import { dtmProductDigest } from '../src/science/dtmProductDigest';
import { buildFlowPulseExport } from '../src/ui/fieldSimulation/flowPulseLab';
import { buildTerrainAccessExport } from '../src/ui/fieldSimulation/terrainAccessLab';
import { buildFlowPulsePackage } from '../src/export/flowPulsePackage';
import { buildTerrainAccessPackage } from '../src/export/terrainAccessPackage';
import { sha256Hex } from '../src/terrain/export/sha256';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'validation', 'field-simulation', 'fixtures');
const SCALE = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true } as const;
const FACTS = { layerId: 'layer-a', filename: 'site.laz', build: 'test-build', id: 'run-1', generatedAt: '2026-01-01T00:00:00.000Z' };

interface Fixture { readonly name: string; readonly cellMetresX: number; readonly z: readonly (readonly (number | null)[])[] }
const FIXTURES = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
  .map((f) => ({ ...(JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Fixture), name: f.replace('.json', '') }));

function dtmOf(f: Fixture): DtmGrid {
  const h = f.z.length, w = f.z[0].length, n = w * h;
  const z = new Float32Array(n);
  const coverage = new Uint8Array(n);
  const confidence = new Float32Array(n);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const v = f.z[r][c];
    if (v === null) continue;
    z[r * w + c] = v; coverage[r * w + c] = 2; confidence[r * w + c] = 100;
  }
  return {
    z, coverage, confidence, counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols: w, rows: h, cellSizeM: f.cellMetresX, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n, analyzedPointCount: n,
    withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

// A package stamps the time it was built, so the clock stands still here.
beforeAll(() => { vi.useFakeTimers({ now: new Date('2026-01-02T00:00:00.000Z') }); });
afterAll(() => { vi.useRealTimers(); });

/** The job as a worker receives it and the reply as the page receives it. */
function throughWorker(job: FieldSimulationJob, state: FieldSimulationJobState): FieldSimulationReply {
  const { reply, transfer } = handleFieldSimulationJob(structuredClone(job), state);
  return structuredClone(reply, { transfer });
}

/** Every typed array reachable from `value`, as path and bytes. */
function bytesOf(value: unknown, path = '', out = new Map<string, string>()): Map<string, string> {
  if (value === null || typeof value !== 'object') return out;
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    out.set(path, `${value.constructor.name}:${sha256Hex(view)}`);
    return out;
  }
  for (const [k, v] of Object.entries(value)) bytesOf(v, `${path}/${k}`, out);
  return out;
}

function expectSame(viaWorker: unknown, direct: unknown): void {
  expect(viaWorker).toStrictEqual(direct);
  expect([...bytesOf(viaWorker)]).toEqual([...bytesOf(direct)]);
}

describe('Flow Pulse through the worker handler', () => {
  for (const fixture of FIXTURES) {
    for (const conditioning of ['raw', 'priority-flood'] as FlowConditioning[]) {
      it(`${fixture.name}, ${conditioning}: same result, record and package`, () => {
        const params = { ...FLOW_PULSE_DEFAULTS, conditioning };
        const dtm = dtmOf(fixture);
        const direct = runFlowPulse(dtm, SCALE, params, {
          ...FACTS, sourceDigest: null, analysisInputDigest: dtmProductDigest(dtm), terrainCoreDigest: 'core',
          processingManifestHead: null,
        }, 'm', 1);
        const job: FlowPulseJob = {
          kind: 'flow-pulse', dtm: dtmOf(fixture), scale: SCALE, params,
          identity: { ...FACTS, terrainCoreDigest: 'core' }, verticalUnitLabel: 'm', verticalToMetres: 1,
        };
        const reply = throughWorker(job, { preview: null });
        if (reply.kind !== 'flow-pulse') throw new Error('wrong reply');
        expect(direct.ok).toBe(true);
        expectSame(reply.outcome, direct);
        // The page's surface is copied to the worker, never given away.
        expect(job.dtm.z.byteLength).toBe(dtm.z.byteLength);
        const pack = (o: typeof direct) => {
          const out = buildFlowPulseExport(o, false, null, null, 'site', 'layer-a', buildFlowPulsePackage);
          if (!out.ok) throw new Error(out.reason);
          return sha256Hex(out.bytes);
        };
        expect(pack(reply.outcome)).toBe(pack(direct));
      });
    }
  }

  it('a refusal crosses as the same refusal', () => {
    const dtm = dtmOf(FIXTURES[0]);
    const params = { ...FLOW_PULSE_DEFAULTS, maxCells: 1 };
    const direct = runFlowPulse(dtm, SCALE, params, { ...FACTS, sourceDigest: null, analysisInputDigest: '', processingManifestHead: null });
    const reply = throughWorker({
      kind: 'flow-pulse', dtm, scale: SCALE, params, identity: { ...FACTS, terrainCoreDigest: null },
      verticalUnitLabel: 'units', verticalToMetres: null,
    }, { preview: null });
    expect(direct.ok).toBe(false);
    expect(reply).toStrictEqual({ kind: 'flow-pulse', outcome: direct });
  });
});

const PROFILE: TerrainAccessProfile = Object.freeze({
  name: 'test', maxLongitudinalGrade: 10, maxCrossSlope: 10, maxStepHeight: 10, maxRuggedness: null,
  vehicleWidth: 0, vehicleLength: null, minimumTerrainConfidence: 0, unknownPolicy: 'block', obstacleHeightThreshold: null,
}) as TerrainAccessProfile;
const STRICT: TerrainAccessProfile = { ...PROFILE, maxLongitudinalGrade: 0.0001, maxCrossSlope: 0.0001, maxStepHeight: 0.0001 };

describe('Terrain Access through the worker handler', () => {
  for (const fixture of FIXTURES) {
    it(`${fixture.name}: same preview, route, record and package`, () => {
      const dtm = dtmOf(fixture);
      const params = { ...TERRAIN_ACCESS_DEFAULTS, dsm: null };
      const directPreview = prepareTerrainAccessPreview(dtm, SCALE, PROFILE, params);
      if (!directPreview.ok) throw new Error(directPreview.reason);
      const valid = [...directPreview.eligibility.blocked.keys()].filter((i) => directPreview.eligibility.blocked[i] === 0);
      const startIndex = valid[0], endIndex = valid[valid.length - 1];
      const identity = {
        ...FACTS, sourceDigest: null, processingManifestHead: null,
        analysisInputDigest: terrainAccessSimulationInputDigest({ dtm, scale: SCALE, dsm: null, roi: null, evidenceGapPolicy: resolveEvidenceGapPolicy(PROFILE) }),
        analysisInputDigestScheme: TERRAIN_ACCESS_INPUT_DIGEST_SCHEME, surfaceDigest: dtmProductDigest(dtm),
      };
      const direct = runTerrainAccess(dtm, SCALE, PROFILE, startIndex, endIndex, params, identity, directPreview);

      const state: FieldSimulationJobState = { preview: null };
      const previewJob: TerrainAccessPreviewJob = { kind: 'terrain-access-preview', dtm, scale: SCALE, profile: PROFILE, params };
      const previewReply = throughWorker(previewJob, state);
      if (previewReply.kind !== 'terrain-access-preview') throw new Error('wrong reply');
      const preview = terrainAccessPreviewOf(previewReply);
      expectSame(preview, directPreview);
      expect(Object.keys(preview)).toEqual(Object.keys(directPreview));
      if (!preview.ok) throw new Error('refused');
      // The worker keeps its preview whole after answering.
      expect(state.preview?.grid.z.byteLength).toBe(dtm.z.byteLength);

      const routeJob: TerrainAccessRouteJob = {
        kind: 'terrain-access-route', dtm, scale: SCALE, profile: PROFILE, startIndex, endIndex, params,
        identity: FACTS, previewDigest: preview.preparationDigest,
      };
      const pack = (o: typeof direct) => {
        const out = buildTerrainAccessExport(o, false, 'site', 'layer-a', buildTerrainAccessPackage);
        if (!out.ok) throw new Error(out.reason);
        return sha256Hex(out.bytes);
      };
      // The worker still holds the preview; a restarted worker holds none;
      // a caller with no preview gets the whole result.
      const cases: [string, FieldSimulationJobState, TerrainAccessRouteJob, typeof preview | null][] = [
        ['route', state, routeJob, preview],
        ['route', { preview: null }, routeJob, preview],
        ['full', { preview: null }, { ...routeJob, previewDigest: null }, null],
      ];
      for (const [form, s, job, held] of cases) {
        const reply = throughWorker(job, s);
        if (reply.kind !== 'terrain-access-route') throw new Error('wrong reply');
        expect(reply.form).toBe(direct.ok ? form : 'refusal');
        const result = terrainAccessResultOf(reply, held);
        expectSame(result, direct);
        expect(Object.keys(result)).toEqual(Object.keys(direct));
        if (direct.ok) expect(pack(result)).toBe(pack(direct));
      }
      expect(dtm.z.byteLength).toBeGreaterThan(0);
    });
  }

  it('refusals cross as the same refusals', () => {
    const dtm = dtmOf(FIXTURES.find((f) => f.name === 'ridge')!);
    const params = { ...TERRAIN_ACCESS_DEFAULTS, dsm: null };
    const tooLarge = { ...params, maxCells: 1 };
    const previewReply = throughWorker({ kind: 'terrain-access-preview', dtm, scale: SCALE, profile: PROFILE, params: tooLarge }, { preview: null });
    if (previewReply.kind !== 'terrain-access-preview') throw new Error('wrong reply');
    expect(terrainAccessPreviewOf(previewReply)).toStrictEqual(prepareTerrainAccessPreview(dtm, SCALE, PROFILE, tooLarge));

    const n = dtm.cols * dtm.rows;
    const direct = runTerrainAccess(dtm, SCALE, STRICT, 0, n - 1, params, { ...FACTS, sourceDigest: null, analysisInputDigest: '', processingManifestHead: null });
    expect(direct.ok).toBe(false);
    const reply = throughWorker({
      kind: 'terrain-access-route', dtm, scale: SCALE, profile: STRICT, startIndex: 0, endIndex: n - 1, params,
      identity: FACTS, previewDigest: null,
    }, { preview: null });
    if (reply.kind !== 'terrain-access-route') throw new Error('wrong reply');
    expect(terrainAccessResultOf(reply, null)).toStrictEqual(direct);
  });
});

describe('packed per-cell lists', () => {
  it('come back as the same strings and nulls', () => {
    const values = ['a', null, 'b', 'a', null];
    expect(unpackStrings(structuredClone(packStrings(values)))).toStrictEqual(values);
  });
});
