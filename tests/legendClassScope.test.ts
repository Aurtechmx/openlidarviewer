import { describe, expect, it } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { cloudClassScope, legendClassScope, legendClassScopeStamp, type ScopeLegend } from '../src/app/legendClassScope';

/** A legend with `present` classes, of which `visible` are shown. */
function legend(present: number[], visible: number[], hasClasses = true): ScopeLegend {
  return {
    hasClasses: () => hasClasses,
    getVisibility: () => ({ isFiltered: () => visible.length < present.length, visibleCodes: () => visible }),
    presentCodes: () => present,
    nameOf: (code: number) => `c${code}`,
  } as unknown as ScopeLegend;
}

const cloud = (classification?: Uint8Array) => new PointCloud({
  positions: new Float32Array(9),
  origin: [0, 0, 0],
  ...(classification ? { classification } : {}),
  sourceFormat: 'las',
  name: 'a.las',
});

describe('legend class scope', () => {
  it('is full when nothing is hidden, the legend has no classes, or the cloud has no channel', () => {
    expect(legendClassScope(legend([2, 5], [2, 5]))).toEqual({ kind: 'full' });
    expect(legendClassScope(legend([2, 5], [2], false))).toEqual({ kind: 'full' });
    expect(cloudClassScope(cloud(), legend([2, 5], [2]))).toEqual({ kind: 'full' });
    expect(legendClassScopeStamp(legend([2, 5], [2, 5]))).toBe('');
  });

  it('scopes the legend to the shown classes and stamps them by name', () => {
    expect(legendClassScope(legend([2, 5, 6], [2, 6]))).toEqual({ kind: 'subset', codes: [2, 6], totalPresent: 3 });
    expect(legendClassScopeStamp(legend([2, 5, 6], [2, 6]))).toBe('c2 + c6 · 2 of 3 classes');
  });

  it('scopes a static cloud against the classes it holds', () => {
    const scope = cloudClassScope(cloud(Uint8Array.from([2, 2, 5])), legend([2, 5, 6], [2]));
    expect(scope).toEqual({ kind: 'subset', codes: [2], totalPresent: 2 });
  });
});
