/**
 * lazWriteWorkerClient.ts: the main-thread side of `lazWriteWorker.ts`.
 *
 * `lazConvertedFile` turns a written LAS file into its `.laz` sibling, as
 * `gzipConvertedFile` does for `.las.gz`. Each call runs in a worker of its
 * own, which ends with the job. The LAS bytes are transferred, not copied, so
 * the caller must not read `file.bytes` afterwards. Where no worker can be
 * started, the compressor is loaded and runs on the calling thread. A worker
 * that fails after the transfer leaves no bytes to retry with, so the call
 * rejects.
 *
 * Loaded through `loadLazWriter` (lazyChunks.ts) when a LAZ export starts
 * (`WORKER_REGISTRY` entry `lazWrite`).
 */
import type { ConvertedFile } from './types';
import { lazFileName } from './lazFileName';
import { loadLazWriteCore } from '../lazyChunks';

type Reply = { jobId: number; ok: true; laz: ArrayBuffer } | { jobId: number; ok: false; error: string };

/** The rejection when the worker stops before it answers. */
export const LAZ_WRITE_DID_NOT_FINISH = 'The LAZ compression did not finish. Nothing was written.';

let nextId = 0;

async function inThread(las: Uint8Array): Promise<Uint8Array> {
  const { lasToLaz } = await loadLazWriteCore();
  return lasToLaz(las);
}

function compress(las: Uint8Array): Promise<Uint8Array> {
  if (typeof Worker === 'undefined') return inThread(las);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./lazWriteWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return inThread(las);
  }
  // Transfer a buffer the view covers whole; copy only a view into a larger one.
  const whole = las.byteOffset === 0 && las.byteLength === las.buffer.byteLength;
  const buffer = (whole ? las.buffer : las.slice().buffer) as ArrayBuffer;
  const jobId = ++nextId;
  return new Promise<Uint8Array>((resolve, reject) => {
    const done = (): void => worker.terminate();
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (reply.jobId !== jobId) return;
      done();
      if (reply.ok) resolve(new Uint8Array(reply.laz));
      else reject(new Error(reply.error));
    };
    const fail = (): void => {
      done();
      reject(new Error(LAZ_WRITE_DID_NOT_FINISH));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ jobId, las: buffer }, [buffer]);
  });
}

/** The written LAS `file` as `name.laz` (LASzip), compressed off the main thread where a worker can start. */
export async function lazConvertedFile(file: ConvertedFile): Promise<ConvertedFile> {
  const bytes = await compress(file.bytes);
  return { filename: lazFileName(file.filename), mime: 'application/octet-stream', bytes };
}
