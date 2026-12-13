/**
 * litDataParts.test.ts
 *
 * The small pieces src/ui/litDataParts.ts adds on top of the step track: a
 * notice line, a share bar and a stage track that is told where it is.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

const load = () => import('../src/ui/litDataParts');
const fake = (n: unknown): FakeEl => n as FakeEl;
const el = (tag: string, cls = '', text = ''): FakeEl => {
  const n = new FakeEl(tag);
  n.className = cls;
  if (text) n.textContent = text;
  return n;
};

describe('notice line', () => {
  it('puts the amber dot beside the line and keeps the line as it was', async () => {
    const { noticeLine } = await load();
    const line = el('p', 'x-caveat', 'Not survey-grade.');
    const notice = fake(noticeLine(line as unknown as HTMLElement));
    expect(notice.hasClass('olv-lt-notice')).toBe(true);
    expect(notice.children[0].hasClass('olv-lt-dot') && notice.children[0].hasClass('is-note')).toBe(true);
    expect(notice.children[0].getAttribute('aria-hidden')).toBe('true');
    expect(notice.children[1]).toBe(line);
    expect(line.hasClass('x-caveat') && line.hasClass('olv-lt-note')).toBe(true);
    expect(line.textContent).toBe('Not survey-grade.');
  });
});

describe('share bar', () => {
  it('is a decoration with one part per share, in proportion, and hides when empty', async () => {
    const { shareBar } = await load();
    const bar = shareBar();
    const root = fake(bar.element);
    expect(root.getAttribute('aria-hidden')).toBe('true');
    expect(root.hidden).toBe(true);
    bar.set([{ share: 80, color: [1, 2, 3] }, { share: 0, color: [9, 9, 9] }, { share: 20, color: [4, 5, 6] }]);
    expect(root.hidden).toBe(false);
    const style = (i: number) => root.children[i].style as unknown as { flexGrow: string; background: string };
    expect(root.children).toHaveLength(2);
    expect([style(0).flexGrow, style(1).flexGrow]).toEqual(['80', '20']);
    expect(style(1).background).toBe('rgb(4, 5, 6)');
    bar.set([]);
    expect(root.hidden).toBe(true);
    expect(root.children).toHaveLength(0);
  });
});

describe('stage track', () => {
  const states = (root: FakeEl): string[] => root.findAll((e) => e.hasClass('olv-lt-step')).map((s) => s.dataset.state);
  const lines = (root: FakeEl): string[] =>
    root.findAll((e) => e.hasClass('olv-lt-line')).map((l) => (l.hasClass('is-running') ? 'running' : l.hasClass('is-lit') ? 'lit' : 'plain'));

  it('shows the given states and moves the dashes into the stage under way', async () => {
    const { stageTrack } = await load();
    const t = stageTrack(['A', 'B', 'C'], 'Stages');
    const root = fake(t.element);
    t.set(['done', 'next', 'later'], 1);
    expect(states(root)).toEqual(['done', 'next', 'later']);
    expect(lines(root)).toEqual(['running', 'plain']);
    expect(root.find((e) => e.hasClass('olv-lt-track'))!.getAttribute('aria-label')).toBe('Stages');
  });

  it('setCurrent marks the stages before as done and one as next', async () => {
    const { stageTrack } = await load();
    const t = stageTrack(['A', 'B', 'C'], 'Stages');
    t.setCurrent(2);
    expect(states(fake(t.element))).toEqual(['done', 'done', 'next']);
    expect(lines(fake(t.element))).toEqual(['lit', 'lit']);
    t.setCurrent(3);
    expect(states(fake(t.element))).toEqual(['done', 'done', 'done']);
  });

  it('rebuilds only when what it shows has changed', async () => {
    const { stageTrack } = await load();
    const t = stageTrack(['A', 'B'], 'Stages');
    t.set(['next', 'later']);
    const built = fake(t.element).children[0];
    t.set(['next', 'later']);
    expect(fake(t.element).children[0]).toBe(built);
    t.set(['done', 'next'], 1);
    expect(fake(t.element).children[0]).not.toBe(built);
  });
});
