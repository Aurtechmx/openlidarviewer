/** A reopened Flow Pulse run starts its conditioning control on the run's own setting. */
import { describe, it, expect, beforeAll } from 'vitest';
import { installRecordingDom } from './helpers/recordingDom';

beforeAll(installRecordingDom);

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');

const runWith = (conditioning: string) =>
  ({ ok: true, record: { parameters: { conditioning } } }) as unknown as Parameters<typeof lab.startingConditioning>[0];

describe('startingConditioning', () => {
  it('keeps Raw terrain for a reused raw run', () => {
    expect(lab.startingConditioning(runWith('raw'))).toBe('raw');
  });
  it('keeps Priority-Flood for a reused filled run', () => {
    expect(lab.startingConditioning(runWith('priority-flood'))).toBe('priority-flood');
  });
  it('uses the default when nothing is reused or the run was refused', () => {
    expect(lab.startingConditioning(null)).toBe('priority-flood');
    expect(lab.startingConditioning({ ok: false, code: 'NO_DTM', reason: '' } as never)).toBe('priority-flood');
  });
});
