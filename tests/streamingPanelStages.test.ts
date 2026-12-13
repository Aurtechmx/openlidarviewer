/**
 * streamingPanelStages.test.ts: the step track at the top of the streaming
 * panel. Its three stages follow what the panel already says in its phase
 * line: the opening phases, loading the current view, refining it. The line
 * into the stage being worked on moves; an incomplete view shows the notice
 * dot; a paused view shows no stage as under way.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { Node0, installBusyScanDom } from './helpers/busyScanDom';
import { streamingPanelCallbacks } from './helpers/streamingPanelFixture';
import type { StreamingViewStatus } from '../src/ui/streamingViewStatus';

beforeAll(() => installBusyScanDom());

const view = (state: StreamingViewStatus['state'], tone: StreamingViewStatus['tone'] = 'progress'): StreamingViewStatus => ({
  state, headline: `View ${state}`, fraction: 0.5, determinate: true, detail: '1 / 2 requested nodes resident', tone,
});

async function freshPanel() {
  const { StreamingPanel } = await import('../src/ui/StreamingPanel');
  const panel = new StreamingPanel(streamingPanelCallbacks());
  const root = panel.element as unknown as Node0;
  const stages = () => root.find('olv-lt-stages')[0];
  const states = () => stages().find('olv-lt-step').map((s) => s.dataset.state);
  const labels = () => stages().find('olv-lt-label').map((s) => s.text);
  const lines = () => stages().find('olv-lt-line').map((l) => (l.cls.has('is-running') ? 'running' : l.cls.has('is-lit') ? 'lit' : 'plain'));
  return { panel, root, stages, states, labels, lines };
}

describe('streaming panel stage track', () => {
  it('sits under the title, above the phase line, and names three stages', async () => {
    const { panel, root, labels } = await freshPanel();
    panel.setPhase('Loading metadata…');
    const kids = root.children;
    const at = (cls: string): number => kids.findIndex((k) => k.cls.has(cls));
    expect(at('olv-lt-stages')).toBe(at('olv-panel-head') + 1);
    expect(at('olv-streaming-phase')).toBe(at('olv-lt-stages') + 1);
    expect(labels()).toEqual(['Open', 'Load', 'Refine']);
  });

  it('marks the opening phases as the first stage', async () => {
    const { panel, states, lines } = await freshPanel();
    panel.setPhase('Building hierarchy…');
    expect(states()).toEqual(['next', 'later', 'later']);
    expect(lines()).toEqual(['plain', 'plain']);
  });

  it('moves the dashes into Load while the view loads, then into Refine', async () => {
    const { panel, states, lines } = await freshPanel();
    panel.setPhase('Streaming coarse geometry…');
    panel.setViewStatus(view('loading'));
    expect(states()).toEqual(['done', 'next', 'later']);
    expect(lines()).toEqual(['running', 'plain']);
    panel.setViewStatus(view('settling'));
    expect(states()).toEqual(['done', 'done', 'next']);
    expect(lines()).toEqual(['lit', 'running']);
  });

  it('lights every stage when the current view is ready, and goes back when the view changes', async () => {
    const { panel, states, lines } = await freshPanel();
    panel.setViewStatus(view('settled', 'ready'));
    expect(states()).toEqual(['done', 'done', 'done']);
    expect(lines()).toEqual(['lit', 'lit']);
    panel.setViewStatus(view('loading'));
    expect(states()).toEqual(['done', 'next', 'later']);
  });

  it('shows the notice dot, not a finished stage, for a view that could not load', async () => {
    const { panel, states, lines, root } = await freshPanel();
    panel.setViewStatus(view('incomplete', 'warn'));
    expect(states()).toEqual(['done', 'note', 'later']);
    expect(lines()).toEqual(['lit', 'plain']);
    expect(root.find('olv-streaming-phase')[0].dataset.tone).toBe('warn');
  });

  it('shows no stage under way while paused or before a view is wanted', async () => {
    const { panel, states, lines } = await freshPanel();
    panel.setViewStatus(view('paused', 'neutral'));
    expect(states()).toEqual(['done', 'later', 'later']);
    expect(lines()).toEqual(['lit', 'plain']);
    panel.setViewStatus(view('unknown', 'neutral'));
    expect(states()).toEqual(['done', 'next', 'later']);
    expect(lines()).toEqual(['lit', 'plain']);
  });

  it('does not rebuild the track on a poll that changes nothing', async () => {
    const { panel, stages } = await freshPanel();
    panel.setViewStatus(view('loading'));
    const built = stages().children[0];
    panel.setViewStatus(view('loading'));
    expect(stages().children[0]).toBe(built);
  });

  it('returns to the start when the panel is hidden', async () => {
    const { panel, states, root } = await freshPanel();
    panel.setViewStatus(view('incomplete', 'warn'));
    panel.hide();
    expect(states()).toEqual(['later', 'later', 'later']);
    expect(root.find('olv-streaming-phase')[0].dataset.tone).toBeUndefined();
  });

  it('holds the counts in a well, as fact lines, with the bar', async () => {
    const { panel, root } = await freshPanel();
    panel.setViewStatus(view('loading'));
    const prog = root.find('olv-stream-prog')[0];
    expect(prog.cls.has('olv-lt-well')).toBe(true);
    expect(prog.find('olv-stream-prog-nodes')[0].cls.has('olv-lt-fact')).toBe(true);
    expect(prog.find('olv-stream-prog-points')[0].cls.has('olv-lt-fact')).toBe(true);
    expect(prog.find('olv-stream-prog-nodes')[0].text).toBe('1 / 2 requested nodes resident');
  });

  it('writes the sample note of a full-cloud check as a notice', async () => {
    const { panel, root } = await freshPanel();
    panel.setGradeResult('Sampled at 12%', ['Density 4 pts/m²'], 'A sample, not the whole scan.');
    const note = root.find('olv-streaming-grade-note')[0];
    expect(note.text).toBe('A sample, not the whole scan.');
    expect(note.cls.has('olv-lt-note')).toBe(true);
  });
});
