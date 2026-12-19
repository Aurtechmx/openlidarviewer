/**
 * The resolver alias for the three las-laz-js modules the LAZ writer uses.
 *
 * `src/convert/lazWrite.ts` compresses the point records the LAS writers
 * produced, so it needs the chunk compressor, the LASzip VLR builder and the
 * chunk table encoder, and nothing else of the package. The package's
 * `exports` map publishes only its index, whose writer also builds a worker
 * pool, and Vite emits a worker bundle for that pool whether or not it runs.
 * Importing the three modules by path keeps the pool and its worker out of
 * the build. The version is pinned exactly in package.json, and
 * tests/lazWrite.test.ts checks every record against laz-perf.
 *
 * Shared by vite.config.ts and vitest.config.ts so the build and the tests
 * resolve the same files.
 */

import { fileURLToPath } from 'node:url';

const LAZ_DIR = fileURLToPath(new URL('../../node_modules/las-laz-js/src/laz/', import.meta.url));

/** `las-laz-js/src/laz/<name>.js` → that file in node_modules, for the three modules only. */
export const lasLazJsAlias = [
  {
    find: /^las-laz-js\/src\/laz\/(compressChunk|LazVlr|chunkTable)\.js$/,
    replacement: `${LAZ_DIR}$1.js`,
  },
];
