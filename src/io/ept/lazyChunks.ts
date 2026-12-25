/**
 * lazyChunks.ts
 *
 * The split point for the binary EPT decode worker. It lives in a file the live
 * source transform leaves alone, so the import specifier reaches the bundler as
 * written and the client is emitted as its own chunk.
 */

/** Load the binary decode worker's client. Called on the first tile sent to it. */
export const loadEptBinaryWorkerClient = () => import('./worker/eptBinaryWorkerClient');
