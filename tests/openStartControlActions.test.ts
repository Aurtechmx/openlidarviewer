/**
 * Open from URL and Open public dataset are palette actions, so they stay
 * reachable once a scan is open and the start screen is gone. Each hands the
 * start screen's own control to the Stage, which keeps its checks and open
 * path; neither needs a scan.
 */
import { describe, it, expect, vi } from 'vitest';
import { contributeExportActions, type ExportActionDeps } from '../src/app/actions/exportActions';
import { ACTION_TITLES } from '../src/ui/actionDescriptors';
import { buildTestActionRegistry } from './helpers/actionRegistryFixture';

function actions(openStartControl = vi.fn()) {
  const deps = {
    saveSnapshot: vi.fn(), copyShareLink: vi.fn(), exportSession: vi.fn(), handleFile: vi.fn(), openScan: vi.fn(),
    openStartControl, exportReport: vi.fn(), buildCurrentStoryInputs: vi.fn(), showLassoToast: vi.fn(), hasScan: () => false,
  } as unknown as ExportActionDeps;
  return { list: contributeExportActions(deps), openStartControl };
}

describe('the start-screen open actions in the palette', () => {
  it('are named from the name table', () => {
    expect(ACTION_TITLES['open.url']).toBe('Open from URL…');
    expect(ACTION_TITLES['open.catalog']).toBe('Open public dataset…');
  });

  it('Open from URL lends the URL field', () => {
    const a = actions();
    const url = a.list.find((x) => x.id === 'open.url')!;
    expect(url.title).toBe(ACTION_TITLES['open.url']);
    expect(url.section).toBe('Data');
    void url.run();
    expect(a.openStartControl).toHaveBeenCalledWith('url');
  });

  it('Open public dataset lends the dataset picker', () => {
    const a = actions();
    const catalog = a.list.find((x) => x.id === 'open.catalog')!;
    expect(catalog.title).toBe(ACTION_TITLES['open.catalog']);
    void catalog.run();
    expect(a.openStartControl).toHaveBeenCalledWith('catalog');
  });

  it('are offered with no scan open', () => {
    const a = actions();
    for (const id of ['open.url', 'open.catalog']) {
      const action = a.list.find((x) => x.id === id)!;
      expect(action.unavailable, id).toBeUndefined();
    }
  });

  it('are in the assembled registry', () => {
    const ids = buildTestActionRegistry().map((a) => a.id);
    expect(ids).toContain('open.url');
    expect(ids).toContain('open.catalog');
  });
});
