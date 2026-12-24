/**
 * The location bar and the palette's Go to Contour Studio while the Contours
 * page holds Contour Studio out of view (the terrain run belongs to another
 * scan): the entry is not offered, its launcher is not clicked, and a Contour
 * Studio left open under the hidden section is not treated as open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionLogDom, SNode, uninstallSessionLogDom, type SDoc } from './helpers/sessionLogDom';
import type { Action } from '../src/ui/actionRegistry';
import type { WorkspaceRouter } from '../src/app/workspace/workspaceRouter';

let doc: SDoc;
/** Bars made by `setup`, disposed before the test DOM is removed. */
const bars: Array<{ dispose(): void }> = [];

const append = SNode.prototype.append;

beforeEach(() => {
  doc = installSessionLogDom();
  (globalThis as Record<string, unknown>).HTMLInputElement = class {};
  // The Back control mixes text with its spans: a string becomes a text node.
  SNode.prototype.append = function (this: SNode, ...kids: Array<SNode | string>): void {
    append.call(this, ...kids.map((k) => {
      if (typeof k !== 'string') return k;
      const t = new SNode('#text');
      t.textContent = k;
      return t;
    }));
  };
});
afterEach(() => {
  for (const b of bars.splice(0)) b.dispose();
  SNode.prototype.append = append;
  uninstallSessionLogDom();
  delete (globalThis as Record<string, unknown>).HTMLInputElement;
  vi.useRealTimers();
});

function node(tag: string, className: string, ...kids: SNode[]): SNode {
  const n = new SNode(tag);
  n.className = className;
  n.append(...kids);
  return n;
}

/** `querySelector` with one descendant step (`.a .b`), as the bar's launcher selectors use. */
function withDescendants(d: SDoc): void {
  const one = d.body.querySelectorAll.bind(d.body);
  d.querySelector = (sel: string): SNode | null => {
    const parts = sel.trim().split(/\s+/);
    const last = parts.pop()!;
    return one(last).find((n) => parts.every((p) => !!n.parent?.closest(p))) ?? null;
  };
}

async function setup() {
  const { createLocationBar } = await import('../src/ui/locationBar');
  withDescendants(doc);
  const launch = node('button', 'olv-contour-launcher-action');
  const click = vi.fn();
  launch.addEventListener('click', click);
  // Contour Studio already open for the run's own scan.
  const deliverable = node('div', 'olv-analyse-contour-deliverable', node('div', 'olv-contour-studio'));
  Object.defineProperty(deliverable, 'childElementCount', { get: () => deliverable.children.length });
  const part = node('div', 'olv-analyse-part olv-analyse-part-contours', node('div', 'olv-analyse-contour-launcher', launch), deliverable);
  const head = node('div', 'olv-msheet-head');
  const sheet = node('div', 'olv-mobile-sheet', head);
  doc.body.append(part, sheet);
  const win = { listeners: [] as Array<(e: unknown) => void>, addEventListener(_t: string, fn: (e: unknown) => void) { this.listeners.push(fn); }, removeEventListener() {} };
  (doc as unknown as { defaultView: unknown }).defaultView = win;
  let route = { mode: 'analyse' as const, page: 'contours' as string | null };
  const navigate = vi.fn((to: { mode: 'analyse'; page: string | null }) => { route = to; });
  const router = { route: () => route, navigate } as unknown as WorkspaceRouter;
  const pages = {
    analyse: {
      terrain: { title: 'Terrain', element: () => null },
      contours: { title: 'Contours', element: () => null, parent: 'terrain' },
    },
  };
  const openAnalysePage = vi.fn();
  const bar = createLocationBar({
    router, pages, sheet: sheet as unknown as HTMLElement, hasScan: () => true, isMobile: () => false,
    runAction: vi.fn(), openAnalysePage, doc: doc as unknown as Document,
  });
  bars.push(bar);
  const here = (): string => head.children[0]!.dataset.here ?? '';
  const goToStudio = (): Action => {
    let list: readonly Action[] = [];
    doc.fire('olv-palette-open', { target: doc.body, detail: { add: (l: readonly Action[]) => { list = l; } } });
    return list.find((a) => a.id === 'goto.workspace.contour-studio')!;
  };
  const escape = (target: SNode = doc.body): void => {
    const ev = { key: 'Escape', target, repeat: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    doc.fire('keydown', ev);
    for (const fn of win.listeners) fn(ev);
  };
  return { bar, part, deliverable, click, here, goToStudio, escape, navigate, openAnalysePage };
}

describe('Go to Contour Studio while its section is held out of view', () => {
  it('is offered, and opens Contour Studio, while the section shows', async () => {
    vi.useFakeTimers();
    const t = await setup();
    expect(t.here()).toBe('Contour Studio');
    const entry = t.goToStudio();
    expect(entry.unavailable).toBeUndefined();
    entry.run();
    vi.runAllTimers();
    expect(t.click).toHaveBeenCalledTimes(1);
  });

  it('is not offered and clicks nothing while the run belongs to another scan', async () => {
    vi.useFakeTimers();
    const t = await setup();
    t.part.classList.add('olv-hidden');
    const entry = t.goToStudio();
    expect(entry.unavailable).toBe('Run the terrain analysis first; it opens from its page when available.');
    entry.run();
    vi.runAllTimers();
    expect(t.click).not.toHaveBeenCalled();
  });

  it('is not offered and clicks nothing while the run is out of date and its launcher is hidden', async () => {
    vi.useFakeTimers();
    const t = await setup();
    t.part.children[0]!.classList.add('olv-hidden');
    const entry = t.goToStudio();
    expect(entry.unavailable).toBe('Run the terrain analysis first; it opens from its page when available.');
    entry.run();
    vi.runAllTimers();
    expect(t.click).not.toHaveBeenCalled();
  });

  it('a Contour Studio open when the run goes out of date is closed: the bar, Back and Go to agree, and it opens again once current', async () => {
    vi.useFakeTimers();
    const { syncStaleContourLauncher, STALE_CONTOUR_ACTION_TIP } = await import('../src/ui/contourStudioLauncher');
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const t = await setup();
    t.click.mockImplementation(() => t.deliverable.classList.remove('olv-hidden'));
    const geojson = node('button', 'olv-cs-export');
    t.deliverable.children[0]!.append(geojson);
    geojson.focus();
    expect(t.here()).toBe('Contour Studio');
    // The classes changed after the run.
    syncStaleContourLauncher(t.part as unknown as HTMLElement, FRESHNESS_STANDING.classification);
    expect(t.deliverable.classList.contains('olv-hidden')).toBe(true);
    t.bar.update();
    expect(t.here()).toBe('Contours');
    // Focus moves from the closed Studio to the card that says why.
    const card = t.part.querySelector('.olv-contour-launcher-stale')!;
    expect(doc.activeElement).toBe(card.querySelector('.olv-contour-launcher-title'));
    const action = card.querySelector('.olv-contour-launcher-action')! as unknown as { disabled: boolean; title: string };
    expect(action.disabled).toBe(true);
    expect(action.title).toBe(STALE_CONTOUR_ACTION_TIP);
    expect(t.goToStudio().unavailable).toBe('Run the terrain analysis first; it opens from its page when available.');
    // Escape is Back to Terrain: no closed Studio to close first.
    t.escape();
    expect(t.navigate).toHaveBeenLastCalledWith({ mode: 'analyse', page: 'terrain' });
    // The run is current again (the clip or classes put back): Go to opens the Studio.
    t.navigate({ mode: 'analyse', page: 'contours' });
    syncStaleContourLauncher(t.part as unknown as HTMLElement, FRESHNESS_STANDING.clip);
    // A new reason replaces the card; focus follows it.
    const next = t.part.querySelector('.olv-contour-launcher-stale')!;
    expect(next).not.toBe(card);
    expect(doc.activeElement).toBe(next.querySelector('.olv-contour-launcher-title'));
    syncStaleContourLauncher(t.part as unknown as HTMLElement, null);
    expect(t.part.querySelector('.olv-contour-launcher-stale')).toBeNull();
    // Focus that was on the card goes to the launcher that took its place.
    expect(doc.activeElement).toBe(t.part.querySelector('.olv-contour-launcher-action'));
    t.bar.update();
    expect(t.here()).toBe('Contours');
    const entry = t.goToStudio();
    expect(entry.unavailable).toBeUndefined();
    entry.run();
    vi.runAllTimers();
    expect(t.click).toHaveBeenCalledTimes(1);
    t.bar.update();
    expect(t.here()).toBe('Contour Studio');
  });

  it('a Contour Studio left open under the hidden section is not where the user is', async () => {
    const t = await setup();
    t.part.classList.add('olv-hidden');
    t.bar.update();
    expect(t.here()).toBe('Contours');
    // Escape goes back to Terrain instead of closing the hidden Contour Studio.
    t.escape();
    expect(t.navigate).toHaveBeenCalledWith({ mode: 'analyse', page: 'terrain' });
    expect(t.deliverable.classList.contains('olv-hidden')).toBe(false);
  });

  it('leaves Escape to a side panel that holds the focus', async () => {
    const t = await setup();
    t.part.classList.add('olv-hidden');
    t.bar.update();
    const inside = node('button', 'olv-checkpoint-row');
    doc.body.append(node('aside', 'olv-review-panel', inside));
    t.escape(inside);
    expect(t.navigate).not.toHaveBeenCalled();
    t.escape();
    expect(t.navigate).toHaveBeenCalledTimes(1);
  });

  it('a repaint scheduled before dispose does not run after it', async () => {
    vi.useFakeTimers();
    const t = await setup();
    t.part.classList.add('olv-hidden');
    t.bar.update();
    // Escape is Back to Terrain and schedules a repaint.
    t.escape();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    t.bar.dispose();
    const create = vi.spyOn(doc, 'createElement');
    vi.runAllTimers();
    expect(create).not.toHaveBeenCalled();
  });
});
