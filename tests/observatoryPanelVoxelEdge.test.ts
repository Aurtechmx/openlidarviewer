/**
 * observatoryPanelVoxelEdge.test.ts: the pre-run panel's voxel-edge field:
 * 0, negative, empty or out-of-range entries are rejected back to the
 * default (`resolveVoxelEdgeInput`), and the rendered field reflects the
 * value it was given and the running-state disable.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';

beforeAll(() => {
  installRecordingDom();
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
});

const { renderObservatoryPanel, resolveVoxelEdgeInput, VOXEL_EDGE_MIN_METRES, VOXEL_EDGE_MAX_METRES } =
  await import('../src/ui/observatory/observatoryPanel');
type State = Parameters<typeof renderObservatoryPanel>[0];

const IDLE: State = { phase: 'idle' };

describe('resolveVoxelEdgeInput', () => {
  it('keeps the default (no error) for an empty entry', () => {
    expect(resolveVoxelEdgeInput('')).toEqual({ value: null, error: null });
    expect(resolveVoxelEdgeInput('   ')).toEqual({ value: null, error: null });
  });

  it('rejects zero back to the default, with an error', () => {
    const r = resolveVoxelEdgeInput('0');
    expect(r.value).toBeNull();
    expect(r.error).toMatch(/voxel edge/i);
  });

  it('rejects a negative entry back to the default, with an error', () => {
    const r = resolveVoxelEdgeInput('-1');
    expect(r.value).toBeNull();
    expect(r.error).toMatch(/voxel edge/i);
  });

  it('rejects a non-numeric entry back to the default, with an error', () => {
    const r = resolveVoxelEdgeInput('abc');
    expect(r.value).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it('rejects an absurdly large entry back to the default, with an error', () => {
    const r = resolveVoxelEdgeInput(String(VOXEL_EDGE_MAX_METRES + 1));
    expect(r.value).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it('accepts a value inside the range, with no error', () => {
    expect(resolveVoxelEdgeInput('0.2')).toEqual({ value: 0.2, error: null });
    expect(resolveVoxelEdgeInput(String(VOXEL_EDGE_MIN_METRES))).toEqual({ value: VOXEL_EDGE_MIN_METRES, error: null });
    expect(resolveVoxelEdgeInput(String(VOXEL_EDGE_MAX_METRES))).toEqual({ value: VOXEL_EDGE_MAX_METRES, error: null });
  });
});

describe('the rendered voxel-edge field', () => {
  it('is present before a run, empty when no value was chosen', () => {
    const node = renderObservatoryPanel(IDLE, { run: () => {}, onExport: () => {} }) as unknown as RecordingEl;
    const input = node.find('olv-observatory-voxel-edge-input');
    expect(input).not.toBeNull();
    expect((input as unknown as { value: string }).value).toBe('');
    expect((input as unknown as { disabled: boolean }).disabled).toBe(false);
  });

  it('shows a chosen value', () => {
    const node = renderObservatoryPanel(IDLE, { run: () => {}, onExport: () => {}, voxelEdge: 1.5 }) as unknown as RecordingEl;
    const input = node.find('olv-observatory-voxel-edge-input');
    expect((input as unknown as { value: string }).value).toBe('1.5');
  });

  it('is disabled while a run is in progress', () => {
    const node = renderObservatoryPanel({ phase: 'running' }, { run: () => {}, onExport: () => {} }) as unknown as RecordingEl;
    const input = node.find('olv-observatory-voxel-edge-input');
    expect((input as unknown as { disabled: boolean }).disabled).toBe(true);
  });
});
