/**
 * When every open scan is hidden or locked out of picking, a terrain run reads
 * nothing and the runner refuses. The Analyse home's Terrain row, which the
 * Terrain page shows as its verdict line, says the same thing: Blocked with
 * the refusal's reason, never Ready with "Nothing blocks this analysis".
 */
import { describe, it, expect } from 'vitest';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';
import { analysisRows, type AnalysisStatusInput } from '../src/process/analysisStatus';
import { noShownScanReason } from '../src/app/terrainAnalysisRunner';

type ShownScanLayers = Parameters<typeof noShownScanReason>[0];

const metreCrs = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
const facts: ScanFacts = {
  kind: 'static', coverage: 'full', crs: metreCrs, pointCount: 1_000_000,
  hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
  classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
} as ScanFacts;

function layers(ids: string[], hidden: string[], locked: string[]): ShownScanLayers {
  return {
    clouds: () => ids, hasStreamingCloud: false,
    isCloudVisible: (id: string) => !hidden.includes(id), isCloudLocked: (id: string) => locked.includes(id),
  } as unknown as ShownScanLayers;
}
function input(over: Partial<AnalysisStatusInput> = {}): AnalysisStatusInput {
  return { facts, view: undefined, produced: new Set<ProductId>(), hasRange: false, hasFeatures: false, ...over };
}
const terrainRow = (inp: AnalysisStatusInput) => analysisRows(inp).find((r) => r.id === 'terrain')!;

describe('the Terrain row with no shown, unlocked scan', () => {
  it('reads Ready while the scan is shown and unlocked', () => {
    expect(noShownScanReason(layers(['a'], [], []))).toBeNull();
    expect(terrainRow(input({ noShownScanReason: noShownScanReason(layers(['a'], [], [])) })).status).toBe('ready');
  });

  it('is Blocked with the refusal reason for a locked, hidden or both scan', () => {
    const cases: Array<[string[], string[], string]> = [
      [[], ['a'], 'The open scan is locked out of picking. Unlock it in Data, then run terrain analysis.'],
      [['a'], [], 'The open scan is hidden. Show it in Data, then run terrain analysis.'],
      [['a'], ['a'], 'The open scan is hidden and locked out of picking. Show and unlock it in Data, then run terrain analysis.'],
    ];
    for (const [hidden, locked, reason] of cases) {
      const t = terrainRow(input({ noShownScanReason: noShownScanReason(layers(['a'], hidden, locked)) }));
      expect(t.status).toBe('blocked');
      expect(t.reason).toBe(reason);
      expect(t.reason).not.toMatch(/Nothing blocks/);
    }
  });

  it('is Blocked when every scan is locked', () => {
    const t = terrainRow(input({ noShownScanReason: noShownScanReason(layers(['a', 'b'], [], ['a', 'b'])) }));
    expect(t).toMatchObject({ status: 'blocked', reason: 'Every open scan is hidden or locked out of picking. Show and unlock one in Data, then run terrain analysis.' });
  });

  it('blocks the labs that run terrain first with the same reason', () => {
    const reason = noShownScanReason(layers(['a'], [], ['a']));
    for (const id of ['flow-pulse', 'terrain-access']) {
      expect(analysisRows(input({ noShownScanReason: reason })).find((r) => r.id === id)).toMatchObject({ status: 'blocked', reason });
    }
  });

  it('leaves a held run as it is', () => {
    const t = terrainRow(input({ produced: new Set<ProductId>(['dtm']), noShownScanReason: 'x' }));
    expect(t.reason).toBe('The latest run produced a DTM.');
  });
});
