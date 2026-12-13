/**
 * measurePanelUseAsClip.test.ts — the "Use as clipping region" row action
 * (spec 3) appears on Box rows only, and only when the host wired it; a click
 * hands the measurement's stable id to the host.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => { installFakeDom(); });

function mount(rows: MeasurementSummary[], onUseAsClip?: (id: string) => void): FakeEl {
  const panel = new MeasurePanel({
    onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
    getUnitSystem: () => 'metric', onUseAsClip,
  });
  panel.update(rows);
  return panel.element as unknown as FakeEl;
}

const box = { id: 'b-7', kind: 'box', name: 'Box 1', value: '2 m³' } as MeasurementSummary;
const dist = { id: 'd-1', kind: 'distance', name: 'Line', value: '4 m' } as MeasurementSummary;

describe('MeasurePanel — Use as clipping region', () => {
  it('shows on Box rows only and passes the stable id', () => {
    const ids: string[] = [];
    const root = mount([box, dist], (id) => ids.push(id));
    const btns = root.querySelectorAll('.olv-mp-use-clip');
    expect(btns).toHaveLength(1);
    expect(btns[0].getAttribute('aria-label')).toBe('Use Box 1 as clipping region');
    btns[0].click();
    expect(ids).toEqual(['b-7']);
  });

  it('is absent when the host did not wire it', () => {
    expect(mount([box]).querySelectorAll('.olv-mp-use-clip')).toHaveLength(0);
  });
});

describe('MeasurePanel: Analyse this area', () => {
  const area = { id: 'a-3', kind: 'area', name: 'Polygon 1', value: '9 m²' } as MeasurementSummary;

  it('shows on Area rows only, while the host offers it, and passes the stable id', () => {
    const ids: string[] = [];
    let streaming = false;
    const panel = new MeasurePanel({
      onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric',
      get onAnalyseArea() { return streaming ? (id: string) => { ids.push(id); } : undefined; },
    });
    const root = panel.element as unknown as FakeEl;
    panel.update([box, area, dist]);
    expect(root.querySelectorAll('.olv-mp-analyse-area')).toHaveLength(0);
    streaming = true;
    panel.update([box, area, dist]);
    const btns = root.querySelectorAll('.olv-mp-analyse-area');
    expect(btns).toHaveLength(1);
    expect(btns[0].getAttribute('aria-label')).toBe('Analyse the area of Polygon 1');
    btns[0].click();
    expect(ids).toEqual(['a-3']);
    expect(root.querySelectorAll('.olv-mp-use-clip')).toHaveLength(0);
  });

  it('puts the area actions on their own line under the headline row, and leaves Clip in the row', () => {
    const panel = new MeasurePanel({
      onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric',
      onCopy: () => {}, onUseAsClip: () => {}, onAnalyseArea: () => {}, onCheckAreaReceipt: () => {},
    });
    const root = panel.element as unknown as FakeEl;
    panel.update([box, area]);
    const line = root.querySelectorAll('.olv-mp-area-actions');
    expect(line).toHaveLength(1);
    expect(line[0].children.map((c) => c.textContent)).toEqual(['Analyse this area', 'Check a receipt']);
    // The headline row keeps the name, the value, Copy and Delete, which fit the panel width.
    const areaRow = root.querySelectorAll('.olv-mp-row')[1];
    expect(areaRow.querySelectorAll('.olv-mp-analyse-area')).toHaveLength(0);
    expect(areaRow.querySelectorAll('.olv-mp-check-receipt')).toHaveLength(0);
    expect(areaRow.querySelectorAll('.olv-mp-copy')).toHaveLength(1);
    expect(areaRow.querySelectorAll('.olv-mp-del')).toHaveLength(1);
    expect(line[0].parentElement).toBe(areaRow.parentElement);
    expect(root.querySelectorAll('.olv-mp-row')[0].querySelectorAll('.olv-mp-use-clip')).toHaveLength(1);
  });
});
