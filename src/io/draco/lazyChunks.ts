/**
 * lazyChunks.ts
 *
 * The split point for the Draco decoder. It lives in a file the live source
 * transform leaves alone, so the import specifier reaches the bundler as
 * written and the decoder is emitted as its own chunk.
 */

/** Load the Draco decode step. Called only for a file that has Draco primitives. */
export const loadGltfDracoDecode = () => import('./gltfDracoDecode');
