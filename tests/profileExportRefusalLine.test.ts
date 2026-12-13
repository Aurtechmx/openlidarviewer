/**
 * A profile PDF export refused before its dialog opens says why, in a line
 * under the button that was pressed. "Export failed" and the console are kept
 * for exports that broke.
 *
 * The refusal here is the real one: the source of the profile is settled when
 * the row renders, and gone (its scan closed) by the time Export PDF is
 * pressed, so the shared flow's capture throws a ProfileExportRefusal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import { FakeEl, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';

const focusRenders: Array<(container: HTMLElement) => void> = [];
vi.mock('../src/ui/ResultFocus', () => ({
  openResultFocus: (opts: { render: (c: HTMLElement) => void }) => {
    focusRenders.push(opts.render);
    return { close: () => {} };
  },
}));

const REFUSED = 'Not exported: no source scan is open. Reopen the scan this profile was measured on, then export again.';

beforeEach(() => {
  installFakeDom({ ns: true, docListeners: true });
  focusRenders.length = 0;
});
afterEach(() => {
  uninstallFakeDom();
  vi.restoreAllMocks();
});

function profile(): MeasurementSummary {
  const profileChart = Array.from({ length: 8 }, (_, i) => ({ distance: i * 2, height: 100 + i, count: 12 }));
  return { id: 'p1', kind: 'profile', name: 'Section A', value: '14 m', profileChart } as MeasurementSummary;
}

async function mount(): Promise<{ root: FakeEl; refuse: () => void }> {
  const { MeasurePanel } = await import('../src/ui/MeasurePanel');
  let refused: string | undefined;
  const panel = new MeasurePanel({
    onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
    getUnitSystem: () => 'metric',
    getProfileExportContext: () => ({ crs: 'EPSG:32613', verticalDatum: null, scanName: 'site', ...(refused ? { refused } : {}) }),
  });
  panel.update([profile()]);
  return { root: panel.element as unknown as FakeEl, refuse: () => { refused = REFUSED; } };
}

const pdfButton = (root: FakeEl): FakeEl =>
  root.querySelectorAll('button').find((b) => b.textContent === 'Export PDF')!;

/** Until the export has finished with the button: the flow's chunk is a dynamic import, slower under load. */
const settle = (btn: FakeEl): Promise<void> =>
  vi.waitFor(() => { expect(btn.textContent).not.toBe('Exporting…'); }, { timeout: 5000 });

/** The text of every node in `root`'s tree, so a line can be found by what it says. */
const lines = (root: FakeEl): string[] => {
  const out: string[] = [];
  const walk = (n: FakeEl): void => { out.push(n.textContent); n.children.forEach(walk); };
  walk(root);
  return out;
};

describe('a refused profile PDF export in the Measurements list', () => {
  it('shows the reason under the button and puts the button back', async () => {
    const { root, refuse } = await mount();
    const btn = pdfButton(root);
    expect(btn.disabled).toBe(false);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    refuse();
    btn.click();
    await settle(btn);
    expect(btn.textContent).toBe('Export PDF');
    expect(btn.disabled).toBe(false);
    // The line sits after the row's action strip, which holds the button.
    const strip = btn.parentElement!;
    const stack = strip.parentElement!;
    const note = stack.children[stack.children.indexOf(strip) + 1];
    expect(note?.textContent).toBe(REFUSED);
    expect(note?.getAttribute('role')).toBe('status');
    expect(logged).not.toHaveBeenCalled();
  });

  it('keeps no empty line on screen before anything was refused', async () => {
    const { root } = await mount();
    const strip = pdfButton(root).parentElement!;
    const stack = strip.parentElement!;
    const note = stack.children[stack.children.indexOf(strip) + 1]!;
    expect(note.textContent).toBe('');
    expect(note.className).toBe('');
  });
});

describe('a refused profile PDF export in the focus view', () => {
  it('shows the reason under the focus view export buttons', async () => {
    const { root, refuse } = await mount();
    root.querySelectorAll('.olv-mp-chart-wrap')[0]!.click();
    expect(focusRenders).toHaveLength(1);
    const container = new FakeEl('div');
    focusRenders[0]!(container as unknown as HTMLElement);
    const btn = pdfButton(container);
    refuse();
    btn.click();
    await settle(btn);
    expect(btn.textContent).toBe('Export PDF');
    expect(lines(container)).toContain(REFUSED);
  });
});

describe('a profile PDF export that broke', () => {
  it('still says Export failed on the button and logs the error', async () => {
    vi.resetModules();
    vi.doMock('../src/lazyChunks', async (orig) => ({
      ...(await orig<object>()),
      loadProfileExport: async () => ({
        ...(await import('../src/ui/profileExportFlow')),
        exportProfileSheet: async () => { throw new Error('chunk went missing'); },
      }),
    }));
    try {
      const { root } = await mount();
      const btn = pdfButton(root);
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      btn.click();
      await settle(btn);
      expect(btn.textContent).toBe('Export failed');
      expect(logged).toHaveBeenCalledTimes(1);
      expect(lines(root)).not.toContain(REFUSED);
    } finally {
      vi.doUnmock('../src/lazyChunks');
      vi.resetModules();
    }
  });
});
