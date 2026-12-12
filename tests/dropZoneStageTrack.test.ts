/**
 * dropZoneStageTrack.test.ts: while a file opens, the load status draws the
 * load stages as a row of dots. The stages passed are filled, the one running
 * is the single ringed dot with moving dashes leading into it, the rest wait.
 * The row is decoration: the progress line and the progressbar say the stage.
 */

import { describe, it, expect } from 'vitest';
import { Node0, useBusyScanDomWithFakeTimers } from './helpers/busyScanDom';
import { LOAD_STAGES, loadStageLabel } from '../src/io/loadProgress';

useBusyScanDomWithFakeTimers();

async function freshZone() {
  const { DropZone } = await import('../src/ui/DropZone');
  const body = new Node0('body');
  const zone = new DropZone(body as unknown as HTMLElement, () => {});
  const toast = zone.toast as unknown as Node0;
  const track = () => toast.find('olv-toast-track')[0];
  return {
    zone,
    track,
    hidden: () => track().cls.has('olv-hidden'),
    dots: () => track().find('olv-lt-dot'),
    lines: () => track().find('olv-lt-line'),
  };
}

const state = (n: Node0): string => ['is-done', 'is-next', 'is-later'].find((c) => n.cls.has(c)) ?? '';

describe('the load stages as a track', () => {
  it('lists the stages in pipeline order, each with a label', () => {
    expect(LOAD_STAGES).toEqual([
      'detecting-format', 'reading-file', 'parsing-metadata', 'decoding', 'optimizing', 'uploading', 'rendering',
    ]);
    for (const s of LOAD_STAGES) expect(loadStageLabel(s)).not.toBe('');
  });

  it('is hidden until a stage of the list is running', async () => {
    const z = await freshZone();
    expect(z.hidden()).toBe(true);
    z.zone.setOpening('Opening a.las…', 'a.las');
    expect(z.hidden()).toBe(true);
    expect(z.track().attrs['aria-hidden']).toBe('true');
  });

  it('fills the stages passed, rings the running one and leaves the rest waiting', async () => {
    const z = await freshZone();
    z.zone.setOpening('Opening a.las…', 'a.las');
    z.zone.setStageProgress('Decoding points…', 0.2, { stage: 'decoding', steps: LOAD_STAGES });
    expect(z.hidden()).toBe(false);
    expect(z.dots().map(state)).toEqual(['is-done', 'is-done', 'is-done', 'is-next', 'is-later', 'is-later', 'is-later']);
    const lines = z.lines();
    expect(lines).toHaveLength(LOAD_STAGES.length - 1);
    expect(lines.slice(0, 2).every((l) => l.cls.has('is-lit'))).toBe(true);
    expect(lines[2].cls.has('is-running')).toBe(true);
    expect(lines.slice(3).some((l) => l.cls.has('is-lit') || l.cls.has('is-running'))).toBe(false);
  });

  it('moves on with the stage and keeps one running dot', async () => {
    const z = await freshZone();
    z.zone.setOpening('Opening a.las…', 'a.las');
    z.zone.setStageProgress('Reading file…', 0.5, { stage: 'reading-file', steps: LOAD_STAGES });
    z.zone.setStageProgress('Optimizing…', undefined, { stage: 'optimizing', steps: LOAD_STAGES });
    expect(z.dots().filter((d) => d.cls.has('is-next'))).toHaveLength(1);
    expect(z.dots().map(state).indexOf('is-next')).toBe(4);
    z.zone.setProgress('Rendering…', undefined, { stage: 'rendering', steps: LOAD_STAGES });
    expect(z.dots().map(state).indexOf('is-next')).toBe(6);
    expect(z.hidden()).toBe(false);
  });

  it('stays hidden for progress that names no stage of a list', async () => {
    const z = await freshZone();
    z.zone.setStageProgress('Reading COPC hierarchy…', undefined, { stage: 'Reading COPC hierarchy…' });
    expect(z.hidden()).toBe(true);
    z.zone.setStageProgress('Decoding points…', 0.2, { stage: 'decoding', steps: LOAD_STAGES });
    expect(z.hidden()).toBe(false);
    z.zone.setProgress('Generating report…');
    expect(z.hidden()).toBe(true);
  });

  it('is hidden again when the open ends, fails or a new one starts', async () => {
    const z = await freshZone();
    const run = () => z.zone.setStageProgress('Decoding points…', 0.2, { stage: 'decoding', steps: LOAD_STAGES });
    run();
    z.zone.setProgress(null);
    expect(z.hidden()).toBe(true);
    run();
    z.zone.setError('This file cannot be opened.');
    expect(z.hidden()).toBe(true);
    run();
    z.zone.setOpening('Opening b.las…', 'b.las');
    expect(z.hidden()).toBe(true);
  });

  it('shows every stage filled while a finished open settles', async () => {
    const z = await freshZone();
    z.zone.setOpening('Opening a.las…', 'a.las');
    z.zone.setStageProgress('Rendering…', undefined, { stage: 'rendering', steps: LOAD_STAGES });
    void z.zone.finish();
    expect(z.dots().every((d) => d.cls.has('is-done'))).toBe(true);
    expect(z.lines().every((l) => l.cls.has('is-lit'))).toBe(true);
  });
});
