/**
 * probeDiscoverable.test.ts: the live probe can be found and used from the keyboard.
 *
 *   - The active-tool pill names the probe, and its Cancel turns it off.
 *   - The bare E key turns the probe on or off; it is listed with Help text.
 *   - The probe readout names its axes and the height, as the Inspect card does.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readActiveTool, type ActiveToolViewer } from '../src/app/activeToolStatus';
import { buildViewerKeyBindings, createKeyDispatcher, findKeyCollisions, keyDisplayFor, type GlobalActionHandlers, type KeyBindingDeps } from '../src/ui/keyBindings';
import { probeCoordText, type PointInfo } from '../src/render/pointInfo';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { LiveProbe } from '../src/render/LiveProbe';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  const g = globalThis as unknown as { window?: { innerWidth: number; innerHeight: number } };
  g.window ??= { innerWidth: 1280, innerHeight: 800 };
});

function viewer(probe: boolean): ActiveToolViewer & { setProbeMode: ReturnType<typeof vi.fn<(on: boolean) => void>> } {
  return {
    measureMode: false, inspectMode: false, annotateMode: false, probeMode: probe,
    measure: { kind: 'distance', firstVertexForClose: () => null, finishCurrent: () => {} },
    setMeasureMode: () => {}, setInspectMode: () => {}, setAnnotateMode: () => {}, setProbeMode: vi.fn<(on: boolean) => void>(),
  };
}

describe('the probe pill', () => {
  it('names the probe and cancels it', () => {
    const v = viewer(true);
    const mode = readActiveTool({ viewer: v }).mode!;
    expect(mode.label).toBe('Reading points on hover');
    mode.cancel();
    expect(v.setProbeMode).toHaveBeenCalledWith(false);
  });

  it('shows nothing when the probe is off', () => {
    expect(readActiveTool({ viewer: viewer(false) }).mode).toBeNull();
  });
});

describe('the probe key', () => {
  const deps = (globals: GlobalActionHandlers | null): KeyBindingDeps => ({
    isToolActive: () => false, setToolPaused: () => {}, isMeasureMode: () => false, isDrafting: () => false,
    measureFinish: () => {}, measureUndoPoint: () => {}, onEscape: () => {}, toggleLasso: () => {},
    setCameraPreset: () => true, toast: () => {}, openCommandPalette: () => {}, toggleShortcutSheet: () => {},
    workflowRecorderEnabled: false, matchesWorkflowShortcut: () => false, toggleWorkflowRecord: () => {},
    toggleReferencePlane: () => {}, globalActions: () => globals,
  });
  const press = (d: KeyBindingDeps, key: string, repeat = false) => {
    const e = { key, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, repeat, defaultPrevented: false, preventDefault() { (e as { defaultPrevented: boolean }).defaultPrevented = true; } };
    createKeyDispatcher(buildViewerKeyBindings(d), d)(e as unknown as KeyboardEvent);
    return e;
  };

  it('E toggles the probe once per press', () => {
    const onProbe = vi.fn();
    const g = { onAnnotate: vi.fn(), onMeasure: vi.fn(), onInspect: vi.fn(), onSaveView: vi.fn(), onDeleteSelection: vi.fn(), onToggleHelp: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onProbe };
    const d = deps(g);
    expect(press(d, 'e').defaultPrevented).toBe(true);
    press(d, 'E', true);
    expect(onProbe).toHaveBeenCalledTimes(1);
    expect(g.onInspect).not.toHaveBeenCalled();
  });

  it('collides with no other key and is listed', () => {
    const table = buildViewerKeyBindings(deps(null));
    expect(findKeyCollisions(table).filter((c) => c.a === 'tool-probe' || c.b === 'tool-probe')).toEqual([]);
    expect(keyDisplayFor('tool-probe')).toBe('E');
    expect(table.find((b) => b.id === 'tool-probe')?.help).toMatch(/probe/i);
  });

  it('lists the Inspect copy key, owned by the Inspect card', () => {
    const copy = buildViewerKeyBindings(deps(null)).find((b) => b.id === 'reserved-inspect-copy');
    expect(copy?.reservedOnly).toBe(true);
    expect(copy?.displayKeys).toBe('⌘C / Ctrl+C');
  });
});

const projected = { kind: 'projected', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1 } as unknown as ResolvedCrs;
const geographic = ({ kind: 'geographic', name: 'EPSG:4326', linearUnit: 'unknown', linearUnitToMetres: 1 }) as unknown as ResolvedCrs;

describe('the probe readout', () => {
  it('names the axes and the height, with three decimals', () => {
    expect(probeCoordText({ x: 482301.1, y: 4421876.456, z: 1601.2 }, projected))
      .toEqual(['Easting 482301.100 m  Northing 4421876.456 m', 'Height (datum unknown) 1601.200 m']);
  });

  it('keeps seven decimals and no metre suffix on degrees', () => {
    expect(probeCoordText({ x: -105.1234567, y: 40.12, z: 1601.25 }, geographic))
      .toEqual(['Longitude -105.1234567°  Latitude 40.1200000°', 'Height (datum unknown) 1601.250 m']);
  });

  it('reads X, Y, Z for a local frame', () => {
    expect(probeCoordText({ x: 1, y: 2, z: 3 }, undefined)).toEqual(['X 1.000  Y 2.000', 'Z 3.000']);
  });

  it('shows both lines on the readout', () => {
    const probe = new LiveProbe(() => projected);
    probe.setActive(true);
    probe.update({ x: 1, y: 2, z: 3, classification: null, intensity: 312 } as unknown as PointInfo, 100, 100);
    const text = (probe.element as unknown as FakeEl).textContent;
    expect(text).toContain('Easting 1.000 m  Northing 2.000 m');
    expect(text).toContain('Height (datum unknown) 3.000 m');
    expect(text).toContain('Intensity 312');
  });
});

describe('the probe hint in the command palette', () => {
  it('says a click pins the point, as the dock tooltip does', async () => {
    const { SURFACE_DESCRIPTORS } = await import('../src/ui/actionDescriptors');
    const hint = SURFACE_DESCRIPTORS.find((d) => d.id === 'tool.probe')?.hint;
    expect(hint).toBe('Hover the scan to read each point live; click one to pin it in Inspect.');
  });
});
