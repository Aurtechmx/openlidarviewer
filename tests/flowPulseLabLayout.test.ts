/**
 * flowPulseLabLayout.test.ts — the order of the Flow Pulse page and the words
 * that lead a first-time reader from the map to the exports.
 *
 * Pinned: the click controls come straight after the figures and before the
 * optional rainfall; the terrain conditioning switch has its own labelled row
 * with its hint, outside the export row and outside Details, and says that a
 * switch clears a traced path or catchment; the hint under the map names the
 * exports once a result exists; the figures and rows use plain names; the
 * export tips say what each file holds.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';
import { CELL_FLAT, CELL_OUTLET, CELL_SINK } from '../src/simulation/flowPulse/flowTypes';

beforeAll(() => {
  installRecordingDom();
  vi.stubGlobal('HTMLInputElement', class HTMLInputElement {});
  vi.stubGlobal('HTMLButtonElement', class HTMLButtonElement {});
  const doc = (globalThis as unknown as { document: Record<string, unknown> }).document;
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  vi.stubGlobal('IntersectionObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterAll(() => vi.unstubAllGlobals());

const lab = await import('../src/ui/fieldSimulation/flowPulseLab');
type LabInput = Parameters<typeof lab.runLabFlowPulse>[0] & object;

const valleyRows = [
  [7, 6, 5, 6, 7],
  [6, 5, 4, 5, 6],
  [5, 4, 3, 4, 5],
  [4, 3, 2, 3, 4],
  [3, 2, 1, 2, 3],
];

function input(over: Partial<LabInput> = {}): LabInput {
  return {
    result: { dtm: dtmOf(valleyRows), horizontalScaleResolved: true } as never,
    isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1,
    layerId: 'scan-1', filename: 'site', crsName: 'EPSG:6346', ...over,
  };
}

async function mount(over: Partial<LabInput> = {}): Promise<{ root: RecordingEl; close: () => void }> {
  const { setLabPageHost } = await import('../src/ui/labSurface');
  let root: RecordingEl | null = null;
  let onCloseFn: (() => void) | undefined;
  setLabPageHost((_lab, body, onClose) => {
    root = body as unknown as RecordingEl;
    onCloseFn = onClose;
    return { element: body, close: () => onClose?.() };
  });
  lab.openFlowPulseLab(input(over));
  setLabPageHost(null);
  // The first run is asynchronous: wait for it to leave the waiting state.
  for (let i = 0; i < 100 && (root as RecordingEl | null)?.find('olv-flow-busy'); i++) await new Promise((r) => setTimeout(r, 0));
  return { root: root!, close: () => onCloseFn?.() };
}

const classesOf = (node: RecordingEl): string[] => node.className.split(/\s+/).filter(Boolean);

describe('page order', () => {
  it('puts the click controls and the selection before the rainfall, then conditioning, then the exports', async () => {
    const { root, close } = await mount();
    const body = root.find('olv-flow-body')!;
    const order = body.children.map((c) => classesOf(c)[0]);
    const at = (cls: string): number => body.children.findIndex((c) => classesOf(c).includes(cls));
    expect(at('olv-lab-stats-wrap')).toBeGreaterThan(-1);
    const controls = body.children.findIndex((c) => c.hasClass('olv-flow-mode'));
    expect(controls).toBe(at('olv-lab-stats-wrap') + 1);
    expect(at('olv-flow-selection')).toBe(controls + 1);
    expect(at('olv-flow-rain')).toBe(at('olv-flow-selection') + 1);
    expect(at('olv-flow-cond-row')).toBe(at('olv-flow-rain') + 1);
    expect(at('olv-lab-actions')).toBe(at('olv-flow-cond-row') + 1);
    expect(order[order.length - 1]).toBe('olv-lab-details');
    close();
  });

  it('keeps every export, the GIF included, in the export row after the result and the checks', async () => {
    const { root, close } = await mount();
    const body = root.find('olv-flow-body')!;
    const actions = body.children.find((c) => classesOf(c).includes('olv-lab-actions'))!;
    const gif = actions.find('olv-flow-gif-export')!;
    expect(gif).not.toBeNull();
    // Hidden until a catchment is drawn; the result panel holds no export.
    expect((gif as unknown as { hidden?: boolean }).hidden).toBe(true);
    expect(body.find('olv-flow-selection')!.hasClass('olv-flow-gif-export')).toBe(false);
    // The rainfall comparison sits inside the rainfall section, hidden until an outlet is set.
    const compare = body.find('olv-flow-rain')!.find('olv-flow-rain-compare')!;
    expect((compare as unknown as { hidden?: boolean }).hidden).toBe(true);
    close();
  });

  it('gives the conditioning switch its own labelled row with its hint, outside the exports and Details', async () => {
    const { root, close } = await mount();
    const body = root.find('olv-flow-body')!;
    const actions = body.children.find((c) => classesOf(c).includes('olv-lab-actions'))!;
    expect(actions.hasClass('olv-flow-cond')).toBe(false);
    expect(body.find('olv-lab-details')!.hasClass('olv-flow-cond-hint')).toBe(false);
    const row = body.find('olv-flow-cond-row')!;
    expect(row.hasClass('olv-flow-cond')).toBe(true);
    expect(row.find('olv-flow-cond-hint')!.textContent).toContain('Switching re-runs the model and clears any traced path or catchment.');
    const caption = row.find('olv-flow-ctl-label')!;
    expect(caption.textContent).toBe('Terrain conditioning');
    expect(row.find('olv-flow-cond')!.getAttribute('aria-labelledby')).toBe(caption.attrs.id);
    expect(row.find('olv-flow-cond')!.getAttribute('aria-label')).toBeNull();
    close();
  });

  it('shows the click mode with a visible label', async () => {
    const { root, close } = await mount();
    const controls = root.find('olv-flow-body')!.children.find((c) => c.hasClass('olv-flow-mode'))!;
    const caption = controls.find('olv-flow-ctl-label')!;
    expect(caption.textContent).toBe('What a selected cell does');
    expect(controls.find('olv-flow-mode')!.getAttribute('aria-labelledby')).toBe(caption.attrs.id);
    close();
  });

  it('labels the rainfall as optional', async () => {
    const { root, close } = await mount();
    expect(root.find('olv-flow-rain-title')!.textContent).toBe('Rainfall (optional, for the peak-flow estimate)');
    close();
  });

  it('says what the ZIP holds and tells the PDF and ZIP apart', async () => {
    const { root, close } = await mount();
    expect(root.find('olv-flow-export')!.dataset.tip)
      .toBe('ZIP: flow rasters, depression table, run record, config and README, plus the traced path and catchment if you drew them.');
    expect(root.find('olv-flow-drainage-sheet')!.dataset.tip)
      .toBe('Printable PDF to share. Choose the sections, then export.');
    close();
  });
});

describe('the hint under the map', () => {
  it('keeps the click instruction until a result exists, then names the exports', () => {
    expect(lab.flowSelectionHint('pulse', false))
      .toBe('Click a cell on the map (or use the arrow keys and Enter) to trace where water runs from it.');
    expect(lab.flowSelectionHint('catchment', false))
      .toBe('Click a cell on the map (or use the arrow keys and Enter) to see the area that drains to it.');
    expect(lab.flowSelectionHint('pulse', true))
      .toBe('Path traced. Click another cell, or export below: Drainage sheet (PDF) or Export package (ZIP). For a GIF, switch to Set catchment outlet.');
    expect(lab.flowSelectionHint('catchment', true))
      .toBe('Catchment set. Click another cell, or export below: Export GIF, Drainage sheet (PDF) or Export package (ZIP).');
  });
});

describe('plain names', () => {
  it('names the figures in plain words, with a tip on each', () => {
    const r = lab.runLabFlowPulse(input(), 'raw');
    if (!r.ok) throw new Error('fixture refused');
    const stats = lab.flowPulseStats(r, null) as unknown as RecordingEl;
    const labels = stats.find('olv-lab-stats')!.children.map((c) => c.find('olv-lab-stat-label')!);
    expect(labels.map((l) => l.textContent)).toEqual(['Cells read', 'Outlets', 'Largest drainage']);
    expect(labels[1]!.dataset.tip).toBe('Edge cells where flow leaves the survey.');
    expect(labels[2]!.dataset.tip).toBe('≥ means the drainage reaches the survey edge, so it may be larger.');
  });

  it('writes a lower-bound area as "at least" with a short reason, and keeps the full sentence as its tip', () => {
    expect(lab.contributingAreaText(3905, true)).toBe('at least 3,905.0 m² (reaches survey edge)');
    expect(lab.EDGE_AREA_TIP).toBe('The catchment reaches the survey edge, so ground outside the survey may also drain here.');
  });

  it('says what each path end means', () => {
    expect(lab.endStatusText(CELL_SINK)).toBe('sink (a low spot where water stops)');
    expect(lab.endStatusText(CELL_FLAT)).toBe('flat area (no clear downhill)');
    expect(lab.endStatusText(CELL_OUTLET)).toBe('outlet (water leaves the survey)');
  });
});

describe('cell positions', () => {
  it('places a cell in the scan coordinates beside col and row, as the files do', () => {
    const inp = input({ worldOriginX: 500000, worldOriginY: 2100000 });
    expect(lab.cellPositionText(inp, 2, 1)).toBe('col 2, row 1 (E 500,002.50, N 2,100,001.50, EPSG:6346)');
  });

  it('gives longitude and latitude on a geographic frame', () => {
    const inp = input({ isGeographic: true, worldOriginX: -99.5, worldOriginY: 19.25, crsName: 'EPSG:4326' });
    expect(lab.cellPositionText(inp, 0, 0)).toBe('col 0, row 0 (lon -99.000000, lat 19.750000, EPSG:4326)');
  });

  it('gives plain x, y in source coordinates when the scan has an origin but no coordinate system', () => {
    const inp = input({ worldOriginX: 500000, worldOriginY: 2100000, crsName: null });
    const text = lab.cellPositionText(inp, 2, 1);
    expect(text).toBe('col 2, row 1 (500,002.50, 2,100,001.50 source coordinates)');
    expect(text).not.toMatch(/\b(E|N|lon|lat) /);
  });

  it('shows only col and row when the scan has no single world origin', () => {
    expect(lab.cellPositionText(input(), 2, 1)).toBe('col 2, row 1');
  });
});

describe('withheld scale', () => {
  it('says how to turn peak flow and areas on', () => {
    const note = lab.rainfallNote(null, { intensityMmH: 25, runoffC: 0.2 });
    expect(note).toContain('Withheld: the horizontal scale is not resolved');
    expect(note).toContain('To get areas and peak flow, assign a coordinate system with known units to the scan, then run terrain analysis again.');
  });

  it('names the fix in the status line', () => {
    const inp = input({ resolvedUnitToMetres: null });
    const r = lab.runLabFlowPulse(inp, 'raw');
    expect(lab.flowChipFacts(inp, r).summary).toBe('Areas withheld: needs known units');
  });
});

describe('step track and controls', () => {
  const count = (root: RecordingEl, cls: string): number => root.allClasses().filter((c) => c === cls).length;

  it('leads the page with the stage track, before the status line', async () => {
    const { root, close } = await mount();
    expect(classesOf(root.children[0]!)).toContain('olv-lt-stages');
    expect(classesOf(root.children[1]!)).toContain('olv-lab-chip-wrap');
    const track = root.children[0]!;
    expect(track.find('olv-lt-track')!.getAttribute('aria-label')).toBe('Stages');
    // A routed surface waits for a cell: two stages done, the third is next.
    expect(count(track, 'is-done')).toBeGreaterThan(0);
    expect(track.find('olv-lt-track')!.children.filter((c) => classesOf(c).includes('olv-lt-step')).map((c) => c.dataset.state))
      .toEqual(['done', 'done', 'next', 'later']);
    close();
  });

  it('has one go pill, the drainage sheet, and keeps the package export quiet', async () => {
    const { root, close } = await mount();
    expect(count(root, 'olv-lt-go')).toBe(1);
    expect(count(root, 'olv-lt-beam')).toBe(0);
    const sheet = root.find('olv-flow-drainage-sheet')!;
    expect(classesOf(sheet)).toContain('olv-lt-go');
    expect(sheet.textContent).toBe('Drainage sheet (PDF)');
    expect(sheet.find('olv-lt-go-mark')!.getAttribute('aria-hidden')).toBe('true');
    expect(classesOf(root.find('olv-flow-export')!)).toContain('olv-lt-quiet');
    close();
  });

  it('offers the map-click mode and the conditioning as chips and puts the click result in a well', async () => {
    const { root, close } = await mount();
    for (const group of ['olv-flow-mode', 'olv-flow-cond']) {
      const buttons = root.find('olv-flow-body')!.children.find((c) => c.hasClass(group))!.find(group)!.children;
      expect(buttons).toHaveLength(2);
      expect(buttons.every((b) => classesOf(b).includes('olv-lt-chip') && b.getAttribute('aria-pressed') !== null)).toBe(true);
    }
    expect(classesOf(root.find('olv-flow-selection')!)).toContain('olv-lt-well');
    close();
  });

  it('shows the track on the page that waits for a ground surface', () => {
    const page = lab.renderFlowPulseNeedsGround(null) as unknown as RecordingEl;
    expect(classesOf(page.children[0]!)).toContain('olv-lt-stages');
    expect(page.children[0]!.find('olv-lt-track')!.children.filter((c) => classesOf(c).includes('olv-lt-step')).map((c) => c.dataset.state))
      .toEqual(['next', 'later', 'later', 'later']);
  });
});
