/**
 * profileWorkbenchRuntimeDock.test.ts
 *
 * What the runtime keeps between a dock's controls and its section: a scatter
 * scope picked while the section is still being read, the sample-corridor
 * toggle from one dock to the next, the name a PNG is saved under, and the
 * refusal a PNG pressed too early gives.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProfileWorkbenchOptions } from '../src/ui/ProfileWorkbench';
import type { WorkbenchSectionScene } from '../src/app/profileWorkbenchSection';

interface Presented {
  scene: WorkbenchSectionScene;
  hooks: {
    onReady?: (plot: unknown) => void;
    onControls?: (controls: { setRawFilter(request: unknown): void; setGroundComparison(c: unknown): void }) => void;
  };
}

const h = vi.hoisted(() => ({
  mounts: [] as ProfileWorkbenchOptions[],
  presented: [] as Presented[],
  pngs: [] as { name: string; fileName?: string }[],
  shown: [] as unknown[],
}));

vi.mock('../src/lazyChunks', async (orig) => ({
  ...(await orig<typeof import('../src/lazyChunks')>()),
  loadProfileWorkbench: () =>
    Promise.resolve({
      mountProfileWorkbench: (_host: unknown, options: ProfileWorkbenchOptions) => {
        h.mounts.push(options);
        return { element: {}, close: () => {}, setStatus: () => {}, setTitle: () => {} };
      },
    }),
}));
vi.mock('../src/app/profileWorkbenchStage', () => ({
  createStageProfileWorkbench: () => ({ host: () => ({}), canDock: () => true, release: () => {} }),
}));
vi.mock('../src/app/profileWorkbenchSection', () => ({
  presentWorkbenchSection: (_handle: unknown, _id: string, scene: WorkbenchSectionScene, hooks: Presented['hooks']) => {
    h.presented.push({ scene, hooks });
    return () => scene.markSampleCorridor?.(null);
  },
  exportProfileSectionImagePng: (_plot: unknown, opts: { name: string; fileName?: string }) => {
    h.pngs.push(opts);
    return Promise.resolve();
  },
}));
vi.mock('../src/render/ProfileCorridorOverlay', () => ({
  ProfileCorridorOverlay: class {
    show(outline: unknown): void { h.shown.push(outline); }
  },
}));

const { createProfileWorkbenchRuntime } = await import('../src/app/profileWorkbenchRuntime');

function runtime(names: Record<string, string> = {}) {
  return createProfileWorkbenchRuntime({
    stage: { root: {} as HTMLElement },
    scene: {} as WorkbenchSectionScene,
    markerHost: () => ({}) as never,
    currentName: (id) => names[id] ?? null,
  });
}

const outline = { corners: [] } as never;

beforeEach(() => {
  h.mounts.length = 0;
  h.presented.length = 0;
  h.pngs.length = 0;
  h.shown.length = 0;
});

describe('a scatter scope picked while the section is still being read', () => {
  it('is applied once the plot is ready', async () => {
    const live = runtime();
    expect(await live.open({ id: 'p', kind: 'profile', name: 'P' })).toBe(true);
    h.mounts[0]!.onRawScope!('ground');
    const setRawFilter = vi.fn();
    const { hooks } = h.presented[0]!;
    hooks.onControls!({ setRawFilter, setGroundComparison: () => {} });
    hooks.onReady!({});
    expect(setRawFilter).toHaveBeenCalledWith({ filter: { kind: 'ground' } });
  });

  it('does not carry into the next dock', async () => {
    const live = runtime();
    await live.open({ id: 'p', kind: 'profile', name: 'P' });
    h.mounts[0]!.onRawScope!('ground');
    await live.open({ id: 'q', kind: 'profile', name: 'Q' });
    const setRawFilter = vi.fn();
    const { hooks } = h.presented[1]!;
    hooks.onControls!({ setRawFilter, setGroundComparison: () => {} });
    hooks.onReady!({});
    expect(setRawFilter).not.toHaveBeenCalled();
  });
});

describe('the sample-corridor toggle', () => {
  it('starts off again in the next dock', async () => {
    const live = runtime();
    await live.open({ id: 'p', kind: 'profile', name: 'P' });
    h.presented[0]!.scene.markSampleCorridor!(outline);
    h.mounts[0]!.onToggleCorridor!(true);
    live.close();
    await live.open({ id: 'q', kind: 'profile', name: 'Q' });
    h.shown.length = 0;
    h.presented[1]!.scene.markSampleCorridor!(outline);
    expect(h.shown).toEqual([]);
  });
});

describe('the PNG export', () => {
  it('uses the name the profile has now', async () => {
    const names: Record<string, string> = { p: 'Profile 3' };
    const live = runtime(names);
    await live.open({ id: 'p', kind: 'profile', name: 'Profile 3' });
    h.presented[0]!.hooks.onReady!({});
    names.p = 'Kerb line A';
    await h.mounts[0]!.onExportImage!();
    expect(h.pngs[0]!.name).toBe('Kerb line A');
  });

  it('is refused with a reason while the section is still being read', async () => {
    const live = runtime();
    await live.open({ id: 'p', kind: 'profile', name: 'P' });
    await expect(h.mounts[0]!.onExportImage!()).rejects.toMatchObject({
      name: 'ProfileExportRefusal',
      message: 'The section is not ready to export yet.',
    });
  });
});
