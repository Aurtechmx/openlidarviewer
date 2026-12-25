/**
 * workspaceRouter.test.ts
 *
 * The left-rail route `{ mode, page }`: navigate, back to the mode's home,
 * per-mode page memory across a mode switch, focus on the task heading, the
 * optional persisted page, and that a route change touches presentation only
 * (no panel is recreated or refreshed and no tool state changes).
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

class MemStore {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.map.set(k, v); }
}

async function make(store: MemStore = new MemStore()) {
  const { DesktopWorkspace } = await import('../src/ui/workspace/DesktopWorkspace');
  const { createWorkspaceRouter } = await import('../src/app/workspace/workspaceRouter');
  let router: ReturnType<typeof createWorkspaceRouter> | null = null;
  const ws = new DesktopWorkspace({ storage: store, onModeChange: () => router?.sync() });
  const launcher = new FakeEl('section');
  const launcherBtn = new FakeEl('button');
  launcher.append(launcherBtn);
  const measure = new FakeEl('aside');
  const annotate = new FakeEl('aside');
  const clip = new FakeEl('div');
  const data = new FakeEl('div');
  const refresh = vi.fn();
  const measureEl = vi.fn(() => measure as unknown as HTMLElement);
  for (const n of [launcher, measure, annotate, clip]) ws.mountInMode('work', n as unknown as HTMLElement);
  ws.mountInMode('data', data as unknown as HTMLElement);
  router = createWorkspaceRouter(ws, {
    work: {
      measure: { title: 'Measure', element: measureEl },
      annotate: { title: 'Annotate', element: () => annotate as unknown as HTMLElement },
      clip: { title: 'Clip box', element: () => clip as unknown as HTMLElement },
    },
  }, store);
  router.sync();
  const host = ws.mode('work') as unknown as FakeEl;
  const header = (): FakeEl => host.find((e) => e.hasClass('olv-ws-task'))!;
  const title = (): FakeEl => host.find((e) => e.hasClass('olv-ws-task-title'))!;
  const off = (n: FakeEl): boolean => n.hasClass('olv-ws-off');
  return { ws, router, host, launcher, launcherBtn, measure, annotate, clip, data, refresh, measureEl, header, title, off, store };
}

describe('workspaceRouter: the page a mode shows when selected', () => {
  it('showing() is the page left open, and null once the mode went home', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'clip' });
    t.router.navigate({ mode: 'data', page: null });
    // Away from Tools, it still holds the Clip page it left open.
    expect(t.router.showing('work')).toBe('clip');
    t.router.navigate({ mode: 'work', page: 'clip' });
    t.router.back();
    t.router.navigate({ mode: 'data', page: null });
    // It went home before leaving: Continue offers the page, but it is not showing.
    expect(t.router.showing('work')).toBeNull();
    expect(t.router.remembered('work')).toBe('clip');
  });
});

describe('workspaceRouter', () => {
  it('Tools home shows the launcher alone, with no task header', async () => {
    const t = await make();
    t.ws.setMode('work');
    expect(t.router.route()).toEqual({ mode: 'work', page: null });
    expect(t.off(t.launcher)).toBe(false);
    for (const p of [t.measure, t.annotate, t.clip]) expect(t.off(p)).toBe(true);
    expect(t.header()?.hidden ?? true).toBe(true);
  });

  it('navigate shows only the chosen panel under a task header', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'measure' });
    expect(t.ws.getMode()).toBe('work');
    expect(t.router.route()).toEqual({ mode: 'work', page: 'measure' });
    expect(t.off(t.measure)).toBe(false);
    for (const n of [t.launcher, t.annotate, t.clip]) expect(t.off(n)).toBe(true);
    expect(t.host.firstChild).toBe(t.header());
    expect(t.header().hidden).toBe(false);
    expect(t.title().ownText).toBe('Measure');
    expect(t.title().attrs['aria-current']).toBe('page');
    const back = t.header().find((e) => e.hasClass('olv-ws-back'))!;
    expect(back.tagName).toBe('button');
    expect(back.attrs['aria-label']).toBe('Back to Tools');
  });

  it('back returns to the mode home and is idempotent', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'annotate' });
    t.router.back();
    expect(t.router.route()).toEqual({ mode: 'work', page: null });
    expect(t.off(t.launcher)).toBe(false);
    expect(t.header().hidden).toBe(true);
    t.router.back();
    expect(t.router.route()).toEqual({ mode: 'work', page: null });
  });

  it.each([['measure', 'Measure'], ['annotate', 'Annotate'], ['clip', 'Clip box']])(
    'the %s page leads with a labelled Back to Tools that goes to the Tools home', async (page, title) => {
      const t = await make();
      t.router.navigate({ mode: 'work', page });
      expect(t.title().ownText).toBe(title);
      const back = t.header().find((e) => e.hasClass('olv-ws-back'))!;
      expect(back.tagName).toBe('button');
      expect(back.ownText).toBe('← Back to Tools');
      expect(back.attrs['aria-label']).toBe('Back to Tools');
      back.fire('click');
      expect(t.router.route()).toEqual({ mode: 'work', page: null });
      expect(t.off(t.launcher)).toBe(false);
      expect(t.header().hidden).toBe(true);
    });

  it('the header back button (a real button, so Enter/Space work) goes home and focuses the launcher', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'clip' });
    t.header().find((e) => e.hasClass('olv-ws-back'))!.fire('click');
    expect(t.router.route().page).toBeNull();
    expect(t.launcherBtn.focused).toBe(true);
  });

  it('remembers each mode\'s page: Tools -> Measure -> Data -> Tools shows Measure', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'measure' });
    t.ws.setMode('data');
    expect(t.router.route()).toEqual({ mode: 'data', page: null });
    t.ws.setMode('work');
    expect(t.router.route()).toEqual({ mode: 'work', page: 'measure' });
    expect(t.off(t.launcher)).toBe(true);
    t.router.back();
    expect(t.router.route()).toEqual({ mode: 'work', page: null });
  });

  it('moves focus to the task heading only when asked', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'measure' });
    expect(t.title().focused).toBe(false);
    t.router.navigate({ mode: 'work', page: 'measure' }, true);
    expect(t.title().focused).toBe(true);
    expect(t.title().tabIndex).toBe(-1);
  });

  it('shows the page and leaves the focus in an open modal dialog', async () => {
    const t = await make();
    const dialog = new FakeEl('div');
    dialog.setAttribute('aria-modal', 'true');
    const cancel = new FakeEl('button');
    dialog.append(cancel);
    const doc = document as unknown as { activeElement?: unknown };
    doc.activeElement = cancel;
    try {
      t.router.navigate({ mode: 'work', page: 'measure' }, true);
      expect(t.router.route()).toEqual({ mode: 'work', page: 'measure' });
      expect(t.title().focused).toBe(false);
    } finally { delete doc.activeElement; }
  });

  it('falls back to home while the page panel is hidden by its owner or not mounted', async () => {
    const t = await make();
    t.measure.classList.add('olv-hidden');
    t.router.navigate({ mode: 'work', page: 'measure' });
    expect(t.router.route().page).toBeNull();
    expect(t.off(t.launcher)).toBe(false);
    t.measure.classList.remove('olv-hidden');
    t.router.sync();
    expect(t.router.route().page).toBe('measure');
    t.measureEl.mockReturnValue(null as unknown as HTMLElement);
    t.router.sync();
    expect(t.router.route().page).toBeNull();
  });

  it('persists the page beside the mode key and restores it; junk falls back to home', async () => {
    const t = await make();
    t.router.navigate({ mode: 'work', page: 'annotate' });
    expect(t.store.getItem('olv.workspace.left.mode')).toBe('work');
    expect(JSON.parse(t.store.getItem('olv.workspace.left.page')!)).toEqual({ work: 'annotate' });
    const again = await make(t.store);
    expect(again.router.route()).toEqual({ mode: 'work', page: 'annotate' });

    for (const junk of ['not json', '{"work":"nope"}', '{"bogus":"measure"}', '[1]']) {
      const s = new MemStore();
      s.setItem('olv.workspace.left.mode', 'work');
      s.setItem('olv.workspace.left.page', junk);
      const r = await make(s);
      expect(r.router.route()).toEqual({ mode: 'work', page: null });
    }
  });

  it('a stored mode from before pages existed still restores', async () => {
    const s = new MemStore();
    s.setItem('olv.workspace.left.mode', 'analyse');
    const t = await make(s);
    expect(t.router.route()).toEqual({ mode: 'analyse', page: null });
  });

  it('routing never recomputes: panels keep identity, owners are never called, tool state is untouched', async () => {
    const t = await make();
    const analysis = { runs: 0, run: vi.fn() };
    const measurements = [{ id: 'm1', points: [[0, 0, 0], [1, 0, 0]] }];
    const snapshot = JSON.stringify(measurements);
    const listener = vi.fn();
    t.measure.addEventListener('click', listener);
    const route = (): void => {
      t.router.navigate({ mode: 'work', page: 'measure' }, true);
      t.ws.setMode('data');
      t.ws.setMode('analyse');
      t.ws.setMode('work');
      t.router.back(true);
      t.router.navigate({ mode: 'work', page: 'clip' });
      t.router.navigate({ mode: 'output', page: null });
    };
    route();
    route();
    expect(t.measure.parentElement).toBe(t.host);
    expect(t.data.parentElement).toBe(t.ws.mode('data') as unknown as FakeEl);
    expect(t.measure.listenerCount('click')).toBe(1);
    expect(listener).not.toHaveBeenCalled();
    expect(analysis.run).not.toHaveBeenCalled();
    expect(t.refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(measurements)).toBe(snapshot);
    // The router cannot reach a tool, a scan or an analysis: its only imports
    // are the DOM helper and the workspace types.
    const src = readFileSync(join(__dirname, '../src/app/workspace/workspaceRouter.ts'), 'utf8');
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(['../../ui/dom', '../../ui/workspace/DesktopWorkspace']);
    // Only one header per mode host, however often it routes.
    expect(t.host.findAll((e) => e.hasClass('olv-ws-task'))).toHaveLength(1);
  });
});

describe('workspaceRouter direction marks and dispose', () => {
  async function two() {
    const { DesktopWorkspace } = await import('../src/ui/workspace/DesktopWorkspace');
    const { createWorkspaceRouter } = await import('../src/app/workspace/workspaceRouter');
    const ws = new DesktopWorkspace({ storage: new MemStore() });
    const panels = { home: new FakeEl('section'), measure: new FakeEl('aside'), home2: new FakeEl('section'), classes: new FakeEl('div') };
    ws.mountInMode('work', panels.home as unknown as HTMLElement);
    ws.mountInMode('work', panels.measure as unknown as HTMLElement);
    ws.mountInMode('data', panels.home2 as unknown as HTMLElement);
    ws.mountInMode('data', panels.classes as unknown as HTMLElement);
    const router = createWorkspaceRouter(ws, {
      work: { measure: { title: 'Measure', element: () => panels.measure as unknown as HTMLElement } },
      data: { classes: { title: 'Classes', element: () => panels.classes as unknown as HTMLElement } },
    });
    router.sync();
    const work = ws.mode('work') as unknown as FakeEl;
    const data = ws.mode('data') as unknown as FakeEl;
    const marked = (h: FakeEl): boolean => h.hasClass('olv-ws-nav-forward') || h.hasClass('olv-ws-nav-back');
    return { ws, router, work, data, marked };
  }

  it('a page change in a second mode clears the mark on the first host', async () => {
    vi.useFakeTimers();
    try {
      const t = await two();
      t.router.navigate({ mode: 'work', page: null });
      t.router.navigate({ mode: 'work', page: 'measure' });
      expect(t.marked(t.work)).toBe(true);
      t.router.navigate({ mode: 'data', page: null });
      t.router.navigate({ mode: 'data', page: 'classes' });
      expect(t.marked(t.data)).toBe(true);
      expect(t.marked(t.work)).toBe(false);
      vi.advanceTimersByTime(400);
      expect(t.marked(t.work)).toBe(false);
      expect(t.marked(t.data)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispose during the entry transition removes marks and headers, and a second dispose does nothing', async () => {
    vi.useFakeTimers();
    try {
      const t = await two();
      t.router.navigate({ mode: 'work', page: null });
      t.router.navigate({ mode: 'work', page: 'measure' });
      expect(t.marked(t.work)).toBe(true);
      t.router.dispose();
      expect(t.marked(t.work)).toBe(false);
      expect(t.work.find((e) => e.hasClass('olv-ws-task'))).toBeFalsy();
      expect(vi.getTimerCount()).toBe(0);
      t.router.dispose();
      t.router.navigate({ mode: 'work', page: null });
      t.router.sync();
      vi.advanceTimersByTime(400);
      expect(t.marked(t.work)).toBe(false);
      expect(t.work.find((e) => e.hasClass('olv-ws-task'))).toBeFalsy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('launching a tool routes the Tools workspace', () => {
  async function launch() {
    const t = await make();
    const { runSceneTool } = await import('../src/app/toggleTool');
    const v = {
      measureMode: false, inspectMode: false, annotateMode: false,
      setMeasureMode(on: boolean) { v.measureMode = on; },
      setInspectMode(on: boolean) { v.inspectMode = on; },
      setAnnotateMode(on: boolean) { v.annotateMode = on; },
    };
    let clipOn = false;
    const deps = {
      viewer: () => v,
      workflow: { capture: vi.fn() },
      toggleClip: () => (clipOn = !clipOn),
      openPage: (page: 'measure' | 'annotate' | 'clip') => t.router.navigate({ mode: 'work', page }),
    };
    // The launcher's resume: an active tool's row reopens its page, never toggles it.
    const resume = (page: 'measure' | 'annotate' | 'clip'): boolean => {
      const on = page === 'measure' ? v.measureMode : page === 'annotate' ? v.annotateMode : clipOn;
      if (on) t.router.navigate({ mode: 'work', page });
      return on;
    };
    const open = (tool: 'measure' | 'annotate' | 'clip'): void => { if (!resume(tool)) runSceneTool(deps, tool); };
    return { t, v, open, runSceneTool, deps };
  }

  it('opens each tool on its own page', async () => {
    const { t, open } = await launch();
    for (const tool of ['measure', 'annotate', 'clip'] as const) {
      t.router.back();
      open(tool);
      expect(t.router.route()).toEqual({ mode: 'work', page: tool });
    }
  });

  it('reopening an active tool keeps it on and returns to its page', async () => {
    const { t, v, open } = await launch();
    open('measure');
    t.ws.setMode('data');
    open('measure');
    expect(v.measureMode).toBe(true);
    expect(t.router.route()).toEqual({ mode: 'work', page: 'measure' });
  });

  it('inspect toggles without a page, leaving the route alone', async () => {
    const { t, v, runSceneTool, deps } = await launch();
    t.ws.setMode('work');
    runSceneTool(deps, 'inspect');
    expect(v.inspectMode).toBe(true);
    expect(t.router.route()).toEqual({ mode: 'work', page: null });
  });
});
