/**
 * EPT datasets of one tile and of several over a fake transport, and a
 * scheduler driven on a fake clock, for the streaming failure and worker tests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EptChunkDecoder } from '../../src/io/ept/EptChunkDecoder';
import { parseEptMetadata } from '../../src/io/ept/eptDetect';
import type { EptMetadata } from '../../src/io/ept/eptTypes';
import { EptStreamingPointCloud } from '../../src/render/streaming/EptStreamingPointCloud';
import {
  StreamingScheduler,
  type SchedulerCallbacks,
} from '../../src/render/streaming/StreamingScheduler';
import type { StreamingSource } from '../../src/render/streaming/StreamingSource';
import { makeEpt } from '../e2e/eptMadeDataset';

const DIR = join(__dirname, '..', 'fixtures', 'ept-tiny');
export const WIDE = [1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1];
export const AWAY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e9, 1e9, 1e9, 1];
/** The id of the only node, its point count, and its body in bytes. */
export const TILE = { id: '0-0-0-0', points: 100, bytes: 1500 } as const;

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

export function eptMeta(): EptMetadata {
  const parsed = parseEptMetadata(readFileSync(join(DIR, 'ept.json'), 'utf8'));
  if (!parsed.isEpt) throw new Error('fixture');
  return parsed.metadata;
}

/** Open the tile; `serve(n, body)` answers read number `n`, counted from 1. */
export async function openTile(
  serve: (n: number, body: Uint8Array) => Uint8Array | Promise<Uint8Array> = (_n, body) => body,
  onNotice?: (message: string) => void,
) {
  let reads = 0;
  const file = (u: string): Buffer => readFileSync(join(DIR, u.replace('https://h.example/e/', '')));
  const cloud = await EptStreamingPointCloud.open(eptMeta(), 'https://h.example/e/', 't', {
    fetchText: async (u: string) => file(u).toString('utf8'),
    fetchBytes: async (u: string) => new Uint8Array(await serve(++reads, file(u))).buffer as ArrayBuffer,
  }, undefined, undefined, onNotice);
  return { cloud, decoder: new EptChunkDecoder(cloud), reads: () => reads };
}

/**
 * Open a made dataset of 5 tiles (`depth` 1) or 21 (`depth` 2), each of `points`
 * points; `serve(name, body)` answers a tile read.
 */
export async function openMany(
  depth: 1 | 2,
  points: number,
  serve: (name: string, body: Uint8Array) => Uint8Array | Promise<Uint8Array> = (_name, body) => body,
) {
  const ept = makeEpt(points, depth);
  const base = 'https://h.example/e/';
  const file = (u: string): Buffer => ept.files.get(u.replace(base, ''))!;
  const parsed = parseEptMetadata(file(`${base}ept.json`).toString('utf8'));
  if (!parsed.isEpt) throw new Error('fixture');
  const reads: string[] = [];
  const cloud = await EptStreamingPointCloud.open(parsed.metadata, base, 't', {
    fetchText: async (u: string) => file(u).toString('utf8'),
    fetchBytes: async (u: string) => {
      const name = u.replace(base, '');
      reads.push(name);
      return new Uint8Array(await serve(name, file(u))).buffer as ArrayBuffer;
    },
  });
  return { cloud, reads, tiles: ept.nodes.length, points: ept.points };
}

type Options = NonNullable<ConstructorParameters<typeof StreamingScheduler>[4]> & { maxConcurrentDecodes?: number };

export function drive(
  cloud: StreamingSource | EptStreamingPointCloud,
  decoder: unknown,
  callbacks: Partial<SchedulerCallbacks> = {},
  { maxConcurrentDecodes = 2, ...options }: Options = {},
  afterTick: () => void = () => {},
) {
  let clock = 0;
  const scheduler = new StreamingScheduler(cloud as StreamingSource, decoder as never,
    { onNodeReady: () => {}, onNodeEvicted: () => {}, ...callbacks },
    { pointBudget: 1e7, maxConcurrentDecodes, chunkCacheBytes: 1 << 24 }, { ...options, now: () => clock });
  const run = async (ms: number, viewProjection = WIDE): Promise<void> => {
    for (const end = clock + ms; clock < end; clock += 250) {
      scheduler.update({ viewProjection, cameraPosition: [0, 0, 0] });
      await settle();
      afterTick();
      await settle();
    }
  };
  return { scheduler, run, now: () => clock };
}
