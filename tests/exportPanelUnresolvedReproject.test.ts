/**
 * Reproject needs a projection definition for both EPSG codes. The Export
 * panel marks Export unavailable with the reason when one has none, and a
 * press writes no file.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { unresolvedReprojectProblem } from '../src/convert/epsg';
import { classifiedCloud, exportNote, exportStatus, installFakeDom, panelFor, pickFormat, pressExport, type FakeEl } from './helpers/exportPanelHarness';

const downloads = vi.hoisted(() => [] as string[]);
vi.mock('../src/io/download', () => ({ downloadBytes: (name: string) => { downloads.push(name); }, triggerDownload: () => {} }));

beforeAll(() => installFakeDom());
beforeEach(() => { downloads.length = 0; });

function typeEpsg(root: FakeEl, label: string, value: string): void {
  const field = root.findByClass('olv-bc-field').find((f) => f.textContent.startsWith(label));
  expect(field, `field ${label} missing`).toBeDefined();
  const input = field!.findByClass('olv-bc-input')[0];
  input.value = value;
  input.fire('input');
}

async function reprojectPanel(sourceEpsg: number, target: string): Promise<FakeEl> {
  const root = await panelFor(classifiedCloud([2]), { getResolvedSourceCrs: () => ({ epsg: sourceEpsg, name: 'scan CRS' }) });
  pickFormat(root, 'Reproject');
  typeEpsg(root, 'Target EPSG', target);
  return root;
}

const exportBtn = (root: FakeEl): FakeEl => root.findByClass('olv-export-btn')[0];

describe('Export panel: Reproject with a code OLV has no definition for', () => {
  for (const [what, source, target, code] of [['source', 6609, '6345', 6609], ['target', 26916, '6609', 6609]] as const) {
    it(`marks Export unavailable and writes nothing for the ${what} code`, async () => {
      const root = await reprojectPanel(source, target);
      const reason = `no projection definition for the ${what} EPSG:${code}`;
      expect(exportNote(root).textContent).toContain(reason);
      expect(exportBtn(root).attrs['aria-disabled']).toBe('true');
      await pressExport(root);
      expect(downloads).toEqual([]);
      expect(exportStatus(root).textContent).toContain(reason);
    });
  }

  it('leaves Export available when both codes resolve', async () => {
    const root = await reprojectPanel(26916, '32616');
    expect(exportBtn(root).attrs['aria-disabled']).toBe('false');
  });

  it('has no objection to equal codes or a missing one', () => {
    expect(unresolvedReprojectProblem(6609, 6609)).toBeNull();
    expect(unresolvedReprojectProblem(null, 32616)).toBeNull();
    expect(unresolvedReprojectProblem(26916, null)).toBeNull();
  });
});
