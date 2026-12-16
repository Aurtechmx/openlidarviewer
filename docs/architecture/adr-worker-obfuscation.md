# ADR: Single-source worker declarations for the live build

Status: accepted
Date: 2026-08-05

## Context

The app ships five Web Workers. Three decode data (the file parser, the COPC
tile decoder and the EPT laszip decoder), and two compute (the terrain-core
worker and the classification derive worker). Each worker reaches its module through `new Worker(new URL('./x.ts',
import.meta.url))`, and the live deployment build (`npm run build:live`) runs a
JavaScript source transform over the app's own TypeScript.

The transform's stringArray pass rewrites string literals. Applied to a module
that holds a worker URL or a dynamic `import()` of a worker client, it scrambles
the specifier, Vite can no longer read it statically, and the worker chunk never
emits. At runtime the dynamic import 404s, which surfaces as `vite:preloadError`
and forces a full page reload.

`vite.config.ts` guarded against this with two hand-maintained lists: the
transform `exclude` patterns and the chunk-emission pin list. Both named workers
by hand, so a worker missing from either list would ship without its chunk.

## Decision

Declare every worker once, in `src/workers/workerRegistry.ts`. Each entry names
the worker module, its emitted chunk, the client module that constructs it, and
any async bridge that imports the client. `vite.config.ts` derives both the
transform `exclude` patterns and the chunk-emission pins from that registry
through `workerExcludePatterns()` and `workerChunkPins()`. No worker name is
copied by hand into two places.

Two guards enforce completeness:

- `scripts/lint-worker-registry.mjs` and `tests/workerRegistry.test.ts` fail if a
  worker module exists under `src/` but is absent from the registry, if a module
  constructs a worker without being declared, or if `vite.config.ts` hand-lists a
  worker name instead of deriving it.
- `tests/chunkIsolation.test.ts` and the in-Vite chunk-emission guard assert that
  every registered worker chunk emits in the build output.

A new worker is covered the moment its entry lands. A worker missing from the
single source fails the build and the test suite rather than shipping a 404.

## Consequences

Adding a worker means appending one registry entry. The obfuscation exclude, the
chunk pins, and the emission assertions follow from it. With one list, there is
no second list to disagree with.

The transform itself is unchanged. The live build still obfuscates
the app's own source.
