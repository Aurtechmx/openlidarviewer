// What this test would catch:
//
//  - Closing a scan in the Profile kind with no dock open turning Measure off
//    first. Leaving Measure hands back what the profile hid, so the Analyse
//    panel flashed up and its dock button stayed marked active over the empty
//    state. The saved Analyse state has to be dropped before any tool turns off.
//  - The close-scan question not counting an annotation card with unsaved
//    changes, so a typed draft was thrown away with no question.
//  - Delete or Backspace removing a selected annotation, off screen and with
//    no word, while Measure or another tool was active.
//  - A Workflow look applied to a streamed scan leaving Custom lit, or the old
//    Colour chip lit on the streaming panel.
//  - The recovery journal waiting for the whole time a file opens, so the work
//    placed while a large LAS or LAZ is indexed is in no stored entry.
//  - An offer of saved work left on screen for a file that was removed.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8');

function body(name: string): string {
  const start = main.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = main.indexOf('\n}\n', start);
  return main.slice(start, end);
}

describe('closing the scan', () => {
  it('drops the saved Analyse state before turning the tools off', () => {
    const reset = body('resetToEmptyState');
    const clear = reset.indexOf('analyseProfileVisibility.clear()');
    expect(clear).toBeGreaterThan(-1);
    for (const off of ['setMeasureMode(false)', 'setInspectMode(false)', 'setAnnotateMode(false)', 'measureMount.hide()']) {
      expect(reset.indexOf(off)).toBeGreaterThan(clear);
    }
  });

  it('says that a lasso result that waits for Save goes with the scan, before the tools are cleared', () => {
    const reset = body('resetToEmptyState');
    const said = reset.indexOf('if (lassoArming.clearPending()) showLassoToast(clearedLasso());');
    expect(said).toBeGreaterThan(-1);
    expect(reset.indexOf('retireSceneState();')).toBeGreaterThan(said);
  });

  it('counts an annotation card with unsaved changes as work the close would lose', () => {
    expect(body('discardableWork')).toContain('draft: viewerReady && viewer.annotate.hasUnsavedEdit');
  });
});

describe('the recovery journal', () => {
  it('waits for an open file only while the scene is not whole, and stores a session without the preview', () => {
    const start = main.indexOf('recovery = m.startRecovery({');
    expect(start).toBeGreaterThan(-1);
    const binding = main.slice(start, main.indexOf('}, () => {});', start));
    expect(binding).toContain('isLoading: () => loading && !sceneIsWhole(),');
    expect(binding).toContain('.serializeForRecovery({');
  });

  it('is told that a layer was removed, and whether a scan is still open, once the scene is as it stays', () => {
    const remove = body('removeCloud');
    const told = remove.indexOf('recovery?.onSourceRemoved(viewer.clouds().length > 0 || viewer.hasStreamingCloud);');
    expect(told).toBeGreaterThan(-1);
    for (const step of ['viewer.removeCloud(id);', 'activateLayer(next)', 'resetToEmptyState();', 'refreshStreamSurfaces(']) expect(remove.lastIndexOf(step)).toBeLessThan(told);
  });
});

describe('the Delete key', () => {
  it('removes the selected annotation only while no other tool owns the clicks', () => {
    const start = main.indexOf('onDeleteSelection:');
    const line = main.slice(start, main.indexOf('\n', start));
    expect(line).toContain('deleteSelectedAnnotation(');
    for (const tool of ['viewer.measureMode', 'viewer.inspectMode', 'lassoVolumeTool.enabled', 'reclassifyUi?.armed()']) expect(line).toContain(tool);
  });
});

describe('the colour of a streamed scan', () => {
  const block = (from: string): string => {
    const start = main.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf('\n});\n', start));
  };

  it('is the mode the Workflow chip compares with, and its panel chip follows a look', () => {
    const visuals = block('createInspectorVisualCoordinator({');
    expect(visuals).toMatch(/colorMode: \{ get: \(\) => \(viewer\.streamingCloud && !scans\.activeId \? viewer\.activeColorMode\(\) : currentColorMode\)/);
    expect(visuals).toMatch(/afterColorModeChange: .*streamingPanel\.showColorMode\(viewer\.activeColorMode\(\)\)/);
  });

  it('picked on the streaming panel compares the Workflow chip again', () => {
    expect(block('createStreamingUiCoordinator({')).toMatch(/setStreamingColorMode: .*visuals\.syncVisuals\(\)/);
  });

  it('of the next scan, streamed or loaded, is compared with the looks as it opens', () => {
    expect(main).toMatch(/startStreamingStatusPolling: \(\) => \{ streamingUi\.startPolling\(\); visuals\.syncVisuals\(\); \}/);
    expect(main).toMatch(/setCurrentColorMode: \(mode\) => \{ currentColorMode = mode; visuals\.syncVisuals\(\); \}/);
  });
});
