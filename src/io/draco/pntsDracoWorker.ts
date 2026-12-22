/**
 * pntsDracoWorker.ts
 *
 * Decodes the Draco stream of a 3D Tiles point tile off the main thread. The
 * tile body arrives transferred, the stream is decoded in place by
 * `decodePntsDraco`, and the body goes back transferred with the decoded
 * arrays (see `pntsDracoProtocol.ts`). The decoder module is instantiated once
 * per worker and reused for every tile of the layer.
 */
import { decodePntsDraco } from './pntsDracoDecode';
import { createPntsDracoMessageHandler, type PntsDracoInMessage, type PntsDracoReadyMessage } from './pntsDracoProtocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

const handle = createPntsDracoMessageHandler(decodePntsDraco, (reply, transfer) => ctx.postMessage(reply, transfer));

ctx.onmessage = (event: MessageEvent<PntsDracoInMessage>): void => {
  // A dedicated worker receives only from the page that created it, with an
  // empty origin. A message naming a different origin is declined.
  if (event.origin !== '' && event.origin !== ctx.location.origin) return;
  void handle(event.data);
};

const ready: PntsDracoReadyMessage = { type: 'ready' };
ctx.postMessage(ready);
