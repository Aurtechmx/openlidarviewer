/**
 * After the first Auto-classify on a scan with no class channel (a PLY, XYZ or
 * E57), the colour rail has to offer the Class chip. The rail is built from
 * `availableModes(cloud)`, which lists 'classification' only once codes exist,
 * so the class-edit hook must rebuild it when codes appear, not only when they
 * go. The view itself keeps its colours: Auto-classify does not switch the
 * scene to class colours on its own.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { availableModes } from '../src/render/colorModes';
import { PointCloud } from '../src/model/PointCloud';

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

function classEditHook(): string {
  const start = main.indexOf('v.onClassificationEdited = (id) =>');
  expect(start).toBeGreaterThan(-1);
  return main.slice(start, main.indexOf('\n});', start));
}

describe('Class chip after the first Auto-classify', () => {
  it('the colour modes list Class once derived codes are attached', () => {
    const cloud = new PointCloud({ positions: new Float32Array(9), origin: [0, 0, 0], sourceFormat: 'ply', name: 'a.ply' });
    expect(availableModes(cloud)).not.toContain('classification');
    cloud.attachDerivedClassification(Uint8Array.from([2, 2, 5]), 'm@1');
    expect(availableModes(cloud)).toContain('classification');
  });

  it('the class-edit hook rebuilds the colour rail whether codes appeared or went', () => {
    const hook = classEditHook();
    expect(hook).toContain('syncColorModeForActive()');
    // The rail sync is not gated on the classes being gone.
    expect(hook).not.toMatch(/!v\.getCloud\(id\)\?\.classification\)\s*\{\s*refreshClassLegend\(\);\s*syncColorModeForActive\(\);/);
  });

  it('does not switch the scene to class colours on its own', () => {
    const hook = classEditHook();
    expect(hook).not.toMatch(/setColorMode\([^)]*'classification'/);
    const actions = readFileSync(new URL('../src/app/classifyActions.ts', import.meta.url), 'utf8');
    expect(actions).not.toMatch(/setColorMode\(/);
  });
});
