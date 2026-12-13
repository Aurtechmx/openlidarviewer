/**
 * The Export tab's Session row: Save session and Open session, for someone
 * with annotations or saved views and no measurement, or a fresh scan, who
 * never sees the Measurements panel. Each button runs the registry action the
 * command palette and the Measurements panel run, by its id, so the session
 * logic stays in one place. Without a way to run actions the row is not shown.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { ACTION_TITLES, SAVE_SESSION_HINT } from '../src/ui/actionDescriptors';

beforeAll(() => { installLiveFakeDom(); });

async function panel(extra: Record<string, unknown> = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const p = new ExportPanel({
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    ...extra,
  } as ConstructorParameters<typeof ExportPanel>[0]);
  return { p, root: p.element as unknown as FakeEl };
}

const sessionGroup = (root: FakeEl): FakeEl | undefined =>
  root.find((e) => e.hasClass('olv-export-product-group') && e.find((l) => l.hasClass('olv-bc-section-label'))?.textContent === 'Session');
const button = (group: FakeEl, label: string): FakeEl | undefined =>
  group.find((e) => e.tagName === 'button' && e.textContent === label);

describe('Export panel Session row', () => {
  it('runs the palette actions for Save session and Open session', async () => {
    const ran: string[] = [];
    const { root } = await panel({ runAction: (id: string) => { ran.push(id); } });
    const group = sessionGroup(root);
    expect(group, 'no Session row in Products').toBeDefined();
    const save = button(group!, ACTION_TITLES['session.export'])!;
    const open = button(group!, ACTION_TITLES['session.open'])!;
    expect(save.disabled).toBe(false);
    expect(open.disabled).toBe(false);
    save.fire('click');
    open.fire('click');
    expect(ran).toEqual(['session.export', 'session.open']);
  });

  it('says Save session stores class changes, as the save does', async () => {
    const { root } = await panel({ runAction: () => {} });
    const save = button(sessionGroup(root)!, ACTION_TITLES['session.export'])!;
    expect(save.title).toBe(SAVE_SESSION_HINT);
    expect(save.title).toMatch(/stores the class changes of a loaded scan when they fit in the file/);
    expect(save.title).not.toMatch(/not stored/);
  });

  it('is offered with no measurement placed', async () => {
    const { root } = await panel({
      runAction: () => {},
      measurementCount: () => 0,
      exportMeasurements: () => {},
    });
    expect(sessionGroup(root)).toBeDefined();
  });

  it('is not shown when the host cannot run actions', async () => {
    const { root } = await panel({ measurementCount: () => 0, exportMeasurements: () => {} });
    expect(sessionGroup(root)).toBeUndefined();
  });
});

/** The note line under the Session row's buttons. */
const sessionNote = (group: FakeEl): FakeEl | undefined =>
  group.find((e) => e.tagName === 'span' && e.hasClass('olv-export-fullres-hint'));
const flush = (): Promise<void> => new Promise((r) => setTimeout(r));

describe('Export panel Session row when an action does not run', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('says so under the row when the part that runs it cannot load offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { p, root } = await panel({
      runAction: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/actionRegistry.js')),
    });
    const group = sessionGroup(root)!;
    expect(sessionNote(group)!.ownText).toBe('');
    button(group, ACTION_TITLES['session.export'])!.fire('click');
    await flush();
    expect(sessionNote(group)!.ownText).toBe(`${ACTION_TITLES['session.export']} could not load. You are offline. Try again when back online.`);
    expect(sessionNote(group)!.getAttribute('role')).toBe('status');
    // A re-render keeps the reason in view; the next press clears it.
    p.refresh();
    const again = sessionGroup(root)!;
    expect(sessionNote(again)!.ownText).toContain('could not load');
    button(again, ACTION_TITLES['session.open'])!.fire('click');
    expect(sessionNote(again)!.ownText).toBe('');
    await flush();
    expect(sessionNote(again)!.ownText).toBe(`${ACTION_TITLES['session.open']} could not load. You are offline. Try again when back online.`);
  });

  it('names an action that throws', async () => {
    const { root } = await panel({ runAction: () => { throw new Error('No scan is open.'); } });
    const group = sessionGroup(root)!;
    button(group, ACTION_TITLES['session.export'])!.fire('click');
    expect(sessionNote(group)!.ownText).toBe(`${ACTION_TITLES['session.export']} did not complete. No scan is open.`);
  });

  it('says nothing when the action runs', async () => {
    const { root } = await panel({ runAction: () => Promise.resolve() });
    const group = sessionGroup(root)!;
    button(group, ACTION_TITLES['session.export'])!.fire('click');
    await flush();
    expect(sessionNote(group)!.ownText).toBe('');
  });
});

describe('Export panel Session row actions load before the first press', () => {
  it('asks for them once, with no action, the first time the panel is shown', async () => {
    const ran: (string | null)[] = [];
    const { p } = await panel({ runAction: (id: string | null) => { ran.push(id); } });
    expect(ran).toEqual([]);
    p.setVisible(true);
    p.setVisible(false);
    p.setVisible(true);
    expect(ran).toEqual([null]);
  });

  it('a failed load is quiet and asked for again the next time the panel is shown', async () => {
    const ran: (string | null)[] = [];
    const { p, root } = await panel({ runAction: (id: string | null) => { ran.push(id); return Promise.reject(new Error('offline')); } });
    p.setVisible(true);
    await flush();
    expect(sessionNote(sessionGroup(root)!)!.ownText).toBe('');
    p.setVisible(true);
    expect(ran).toEqual([null, null]);
  });
});
