import { afterEach, describe, expect, it } from 'vitest';
import { FakeEl, findContaining, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';
import { checkAreaReceipt, checkReceiptText } from '../src/app/areaReceiptCheck';
import { differenceLine } from '../src/app/areaReceiptReplay';
import { RecipeRunner } from '../src/app/analysisRecipeRunner';
import { areaReceiptBytes } from '../src/terrain/export/areaReceipt';
import { AREA_STEP, makeScene, planScene, sceneHost, sceneViewer } from './helpers/repeatScene';
import { InstrumentedRangeSource } from '../src/io/range/InstrumentedRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';

describe('checking an area receipt', () => {
  it('says the file could not be read and leaves nothing on the panel', async () => {
    let shown = 0;
    const toasts: string[] = [];
    const unreadable = { name: 'r.json', size: 10, text: () => Promise.reject(new Error('gone')) } as unknown as File;
    await checkAreaReceipt({
      getViewer: () => { throw new Error('not reached'); },
      showPanel: async () => { shown++; return {} as never; },
      toast: (m) => toasts.push(m),
      pickFile: async () => unreadable,
    });
    expect(toasts).toEqual(['Receipt not checked: the file could not be read.']);
    expect(shown).toBe(0);
  });

  it('gives the repeat analysis the same first checks, from one read of the same points', async () => {
    const { cloud, receipt } = await makeScene();
    const viewer = sceneViewer(cloud);
    const json = new TextDecoder().decode(areaReceiptBytes(receipt));
    const check = await checkReceiptText(json, viewer as never, new AbortController().signal);
    const once = viewer.decoded;
    const host = sceneHost(viewer);
    const { record } = await new RecipeRunner(host).run(planScene(host, receipt, [AREA_STEP]), { line: () => {} });
    expect(viewer.decoded).toBe(2 * once);
    expect(check).toMatchObject({ kind: 'done', same: true });
    const shared = check.kind === 'done' ? check.checks : [];
    expect(shared.length).toBeGreaterThan(20);
    expect(record.checks.slice(0, shared.length)).toEqual(shared);
    expect(record.checks.length).toBeGreaterThan(shared.length);
  }, 30_000);
});

describe('the list of a receipt check', () => {
  afterEach(uninstallFakeDom);

  it('gives both values of a check that differs in the words of the review panel', async () => {
    const { cloud, receipt } = await makeScene();
    const changed = { ...receipt, result: { ...receipt.result, measuredCells: receipt.result.measuredCells - 1 } };
    const json = new TextDecoder().decode(areaReceiptBytes(changed));
    const viewer = sceneViewer(cloud) as never;
    const done = await checkReceiptText(json, viewer, new AbortController().signal);
    const differs = done.kind === 'done' ? done.checks.filter((c) => !c.same) : [];
    expect(differs).toHaveLength(1);
    installFakeDom();
    const panel = Object.assign(new FakeEl('div'), { prepend(...kids: FakeEl[]) { panel.append(...kids); } });
    await checkAreaReceipt({
      getViewer: () => viewer, showPanel: async () => ({ element: panel }) as never, toast: (m) => { throw new Error(m); },
      pickFile: async () => new File([json], 'r.json'),
    });
    const lines = panel.querySelectorAll('li').map((li) => li.textContent);
    expect(lines).toContain(differenceLine(differs[0]!));
    expect(differenceLine(differs[0]!)).toMatch(/: \S+ stated, \S+ here$/);
    expect(lines.filter((t) => t.endsWith(': same')).length).toBeGreaterThan(20);
    expect(lines.join()).not.toMatch(/\bnow\b/);
    expect(findContaining(panel, `Receipt check: 1 of ${done.kind === 'done' ? done.checks.length : 0} checks differ on this scan.`)).toBeTruthy();
  }, 30_000);
});

describe('a measured range source', () => {
  it('reports the strong ETag of the source it measures', () => {
    const inner = { strongEtag: () => '"v1"' } as unknown as RangeSource;
    expect(new InstrumentedRangeSource(inner, () => {}).strongEtag()).toBe('"v1"');
    expect(new InstrumentedRangeSource({} as RangeSource, () => {}).strongEtag()).toBeNull();
  });
});
