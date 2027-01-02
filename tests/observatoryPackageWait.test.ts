/**
 * The Observatory package records the SHA-256 of the scan's file. Pressed
 * before that is computed, the export says what it waits for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBusyScanDom, Node0 } from './helpers/busyScanDom';

const seen = vi.hoisted(() => ({ body: null as unknown, toasts: [] as string[], files: [] as string[] }));
vi.mock('../src/ui/labSurface', () => ({ openLabSurface: (_id: string, _title: string, body: unknown) => { seen.body = body; return { close: () => {} }; } }));
vi.mock('../src/ui/panelChrome', async (importActual) => ({ ...(await importActual<typeof import('../src/ui/panelChrome')>()), appToast: () => ({ show: (t: string) => { seen.toasts.push(t); } }) }));
vi.mock('../src/io/download', () => ({ triggerDownload: (_blob: Blob, name: string) => { seen.files.push(name); } }));
vi.mock('../src/lazyChunks', async (importActual) => ({ ...(await importActual<typeof import('../src/lazyChunks')>()), loadObservatoryPackage: async () => ({ buildObservatoryPackage: () => new Uint8Array(1) }) }));

import { openObservatoryPanel, type ObservatoryPanelInput } from '../src/ui/observatory/observatoryPanel';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';

/** A committed run on a scan read from `file`. */
function runOn(file: File): ObservatoryPanelInput {
  const key = {};
  rememberCloudFile(key, file);
  const frontier = { frontierVoxelKeys: [], areaSquareMetres: 0, adjacentToShadowed: 0, adjacentToUnaddressed: 0, adjacentToNoReturnPath: 0 };
  const record = {
    id: 'obs-test', source: { filename: 'fixture.ptx', basis: 'resident-only', metresPerUnit: 1 }, stations: [], voxelEdge: 0.5, rejectionRatio: 0, limitations: [], methods: [],
    parameters: { p_solid: 0.9, p_empty: 0.1, n_min: 5, tau_abs: 0.25, tau_rel: 0 }, domain: { min: [0, 0, 0], max: [1, 1, 1] }, digest: 'f', fieldDigest: 'd',
    stateCounts: { SURFACE: 1, PARTIAL: 0, OBSERVED_EMPTY: 0, CONFLICT: 0, SHADOWED: 0, NO_RETURN_PATH: 0, UNADDRESSED: 0, NOT_READ: 0, OUTSIDE_DOMAIN: 0 },
    frontier: { frontierVoxelCount: 0, areaSquareMetres: 0, adjacentToShadowed: 0, adjacentToUnaddressed: 0, adjacentToNoReturnPath: 0 },
  };
  const state = {
    phase: 'committed', source: { key, streamed: false },
    outcome: { status: 'ok', record, stateByKey: new Map(), grid: { nx: 1, ny: 1, nz: 1 }, domain: { min: [0, 0, 0], max: [1, 1, 1] }, voxelEdge: 0.5, frontier, rows: [] },
  };
  return {
    runner: { getState: () => state, subscribe: () => () => {}, setOverlayClear: () => {}, run: () => {}, cancel: () => {} },
    overlayHost: null, worldToLocal: (p: unknown) => p,
  } as unknown as ObservatoryPanelInput;
}

/** Press the export button of the panel. */
async function exportPressed(input: ObservatoryPanelInput): Promise<void> {
  openObservatoryPanel(input);
  const all = (n: Node0): Node0[] => [n, ...n.children.flatMap(all)];
  const [button] = all(seen.body as Node0).filter((n) => n.tagName === 'button' && n.text.startsWith('Export'));
  button!.fire('click');
  await vi.waitFor(() => expect(seen.files).toHaveLength(1));
}

describe('the Observatory package', () => {
  beforeEach(() => { installBusyScanDom(); seen.toasts.length = 0; seen.files.length = 0; });
  afterEach(() => { vi.restoreAllMocks(); });

  it('says that the source file is checked first', async () => {
    await exportPressed(runOn(new File(['points'], 'fixture.ptx')));
    expect(seen.files).toEqual(['observatory-obs-test.zip']);
    expect(seen.toasts).toEqual(['Checking the source file. The bundle is saved when that is done.']);
  });

  it('says nothing when the checksum is known', async () => {
    const file = new File(['points'], 'fixture.ptx');
    markSourceDigestSettled(file, 'a'.repeat(64));
    await exportPressed(runOn(file));
    expect(seen.toasts).toEqual([]);
  });
});
