/**
 * An image file is named after a scan that is in the picture.
 *
 * The name is read when the pixels are taken, while the layers are the ones in
 * the picture: a mode leaves out a scan without its channel, and a layer can be
 * hidden while the export waits for another one. Save view reads its name with
 * the same rule.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const downloads = vi.hoisted((): string[] => []);
vi.mock('../src/io/download', () => ({ triggerDownload: (_blob: Blob, name: string) => { downloads.push(name); } }));

import { exportImageAction, picturedScanName, type ExportImageActionDeps } from '../src/app/exportImageAction';

type Stream = { readonly id: string; readonly name: string };

beforeEach(() => { downloads.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

/** Open scans by id, the ids shown, and the active one. Each picture waits for its own call of `release`. */
function scene(shown: string[], activeId: string | null = 'a', names: Record<string, string> = { a: 'a-north.las', b: 'b-south.las', c: 'c-east.las' }, channels: Record<string, object> = {}, hideFor: (mode: string) => () => void = () => () => {}) {
  const state = { shown: new Set(shown), activeId, stream: null as Stream | null };
  const errors: string[] = [];
  const waiting: (() => void)[] = [];
  let released = 0;
  const viewer = {
    get streamingCloud() { return state.stream; },
    clouds: () => Object.keys(names),
    getCloud: (id: string) => (names[id] ? { name: names[id], ...channels[id] } : undefined),
    isCloudVisible: (id: string) => state.shown.has(id),
    exportImage: async (mode: string, _options: object, _stamp: string, onCapture: () => void) => {
      const show = hideFor(mode);
      try {
        await new Promise<void>((r) => { if (released > 0) { released--; r(); } else waiting.push(r); });
        onCapture();
        return { blob: new Blob(['png']) };
      } finally { show(); }
    },
  };
  const deps = {
    getViewer: () => viewer,
    getProgress: () => ({ setProgress: () => {}, setError: (t: string) => { errors.push(t); } }),
    scans: { get activeId() { return state.activeId; }, activeExportTargetId: () => state.activeId ?? state.stream?.id ?? null },
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    currentClassScopeStamp: () => '',
    notify: () => {},
  } as unknown as ExportImageActionDeps;
  return { state, errors, viewer, release: () => { const next = waiting.shift(); if (next) next(); else released++; }, press: (mode: string) => exportImageAction(mode as never, deps) };
}

describe('a layer hidden while an image export waits', () => {
  it('names the waiting export after the scan that is in its picture', async () => {
    const s = scene(['a']);
    const first = s.press('height-map');
    const second = s.press('orthographic-rgb');
    s.release();
    await first;
    s.state.shown = new Set(['b']);
    s.release();
    await second;
    expect(s.errors).toEqual([]);
    expect(downloads).toEqual(['a-north-height-map.png', 'b-south-orthographic-rgb.png']);
  });

  it.each([
    ['nothing changes', ['a'], ['a'], 'a-north'],
    ['another scan is shown beside the active one', ['a'], ['a', 'b'], 'a-north'],
    ['another scan beside the active one is hidden', ['a', 'b'], ['a'], 'a-north'],
    ['another scan is isolated', ['a'], ['b'], 'b-south'],
    ['the active scan is shown again', ['b'], ['a', 'b'], 'a-north'],
    ['the active scan stays hidden', ['b', 'c'], ['b', 'c'], 'b-south'],
    ['a scan is shown after none was', [], ['a'], 'a-north'],
    ['no scan is left', ['a'], [], 'openlidarviewer'],
  ])('names a single export after the picture when %s', async (_n, before, after, name) => {
    const s = scene(before);
    const run = s.press('height-map');
    s.state.shown = new Set(after);
    s.release();
    await run;
    expect(s.errors).toEqual([]);
    expect(downloads).toEqual([`${name}-height-map.png`]);
  });

  it('names the file after the stream that its card describes', async () => {
    const s = scene(['a']);
    const run = s.press('height-map');
    s.state.stream = { id: 'streaming-1', name: 'river.copc.laz' };
    s.release();
    await run;
    expect(s.errors).toEqual([]);
    expect(downloads).toEqual(['river.copc-height-map.png']);
  });
});

describe('an image of two scans when the active one lacks the channel drawn', () => {
  // The export hides that scan for its picture, and shows it again afterwards.
  const colour = { colors: new Uint8Array(3) };
  const intensity = { intensity: new Uint16Array(1) };
  const hides = (s: ReturnType<typeof scene>, id: string): (() => void) => { s.state.shown.delete(id); return () => { s.state.shown.add(id); }; };

  it.each(['orthographic-rgb', 'intensity', 'classification', 'normal'])('is saved under the name of the scan in the picture: %s', async (mode) => {
    const s = scene(['a', 'c'], 'a', undefined, { c: mode === 'intensity' ? intensity : colour }, () => hides(s, 'a'));
    s.release();
    s.release();
    await s.press(mode);
    await s.press(mode);
    expect(s.errors).toEqual([]);
    expect(downloads).toEqual([`c-east-${mode}.png`, `c-east-${mode}.png`]);
  });

  it('gives a second export pressed meanwhile the name it has alone', async () => {
    const s = scene(['a', 'c'], 'a', undefined, { c: intensity }, (mode) => (mode === 'intensity' ? hides(s, 'a') : () => {}));
    const first = s.press('intensity');
    const second = s.press('height-map');
    s.release();
    await first;
    s.release();
    await second;
    expect(s.errors).toEqual([]);
    expect(downloads).toEqual(['c-east-intensity.png', 'a-north-height-map.png']);
  });
});

describe('the scan a saved view is named after', () => {
  const named = (s: ReturnType<typeof scene>): string | undefined => picturedScanName(s.viewer as never, s.state.activeId);

  it('is the active scan while it is shown, else the first that is, else none', () => {
    expect(named(scene(['a', 'b'], 'b'))).toBe('b-south.las');
    expect(named(scene(['b', 'c'], 'a'))).toBe('b-south.las');
    expect(named(scene([], 'a'))).toBeUndefined();
  });

  it('is read with this rule by Save view', () => {
    const main = readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8');
    const save = main.slice(main.indexOf('async function saveSnapshot('), main.indexOf('// Root owner'));
    expect(save).toMatch(/baseName: \(\) => baseName\(picturedScanName\(viewer, scans\.activeId\) \?\? 'openlidarviewer'\)/);
  });
});
