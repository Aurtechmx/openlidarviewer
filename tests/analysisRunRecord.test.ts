/** The run record: read back as written, closed to anything else, and compared without its times. */
import { describe, expect, it } from 'vitest';
import { analysisRunBytes, readAnalysisRun, scientificPart, type AnalysisRunRecord } from '../src/process/analysisRunRecord';

const hex = (c: string): string => c.repeat(64);
const record: AnalysisRunRecord = {
  format: 'olv.analysis-run', version: 1,
  software: { version: '1.2.3', commit: 'abc1234' },
  run: { jobId: 'job-1', generation: 3 },
  recipe: { sha256: hex('a'), steps: [{ op: 'repeat-area', source: 'active-copc', receipt: 'area-receipt' }, { op: 'preview-review', includeCheckpointSummary: false }] },
  inputs: [{ id: 'scan', identity: 'copc-head-root', value: 'head' }, { id: 'receipt', identity: 'sha256', value: hex('b') }],
  identityScope: 'head-and-root',
  basis: null,
  methods: [{ id: 'olv.ground.smrf', version: 1 }],
  steps: [{ op: 'repeat-area', state: 'done' }, { op: 'preview-review', state: 'waiting' }],
  stop: null,
  checks: [{ name: 'support mask', stated: 'x', repeated: 'x', same: true }],
  comparison: null,
  warnings: ['A note.'],
  artifacts: [{ id: 'support-mask', sha256: hex('c') }],
  times: { startedAt: '2026-01-02T03:04:05.678Z', elapsedMs: 12.5 },
};
const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));

describe('the run record', () => {
  it('reads back as written', () => {
    expect(readAnalysisRun(analysisRunBytes(record))).toEqual(record);
  });

  const other: ReadonlyArray<readonly [string, object]> = [
    ['another format', { format: 'olv.workflow' }],
    ['another version', { version: 2 }],
    ['a field it does not have', { note: 'x' }],
    ['a digest that is not one', { recipe: { ...record.recipe, sha256: 'abc' } }],
    ['step states of another recipe', { steps: [record.steps[0]] }],
    ['a finished run that names a stop', { stop: { state: 'failed', code: 'x', detail: 'y' } }],
    ['a stopped run that names none', { steps: [{ op: 'repeat-area', state: 'failed' }, { op: 'preview-review', state: 'not-run' }] }],
    ['a step after one that stopped', { stop: { state: 'failed', code: 'x', detail: 'y' }, steps: [{ op: 'repeat-area', state: 'failed' }, { op: 'preview-review', state: 'done' }] }],
    ['a finished run with a check that differs', { checks: [{ name: 'support mask', stated: 'x', repeated: 'y', same: false }] }],
    ['a time that is not one', { times: { startedAt: 'yesterday', elapsedMs: 1 } }],
  ];
  it.each(other)('is not read or written with %s', (_what, change) => {
    const r = { ...record, ...change };
    expect(readAnalysisRun(bytes(r))).toHaveProperty('problem');
    expect(() => analysisRunBytes(r as never)).toThrow(RangeError);
  });

  it('is the same science at another time and in another run, and not with another input', () => {
    const part = scientificPart(record);
    expect(scientificPart({ ...record, run: { jobId: 'job-2', generation: 9 }, times: { startedAt: '2027-01-02T03:04:05.678Z', elapsedMs: 1 } })).toEqual(part);
    expect(scientificPart({ ...record, artifacts: [{ id: 'support-mask', sha256: hex('d') }] })).not.toEqual(part);
    expect(part).not.toHaveProperty('times');
  });
});
