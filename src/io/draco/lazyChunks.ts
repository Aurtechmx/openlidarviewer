/**
 * lazyChunks.ts
 *
 * The split points for the Draco decoder. They live in a file the live source
 * transform leaves alone, so each import specifier reaches the bundler as
 * written and the decoder is emitted as its own chunk.
 */

/** Load the Draco decode step. Called only for a file that has Draco primitives. */
export const loadGltfDracoDecode = () => import('./gltfDracoDecode');

/** Load the PNTS Draco decode step. Called only for a tile that carries the extension. */
export const loadPntsDracoDecode = () => import('./pntsDracoDecode');

/**
 * Load the worker client that decodes a tileset layer's Draco PNTS tiles off
 * the main thread. Called on the layer's first Draco tile.
 */
export const loadPntsDracoWorkerClient = () => import('./pntsDracoWorkerClient');
