/**
 * runCard.test.ts: the card a running analysis shows.
 *
 * One box: the emblem in a ring, a title, the elapsed time under it, and for a
 * terrain run the stage track. The emblem, the elapsed time and the track are
 * hidden from assistive technology, so the host's live region says the title
 * once when the run starts and the result when it ends, and nothing in
 * between.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('run card', () => {
  it('holds the emblem, the title and an empty elapsed line', async () => {
    const { showRunCard } = await import('../src/ui/runCard');
    const host = new FakeEl('p');
    showRunCard(host as unknown as HTMLElement, 'Running Observatory');
    const card = host.findByClass('olv-run-card');
    expect(card).toHaveLength(1);
    const mark = host.findByClass('olv-run-card-mark')[0];
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(mark.findByClass('olv-busy-scan--run')).toHaveLength(1);
    expect(mark.findByClass('olv-busy-scan--emblem')).toHaveLength(0);
    expect(host.findByClass('olv-run-card-title')[0].textContent).toBe('Running Observatory');
    const elapsed = host.findByClass('olv-run-card-elapsed')[0];
    expect(elapsed.textContent).toBe('');
    expect(elapsed.getAttribute('aria-hidden')).toBe('true');
    expect(elapsed.className.split(' ')).toContain('olv-lt-fact');
    expect(host.findByClass('olv-lt-track')).toHaveLength(0);
    expect(host.textContent).toBe('Running Observatory');
  });

  it('takes the elapsed time from the shared writer, by its class', async () => {
    const { RUN_CARD_ELAPSED_CLASS } = await import('../src/ui/runCard');
    const { BUSY_WAIT_CLASS } = await import('../src/app/stateStrip/busyTasks');
    expect(RUN_CARD_ELAPSED_CLASS).toBe(BUSY_WAIT_CLASS);
  });

  it('puts a Cancel the run already has beside the title', async () => {
    const { showRunCard } = await import('../src/ui/runCard');
    const host = new FakeEl('div');
    const cancel = new FakeEl('button');
    showRunCard(host as unknown as HTMLElement, 'Running Flow Pulse', { cancel: cancel as unknown as HTMLElement });
    expect(host.findByClass('olv-run-card-head')[0].children).toContain(cancel);
  });

  it('goes when the host text is set', async () => {
    const { showRunCard } = await import('../src/ui/runCard');
    const host = new FakeEl('p');
    showRunCard(host as unknown as HTMLElement, 'Running Observatory');
    host.textContent = 'Done';
    expect(host.findByClass('olv-run-card')).toHaveLength(0);
    expect(host.findByClass('olv-busy-scan')).toHaveLength(0);
  });

  it('shows the terrain stages as they are known: points read, the rest running, nothing timed', async () => {
    const { terrainRunTrack } = await import('../src/ui/runCard');
    const track = terrainRunTrack() as unknown as FakeEl;
    expect(track.getAttribute('aria-hidden')).toBe('true');
    const steps = track.findByClass('olv-lt-step');
    expect(steps.map((s) => s.findByClass('olv-lt-label')[0].textContent)).toEqual(['Points', 'Ground', 'Surface']);
    expect(steps.map((s) => s.dataset.state)).toEqual(['done', 'next', 'later']);
    expect(track.findByClass('olv-lt-line')).toHaveLength(2);
    expect(read('../src/ui/runCard.ts')).toContain('runningInto: 1');
    expect(track.findByClass('is-next').filter((n) => n.className.includes('olv-lt-dot'))).toHaveLength(1);
    const src = read('../src/ui/runCard.ts');
    expect(src).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
});

describe('run card emblem', () => {
  it('is its own drawing: a faint ring, three dots on it, two inside, a core with a highlight', async () => {
    const { createRunEmblem } = await import('../src/ui/runCard');
    const node = createRunEmblem() as unknown as FakeEl;
    expect(node.tagName).toBe('svg');
    // The busy-task adapter finds a run by the shared indicator class.
    expect(node.getAttribute('class')).toBe('olv-busy-scan olv-busy-scan--run');
    expect(node.getAttribute('aria-hidden')).toBe('true');
    expect(node.getAttribute('focusable')).toBe('false');
    expect(node.getAttribute('viewBox')).toBe('0 0 64 64');
    expect(node.textContent).toBe('');
    const ring = node.findByClass('olv-rce-ring')[0];
    expect([ring.getAttribute('cx'), ring.getAttribute('cy'), ring.getAttribute('r')]).toEqual(['32', '32', '27']);
    const outer = node.findByClass('olv-rce-out')[0].children;
    expect(outer.map((c) => c.getAttribute('r'))).toEqual(['3.6', '2.8', '2.2']);
    const inner = node.findByClass('olv-rce-in')[0].children;
    expect(inner).toHaveLength(2);
    const dist = (c: FakeEl): number => Math.hypot(Number(c.getAttribute('cx')) - 32, Number(c.getAttribute('cy')) - 32);
    for (const c of outer) expect(dist(c)).toBeCloseTo(27, 1);
    for (const c of inner) {
      expect(dist(c)).toBeCloseTo(18, 1);
      expect(Number(c.getAttribute('r'))).toBeLessThan(2.2);
    }
    // The dots fade behind the leading one.
    const fade = outer.map((c) => Number(c.getAttribute('opacity')));
    expect(fade[0]).toBeGreaterThan(fade[1]);
    expect(fade[1]).toBeGreaterThan(fade[2]);
    const core = node.findByClass('olv-rce-core')[0];
    expect(core.children.map((c) => c.getAttribute('r'))).toEqual(['9', '2.4']);
    // The small inline emblem is a different drawing and is not touched.
    expect(node.findByClass('olv-bse-core')).toHaveLength(0);
  });

  it('turns the two groups opposite ways, pulses the core, and takes its colours from the tokens', () => {
    const CSS = read('../src/styles/99y6g-lit-run-card.css');
    expect(CSS).toMatch(/\.olv-rce-out \{[^}]*animation: olv-rce-turn 2\.8s linear infinite;/);
    expect(CSS).toMatch(/\.olv-rce-in \{[^}]*animation: olv-rce-turn-back 4\.2s linear infinite;/);
    expect(CSS).toMatch(/@keyframes olv-rce-turn \{ to \{ transform: rotate\(360deg\); \} \}/);
    expect(CSS).toMatch(/@keyframes olv-rce-turn-back \{ to \{ transform: rotate\(-360deg\); \} \}/);
    expect(CSS).toMatch(/@keyframes olv-rce-pulse \{\s*0%, 100% \{ transform: scale\(0\.86\); \}\s*50% \{ transform: scale\(1\); \}\s*\}/);
    expect(CSS).toMatch(/\.olv-rce-out circle \{ fill: var\(--cyan\); \}/);
    expect(CSS).toMatch(/\.olv-rce-core circle:first-child \{ fill: var\(--accent\); \}/);
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/\.olv-rce-out, \.olv-rce-in, \.olv-rce-core \{ animation: none; \}/);
    expect(CSS).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.olv-busy-scan--run circle \{ fill: CanvasText; \}/);
  });
});

describe('Analyse panel run card', () => {
  async function freshPanel() {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({});
    const root = panel.element as unknown as FakeEl;
    const status = root.findByClass('olv-analyse-status')[0];
    return { panel, root, status };
  }

  it('shows the card with the stage track in the status line, which stays a polite live region', async () => {
    const { panel, status } = await freshPanel();
    panel.setBusy(true);
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.findByClass('olv-run-card')).toHaveLength(1);
    expect(status.findByClass('olv-run-card-title')[0].textContent).toBe('Analysing terrain');
    expect(status.findByClass('olv-lt-track')).toHaveLength(1);
    // Everything but the title is hidden from assistive technology, so the
    // region speaks once at the start and never each second.
    const card = status.findByClass('olv-run-card')[0];
    const spoken = (n: FakeEl): string =>
      n.getAttribute('aria-hidden') === 'true' ? '' : [n.ownText, ...n.children.map(spoken)].filter(Boolean).join(' ');
    status.findByClass('olv-run-card-elapsed')[0].textContent = '5 s elapsed';
    expect(spoken(card)).toBe('Analysing terrain');
  });

  it('removes the card when the run ends', async () => {
    const { panel, root, status } = await freshPanel();
    panel.setBusy(true);
    panel.setBusy(false);
    panel.setStatus('Done.');
    expect(root.findByClass('olv-run-card')).toHaveLength(0);
    expect(status.textContent).toBe('Done.');
  });
});

describe('run card stylesheet', () => {
  const CSS = read('../src/styles/99y6g-lit-run-card.css');

  it('keeps the elapsed line one fixed row of tabular digits', () => {
    const rule = CSS.match(/\.olv-run-card-elapsed\.olv-busy-wait \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/min-height:/);
    expect(rule).toMatch(/white-space: nowrap/);
    expect(read('../src/styles/99y6-lit-track.css')).toMatch(/\.olv-lt-fact \{[^}]*font-variant-numeric: tabular-nums/);
  });

  it('draws its rings with shadows, so the card adds no bordered box to the rail', () => {
    expect(CSS).toMatch(/\.olv-run-card \{[^}]*border: 0;[^}]*box-shadow: inset/);
    expect(CSS).toMatch(/\.olv-run-card \.olv-lt-dot \{[^}]*border: 0;/);
  });

  it('stops its own motion under reduced motion', () => {
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/\.olv-run-card \.olv-lt-dot\.is-next \{ animation: none; \}/);
  });
});
