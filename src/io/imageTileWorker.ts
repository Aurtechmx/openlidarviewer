/**
 * imageTileWorker.ts: reads and decodes windows of tiled GeoTIFF images off the
 * main thread, from a local file or by HTTP range requests. The work is in
 * `imageTileHost.ts`; the messages are in `imageTileProtocol.ts`.
 */
import { createImageTileHost } from './imageTileHost';
import type { TileMessage } from './imageTileProtocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const receive = createImageTileHost((reply, transfer) => ctx.postMessage(reply, transfer));

ctx.onmessage = (event: MessageEvent<TileMessage>): void => {
  if (event.origin && event.origin !== ctx.location.origin) return;
  receive(event.data);
};
