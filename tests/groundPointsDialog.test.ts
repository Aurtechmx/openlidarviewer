/**
 * groundPointsDialog.test.ts: footprint fields, the selection summary and the
 * note on the coordinate system.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { footprintOf, openGroundPointsDialog, selectionSummary } from '../src/ui/groundPointsDialog';
import type { GroundSelection } from '../src/terrain/export/groundPointsExport';

const opened = vi.hoisted(() => [] as { body: unknown }[]);
vi.mock('../src/ui/Modal', () => ({ openModal: (o: { body: unknown }) => { opened.push(o); return { element: null, close: () => {} }; } }));
afterEach(() => { vi.unstubAllGlobals(); opened.length = 0; });

describe('ground points dialog', () => {
  it('reads all four footprint fields, none, or refuses a partial or inverted rectangle', () => {
    expect(footprintOf(['', ' ', '', ''])).toBeNull();
    expect(footprintOf(['500000', '4100000', '500010.5', '4100008'])).toEqual({ minX: 500000, minY: 4100000, maxX: 500010.5, maxY: 4100008 });
    expect(footprintOf(['500000', '', '500010', '4100008'])).toBe('invalid');
    expect(footprintOf(['500010', '4100000', '500000', '4100008'])).toBe('invalid');
    expect(footprintOf(['a', '4100000', '500010', '4100008'])).toBe('invalid');
  });

  it('states the whole-file read, every exclusion, the spacing and the exact row count', () => {
    const sel = {
      counts: { records: 823909, ground: 375000, withheld: 12, synthetic: 3, outsideFootprint: 0, eligible: 374985 },
      spacing: 2,
      ladder: [{ spacing: 1, cells: 48959 }, { spacing: 2, cells: 14072 }],
      rows: new Array(14072),
    } as unknown as GroundSelection;
    const lines = selectionSummary(sel, 'm');
    expect(lines[0]).toBe('Records in the file: 823,909. The whole file was read.');
    expect(lines[1]).toBe('Ground (class 2): 375,000. Withheld: 12. Synthetic: 3. Outside the footprint: 0.');
    expect(lines).toContain('Occupied cells by spacing: 1 m: 48,959; 2 m: 14,072.');
    expect(lines.at(-1)).toBe('Spacing: 2 m. Rows to write: 14,072, one source return per occupied cell.');
  });

  it('shows the note on the coordinate system under the source, and no element without one', () => {
    vi.stubGlobal('document', { createElement: (tag: string) => new FakeEl(tag) });
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLAnchorElement', class {});
    const notesOf = (crsNote: string | null): string[] => {
      openGroundPointsDialog({ sourceName: 'utah.las', unitLabel: 'US ft', ladder: [1, 2], crsNote, preview: async () => ({}) as GroundSelection, save: async () => {} });
      return (opened.at(-1)!.body as FakeEl).children.filter((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.ownText);
    };
    const plain = notesOf(null);
    expect(plain[0]).toMatch(/^Source: utah\.las\. /);
    const note = 'This export uses the system of the file.';
    expect(notesOf(note)).toEqual([plain[0], note, ...plain.slice(1)]);
  });
});
