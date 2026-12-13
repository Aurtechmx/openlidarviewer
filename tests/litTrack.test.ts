/**
 * litTrack.test.ts
 *
 * The step-track DOM helpers (src/ui/litTrack.ts): a dot per state, the line
 * between two steps, a horizontal track built from `{ label, state }`, and one
 * stop of a vertical rail. Runs on the recording DOM stub the tablist test
 * uses.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { TrackStepDef } from '../src/ui/litTrack';

beforeAll(installLiveFakeDom);

const load = () => import('../src/ui/litTrack');
const fake = (n: unknown): FakeEl => n as FakeEl;
const html = (n: FakeEl): string => (n as unknown as { innerHTML?: string }).innerHTML ?? '';

const STEPS: readonly TrackStepDef[] = [
  { label: 'Ground', state: 'done' },
  { label: 'Contours', state: 'next' },
  { label: 'Sheet', state: 'later' },
  { label: 'Labels', state: 'optional' },
];

describe('trackDot', () => {
  it('is a decoration that carries its state as a class and a glyph, never colour alone', async () => {
    const { trackDot } = await load();
    for (const state of ['done', 'note', 'optional'] as const) {
      const dot = fake(trackDot(state));
      expect(dot.hasClass('olv-lt-dot')).toBe(true);
      expect(dot.hasClass(`is-${state}`)).toBe(true);
      expect(dot.attrs['aria-hidden']).toBe('true');
      expect(html(dot), `${state} glyph`).toContain('<svg');
    }
    expect(new Set(['done', 'note', 'optional'].map((s) => html(fake(trackDot(s as 'done'))))).size).toBe(3);
  });

  it('shows the step number on a next or later dot', async () => {
    const { trackDot } = await load();
    const next = fake(trackDot('next', '2'));
    expect(next.hasClass('is-next')).toBe(true);
    expect(next.ownText).toBe('2');
    expect(html(next)).toBe('');
    expect(fake(trackDot('later', '3')).ownText).toBe('3');
  });
});

describe('trackIconDot', () => {
  it('holds the icon it is given and takes no state of its own', async () => {
    const { trackIconDot } = await load();
    const dot = fake(trackIconDot('<svg data-i="x"></svg>'));
    expect(dot.className).toBe('olv-lt-dot');
    expect(dot.attrs['aria-hidden']).toBe('true');
    expect(html(dot)).toBe('<svg data-i="x"></svg>');
  });
});

describe('trackLine', () => {
  it('marks a lit or a running line with a class and hides it from assistive tech', async () => {
    const { trackLine } = await load();
    const plain = fake(trackLine('plain'));
    expect(plain.hasClass('olv-lt-line')).toBe(true);
    expect(plain.hasClass('is-lit') || plain.hasClass('is-running')).toBe(false);
    expect(plain.attrs['aria-hidden']).toBe('true');
    expect(fake(trackLine('lit')).hasClass('is-lit')).toBe(true);
    expect(fake(trackLine('running')).hasClass('is-running')).toBe(true);
  });
});

describe('buildTrack', () => {
  it('builds a named list of steps with a line between each pair', async () => {
    const { buildTrack } = await load();
    const root = fake(buildTrack(STEPS, { label: 'Contour steps' }));
    expect(root.hasClass('olv-lt-track')).toBe(true);
    expect(root.attrs['role']).toBe('list');
    expect(root.attrs['aria-label']).toBe('Contour steps');
    const steps = root.children.filter((c) => c.hasClass('olv-lt-step'));
    const lines = root.children.filter((c) => c.hasClass('olv-lt-line'));
    expect(steps.length).toBe(4);
    expect(lines.length).toBe(3);
    expect(root.children.map((c) => (c.hasClass('olv-lt-step') ? 's' : 'l')).join('')).toBe('slslsls');
    expect(steps.map((s) => s.attrs['role'])).toEqual(['listitem', 'listitem', 'listitem', 'listitem']);
    expect(steps.map((s) => s.dataset.state)).toEqual(['done', 'next', 'later', 'optional']);
    expect(steps.map((s) => s.find((e) => e.hasClass('olv-lt-label'))?.textContent)).toEqual(['Ground', 'Contours', 'Sheet', 'Labels']);
    for (const [i, s] of steps.entries()) {
      expect(s.hasClass(`is-${STEPS[i].state}`)).toBe(true);
      expect(s.find((e) => e.hasClass('olv-lt-dot'))?.hasClass(`is-${STEPS[i].state}`)).toBe(true);
    }
  });

  it('numbers next and later dots by position and marks the next step as the current one', async () => {
    const { buildTrack } = await load();
    const steps = fake(buildTrack(STEPS)).children.filter((c) => c.hasClass('olv-lt-step'));
    const dots = steps.map((s) => s.find((e) => e.hasClass('olv-lt-dot'))!);
    expect(dots[1].ownText).toBe('2');
    expect(dots[2].ownText).toBe('3');
    expect(steps.map((s) => s.attrs['aria-current'] ?? null)).toEqual([null, 'step', null, null]);
  });

  it('lights the line after a finished step and leaves the rest plain', async () => {
    const { buildTrack } = await load();
    const lines = fake(buildTrack(STEPS)).children.filter((c) => c.hasClass('olv-lt-line'));
    expect(lines.map((l) => l.hasClass('is-lit'))).toEqual([true, false, false]);
    expect(lines.some((l) => l.hasClass('is-running'))).toBe(false);
  });

  it('shows moving dashes on the line into the step that is running', async () => {
    const { buildTrack } = await load();
    const lines = fake(buildTrack(STEPS, { runningInto: 1 })).children.filter((c) => c.hasClass('olv-lt-line'));
    expect(lines.map((l) => l.hasClass('is-running'))).toEqual([true, false, false]);
    expect(lines[0].hasClass('is-lit')).toBe(false);
  });

  it('takes the small size as a class', async () => {
    const { buildTrack } = await load();
    expect(fake(buildTrack(STEPS, { small: true })).hasClass('is-small')).toBe(true);
    expect(fake(buildTrack(STEPS)).hasClass('is-small')).toBe(false);
  });
});

describe('buildRailStop', () => {
  it('pairs a dot and its line down with the body of the stop', async () => {
    const { buildRailStop } = await load();
    const body = new FakeEl('p');
    const stop = fake(buildRailStop({ state: 'done', line: 'lit' }, [body as unknown as Node]));
    expect(stop.hasClass('olv-lt-stop')).toBe(true);
    expect(stop.hasClass('is-done')).toBe(true);
    const mark = stop.children[0];
    expect(mark.hasClass('olv-lt-stop-mark')).toBe(true);
    expect(mark.children[0].hasClass('olv-lt-dot')).toBe(true);
    expect(mark.children[1].hasClass('olv-lt-line')).toBe(true);
    expect(mark.children[1].hasClass('is-lit')).toBe(true);
    expect(stop.children[1].hasClass('olv-lt-stop-body')).toBe(true);
    expect(stop.children[1].children).toEqual([body]);
  });

  it('draws no line under the last stop', async () => {
    const { buildRailStop } = await load();
    const stop = fake(buildRailStop({ state: 'next', mark: '4' }, []));
    expect(stop.children[0].children.length).toBe(1);
    expect(stop.children[0].children[0].ownText).toBe('4');
  });
});
