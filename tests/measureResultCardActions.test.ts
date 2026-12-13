/**
 * measureResultCardActions.test.ts
 *
 * The result card's actions by measurement kind. At most one is bright and it
 * is the result's next step: a profile opens in the Profile Workbench, a box
 * drawn with Draw clipping box becomes the clip. Everything else is a quiet
 * text button and Delete is amber. Where the Workbench cannot open, the card
 * does not offer it.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl, installFakeDom } from './support/measurePanelDom';
import type { ResultModel } from '../src/app/measureResultModel';
import { buildResultModel } from '../src/app/measureResultModel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { MeasureSceneContext } from '../src/render/measure/measureConfidence';

beforeAll(() => { installFakeDom({ ns: true }); });

const model = (over: Partial<ResultModel>): ResultModel => ({
  id: 'm1', kind: 'distance', name: 'Distance 1', value: '4.00 m', status: 'ok', caveat: null, copyText: 'x', canClip: false, ...over,
});

async function card(over: { canOpenWorkbench?: () => boolean; noWorkbench?: boolean } = {}) {
  const { MeasureResultCard } = await import('../src/ui/MeasureResultCard');
  const noop = (): void => {};
  const onOpenWorkbench = vi.fn();
  const c = new MeasureResultCard({
    onCopy: noop, onOpenDetails: noop, onUseAsClip: noop, onDismiss: noop, onDelete: noop,
    ...(over.noWorkbench ? {} : { onOpenWorkbench }),
    ...(over.canOpenWorkbench ? { canOpenWorkbench: over.canOpenWorkbench } : {}),
  });
  const root = c.element as unknown as FakeEl;
  const shown = (): FakeEl[] => root.querySelectorAll('.olv-result-btn').filter((b) => !b.classList.contains('olv-hidden'));
  const names = (): string[] => shown().map((b) => b.textContent);
  const bright = (): string[] => shown().filter((b) => b.classList.contains('olv-lt-go') || b.classList.contains('olv-lt-beam')).map((b) => b.textContent);
  return { c, root, shown, names, bright, onOpenWorkbench };
}

describe('the result card actions by kind', () => {
  it('a profile: Open in Profile Workbench is first and the one bright action', async () => {
    const t = await card();
    t.c.show(model({ id: 'p1', kind: 'profile', name: 'Profile 1', canWorkbench: true }));
    expect(t.names()).toEqual(['Open in Profile Workbench', 'Copy result', 'Open details', 'Delete']);
    expect(t.bright()).toEqual(['Open in Profile Workbench']);
    const wb = t.shown()[0]!;
    expect(wb.getAttribute('aria-label')).toBe('Open in Profile Workbench: Profile 1');
    wb.click();
    expect(t.onOpenWorkbench).toHaveBeenCalledWith('p1');
  });

  it('a distance, an area or a volume: no Workbench action and no bright action', async () => {
    const t = await card();
    for (const kind of ['distance', 'area', 'volume', 'height']) {
      t.c.show(model({ id: kind, kind }));
      expect(t.names(), kind).toEqual(['Copy result', 'Open details', 'Delete']);
      expect(t.bright(), kind).toEqual([]);
    }
  });

  it('a box: the clip action is quiet, and bright only when the box was drawn to be the clip', async () => {
    const t = await card();
    t.c.show(model({ id: 'b1', kind: 'box', name: 'Box 1', canClip: true }));
    expect(t.names()).toEqual(['Copy result', 'Open details', 'Use as clipping region', 'Delete']);
    expect(t.bright()).toEqual([]);
    t.c.show(model({ id: 'b2', kind: 'box', name: 'Box 2', canClip: true }), 'Isolate this box', true);
    expect(t.names()).toEqual(['Copy result', 'Open details', 'Isolate this box', 'Delete']);
    expect(t.bright()).toEqual(['Isolate this box']);
    // The next result is an ordinary one again.
    t.c.show(model({ id: 'd2' }));
    expect(t.bright()).toEqual([]);
  });

  it('every action that is not bright is quiet text, and Delete is amber', async () => {
    const t = await card();
    t.c.show(model({ id: 'p1', kind: 'profile', canWorkbench: true }));
    for (const b of t.shown().slice(1)) expect(b.classList.contains('olv-lt-quiet'), b.textContent).toBe(true);
    const del = t.root.querySelectorAll('.olv-result-delete')[0]!;
    expect(del.classList.contains('is-risk')).toBe(true);
    expect(del.classList.contains('olv-lt-go')).toBe(false);
  });

  it('where the Workbench cannot open, or the host gave no way to open it, the card does not offer it', async () => {
    const phone = await card({ canOpenWorkbench: () => false });
    phone.c.show(model({ id: 'p1', kind: 'profile', canWorkbench: true }));
    expect(phone.names()).toEqual(['Copy result', 'Open details', 'Delete']);
    expect(phone.bright()).toEqual([]);
    const bare = await card({ noWorkbench: true });
    bare.c.show(model({ id: 'p1', kind: 'profile', canWorkbench: true }));
    expect(bare.names()).toEqual(['Copy result', 'Open details', 'Delete']);
  });
});

describe('the result model says when a profile can open in the Workbench', () => {
  const SCENE = { unitVerified: true } as unknown as MeasureSceneContext;
  const sum = (over: Partial<MeasurementSummary>): MeasurementSummary => ({ id: 'p1', kind: 'profile', name: 'Profile 1', value: '10 m', ...over }) as MeasurementSummary;
  it('a profile with a chart can; one without, or another kind, cannot', () => {
    const chart = [{ s: 0, z: 0 }, { s: 1, z: 1 }] as unknown as MeasurementSummary['profileChart'];
    expect(buildResultModel(sum({ profileChart: chart }), SCENE).canWorkbench).toBe(true);
    expect(buildResultModel(sum({}), SCENE).canWorkbench).toBe(false);
    expect(buildResultModel(sum({ kind: 'distance', profileChart: chart }), SCENE).canWorkbench).toBe(false);
  });
});
