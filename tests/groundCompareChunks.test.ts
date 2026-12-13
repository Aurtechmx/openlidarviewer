import { describe, expect, it } from 'vitest';
import { CorridorChunks } from '../src/app/groundCompareStream';
import type { AreaSource } from '../src/io/copc/copcAreaReader';
import type { StreamingNodeRecord } from '../src/io/copc/copcTypes';

const node = (id: string): StreamingNodeRecord => ({ id } as unknown as StreamingNodeRecord);

function fakeSource(): { source: AreaSource; reads: string[] } {
  const reads: string[] = [];
  const source = {
    metadata: { info: { rootHierOffset: 1 } },
    cube: {},
    rootPage: {},
    loadChildPage: async () => ({}),
    readNodeChunk: async (n: StreamingNodeRecord) => {
      reads.push(n.id);
      return new Uint8Array([n.id.length, 7, 9]).buffer;
    },
  } as unknown as AreaSource;
  return { source, reads };
}

/** What the decoder does to the buffer it is handed: takes it. */
const take = (b: ArrayBuffer): Uint8Array => new Uint8Array(structuredClone(b, { transfer: [b] }));

describe('the node bytes of one ground comparison', () => {
  it('fetches a node the strip read already fetched only once, with its bytes intact', async () => {
    const { source, reads } = fakeSource();
    const chunks = new CorridorChunks(source);
    const first = await chunks.source.readNodeChunk(node('0-0-0-0'));
    expect([...take(first)]).toEqual([7, 7, 9]);
    chunks.keeping = false;
    const again = await chunks.source.readNodeChunk(node('0-0-0-0'));
    const wider = await chunks.source.readNodeChunk(node('1-0-0-0'));
    expect([...take(again)]).toEqual([7, 7, 9]);
    expect([...take(wider)]).toEqual([7, 7, 9]);
    expect(reads).toEqual(['0-0-0-0', '1-0-0-0']);
  });

  it('hands each kept copy out once and keeps nothing from the wider read', async () => {
    const { source, reads } = fakeSource();
    const chunks = new CorridorChunks(source);
    await chunks.source.readNodeChunk(node('a'));
    chunks.keeping = false;
    await chunks.source.readNodeChunk(node('a'));
    await chunks.source.readNodeChunk(node('a'));
    await chunks.source.readNodeChunk(node('b'));
    await chunks.source.readNodeChunk(node('b'));
    expect(reads).toEqual(['a', 'a', 'b', 'b']);
  });

  it('keeps no more than its budget, and fetches what it did not keep', async () => {
    const { source, reads } = fakeSource();
    const chunks = new CorridorChunks(source, 7);
    for (const id of ['aa', 'bb', 'cc']) await chunks.source.readNodeChunk(node(id));
    expect(chunks.keptBytes).toBe(6);
    chunks.keeping = false;
    for (const id of ['aa', 'bb', 'cc']) await chunks.source.readNodeChunk(node(id));
    expect(chunks.keptBytes).toBe(0);
    expect(reads).toEqual(['aa', 'bb', 'cc', 'cc']);
  });

  it('passes the file description through unchanged', () => {
    const { source } = fakeSource();
    const s = new CorridorChunks(source).source;
    expect(s.metadata).toBe(source.metadata);
    expect(s.cube).toBe(source.cube);
    expect(s.rootPage).toBe(source.rootPage);
  });
});
