/**
 * Batch convert checks the target EPSG code of a Reproject before the run: a
 * code with no projection definition disables Convert and gives the reason, so
 * no file is decoded first.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';

const rec = vi.hoisted(() => ({ runs: 0 }));
vi.mock('../src/convert/convertRunner', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runBatch: async () => { rec.runs++; return []; },
}));

class FakeEl extends BaseFakeEl {
  override addEventListener(): void {}
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});
beforeEach(() => { rec.runs = 0; });

interface Converter {
  _files: unknown[];
  _crsMode: string;
  _sourceEpsg: string;
  _targetEpsg: string;
  _convertBtn: { disabled: boolean };
  _hint: { textContent: string };
  _refresh(): void;
  _convert(): Promise<void>;
}

async function converter(mode: string, source: string, target: string): Promise<Converter> {
  const { BatchConverter } = await import('../src/ui/BatchConverter');
  const bc = new BatchConverter(new FakeEl('div') as unknown as HTMLElement) as unknown as Converter;
  bc._files.push({ name: 'a.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
  Object.assign(bc, { _crsMode: mode, _sourceEpsg: source, _targetEpsg: target });
  bc._refresh();
  return bc;
}

describe('batch convert: Reproject to a code OLV has no definition for', () => {
  it.each(['', '26916'])('is stopped before the run (source "%s")', async (source) => {
    const bc = await converter('reproject', source, '6609');
    expect(bc._convertBtn.disabled).toBe(true);
    expect(bc._hint.textContent).toContain('no projection definition for the target EPSG:6609');
    await bc._convert();
    expect(rec.runs).toBe(0);
  });

  it.each([
    ['the target resolves', 'reproject', '', '32616'],
    ['the typed source has no definition, since a file may carry its own CRS', 'reproject', '6609', '32616'],
    ['both codes are the same, which needs no transform', 'reproject', '6609', '6609'],
    ['the code is assigned, which moves no point', 'assign', '', '6609'],
  ])('is available when %s', async (_name, mode, source, target) => {
    expect((await converter(mode, source, target))._convertBtn.disabled).toBe(false);
  });
});
