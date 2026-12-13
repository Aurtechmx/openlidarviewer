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

  it('counts an annotation card with unsaved changes as work the close would lose', () => {
    expect(body('discardableWork')).toContain('draft: viewerReady && viewer.annotate.hasUnsavedEdit');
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
