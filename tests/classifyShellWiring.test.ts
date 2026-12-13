/**
 * The shell's classify wiring, read from source because main.ts cannot be
 * imported in a test. A run started away from the Classes page (palette, Data
 * tab, Process Studio) opens the page, so its step line, Cancel and result
 * are in view. The legend's hint and the Data tab start the same runs; the
 * panel gets Fill, Cancel and Show class colours; a fill stays labelled a
 * fill when its classes are edited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const main = readFileSync(join(__dirname, '../src/main.ts'), 'utf8');
const shell = readFileSync(join(__dirname, '../src/app/workspace/workspaceShell.ts'), 'utf8');

describe('classify wiring in the shell', () => {
  it('opens the Classes page before a run started elsewhere', () => {
    for (const name of ['runDeriveClassification', 'runFillUnclassified']) {
      const line = main.split('\n').find((l) => l.startsWith(`const ${name} = `))!;
      expect(line, name).toBeTruthy();
      expect(line.indexOf('workspaceShell?.openClassesPage()')).toBeGreaterThan(-1);
      expect(line.indexOf('workspaceShell?.openClassesPage()')).toBeLessThan(line.indexOf('loadClassifyActions()'));
    }
  });

  it('lets the legend hint and the Data tab start the runs', () => {
    expect(main).toMatch(/classLegendPanel\.setClassifyActions\(\{ autoClassify: \(\) => void runDeriveClassification\(\), fillUnclassified: \(\) => void runFillUnclassified\(\) \}\)/);
  });

  it('gives the Classes panel Fill, Cancel and Show class colours', () => {
    expect(main).toMatch(/onFillUnclassified: async \(\) => \(await loadClassifyActions\(\)\)\.runFillUnclassified\(classifyDeps\(\)\)/);
    expect(main).toMatch(/onCancelClassify: \(\) => \{ void loadClassifyActions\(\)\.then\(\(m\) => m\.cancelClassify\(\)\); \}/);
    expect(main).toMatch(/onShowClassColours: \(\) => \{ inspector\.chooseColorMode\('classification'\); \}/);
    expect(main).toMatch(/classColoursShown: \(\) => currentColorMode === 'classification'/);
  });

  it('keeps a fill labelled a fill when its classes are edited', () => {
    expect(main).toMatch(/provenance: legendProvenance\(v\.getCloud\(id\)\)/);
  });

  it('opens the Classes page only when it is not already showing', () => {
    const at = shell.indexOf('openClassesPage: () => {');
    expect(at).toBeGreaterThan(-1);
    const body = shell.slice(at, shell.indexOf('\n    },', at));
    expect(body).toMatch(/route\(\)/);
    expect(body).toMatch(/navigate\(\{ mode: 'data', page: 'classes' \}, true\)/);
  });
});
