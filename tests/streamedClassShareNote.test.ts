/**
 * streamedClassShareNote.test.ts
 *
 * The Data tab states class shares from the legend's counts. On a streamed scan
 * those counts are a running tally over the decoded nodes, so a canopy-heavy
 * set of nodes can show twice the file's canopy share. The share caption must
 * name that basis; a whole local file still gets none.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { STREAMED_SHARE_NOTE } from '../src/model/classShareBasis';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ fragment: true });
});

describe('class shares on a streamed scan', () => {
  it('name the streamed-in nodes as their basis', () => {
    const legend = new ClassLegendPanel();
    legend.setClasses(new Map([[2, 380], [5, 520], [1, 30]]));
    legend.setStreamingMode(true);
    legend.mergeClasses(new Map([[2, 200], [6, 40]]));
    expect(legend.shareNote()).toBe(STREAMED_SHARE_NOTE);
    expect(STREAMED_SHARE_NOTE).toMatch(/streamed in so far/);
    expect(STREAMED_SHARE_NOTE).toMatch(/whole file/);
  });

  it('leave a whole local file without a caption', () => {
    const legend = new ClassLegendPanel();
    legend.setClasses(new Map([[2, 380], [5, 520]]), { loaded: 900, declared: 900 });
    expect(legend.shareNote()).toBeNull();
  });

  it('drop the streamed caption when a local scan replaces the stream', () => {
    const legend = new ClassLegendPanel();
    legend.setClasses(new Map([[2, 10]]));
    legend.setStreamingMode(true);
    expect(legend.shareNote()).toBe(STREAMED_SHARE_NOTE);
    legend.setClasses(new Map([[2, 10]]), { loaded: 10, declared: 10 });
    expect(legend.shareNote()).toBeNull();
  });
});
