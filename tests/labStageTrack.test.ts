/**
 * labStageTrack.test.ts
 *
 * The step track a lab shows at its top (labGuide.ts `labHeader().track`): one
 * dot per stage of LAB_STAGES, moved by the same `setStage` that moves the
 * numbered list kept in Details, so the two never disagree.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { LAB_STAGES } from '../src/process/labGuideCopy';

beforeAll(installLiveFakeDom);

const fake = (n: unknown): FakeEl => n as FakeEl;
const steps = (track: FakeEl): FakeEl[] => track.findAll((e) => e.hasClass('olv-lt-step'));
const states = (track: FakeEl): string[] => steps(track).map((s) => s.dataset.state);

describe('the lab stage track', () => {
  it('has one step per stage, named as the numbered list names them', async () => {
    const { labHeader } = await import('../src/ui/labGuide');
    for (const lab of ['flow-pulse', 'terrain-access'] as const) {
      const head = labHeader(lab, 0);
      const track = fake(head.track);
      expect(steps(track).map((s) => s.find((e) => e.hasClass('olv-lt-label'))!.textContent)).toEqual([...LAB_STAGES[lab]]);
      const list = track.find((e) => e.hasClass('olv-lt-track'))!;
      expect(list.getAttribute('role')).toBe('list');
      expect(list.getAttribute('aria-label')).toBe('Stages');
      expect(list.hasClass('is-small')).toBe(true);
    }
  });

  it('follows setStage: done before the current stage, one next, the rest ahead', async () => {
    const { labHeader } = await import('../src/ui/labGuide');
    const head = labHeader('flow-pulse', 1);
    const track = fake(head.track);
    expect(states(track)).toEqual(['done', 'next', 'later', 'later']);
    head.setStage(3);
    expect(states(track)).toEqual(['done', 'done', 'done', 'next']);
    expect(steps(track).filter((s) => s.getAttribute('aria-current') === 'step')).toHaveLength(1);
    expect(track.findAll((e) => e.hasClass('olv-lt-dot') && e.hasClass('is-next'))).toHaveLength(1);
    // Every dot is decoration; the step beside it carries the state.
    expect(track.findAll((e) => e.hasClass('olv-lt-dot')).every((d) => d.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it('keeps the numbered list in step with it, text unchanged', async () => {
    const { labHeader } = await import('../src/ui/labGuide');
    const head = labHeader('flow-pulse', 2);
    const items = fake(head.element).findAll((e) => e.hasClass('olv-lab-stage'));
    expect(items.map((i) => i.textContent)).toEqual(['1. Ground surface', '2. Flow routed', '3. Pick a cell', '4. Read or export']);
    expect(items.find((i) => i.getAttribute('aria-current') === 'step')!.textContent).toBe('3. Pick a cell');
    expect(states(fake(head.track))).toEqual(['done', 'done', 'next', 'later']);
  });

  it('does not rebuild when the stage has not changed', async () => {
    const { labHeader } = await import('../src/ui/labGuide');
    const head = labHeader('terrain-access', 2);
    const before = fake(head.track).children[0];
    head.setStage(2);
    expect(fake(head.track).children[0]).toBe(before);
    head.setStage(3);
    expect(fake(head.track).children[0]).not.toBe(before);
  });
});
