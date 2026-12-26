/** An EPT dataset whose hierarchy files list no tile with points is refused with the reason. */

import { describe, it, expect, vi } from 'vitest';

// The node limit, lowered so a small index file can pass it.
vi.mock('../src/render/streaming/StreamingOctree', async (importActual) => ({
  ...await importActual<typeof import('../src/render/streaming/StreamingOctree')>(), MAX_HIERARCHY_NODES: 40,
}));

import { EptStreamingPointCloud, type EptTransport } from '../src/render/streaming/EptStreamingPointCloud';
import { parseEptMetadata } from '../src/io/ept/eptDetect';
import { describeRemoteEptError } from '../src/io/ept/eptUrlValidation';
import { LoadError } from '../src/io/loadErrors';

const URL_ = 'https://data.example/site/ept.json';

function metadata(points: number) {
  const d = parseEptMetadata(JSON.stringify({
    version: '1.0.0', dataType: 'binary', hierarchyType: 'json', points, span: 128,
    bounds: [0, 0, 0, 100, 100, 100], boundsConforming: [0, 0, 0, 100, 100, 100],
    schema: ['X', 'Y', 'Z'].map((name) => ({ name, type: 'signed', size: 4, scale: 0.01, offset: 0 })),
  }));
  if (!d.isEpt) throw new Error(d.reason);
  return d.metadata;
}

/** A dataset served from `files`, keyed by hierarchy address; anything else fails. */
const serve = (files: Record<string, string>, failure = 'EPT hierarchy fetch failed (503 Unavailable)'): EptTransport => ({
  fetchText: async (url) => {
    const text = files[/([^/]+)\.json/.exec(url.split('ept-hierarchy/')[1] ?? '')?.[1] ?? ''];
    if (text === undefined) throw new Error(failure);
    return text;
  },
  fetchBytes: async () => new ArrayBuffer(0),
});

const open = (points: number, transport: EptTransport, onNotice?: (message: string) => void) =>
  EptStreamingPointCloud.open(metadata(points), 'https://data.example/site/', 'site', transport, undefined, '', onNotice);
const rejection = async (p: Promise<unknown>): Promise<unknown> => {
  try { await p; } catch (err) { return err; }
  throw new Error('expected the open to be refused');
};

describe('an EPT dataset with no tile to read', () => {
  it.each([
    ['the root file lists no tile', '{}'],
    ['the root file is not JSON', '<html>'],
  ])('is refused when %s', async (_label, root) => {
    const err = await rejection(open(1500, serve({ '0-0-0-0': root })));
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toMatch(/^site declares 1,500 points.*damaged or incomplete/);
    expect(describeRemoteEptError(err, URL_)).toBe((err as Error).message);
  });

  it('has its own message when the manifest declares zero points', async () => {
    const err = await rejection(open(0, serve({ '0-0-0-0': '{"0-0-0-0":0}' })));
    expect(describeRemoteEptError(err, URL_)).toBe('site holds 0 points, so there is nothing to show.');
  });

  it('keeps the network failure when a linked file did not load', async () => {
    const err = await rejection(open(1500, serve({ '0-0-0-0': '{"1-0-0-0":-1,"1-1-0-0":-1}', '1-0-0-0': '{' })));
    expect(describeRemoteEptError(err, URL_)).toMatch(/failed to serve a hierarchy file/);
    expect((err as Error).message).not.toMatch(/damaged/);
  });
});

describe('an EPT dataset with a tile to read', () => {
  it('opens from the root file', async () => {
    const cloud = await open(100, serve({ '0-0-0-0': '{"0-0-0-0":100}' }));
    expect(cloud.octree.nodes()).toHaveLength(1);
    await cloud.close();
  });

  it('opens when the first tile is listed past the files read before first paint', async () => {
    // The root links to 30 files, and only the last one lists a tile.
    const files: Record<string, string> = {};
    const links = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`5-${i}-0-0`, -1]));
    files['0-0-0-0'] = JSON.stringify(links);
    for (let i = 0; i < 30; i++) files[`5-${i}-0-0`] = i === 29 ? '{"5-29-0-0":100}' : '{}';
    const cloud = await open(100, serve(files));
    expect(cloud.octree.nodes()).toHaveLength(1);
    await cloud.close();
  });
});

describe('an EPT index file that lists more tiles than the limit', () => {
  const tiles = (n: number): string => JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`6-${i}-0-0`, 10])));

  it('is refused by the limit, not as damaged, when no tile was stored before it', async () => {
    const notices: string[] = [];
    const err = await rejection(open(410, serve({ '0-0-0-0': tiles(41) }), (m) => notices.push(m)));
    expect(err).toBeInstanceOf(LoadError);
    expect((err as Error).message).toBe('site was not opened: one file of its index lists more than 40 tiles, the most that can be read.');
    expect(describeRemoteEptError(err, URL_)).toBe((err as Error).message);
    // Nothing was read, so nothing says that part of the scene is missing.
    expect(notices).toEqual([]);
  });

  it('is refused by the limit when the file is one the root links to', async () => {
    const err = await rejection(open(410, serve({ '0-0-0-0': '{"1-0-0-0":-1}', '1-0-0-0': tiles(41) })));
    expect((err as Error).message).toMatch(/more than 40 tiles/);
  });

  it('keeps the network failure when another file did not load', async () => {
    const err = await rejection(open(410, serve({ '0-0-0-0': '{"1-0-0-0":-1,"1-1-0-0":-1}', '1-1-0-0': tiles(41) })));
    expect(describeRemoteEptError(err, URL_)).toMatch(/failed to serve a hierarchy file/);
  });

  it('opens with a notice when tiles were stored before it, and without one at the limit', async () => {
    const notices: string[] = [];
    const part = await open(410, serve({ '0-0-0-0': '{"0-0-0-0":10,"1-0-0-0":-1}', '1-0-0-0': tiles(40) }), (m) => notices.push(m));
    expect(part.octree.nodes()).toHaveLength(1);
    expect(notices).toEqual([expect.stringMatching(/more than 40 nodes/)]);
    await part.close();
    const full = await open(400, serve({ '0-0-0-0': tiles(40) }), (m) => notices.push(m));
    expect(full.octree.nodes()).toHaveLength(40);
    expect(notices).toHaveLength(1);
    await full.close();
  });
});
