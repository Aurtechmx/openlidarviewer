/**
 * toolHomeState.test.ts
 *
 * What the Tools home says about the pointer tool in use: its row is marked
 * on, and the Continue row names its page instead of the remembered one.
 */
import { describe, it, expect } from 'vitest';
import { activeToolPage, toolRowState } from '../src/app/workspace/toolHomeState';

const off = { measureMode: false, inspectMode: false, annotateMode: false, probeMode: false };

describe('toolRowState', () => {
  it('marks the row of the tool that owns the pointer', () => {
    expect(toolRowState('tool.measure', { ...off, measureMode: true })).toBe('On');
    expect(toolRowState('tool.inspect', { ...off, inspectMode: true })).toBe('On');
    expect(toolRowState('tool.annotate', { ...off, annotateMode: true })).toBe('On');
    expect(toolRowState('tool.probe', { ...off, probeMode: true })).toBe('On');
  });
  it('says nothing for a tool that is off, an unknown row, or no viewer', () => {
    expect(toolRowState('tool.measure', off)).toBeNull();
    expect(toolRowState('tool.inspect', { ...off, measureMode: true })).toBeNull();
    expect(toolRowState('tool.clip', { ...off, measureMode: true })).toBeNull();
    expect(toolRowState('tool.measure', null)).toBeNull();
  });
});

describe('activeToolPage', () => {
  it('names the page of the active pointer tool', () => {
    expect(activeToolPage({ ...off, measureMode: true })).toBe('measure');
    expect(activeToolPage({ ...off, annotateMode: true })).toBe('annotate');
  });
  it('is null with no pointer tool, with one that has no page, or with no viewer', () => {
    expect(activeToolPage(off)).toBeNull();
    expect(activeToolPage({ ...off, inspectMode: true })).toBeNull();
    expect(activeToolPage({ ...off, probeMode: true })).toBeNull();
    expect(activeToolPage(null)).toBeNull();
  });
});
