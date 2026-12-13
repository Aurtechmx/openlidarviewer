import { readFileSync } from 'node:fs';
import { saveViewWithNotice } from '../src/app/viewStateCoordinator';
/**
 * actionDefinitions.test.ts
 *
 * What these tests would catch:
 *
 *  - A collaborator captured when the registry is BUILT instead of when a
 *    handler FIRES. `viewer` is assigned after boot and `tour` starts null, so
 *    a handler holding the build-time value would run against a stale viewer
 *    or never replay the tour at all.
 *  - A camera preset reporting a move that did not happen. `setCameraPreset`
 *    returns false when the preset is unavailable; dropping that guard records
 *    a workflow event and toasts a camera move for a camera that never moved.
 *  - A tool entry that sets a mode instead of toggling it, or that records the
 *    opposite of the state it just applied, so the recorded workflow replays
 *    the wrong tool state.
 *  - The lasso entry losing its selection-highlight clear on the off path,
 *    leaving highlighted points behind after the tool is disabled.
 *  - The two orbit-invert entries wired to the same axis, or crossed, so
 *    "Invert vertical orbit" flips yaw.
 *  - The saved-view entries losing their guards: saving with no scan open, or
 *    restoring from an empty list, which would index a bookmark that is not
 *    there. Also the off-by-one in the "last saved view" lookup that names the
 *    toast.
 *  - Dataset Story and Export health crossed: an export-health panel rendered
 *    under the Dataset Story title, or either one built from something other
 *    than the current story inputs.
 *  - A file-picker entry that acts on a cancelled dialog (no file chosen), or
 *    that leaks the hidden input into the document after the dialog closes.
 *  - The report verifier losing its chunk-load rejection handler, which turns
 *    a failed lazy import into an unhandled rejection.
 *  - The workflow save entry treating "nothing recorded" as a saved workflow,
 *    or mis-pluralising the replay count.
 *  - The workflow recorder entries appearing in the registry while the feature
 *    flag is off (the palette and the shortcut sheet render straight from this
 *    registry, so an inert entry is still a visible, dead command).
 */

import { runSceneTool, type SceneTool } from '../src/app/toggleTool';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

// The presentation collaborators are replaced so the handlers can be checked
// for WHAT they build and WHERE they send it, without a DOM renderer in the way.
const spies = vi.hoisted(() => ({
  openModal: vi.fn(),
  buildScanStory: vi.fn(),
  buildExportHealth: vi.fn(),
  renderDatasetStoryCard: vi.fn(),
  renderExportHealthPanel: vi.fn(),
  verifyAndShow: vi.fn(),
}));

vi.mock('../src/ui/Modal', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  openModal: spies.openModal,
}));
vi.mock('../src/intelligence/scanStory', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  buildScanStory: spies.buildScanStory,
  buildExportHealth: spies.buildExportHealth,
}));
vi.mock('../src/ui/scanStoryViews', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  renderDatasetStoryCard: spies.renderDatasetStoryCard,
  renderExportHealthPanel: spies.renderExportHealthPanel,
}));
vi.mock('../src/ui/reportVerifier', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  verifyAndShow: spies.verifyAndShow,
}));

const {
  openModal,
  buildScanStory,
  buildExportHealth,
  renderDatasetStoryCard,
  renderExportHealthPanel,
  verifyAndShow,
} = spies;

import { buildActionRegistry, type ActionRegistryDeps } from '../src/app/actionDefinitions';
import { rankActions, type Action } from '../src/ui/actionRegistry';
import { keyDisplayFor } from '../src/ui/keyBindings';
import { WORKFLOW_RECORDER_ENABLED } from '../src/ui/WorkflowController';
import { CAMERA_PRESET_ORDER } from '../src/render/camera/cameraPresets';
import { THEME_ORDER } from '../src/ui/themes';

/**
 * A recording stand-in for the one element the two file-picker entries build.
 * `el()` only ever sets `className` on it, so nothing else needs to be real.
 */
class FakeInput {
  className = '';
  type = '';
  accept = '';
  files: unknown = null;
  removed = false;
  clicks = 0;
  private readonly listeners = new Map<string, Array<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  remove(): void {
    this.removed = true;
  }
  click(): void {
    this.clicks += 1;
  }
  /** Drive the picker the way a browser does once the dialog closes. */
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

const appended: FakeInput[] = [];

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => new FakeInput(),
    body: {
      append: (node: FakeInput) => {
        appended.push(node);
      },
    },
  };
});

/** Let the picker handlers' async chains (including a lazy import) settle. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

interface FakeViewer {
  measureMode: boolean;
  inspectMode: boolean;
  annotateMode: boolean;
  setCameraPreset: ReturnType<typeof vi.fn>;
  frameAll: ReturnType<typeof vi.fn>;
  setMeasureMode: ReturnType<typeof vi.fn>;
  setInspectMode: ReturnType<typeof vi.fn>;
  setAnnotateMode: ReturnType<typeof vi.fn>;
  clearSelectionHighlight: ReturnType<typeof vi.fn>;
  setLassoMode: ReturnType<typeof vi.fn>;
}

function fakeViewer(): FakeViewer {
  return {
    measureMode: false,
    inspectMode: false,
    annotateMode: false,
    setCameraPreset: vi.fn(() => true),
    frameAll: vi.fn(),
    setMeasureMode: vi.fn(),
    setInspectMode: vi.fn(),
    setAnnotateMode: vi.fn(),
    clearSelectionHighlight: vi.fn(),
    setLassoMode: vi.fn(),
  };
}

interface Harness {
  actions: Action[];
  openTerrainAnalysis: ReturnType<typeof vi.fn>;
  saveSnapshot: ReturnType<typeof vi.fn>;
  copyShareLink: ReturnType<typeof vi.fn>;
  viewer: FakeViewer;
  tour: { replay: ReturnType<typeof vi.fn> } | null;
  capture: ReturnType<typeof vi.fn>;
  stopRecording: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  loadFromFile: ReturnType<typeof vi.fn>;
  replay: ReturnType<typeof vi.fn>;
  lasso: { enabled: boolean; enable: ReturnType<typeof vi.fn>; disable: ReturnType<typeof vi.fn> };
  compassEnabled: boolean;
  compassSet: ReturnType<typeof vi.fn>;
  bookmarkNames: string[];
  toast: ReturnType<typeof vi.fn>;
  setTheme: ReturnType<typeof vi.fn>;
  syncLassoButton: ReturnType<typeof vi.fn>;
  runDeriveClassification: ReturnType<typeof vi.fn>;
  runFillUnclassified: ReturnType<typeof vi.fn>;
  storyInputs: unknown;
  startWorkflowRecording: ReturnType<typeof vi.fn>;
  dispatchWorkflowEvent: ReturnType<typeof vi.fn>;
  configPanelOpen: ReturnType<typeof vi.fn>;
  shortcutSheetOpen: ReturnType<typeof vi.fn>;
  hasScan: boolean;
  saveCurrentView: ReturnType<typeof vi.fn>;
  applyView: ReturnType<typeof vi.fn>;
  toggleOrbitInvert: ReturnType<typeof vi.fn>;
  resetNavigation: ReturnType<typeof vi.fn>;
  togglePlanView: ReturnType<typeof vi.fn>;
  notePlanViewPreset: ReturnType<typeof vi.fn>;
  toggleNavigationPanel: ReturnType<typeof vi.fn>;
  run: (id: string) => void;
  find: (id: string) => Action;
}

function harness(opts: { getViewer?: () => FakeViewer } = {}): Harness {
  const storyInputs = { marker: 'story-inputs' };
  const h: Partial<Harness> = {
    viewer: fakeViewer(),
    tour: { replay: vi.fn() },
    capture: vi.fn(),
    stopRecording: vi.fn(() => null),
    save: vi.fn(() => Promise.resolve('saved.olvworkflow')),
    loadFromFile: vi.fn(),
    replay: vi.fn(() => true),
    lasso: { enabled: false, enable: vi.fn(), disable: vi.fn() },
    compassEnabled: false,
    compassSet: vi.fn(),
    bookmarkNames: [],
    toast: vi.fn(),
    setTheme: vi.fn(),
    syncLassoButton: vi.fn(),
    runDeriveClassification: vi.fn(() => Promise.resolve()),
    runFillUnclassified: vi.fn(() => Promise.resolve()),
    storyInputs,
    startWorkflowRecording: vi.fn(),
    dispatchWorkflowEvent: vi.fn(),
    configPanelOpen: vi.fn(),
    shortcutSheetOpen: vi.fn(),
    hasScan: true,
    openTerrainAnalysis: vi.fn(async () => {}),
    saveSnapshot: vi.fn(),
    copyShareLink: vi.fn(),
    saveCurrentView: vi.fn(),
    applyView: vi.fn(),
    toggleOrbitInvert: vi.fn(),
    resetNavigation: vi.fn(),
    togglePlanView: vi.fn(),
    notePlanViewPreset: vi.fn(),
    toggleNavigationPanel: vi.fn(),
  };
  const self = h as Harness;

  const deps = {
    getViewer: opts.getViewer ?? ((): FakeViewer => self.viewer),
    getTour: () => self.tour,
    workflowController: {
      capture: self.capture,
      stopRecording: self.stopRecording,
      save: self.save,
      loadFromFile: self.loadFromFile,
      replay: self.replay,
    },
    lassoVolumeTool: self.lasso,
    compass: {
      isEnabled: () => self.compassEnabled,
      setEnabled: self.compassSet,
    },
    bookmarks: {
      count: () => self.bookmarkNames.length,
      get: (i: number) =>
        i >= 0 && i < self.bookmarkNames.length ? { name: self.bookmarkNames[i] } : undefined,
    },
    showLassoToast: self.toast,
    setTheme: self.setTheme,
    syncLassoButton: self.syncLassoButton,
    runDeriveClassification: self.runDeriveClassification,
    runFillUnclassified: self.runFillUnclassified,
    // The shell's scene-tool command, as main.ts wires it.
    runTool: (tool: SceneTool) => runSceneTool({
      viewer: () => deps.getViewer() as never,
      workflow: { capture: self.capture as never },
      toggleClip: () => true,
      openPage: () => undefined,
    }, tool),
    buildCurrentStoryInputs: () => storyInputs,
    startWorkflowRecording: self.startWorkflowRecording,
    dispatchWorkflowEvent: self.dispatchWorkflowEvent,
    ensureWorkflowConfigPanel: () => Promise.resolve({ open: self.configPanelOpen }),
    ensureShortcutSheet: () => Promise.resolve({ open: self.shortcutSheetOpen }),
    hasScan: () => self.hasScan,
    terrainAnalysisEntry: { showAnalyseMode: () => {}, showPanel: async () => ({ hasResult: true }), run: self.openTerrainAnalysis },
    saveSnapshot: self.saveSnapshot,
    copyShareLink: self.copyShareLink,
    saveCurrentView: self.saveCurrentView,
    applyView: self.applyView,
    toggleOrbitInvert: self.toggleOrbitInvert,
    resetNavigation: self.resetNavigation,
    planView: {
      togglePlanView: self.togglePlanView,
      notePlanViewPreset: self.notePlanViewPreset,
      toggleNavigationPanel: self.toggleNavigationPanel,
      showStandardView: () => true,
      setOrthographic: () => true,
      // As navBarWiring does: the viewer frames, then plan mode is told.
      frameAll: () => (deps.getViewer().frameAll as () => void)(),
    },
  };

  self.actions = buildActionRegistry(deps as unknown as ActionRegistryDeps);
  self.find = (id: string): Action => {
    const found = self.actions.find((a) => a.id === id);
    if (!found) throw new Error(`no action ${id}`);
    return found;
  };
  self.run = (id: string): void => {
    self.find(id).run();
  };
  return self;
}

beforeEach(() => {
  appended.length = 0;
  openModal.mockReset();
  buildScanStory.mockReset();
  buildExportHealth.mockReset();
  renderDatasetStoryCard.mockReset();
  renderExportHealthPanel.mockReset();
  verifyAndShow.mockReset();
  verifyAndShow.mockResolvedValue(undefined);
});

describe('buildActionRegistry — registry shape', () => {
  it('gives every action a unique id, a section and a runnable handler', () => {
    const { actions } = harness();
    const ids = actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action.section.length).toBeGreaterThan(0);
      expect(action.title.length).toBeGreaterThan(0);
      expect(typeof action.run).toBe('function');
    }
  });

  it('registers one Camera entry per preset, in preset order', () => {
    const { actions } = harness();
    // The section also holds entries that are not poses: Frame all, the
    // Plan-view toggle (a composed mode, covered by planViewWiring.test.ts),
    // the orthographic toggle, and the six axis-aligned views. The last two
    // groups are the panel's own controls given a second home, which is what
    // lets the navigation panel be closed at all (navViewControlsPersist).
    // Matched by shape rather than listed, so adding a view does not have to
    // be remembered here.
    const notAPreset = (id: string): boolean =>
      id === 'camera.frame-all' || id === 'camera.plan-view' || id === 'camera.navigation-panel' ||
      id === 'camera.orthographic' || id.startsWith('camera.view-');
    const cameras = actions.filter((a) => a.id.startsWith('camera.') && !notAPreset(a.id));
    expect(cameras.map((a) => a.id)).toEqual(CAMERA_PRESET_ORDER.map((n) => `camera.${n}`));
  });

  it('offers Plan view from the palette, on the same toggle as the chip', () => {
    const h = harness();
    h.run('camera.plan-view');
    expect(h.togglePlanView).toHaveBeenCalledTimes(1);
  });

  it('offers Show navigation panel from the palette, on the same toggle as the bar button', () => {
    const h = harness();
    expect(h.find('camera.navigation-panel').title).toBe('Show navigation panel');
    h.run('camera.navigation-panel');
    expect(h.toggleNavigationPanel).toHaveBeenCalledTimes(1);
  });

  it('tells plan mode which pose a palette preset aimed at', () => {
    const h = harness();
    // Plan mode claims the camera is looking straight down, so a preset fired
    // from here has to reach it the same way the NavBar chips do.
    h.run('camera.oblique');
    expect(h.notePlanViewPreset).toHaveBeenCalledWith('oblique');
  });

  it('advertises the preset keys but suppresses the Iso chip', () => {
    const { find } = harness();
    expect(find('camera.top').keys).toBe('T');
    expect(find('camera.oblique').keys).toBe('O');
    expect(find('camera.planar').keys).toBe('P');
    // Bare `I` belongs to the Inspect tool, so Iso must advertise nothing.
    expect(find('camera.iso').keys).toBeUndefined();
  });

  it('registers one Theme entry per shipped theme', () => {
    const { actions } = harness();
    const themes = actions.filter((a) => a.section === 'Theme');
    expect(themes.map((a) => a.id)).toEqual(THEME_ORDER.map((n) => `theme.${n}`));
  });

  it('includes the workflow recorder entries only while the flag is on', () => {
    const { actions } = harness();
    const workflow = actions.filter((a) => a.section === 'Workflow');
    expect(workflow.length).toBe(WORKFLOW_RECORDER_ENABLED ? 4 : 0);
  });
});

describe('buildActionRegistry — late-bound collaborators', () => {
  it('resolves the viewer when the handler fires, not when the registry is built', () => {
    let viewer: FakeViewer | null = null;
    const h = harness({
      getViewer: () => {
        if (!viewer) throw new Error('viewer not booted yet');
        return viewer;
      },
    });
    // The registry is already built; the viewer only exists now.
    viewer = fakeViewer();
    h.run('camera.frame-all');
    expect(viewer.frameAll).toHaveBeenCalledTimes(1);
  });

  it('replays the tour once it exists and stays silent while it is null', () => {
    const h = harness();
    const tour = h.tour!;
    h.tour = null;
    expect(() => h.run('tour.replay')).not.toThrow();
    expect(tour.replay).not.toHaveBeenCalled();
    h.tour = tour;
    h.run('tour.replay');
    expect(tour.replay).toHaveBeenCalledTimes(1);
  });
});

describe('buildActionRegistry — camera', () => {
  it('records and announces a preset only when the camera actually moved', () => {
    const h = harness();
    h.viewer.setCameraPreset.mockReturnValue(true);
    h.run('camera.top');
    expect(h.viewer.setCameraPreset).toHaveBeenLastCalledWith('top');
    expect(h.capture).toHaveBeenCalledWith({ type: 'camera-preset', name: 'top' });
    expect(h.toast).toHaveBeenCalledWith('Camera · Top view.');
  });

  it('records nothing when the preset was refused', () => {
    const h = harness();
    h.viewer.setCameraPreset.mockReturnValue(false);
    h.run('camera.oblique');
    expect(h.viewer.setCameraPreset).toHaveBeenCalledWith('oblique');
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('frames all and records the move', () => {
    const h = harness();
    h.run('camera.frame-all');
    expect(h.viewer.frameAll).toHaveBeenCalledTimes(1);
    expect(h.capture).toHaveBeenCalledWith({ type: 'frame-all' });
  });
});

describe('buildActionRegistry — theme', () => {
  it('applies each theme and records the one it applied', () => {
    for (const name of THEME_ORDER) {
      const h = harness();
      h.run(`theme.${name}`);
      expect(h.setTheme).toHaveBeenCalledWith(name);
      expect(h.capture).toHaveBeenCalledWith({ type: 'theme', name });
    }
  });
});

describe('buildActionRegistry — tools', () => {
  const cases = [
    ['tool.measure', 'measure', 'measureMode', 'setMeasureMode'],
    ['tool.inspect', 'inspect', 'inspectMode', 'setInspectMode'],
    ['tool.annotate', 'annotate', 'annotateMode', 'setAnnotateMode'],
  ] as const;

  for (const [id, tool, modeField, setter] of cases) {
    it(`${id} turns the tool on from off and records the state it applied`, () => {
      const h = harness();
      h.viewer[modeField] = false;
      h.run(id);
      expect(h.viewer[setter]).toHaveBeenCalledWith(true);
      expect(h.capture).toHaveBeenCalledWith({ type: 'tool', tool, on: true });
    });

    it(`${id} turns the tool off again from on`, () => {
      const h = harness();
      h.viewer[modeField] = true;
      h.run(id);
      expect(h.viewer[setter]).toHaveBeenCalledWith(false);
      expect(h.capture).toHaveBeenCalledWith({ type: 'tool', tool, on: false });
    });
  }

  it('runs the classification derivations', () => {
    const h = harness();
    h.run('tool.classify');
    expect(h.runDeriveClassification).toHaveBeenCalledTimes(1);
    expect(h.runFillUnclassified).not.toHaveBeenCalled();
    h.run('tool.fillUnclassified');
    expect(h.runFillUnclassified).toHaveBeenCalledTimes(1);
  });

  it('arms the lasso and tells the user where to draw', () => {
    const h = harness();
    h.lasso.enabled = false;
    h.run('tool.lasso-volume');
    expect(h.lasso.enable).toHaveBeenCalledTimes(1);
    expect(h.lasso.disable).not.toHaveBeenCalled();
    expect(h.viewer.clearSelectionHighlight).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith('Lasso volume: drag around the area, release to measure. Esc cancels. Measures all depths along the ray.');
    expect(h.syncLassoButton).toHaveBeenCalledTimes(1);
  });

  it('disarms the lasso and clears the selection highlight it left behind', () => {
    const h = harness();
    h.lasso.enabled = true;
    h.run('tool.lasso-volume');
    expect(h.lasso.disable).toHaveBeenCalledTimes(1);
    expect(h.lasso.enable).not.toHaveBeenCalled();
    expect(h.viewer.clearSelectionHighlight).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith('Lasso off. Back to navigation.');
    expect(h.syncLassoButton).toHaveBeenCalledTimes(1);
  });
});

describe('buildActionRegistry — story and export health', () => {
  it('builds the dataset story from the current inputs and shows it under its own title', () => {
    const h = harness();
    const story = { kind: 'story' };
    const card = { kind: 'card' };
    buildScanStory.mockReturnValue(story);
    renderDatasetStoryCard.mockReturnValue(card);
    h.run('story.dataset');
    expect(buildScanStory).toHaveBeenCalledWith(h.storyInputs);
    expect(renderDatasetStoryCard).toHaveBeenCalledWith(story);
    expect(openModal).toHaveBeenCalledWith({ title: 'Dataset Story', body: card });
    expect(buildExportHealth).not.toHaveBeenCalled();
  });

  it('builds the export health check from the same inputs and its own renderer', () => {
    const h = harness();
    const health = { kind: 'health' };
    const panel = { kind: 'panel' };
    buildExportHealth.mockReturnValue(health);
    renderExportHealthPanel.mockReturnValue(panel);
    h.run('export.health');
    expect(buildExportHealth).toHaveBeenCalledWith(h.storyInputs);
    expect(renderExportHealthPanel).toHaveBeenCalledWith(health);
    expect(openModal).toHaveBeenCalledWith({ title: 'Export health check', body: panel });
    expect(buildScanStory).not.toHaveBeenCalled();
  });
});

describe('buildActionRegistry — view and navigation', () => {
  it('toggles the compass to the opposite of its current state', () => {
    const h = harness();
    h.compassEnabled = false;
    h.run('view.compass');
    expect(h.compassSet).toHaveBeenLastCalledWith(true);
    h.compassEnabled = true;
    h.run('view.compass');
    expect(h.compassSet).toHaveBeenLastCalledWith(false);
  });

  it('maps vertical invert to the pitch axis and horizontal invert to yaw', () => {
    const h = harness();
    h.run('nav.invert-vertical');
    expect(h.toggleOrbitInvert).toHaveBeenLastCalledWith('y');
    h.run('nav.invert-horizontal');
    expect(h.toggleOrbitInvert).toHaveBeenLastCalledWith('x');
    expect(h.resetNavigation).not.toHaveBeenCalled();
  });

  it('resets navigation without touching either invert axis', () => {
    const h = harness();
    h.run('nav.reset');
    expect(h.resetNavigation).toHaveBeenCalledTimes(1);
    expect(h.toggleOrbitInvert).not.toHaveBeenCalled();
  });

  it('refuses to save a view state with no scan open', () => {
    const h = harness();
    h.hasScan = false;
    h.run('view.save-state');
    expect(h.saveCurrentView).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith('Open a scan first. A saved view captures the open scan.');
  });

  it('names the toast after the view state it just saved', () => {
    const h = harness();
    h.hasScan = true;
    h.bookmarkNames = ['View 1', 'Ridge line'];
    h.saveCurrentView.mockImplementation(() => {
      h.bookmarkNames.push('South wall');
    });
    h.run('view.save-state');
    expect(h.saveCurrentView).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith(
      'View saved: “South wall” (rename it in Saved views).',
    );
  });

  it('falls back to a generic name when the saved view cannot be read back', () => {
    const h = harness();
    h.hasScan = true;
    h.bookmarkNames = [];
    h.run('view.save-state');
    expect(h.toast).toHaveBeenCalledWith('View saved: “View” (rename it in Saved views).');
  });

  it('refuses to restore from an empty view-state list', () => {
    const h = harness();
    h.bookmarkNames = [];
    h.run('view.restore-state');
    expect(h.applyView).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith('No saved views yet. Save one first (V).');
  });

  it('restores the most recently saved view state', () => {
    const h = harness();
    h.bookmarkNames = ['a', 'b', 'c'];
    h.run('view.restore-state');
    expect(h.applyView).toHaveBeenCalledWith(2);
    expect(h.toast).not.toHaveBeenCalled();
  });
});

describe('buildActionRegistry — key chips derive from the keyBindings table', () => {
  // Registry action id → the binding id whose displayKeys it must show. The
  // table is the single source; this parity guard fails if the two drift.
  const SHARED: ReadonlyArray<readonly [string, string]> = [
    ['tool.lasso-volume', 'lasso-toggle'],
    ['view.save-state', 'save-view'],
    ['help.shortcuts', 'shortcut-sheet'],
  ];

  it('shows the table displayKeys for each shared action', () => {
    const { find } = harness();
    for (const [actionId, bindingId] of SHARED) {
      const chip = keyDisplayFor(bindingId);
      expect(chip, bindingId).toBeTruthy();
      expect(find(actionId).keys, actionId).toBe(chip);
    }
  });

  it('keeps the exact chip strings that shipped', () => {
    const { find } = harness();
    expect(find('tool.lasso-volume').keys).toBe('L');
    expect(find('view.save-state').keys).toBe('V');
    expect(find('help.shortcuts').keys).toBe('?');
  });

  it.runIf(WORKFLOW_RECORDER_ENABLED)('derives the workflow-start chip from the table', () => {
    const { find } = harness();
    expect(find('workflow.start').keys).toBe(keyDisplayFor('workflow-recorder'));
    expect(find('workflow.start').keys).toBe('Cmd-Shift-U');
  });
});

describe('buildActionRegistry — help', () => {
  it('opens the shortcut sheet once it has loaded', async () => {
    const h = harness();
    h.run('help.shortcuts');
    await flush();
    expect(h.shortcutSheetOpen).toHaveBeenCalledTimes(1);
  });
});

describe('the dock-only captures have a palette route', () => {
  it('registers Snapshot and Copy view link, which the dock alone used to carry', () => {
    // Neither has a keyboard shortcut, so before this the tool dock was the
    // single route to both: demoting them out of the dock would have left them
    // unreachable. A palette entry is the fallback that makes the dock's
    // composition a presentation choice rather than a functional one.
    const h = harness();
    h.find('tool.snapshot').run();
    expect(h.saveSnapshot).toHaveBeenCalledTimes(1);
    h.find('tool.share').run();
    expect(h.copyShareLink).toHaveBeenCalledTimes(1);
  });

  it('files them where a user would look for them', () => {
    const h = harness();
    expect(h.find('tool.snapshot').section).toBe('Export');
    expect(h.find('tool.share').section).toBe('Export');
    expect(h.find('tool.snapshot').keywords ?? []).toContain('screenshot');
    expect(h.find('tool.share').keywords ?? []).toContain('permalink');
  });
});

describe('the Analyse entries reach terrain analysis and contours from the palette', () => {
  it('offers both, in the Analyse section', () => {
    const h = harness();
    for (const id of ['analyse.run', 'analyse.contours']) {
      expect(h.find(id).section).toBe('Analyse');
    }
    expect(h.find('analyse.run').title).toBe('Run terrain analysis');
    expect(h.find('analyse.contours').title).toBe('Create contours');
  });

  it('both entries reach the run seam; the panel is shown either way', async () => {
    // The harness reports a scan that is already analysed, so only the entry
    // that asks for a fresh run reaches `run`. openTerrainAnalysisEntry.test.ts
    // pins the cold-start half.
    const h = harness();
    h.find('analyse.contours').run();
    await Promise.resolve();
    expect(h.openTerrainAnalysis).not.toHaveBeenCalled();
    h.find('analyse.run').run();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.openTerrainAnalysis).toHaveBeenCalledTimes(1);
  });

  it('the sheets and packages lead to the place that makes them', () => {
    const { actions } = harness();
    const top = (q: string): string[] => rankActions(q, actions).slice(0, 3).map((r) => r.action.id);
    expect(top('drainage sheet')).toContain('analyse.flowPulse');
    expect(top('route export')).toContain('analyse.terrainAccess');
    expect(top('export package')).toContain('analyse.terrainAccess');
    expect(top('map sheet')).toContain('analyse.contours');
    expect(top('contour sheet')).toContain('analyse.contours');
    expect(top('dxf')).toContain('analyse.contours');
    expect(top('dem')).toContain('analyse.run');
  });

  it('the lab hints name what each lab exports and keep the screening caveat', () => {
    const h = harness();
    expect(h.find('analyse.flowPulse').hint).toContain('Exports a drainage sheet (PDF) and a ZIP package.');
    expect(h.find('analyse.terrainAccess').hint).toContain('Never a safety or passability guarantee.');
    expect(h.find('analyse.terrainAccess').hint).toContain('Exports a ZIP package.');
  });

  it('contours are findable by the words someone would type', () => {
    const kw = harness().find('analyse.contours').keywords ?? [];
    for (const word of ['contour', 'isoline', 'create']) expect(kw).toContain(word);
  });
});

describe('buildActionRegistry — verify integrity report', () => {
  it('offers a JSON picker and verifies the chosen file', async () => {
    const h = harness();
    h.run('report.verify');
    expect(appended).toHaveLength(1);
    const input = appended[0];
    expect(input.type).toBe('file');
    expect(input.accept).toContain('.json');
    expect(input.clicks).toBe(1);

    const file = { name: 'report.json' };
    input.files = [file];
    input.fire('change');
    // The verifier arrives as a lazy chunk, so the call lands a tick or more later.
    await vi.waitFor(() => expect(verifyAndShow).toHaveBeenCalledWith(file));
    expect(input.removed).toBe(true);
  });

  it('does nothing when the picker is cancelled', async () => {
    const h = harness();
    h.run('report.verify');
    const input = appended[0];
    input.files = [];
    input.fire('change');
    await flush();
    expect(input.removed).toBe(true);
    expect(verifyAndShow).not.toHaveBeenCalled();
  });

  it('reports a failed verification through the toast, with Try again, instead of an unhandled rejection', async () => {
    verifyAndShow.mockRejectedValue(new Error('chunk gone'));
    const h = harness();
    h.run('report.verify');
    const input = appended[0];
    input.files = [{ name: 'report.json' }];
    input.fire('change');
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledWith('chunk gone', expect.objectContaining({ label: 'Try again' })));
  });
});

describe.runIf(WORKFLOW_RECORDER_ENABLED)('buildActionRegistry — workflow recorder', () => {
  it('starts a recording', () => {
    const h = harness();
    h.run('workflow.start');
    expect(h.startWorkflowRecording).toHaveBeenCalledTimes(1);
  });

  it('saves the stopped workflow and, once saved, states what the recipient needs', async () => {
    const h = harness();
    const workflow = { events: [] };
    h.stopRecording.mockReturnValue(workflow);
    h.run('workflow.stop-save');
    expect(h.save).toHaveBeenCalledWith(workflow);
    expect(h.toast).not.toHaveBeenCalled();
    await flush();
    expect(h.toast).toHaveBeenCalledWith(
      'Workflow saved. Replay needs the same scan open on the other end.',
    );
  });

  it('saves nothing when no recording was running', () => {
    const h = harness();
    h.stopRecording.mockReturnValue(null);
    h.run('workflow.stop-save');
    expect(h.save).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith('Workflow · nothing recorded yet. Camera presets, Frame all, tools and themes are recorded.');
  });

  it('opens the recorder settings panel once it has loaded', async () => {
    const h = harness();
    h.run('workflow.settings');
    await flush();
    expect(h.configPanelOpen).toHaveBeenCalledTimes(1);
  });

  it('replays a chosen workflow file through the host dispatcher', async () => {
    const h = harness();
    const workflow = { events: [{ t: 0 }, { t: 1 }] };
    h.loadFromFile.mockResolvedValue(workflow);
    h.run('workflow.load-replay');
    expect(appended).toHaveLength(1);
    const input = appended[0];
    expect(input.type).toBe('file');
    expect(input.accept).toContain('.olvworkflow');
    const file = { name: 'demo.olvworkflow' };
    input.files = [file];
    input.fire('change');
    await flush();
    expect(h.loadFromFile).toHaveBeenCalledWith(file);
    expect(h.replay).toHaveBeenCalledWith(workflow, h.dispatchWorkflowEvent);
    expect(h.toast).toHaveBeenCalledWith('Workflow · playing 2 events.');
  });

  it('says "1 event" for a single-event workflow', async () => {
    const h = harness();
    h.loadFromFile.mockResolvedValue({ events: [{ t: 0 }] });
    h.run('workflow.load-replay');
    appended[0].files = [{ name: 'one.olvworkflow' }];
    appended[0].fire('change');
    await flush();
    expect(h.toast).toHaveBeenCalledWith('Workflow · playing 1 event.');
  });

  it('reports a load failure instead of replaying nothing', async () => {
    const h = harness();
    h.loadFromFile.mockRejectedValue(new Error('not a workflow'));
    h.run('workflow.load-replay');
    appended[0].files = [{ name: 'broken.olvworkflow' }];
    appended[0].fire('change');
    await flush();
    expect(h.replay).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith("Workflow · couldn't load file: not a workflow. Nothing was changed. Choose another workflow file and try again.");
  });

  it('reports a non-Error load failure as an unknown error', async () => {
    const h = harness();
    h.loadFromFile.mockRejectedValue('nope');
    h.run('workflow.load-replay');
    appended[0].files = [{ name: 'broken.olvworkflow' }];
    appended[0].fire('change');
    await flush();
    expect(h.toast).toHaveBeenCalledWith("Workflow · couldn't load file: unknown error. Nothing was changed. Choose another workflow file and try again.");
  });

  it('does nothing when the replay picker is cancelled', async () => {
    const h = harness();
    h.run('workflow.load-replay');
    const input = appended[0];
    input.files = [];
    input.fire('change');
    await flush();
    expect(input.removed).toBe(true);
    expect(h.loadFromFile).not.toHaveBeenCalled();
  });
});

describe('buildActionRegistry — help', () => {
  it('Copy diagnostics reports through the status toast', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { userAgent: 'UA', clipboard: { writeText } });
    vi.stubGlobal('window', { devicePixelRatio: 1, innerWidth: 1280, matchMedia: () => ({ matches: false }) });
    try {
      const h = harness({ getViewer: () => null as unknown as FakeViewer });
      h.run('help.copy-diagnostics');
      await vi.waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
      expect(h.toast.mock.calls[0][0]).toMatch(/^Diagnostics copied\./);
      expect(writeText).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('buildActionRegistry — one name per action (CE-NAME-01)', () => {
  it('takes every shared title from the name table the controls read', async () => {
    const { ACTION_TITLES, SURFACE_DESCRIPTORS } = await import('../src/ui/actionDescriptors');
    const { actions } = harness();
    const titled = actions.filter((a) => a.id in ACTION_TITLES);
    expect(titled).toHaveLength(16);
    for (const a of titled) expect(a.title, a.id).toBe(ACTION_TITLES[a.id as keyof typeof ACTION_TITLES]);
    // A control-only descriptor never shadows a palette action.
    for (const d of SURFACE_DESCRIPTORS) expect(actions.some((a) => a.id === d.id), d.id).toBe(false);
  });
});

describe('saveViewWithNotice: the V key and the palette say the same', () => {
  it('refuses with no scan and names the saved view', () => {
    const names: string[] = [];
    const toast = vi.fn();
    const deps = { hasScan: () => false, saveCurrentView: vi.fn(() => { names.push('View 1'); }), bookmarks: { count: () => names.length, get: (i: number) => ({ name: names[i]! }) }, showLassoToast: toast };
    saveViewWithNotice(deps as never);
    expect(deps.saveCurrentView).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('Open a scan first. A saved view captures the open scan.');
    deps.hasScan = () => true;
    saveViewWithNotice(deps as never);
    expect(toast).toHaveBeenLastCalledWith('View saved: “View 1” (rename it in Saved views).');
  });

  it('the key handler goes through it, keeping its open dialog guard', () => {
    const src = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/onSaveView: \(\) => \{\s*if \(!dialogOpen\(\)\) saveViewWithNotice\(/);
  });
});
