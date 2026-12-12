/**
 * exportRail.test.ts
 *
 * The Export tab's rail (src/ui/export/exportRail.ts): the check, the format,
 * the options and the export as four stops of one vertical track. Runs on the
 * recording DOM stub the step-track test uses.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

const load = () => import('../src/ui/export/exportRail');
const fake = (n: unknown): FakeEl => n as FakeEl;
const node = (name: string): Node => {
  const e = new FakeEl('div');
  e.className = name;
  return e as unknown as Node;
};

async function rail() {
  const { buildExportRail } = await load();
  const r = buildExportRail({
    check: [node('health')],
    format: [node('format')],
    options: [node('crs'), node('boxes')],
    go: [node('summary'), node('button')],
  });
  const root = fake(r.element);
  const stops = root.children;
  const dotOf = (i: number): FakeEl => stops[i].children[0].children[0];
  const lineOf = (i: number): FakeEl | undefined => stops[i].children[0].children[1];
  return { r, root, stops, dotOf, lineOf };
}

describe('buildExportRail', () => {
  it('stacks four stops in the order the work is done and keeps each part in its stop', async () => {
    const { root, stops } = await rail();
    expect(root.hasClass('olv-lt-rail')).toBe(true);
    expect(root.hasClass('olv-export-rail')).toBe(true);
    expect(stops.map((s) => s.dataset.stop)).toEqual(['check', 'format', 'options', 'export']);
    const held = stops.map((s) => s.children[1].children.map((c) => c.className).filter((c) => !c.includes('olv-export-check-more')));
    expect(held).toEqual([['health'], ['format'], ['crs', 'boxes'], ['summary', 'button']]);
  });

  it('folds the calm rows of the check behind a quiet Details button that says whether they show', async () => {
    const { r, stops } = await rail();
    r.setCheck('ready', [node('row') as unknown as HTMLElement]);
    const more = stops[0].find((e) => e.hasClass('olv-export-check-more'))!;
    expect(more.tagName).toBe('button');
    expect(more.textContent).toBe('Details');
    expect(more.hasClass('olv-lt-quiet')).toBe(true);
    // After the health block, so the verdict and its items are read first.
    expect(stops[0].children[1].children.map((c) => c.className)[0]).toBe('health');
    expect(stops[0].hasClass('is-open')).toBe(false);
    expect(more.attrs['aria-expanded']).toBe('false');
    more.fire('click');
    expect(stops[0].hasClass('is-open')).toBe(true);
    expect(more.attrs['aria-expanded']).toBe('true');
    more.fire('click');
    expect(stops[0].hasClass('is-open')).toBe(false);
    expect(more.attrs['aria-expanded']).toBe('false');
  });

  it('names the rows Details shows, each by its own id', async () => {
    const { r, stops } = await rail();
    const rows = [node('row'), node('row')].map(fake);
    r.setCheck('caution', rows as unknown as HTMLElement[]);
    const more = stops[0].find((e) => e.hasClass('olv-export-check-more'))!;
    expect(more.hasClass('olv-hidden')).toBe(false);
    expect(rows.every((row) => row.id.length > 0)).toBe(true);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    expect(more.attrs['aria-controls']).toBe(rows.map((row) => row.id).join(' '));
  });

  it('shows no Details button when the check has no calm row to fold', async () => {
    const { r, stops } = await rail();
    const more = stops[0].find((e) => e.hasClass('olv-export-check-more'))!;
    // Before any check there is nothing to show.
    expect(more.hasClass('olv-hidden')).toBe(true);
    r.setCheck('caution', []);
    expect(more.hasClass('olv-hidden')).toBe(true);
    expect(more.attrs['aria-controls']).toBeUndefined();
    r.setCheck('caution', [node('row') as unknown as HTMLElement]);
    expect(more.hasClass('olv-hidden')).toBe(false);
    r.setCheck('caution');
    expect(more.hasClass('olv-hidden')).toBe(true);
    expect(more.attrs['aria-controls']).toBeUndefined();
  });

  it('marks the format and the options as settled and the export as the one next step', async () => {
    const { root, dotOf, lineOf } = await rail();
    expect(dotOf(1).hasClass('is-done')).toBe(true);
    expect(dotOf(2).hasClass('is-done')).toBe(true);
    expect(dotOf(3).hasClass('is-next')).toBe(true);
    expect(root.findAll((e) => e.hasClass('is-next') && e.hasClass('olv-lt-dot'))).toHaveLength(1);
    expect(dotOf(3).attrs['aria-hidden']).toBe('true');
    expect(lineOf(3)).toBeUndefined();
    expect([0, 1, 2].every((i) => lineOf(i)!.hasClass('olv-lt-line'))).toBe(true);
  });

  it('hides the check stop until there is a check to show', async () => {
    const { r, stops } = await rail();
    expect(stops[0].hasClass('olv-hidden')).toBe(true);
    r.setCheck('ready');
    expect(stops[0].hasClass('olv-hidden')).toBe(false);
    r.setCheck(null);
    expect(stops[0].hasClass('olv-hidden')).toBe(true);
  });

  it('shows a ready check as done and anything to review as a notice', async () => {
    const { r, stops, dotOf, lineOf } = await rail();
    r.setCheck('ready');
    expect(dotOf(0).hasClass('is-done')).toBe(true);
    expect(stops[0].dataset.state).toBe('done');
    for (const verdict of ['caution', 'blocked'] as const) {
      r.setCheck(verdict);
      expect(dotOf(0).hasClass('is-note')).toBe(true);
      expect(dotOf(0).hasClass('is-done')).toBe(false);
      expect(stops[0].dataset.state).toBe('note');
    }
    // The line down from the check survives the change of dot.
    expect(lineOf(0)!.hasClass('olv-lt-line')).toBe(true);
  });

  it('runs the line into the export stop while an export is being written', async () => {
    const { r, lineOf } = await rail();
    expect(lineOf(2)!.hasClass('is-lit')).toBe(true);
    r.setRunning(true);
    expect(lineOf(2)!.hasClass('is-running')).toBe(true);
    expect(lineOf(2)!.hasClass('is-lit')).toBe(false);
    r.setRunning(false);
    expect(lineOf(2)!.hasClass('is-running')).toBe(false);
    expect(lineOf(2)!.hasClass('is-lit')).toBe(true);
  });
});
