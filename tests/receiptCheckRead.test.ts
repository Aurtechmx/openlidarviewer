import { describe, expect, it } from 'vitest';
import { checkAreaReceipt, checkReceiptText } from '../src/app/areaReceiptCheck';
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
    expect(record.checks.slice(0, 11)).toEqual(check.kind === 'done' ? check.checks : null);
    expect(record.checks.length).toBeGreaterThan(11);
  }, 30_000);
});

describe('a measured range source', () => {
  it('reports the strong ETag of the source it measures', () => {
    const inner = { strongEtag: () => '"v1"' } as unknown as RangeSource;
    expect(new InstrumentedRangeSource(inner, () => {}).strongEtag()).toBe('"v1"');
    expect(new InstrumentedRangeSource({} as RangeSource, () => {}).strongEtag()).toBeNull();
  });
});
