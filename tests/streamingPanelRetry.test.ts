/**
 * The streaming panel's retry of parts that did not load: when it is offered,
 * what the panel says, and where keyboard focus goes when it is withdrawn.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StreamingPanel } from '../src/ui/StreamingPanel';
import { evaluateRefinementReadiness } from '../src/render/streaming/refinementReadiness';
import { buildStreamingDiagnostics } from '../src/render/streaming/streamingDiagnostics';
import { installStreamingPanelDom, streamingPanelCallbacks } from './helpers/streamingPanelFixture';
import { FakeEl } from './support/streamingPanelDom';
import { extra } from './support/streamingDiagnosticsFixture';

/** The recording stub, with the attributes and the focus this test reads. */
class El extends FakeEl {
  readonly attrs: Record<string, string> = {};
  override setAttribute(...[k, v]: string[]): void { this.attrs[k] = v; }
  constructor(tag: string) {
    super(tag);
    const toggle = this.classList.toggle.bind(this.classList);
    this.classList.toggle = (c, on) => {
      toggle(c, on);
      if (c === 'olv-hidden') hiddenNow.set(this, this.classList.contains(c));
    };
  }
  focus(): void { (document as unknown as { activeElement: unknown }).activeElement = this; }
}

const hiddenNow = new Map<FakeEl, boolean>();
const NONE = { missing: 0, retrying: 0 };
let panel: StreamingPanel;
let callbacks: ReturnType<typeof streamingPanelCallbacks>;
let root: El;
/** The path from the panel root to `el`, both included. */
function pathTo(el: FakeEl, from: FakeEl = root): FakeEl[] {
  if (from === el) return [el];
  for (const c of from.children) {
    const rest = pathTo(el, c);
    if (rest.length > 0) return [from, ...rest];
  }
  return [];
}
/** Whether nothing inside the panel hides `el`. The stub keeps toggled classes apart from the built ones. */
const shown = (el: FakeEl): boolean =>
  pathTo(el).slice(1).every((e) => (hiddenNow.get(e) ?? e.className.includes('olv-hidden')) === false);
const button = (): El => root.findByText('Retry missing tiles')[0] as El;
const row = (): FakeEl => pathTo(button()).at(-2)!;
const line = (): El => root.children[root.children.indexOf(row()) - 1] as El;
const phase = (): El => root.children.find((c) => c.className === 'olv-streaming-phase') as El;

beforeAll(() => installStreamingPanelDom((tag) => new El(tag)));
beforeEach(async () => {
  const { StreamingPanel } = await import('../src/ui/StreamingPanel');
  callbacks = streamingPanelCallbacks();
  panel = new StreamingPanel(callbacks);
  root = panel.element as unknown as El;
});

describe('StreamingPanel retry of missing tiles', () => {
  it('is offered only while something has used up its tries', () => {
    expect(shown(button())).toBe(false);
    panel.setMissing(3, NONE);
    expect(shown(button())).toBe(true);
    expect(line().textContent).toBe('3 tiles could not load.');
    panel.setMissing(1, { missing: 2, retrying: 0 });
    expect(line().textContent).toBe('1 tile and 2 index pages could not load.');
    panel.setMissing(0, { missing: 0, retrying: 1 });
    expect(shown(button())).toBe(false);
    expect(line().textContent).toBe('Reading 1 index page again.');
    panel.setMissing(0, NONE);
    expect(line().textContent).toBe('');
  });

  it('tells tiles that loaded and could not be drawn from tiles that did not load', () => {
    panel.setMissing(1, NONE, 1);
    expect(shown(button())).toBe(true);
    expect(line().textContent).toBe('1 tile loaded but could not be drawn.');
    panel.setMissing(5, { missing: 1, retrying: 0 }, 2);
    expect(line().textContent).toBe('3 tiles and 1 index page could not load. 2 tiles loaded but could not be drawn.');
  });

  it('is not offered for a page the file itself has wrong, or once the file on the server changed', () => {
    panel.setMissing(0, { missing: 1, retrying: 0, final: 1 });
    expect(shown(button())).toBe(false);
    expect(line().textContent).toBe('1 index page is damaged or contradicts the others, so its part of the scan is left out.');
    panel.setMissing(2, { missing: 1, retrying: 0, changed: true });
    expect(shown(button())).toBe(false);
    expect(line().textContent).toBe('2 tiles and 1 index page could not load: the file on the server changed. Open it again to read the current version.');
    // Control: beside a damaged page, one that did not load can still arrive.
    panel.setMissing(0, { missing: 3, retrying: 0, final: 2 });
    expect(shown(button())).toBe(true);
    expect(line().textContent).toBe('1 index page could not load. 2 index pages are damaged or contradict the others, so their part of the scan is left out.');
  });

  it('says it in a status region outside the hidden row, so a screen reader hears it', () => {
    expect(line().attrs.role).toBe('status');
    expect(shown(line())).toBe(true);
  });

  it('is a button that asks for the retry', () => {
    panel.setMissing(1, NONE);
    button().click();
    expect(callbacks.onRetryMissing).toHaveBeenCalledTimes(1);
  });

  it('hands keyboard focus to the phase line when it goes away', () => {
    panel.setMissing(1, NONE);
    button().focus();
    panel.setMissing(0, NONE);
    expect(document.activeElement).toBe(phase());
  });

  it('does not call a view ready while index pages are missing', () => {
    const facts = { wantedCount: 2, residentCount: 2, inFlightCount: 0, queuedCount: 0, decodedPendingCount: 0, failedCount: 0 };
    const settled = buildStreamingDiagnostics(facts, evaluateRefinementReadiness(facts), extra());
    panel.setMissing(0, { missing: 1, retrying: 0 });
    panel.setViewDiagnostics(settled);
    expect(phase().textContent).toBe('Current view may be incomplete: 1 index page could not load');
    panel.setMissing(0, NONE);
    panel.setViewDiagnostics(settled);
    expect(phase().textContent).toBe('Current view ready');
  });

  it('is withdrawn when another scan takes the panel', () => {
    panel.setMissing(2, NONE);
    panel.resetForScan();
    expect(shown(button())).toBe(false);
    expect(line().textContent).toBe('');
  });

  it('restates the octree row when the hierarchy grew', () => {
    panel.setSummary({ fileName: 'a', pointFormat: 6, sourcePoints: 1, width: 1, depth: 1, height: 1, octreeDepth: 1, nodeCount: 4 });
    panel.setOctree(3, 9);
    expect(root.textContent).toContain('depth 3 · 9 nodes');
    // The row belongs to the scan that was open; the next one brings its own.
    panel.resetForScan();
    panel.setOctree(7, 100);
    expect(root.textContent).not.toContain('100 nodes');
  });
});
