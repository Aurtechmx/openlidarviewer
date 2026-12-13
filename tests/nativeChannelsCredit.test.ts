/**
 * The copy a LAS export makes from the source re-read keeps the source credit
 * of the loaded layer, as every other cloud derived from a layer does. A local
 * file has a credit only when an imported project gave it one.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl } from './helpers/exportPanelPillDomFake';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { loadLas } from '../src/io/loadLas';
import { decodeFull } from '../src/convert/decodeFull';
import { convertCloud } from '../src/convert/convertCloud';
import { withNativeChannels } from '../src/convert/nativeChannels';
import { bindSource, sourceCreditsOf, type SourceCredit } from '../src/model/sourceCredit';
import { readSpectralLas } from './helpers/spectralLas';
import { wktForEpsg } from '../src/io/epsgWkt';

const written = vi.hoisted(() => ({ files: [] as Uint8Array[] }));
vi.mock('../src/io/download', () => ({ downloadBytes: (_name: string, bytes: Uint8Array) => { written.files.push(bytes); } }));

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const CREDIT: SourceCredit = {
  requiredCredit: 'Survey data courtesy of the Example Survey.',
  provider: 'Example Survey', survey: 'Example lidar', tile: null, period: '2021',
  source: 'https://example.org/tiles/a.laz', terms: 'CC BY 4.0', termsUrl: null,
};
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

describe('source credit through the re-read', () => {
  it('stays on the copy with the stored values and in the written file', async () => {
    const bytes = buildSpectralLas(8, spectralGrid(6));
    const loaded = await loadLas(buf(bytes), 'las', 's.las');
    bindSource(loaded, null, [CREDIT]);
    const native = withNativeChannels(loaded, await decodeFull(buf(bytes), 's.las'));
    expect(native).not.toBeNull();
    expect(sourceCreditsOf(native)).toEqual([CREDIT]);
    const out = readSpectralLas(convertCloud(native!, { format: 'las14', allowSpectralLoss: true }).file!.bytes);
    expect(out.text).toContain('Source credit: Survey data courtesy of the Example Survey.');
  });

  it('is given to the full re-decode of the active local file', async () => {
    const bytes = buildSpectralLas(8, spectralGrid(6), wktForEpsg(32612)!);
    const loaded = await loadLas(buf(bytes), 'las', 's.las');
    bindSource(loaded, null, [CREDIT]);
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    // The re-decode is read from the file afresh and carries no credit of its own.
    const panel = new ExportPanel({
      getCloud: () => loaded,
      hasFullSource: () => true,
      isReduced: () => true,
      getFullCloud: async () => decodeFull(buf(bytes), 's.las'),
      exportMeasurements: async () => {},
      measurementCount: () => 0,
    } as never) as unknown as { _fullRes: boolean; _status: { textContent: string }; whenLas14Checked(): Promise<void>; _export(): Promise<void> };
    await panel.whenLas14Checked();
    panel._fullRes = true;
    written.files.length = 0;
    await panel._export();
    expect(panel._status.textContent).toMatch(/^Exported 36 points/);
    expect(written.files).toHaveLength(1);
    expect(readSpectralLas(written.files[0]!).text).toContain('Source credit: Survey data courtesy of the Example Survey.');
  });
});
