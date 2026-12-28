/** A LAS or LAZ indexed the way the browser does it, with its tiles held in memory. */
import { ArrayBufferRangeSource } from '../../src/io/range/ArrayBufferRangeSource';
import type { DecodedChunk } from '../../src/io/copc/copcChunkDecode';
import type { SpillStore } from '../../src/io/heavy/oocIndexer';
import { OlvTileSource } from '../../src/io/heavy/OlvTileSource';
import { TileChunkDecoder } from '../../src/io/heavy/tileChunkDecoder';
import { buildTileStoreFromLas, buildTileStoreFromLaz, type BuildTileStoreOptions } from '../../src/io/heavy/tileStoreBuilder';

export function memorySpill(): SpillStore {
  const parts = new Map<string, Uint8Array[]>();
  return {
    append(key, bytes) {
      parts.set(key, [...(parts.get(key) ?? []), bytes.slice()]);
      return Promise.resolve();
    },
    read(key) {
      const held = parts.get(key) ?? [];
      const out = new Uint8Array(held.reduce((n, b) => n + b.byteLength, 0));
      let at = 0;
      for (const b of held) {
        out.set(b, at);
        at += b.byteLength;
      }
      return Promise.resolve(out);
    },
    keys: () => Promise.resolve([...parts.keys()]),
  };
}

export interface IndexedFile {
  readonly source: OlvTileSource;
  /** Every node with points, decoded as the streaming scheduler decodes it. */
  readonly chunks: readonly DecodedChunk[];
}

/** Index `buffer` and decode every node of the finished index. */
export async function indexedFile(buffer: ArrayBuffer, kind: 'las' | 'laz', options: BuildTileStoreOptions = {}): Promise<IndexedFile> {
  const build = kind === 'las' ? buildTileStoreFromLas : buildTileStoreFromLaz;
  const { reader, tiles } = await build(new ArrayBufferRangeSource(buffer), memorySpill(), options);
  const source = new OlvTileSource({ id: 'disk', name: `disk.${kind}`, store: reader, tiles });
  const decoder = new TileChunkDecoder(reader.schema, reader.recordBytes);
  const chunks: DecodedChunk[] = [];
  for (const { record } of source.octree.nodes()) {
    if (record.pointCount === 0) continue;
    chunks.push(await decoder.decode(await source.readNodeChunk(record), source.decodeMeta(record)));
  }
  return { source, chunks };
}
