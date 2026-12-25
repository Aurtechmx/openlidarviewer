/**
 * eptBinaryWorker.ts: decodes binary EPT tiles off the page's thread.
 *
 * It runs the decoder the page runs (`decodeEptBinaryTile`), which checks the
 * tile's size against the schema before it allocates, and transfers the arrays
 * back. Every decode message gets one reply; a request cancelled before its
 * turn is skipped.
 */
import { chunkTransferables } from '../../copc/copcChunkDecode';
import { CancelledRequestSet } from '../../workerPool/cancelledRequestSet';
import { decodeEptBinaryTile } from '../eptBinaryDecode';
import { describeEptBinaryFailure, type EptBinaryInMessage, type EptBinaryResult } from './eptBinaryProtocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const cancelled = new CancelledRequestSet();
const epochNow = (): number => performance.timeOrigin + performance.now();

ctx.onmessage = (event: MessageEvent<EptBinaryInMessage>): void => {
  // A message from the page that made this worker states no origin, or the page's own.
  if (event.origin && event.origin !== ctx.location.origin) return;
  const msg = event.data;
  if (msg.type === 'cancel') {
    cancelled.add(msg.requestId);
    return;
  }
  if (msg.type !== 'decode') return;
  const { requestId, generation } = msg;
  if (cancelled.consume(requestId)) {
    ctx.postMessage({ type: 'cancelled', requestId });
    return;
  }
  let decoded: EptBinaryResult;
  let transfer: ArrayBuffer[] = [];
  const startedAt = epochNow();
  try {
    const chunk = decodeEptBinaryTile(
      msg.buffer, msg.pointCount, msg.schema, msg.renderOrigin, msg.rgbEightBit, undefined, msg.pointSemantics);
    transfer = chunkTransferables(chunk);
    decoded = { generation, chunk, startedAt, finishedAt: epochNow() };
  } catch (err) {
    decoded = { generation, failure: describeEptBinaryFailure(err), startedAt, finishedAt: epochNow() };
  }
  ctx.postMessage({ type: 'decoded', requestId, decoded }, transfer);
};
