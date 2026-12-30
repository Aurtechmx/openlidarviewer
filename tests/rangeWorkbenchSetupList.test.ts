/** The scanner setup list of the range workbench names the setup that is shown. */
import { it, expect, vi } from 'vitest';
import { FakeEl } from './helpers/canvasKeyboardDomFake';
import { loadPtx } from '../src/io/loadPtx';

it('names the setup of an inspected record from another setup', async () => {
  const block = [
    '2', '2', '0 0 0', '1 0 0', '0 1 0', '0 0 1',
    '1 0 0 0', '0 1 0 0', '0 0 1 0', '0 0 0 1',
    '1 0 1 0.5', '1 0 2 0.5', '2 0 1 0.5', '2 0 2 0.5',
  ];
  const cloud = await loadPtx(new TextEncoder().encode([...block, ...block].join('\n')).buffer);
  const set = cloud.organizedRange!;
  expect(set.frames).toHaveLength(2);
  const selects: Array<FakeEl & { value: string }> = [];
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      const element = new FakeEl(tag);
      if (tag === 'select') selects.push(Object.assign(element, { value: '0' }));
      return element;
    },
  });
  try {
    const { RangeWorkbench } = await import('../src/ui/RangeWorkbench');
    const wb = new RangeWorkbench({ set, layerId: 'test' });
    const select = selects.find(el => el.className.includes('olv-range-frame-select'))!;
    expect(select.value).toBe('0');
    wb.showRecord(4);
    expect(wb.element.textContent).toContain('Frame ' + set.frames[1].id + '.');
    expect(select.value).toBe('1');
  } finally {
    vi.unstubAllGlobals();
  }
});
