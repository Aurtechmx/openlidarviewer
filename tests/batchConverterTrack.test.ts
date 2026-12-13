/**
 * The batch converter draws its four sections as a step track and gives each
 * queued file a dot that follows the run: waiting, being converted, finished
 * or failed.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeEl as BaseFakeEl } from './helpers/exportPanelPillDomFake';
import { converterSteps, fileStateAfter, CONVERTER_STEP_LABELS } from '../src/ui/batchTrack';

type Progress = (p: { index: number; total: number; source: string; phase: string }) => void;
const rec = vi.hoisted(() => ({ run: null as null | ((progress: Progress) => Promise<unknown[]>) }));

vi.mock('../src/convert/convertRunner', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runBatch: (_f: unknown, _o: unknown, _d: unknown, p: Progress) => rec.run!(p),
}));

class FakeEl extends BaseFakeEl {
  override addEventListener(): void {}
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const states = (steps: ReadonlyArray<{ state: string }>): string[] => steps.map((s) => s.state);

describe('the converter steps', () => {
  it('are the dialog sections in order, then the run', () => {
    expect(CONVERTER_STEP_LABELS).toEqual(['Files', 'Output format', 'Coordinate system', 'Convert']);
    expect(converterSteps({ files: 0 }).map((s) => s.label)).toEqual([...CONVERTER_STEP_LABELS]);
  });

  it('start at Files with nothing queued', () => {
    expect(states(converterSteps({ files: 0 }))).toEqual(['next', 'later', 'later', 'later']);
  });

  it('reach Convert once the queue and the settings are valid', () => {
    expect(states(converterSteps({ files: 2 }))).toEqual(['done', 'done', 'done', 'next']);
  });

  it('stop at Coordinate system while an EPSG field blocks the run', () => {
    expect(states(converterSteps({ files: 2, blockedAt: 'crs' }))).toEqual(['done', 'done', 'next', 'later']);
  });
});

describe('a file state after a progress event', () => {
  it('follows the phase', () => {
    expect(fileStateAfter('decoding')).toBe('running');
    expect(fileStateAfter('converting')).toBe('running');
    expect(fileStateAfter('done')).toBe('done');
    expect(fileStateAfter('error')).toBe('failed');
  });
});

interface Converter {
  element: FakeEl;
  _files: unknown[];
  _renderFileList(): void;
  _refresh(): void;
  _convert(): Promise<void>;
}

async function converter(names: string[]): Promise<Converter> {
  const { BatchConverter } = await import('../src/ui/BatchConverter');
  const bc = new BatchConverter(new FakeEl('div') as unknown as HTMLElement) as unknown as Converter;
  for (const name of names) bc._files.push({ name, sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
  bc._renderFileList();
  bc._refresh();
  return bc;
}

const rowStates = (bc: Converter): string[] => bc.element.findByClass('olv-bc-file-row').map((r) => r.dataset.state);
/** The state of each file as a screen reader hears it: the hidden word beside the dot. */
const rowWords = (bc: Converter): string[] => bc.element.findByClass('olv-bc-file-row').map((r) => r.findByClass('olv-visually-hidden')[0]?.textContent ?? '');
const trackStates = (bc: Converter): string[] => bc.element.findByClass('olv-lt-step').map((s) => s.dataset.state);
const done = (source: string) => ({ source, file: { filename: `${source}.out`, bytes: new Uint8Array(1) }, report: { source, ok: true, pointCount: 1, crsNote: '', log: [] } });

describe('the converter dialog', () => {
  it('shows the track with Files next while the queue is empty', async () => {
    const bc = await converter([]);
    expect(bc.element.findByClass('olv-lt-track')).toHaveLength(1);
    expect(trackStates(bc)).toEqual(['next', 'later', 'later', 'later']);
  });

  it('moves the track to Convert when files are queued, with each file waiting', async () => {
    const bc = await converter(['a.las', 'b.las']);
    expect(trackStates(bc)).toEqual(['done', 'done', 'done', 'next']);
    expect(rowStates(bc)).toEqual(['waiting', 'waiting']);
    expect(bc.element.findByClass('olv-bc-file-row')[0].findByClass('olv-lt-dot')).toHaveLength(1);
  });

  it('marks each file as the run reaches and leaves it', async () => {
    const bc = await converter(['a.las', 'b.las', 'c.las']);
    const seen: string[][] = [];
    const words: string[][] = [];
    expect(rowWords(bc)).toEqual(['', '', '']);
    rec.run = async (progress) => {
      progress({ index: 0, total: 3, source: 'a.las', phase: 'decoding' });
      seen.push(rowStates(bc));
      progress({ index: 0, total: 3, source: 'a.las', phase: 'done' });
      progress({ index: 1, total: 3, source: 'b.las', phase: 'converting' });
      seen.push(rowStates(bc));
      words.push(rowWords(bc));
      progress({ index: 1, total: 3, source: 'b.las', phase: 'error' });
      progress({ index: 2, total: 3, source: 'c.las', phase: 'done' });
      return [done('a.las'), done('c.las')];
    };
    await bc._convert();
    expect(seen).toEqual([
      ['running', 'waiting', 'waiting'],
      ['done', 'running', 'waiting'],
    ]);
    expect(rowStates(bc)).toEqual(['done', 'failed', 'done']);
    expect(rowWords(bc)).toEqual(['Converted', 'Failed', 'Converted']);
    // A file still waiting has no word; the one under way says so.
    expect(words).toEqual([['Converted', 'Converting', '']]);
    // The running line leads into Convert only while the run is on.
    expect(bc.element.findByClass('olv-lt-line').some((l) => l.className.includes('is-running'))).toBe(false);
  });

  it('puts the file a cancelled run was converting back to waiting', async () => {
    const bc = await converter(['a.las', 'b.las', 'c.las']);
    rec.run = async (progress) => {
      progress({ index: 0, total: 3, source: 'a.las', phase: 'done' });
      progress({ index: 1, total: 3, source: 'b.las', phase: 'converting' });
      // Cancelled here: the run returns what it finished and reports nothing more.
      return [done('a.las')];
    };
    await bc._convert();
    expect(rowStates(bc)).toEqual(['done', 'waiting', 'waiting']);
    expect(bc.element.findByClass('olv-lt-dot').some((d) => d.className.includes('is-here'))).toBe(false);
  });

  it('leaves no file running when the run throws', async () => {
    const bc = await converter(['a.las']);
    rec.run = async (progress) => {
      progress({ index: 0, total: 1, source: 'a.las', phase: 'decoding' });
      throw new Error('stopped');
    };
    await bc._convert();
    expect(rowStates(bc)).toEqual(['waiting']);
  });

  it('keeps the same step track when a refresh changes nothing it shows', async () => {
    const bc = await converter(['a.las']);
    const track = bc.element.findByClass('olv-lt-track')[0];
    bc._refresh();
    bc._refresh();
    expect(bc.element.findByClass('olv-lt-track')[0]).toBe(track);
    bc._files.push({ name: 'b.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
    bc._files.length = 0;
    bc._refresh();
    expect(bc.element.findByClass('olv-lt-track')[0]).not.toBe(track);
    expect(trackStates(bc)).toEqual(['next', 'later', 'later', 'later']);
  });

  it('does not redraw a file dot for a progress event that leaves its state as it was', async () => {
    const bc = await converter(['a.las']);
    const dots: unknown[] = [];
    rec.run = async (progress) => {
      for (const phase of ['decoding', 'converting', 'converting']) {
        progress({ index: 0, total: 1, source: 'a.las', phase });
        dots.push(bc.element.findByClass('olv-bc-file-row')[0].findByClass('olv-lt-dot')[0]);
      }
      return [];
    };
    await bc._convert();
    expect(dots[1]).toBe(dots[0]);
    expect(dots[2]).toBe(dots[0]);
  });

  it('starts every file waiting again when the queue changes', async () => {
    const bc = await converter(['a.las']);
    rec.run = async (progress) => { progress({ index: 0, total: 1, source: 'a.las', phase: 'done' }); return [done('a.las')]; };
    await bc._convert();
    expect(rowStates(bc)).toEqual(['done']);
    bc._files.push({ name: 'b.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
    (bc as unknown as { _queueChanged(): void })._queueChanged();
    expect(rowStates(bc)).toEqual(['waiting', 'waiting']);
  });
});
