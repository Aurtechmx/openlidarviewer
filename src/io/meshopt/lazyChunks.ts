/**
 * lazyChunks.ts
 *
 * The split point for the meshopt decoder. It lives in a file the live source
 * transform leaves alone, so the import specifier reaches the bundler as
 * written and the decoder is emitted as its own chunk.
 */

/** Load the meshopt decode step. Called only for a file that has a meshopt-compressed buffer view. */
export const loadGltfMeshoptDecode = () => import('./gltfMeshoptDecode');
