import { describe, expect, it } from 'vitest';
import { checkFieldSimulationMessage } from '../src/app/fieldSimulation/fieldSimulationJobs';

const dtm = { cols: 4, rows: 3, z: new Float32Array(12) };
const route = (startIndex: unknown, endIndex: unknown) => ({ jobId: 7, job: { kind: 'terrain-access-route', dtm, startIndex, endIndex } });

describe('the field simulation worker checks each message before running it', () => {
  it('passes a well-formed job through with plain-number sizes and indices', () => {
    const r = checkFieldSimulationMessage(route(0, 11));
    expect('refused' in r).toBe(false);
    if ('refused' in r) return;
    expect(r.jobId).toBe(7);
    expect(r.job.dtm.cols).toBe(4);
    expect(r.job.kind === 'terrain-access-route' && [r.job.startIndex, r.job.endIndex]).toEqual([0, 11]);
  });

  it('refuses route ends outside the grid, fractional or not numbers', () => {
    for (const [s, e] of [[-1, 3], [0, 12], [0.5, 3], ['1', 3], [0, '__proto__']]) {
      expect(checkFieldSimulationMessage(route(s, e))).toHaveProperty('refused');
    }
  });

  it('refuses an unknown kind, a missing grid and a grid size that is not a whole number', () => {
    expect(checkFieldSimulationMessage({ jobId: 1, job: { kind: 'other', dtm } })).toHaveProperty('refused');
    expect(checkFieldSimulationMessage({ jobId: 1, job: { kind: 'flow-pulse' } })).toHaveProperty('refused');
    expect(checkFieldSimulationMessage({ jobId: 1, job: { kind: 'flow-pulse', dtm: { ...dtm, cols: '4' } } })).toHaveProperty('refused');
    expect(checkFieldSimulationMessage({ jobId: 1, job: { kind: 'flow-pulse', dtm: { ...dtm, rows: 0 } } })).toHaveProperty('refused');
    expect(checkFieldSimulationMessage({ job: { kind: 'flow-pulse', dtm } })).toHaveProperty('refused');
    expect(checkFieldSimulationMessage(null)).toHaveProperty('refused');
  });

  it('keeps the rest of a flow job as sent', () => {
    const job = { kind: 'flow-pulse', dtm, params: { a: 1 }, verticalUnitLabel: 'm' };
    const r = checkFieldSimulationMessage({ jobId: 2, job });
    expect('refused' in r).toBe(false);
    if (!('refused' in r)) expect(r.job).toMatchObject({ kind: 'flow-pulse', params: { a: 1 }, verticalUnitLabel: 'm' });
  });
});

describe('the checked job keeps every grid field', () => {
  it('copies each field the sender set and adds none the sender left out', () => {
    const full = {
      z: new Float32Array(12), confidence: new Float32Array(12), coverage: new Uint8Array(12), counts: new Uint32Array(12),
      interpDistanceCells: new Float32Array(12), cols: 4, rows: 3, cellSizeM: 1, originH1: 10, originH2: 20,
      crs: 'EPSG:32614', verticalDatum: null, coverageMode: 'full', sourcePointCount: 100, analyzedPointCount: 90,
      meanConfidence: 50, warnings: ['w'], horizontalEpsg: 32614, cellMetresXY: { x: 1, y: 1 },
    };
    const r = checkFieldSimulationMessage({ jobId: 3, job: { kind: 'terrain-access-preview', dtm: full, scale: {}, profile: {}, params: {} } });
    expect('refused' in r).toBe(false);
    if ('refused' in r) return;
    expect(Object.keys(r.job.dtm).sort()).toEqual(Object.keys(full).sort());
    expect(r.job.dtm.z).toBe(full.z);
    expect(r.job.dtm.warnings).toBe(full.warnings);
    expect('fill' in r.job.dtm).toBe(false);
  });
});
