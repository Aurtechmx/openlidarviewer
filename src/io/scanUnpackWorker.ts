/**
 * scanUnpackWorker.ts: the worker that unpacks an archived scan into browser
 * storage. It binds answerUnpack (scanUnpack.ts) to the worker's own storage
 * root: sync access handles, the write call every supported browser has, exist
 * only in a worker. The page cancels by ending the worker.
 */
/// <reference lib="webworker" />
import type { OpfsDirHandle } from './heavy/opfsSpillStore';
import { readStorageEstimate } from './heavy/storagePreflight';
import { answerUnpack, type UnpackMessage, type UnpackReply } from './scanUnpack';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<UnpackMessage>): void => {
  // A dedicated worker's owner messages carry an empty origin.
  if (event.origin !== '') return;
  const post = (reply: UnpackReply): void => ctx.postMessage(reply);
  void answerUnpack(event.data, {
    getRoot: async () => (await navigator.storage.getDirectory()) as unknown as OpfsDirHandle,
    estimate: () => readStorageEstimate(),
    onProgress: (fraction) => post({ type: 'progress', fraction }),
  }).then(post);
};
