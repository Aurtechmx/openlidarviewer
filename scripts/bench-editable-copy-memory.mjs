#!/usr/bin/env node
/**
 * bench-editable-copy-memory.mjs: the peak memory of making an editable copy
 * of a clip of a streamed scan and opening it, for several sizes and record
 * lengths.
 *
 *   npm run benchmark:editable-copy-memory
 *   node scripts/bench-editable-copy-memory.mjs --out <file.json> --sizes 250000,1000000 --runs 3
 *
 * Each size runs in its own process, because the high-water resident size of a
 * process never falls (`benchmarks/performance/editableCopyMemory.ts`). Prints
 * one JSON object with every run and facts about the host. The constants of
 * `editableCopyBytes` in `src/app/editableClipCopy.ts` are set above these
 * figures.
 */
import './lib/confineGit.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { lasLazJsAlias } from './lib/lasLazJsAlias.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');

const { values: args } = parseArgs({
  options: { sizes: { type: 'string' }, runs: { type: 'string' }, out: { type: 'string' }, child: { type: 'string' }, case: { type: 'string' } },
});

if (args.child) {
  const { measureEditableCopyMemory } = await import(pathToFileURL(args.child).href);
  process.stdout.write(JSON.stringify(await measureEditableCopyMemory(...args.case.split(',').map(Number))));
} else {
  const dir = mkdtempSync(join(os.tmpdir(), 'olv-copy-memory-'));
  try {
    const { build } = await import('vite');
    const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    await build({
      configFile: false, root: ROOT, logLevel: 'error', publicDir: false,
      resolve: { alias: lasLazJsAlias },
      define: {
        __OLV_DEV_FLAGS__: 'false', __APP_VERSION__: JSON.stringify(version),
        __BUILD_IDENTITY__: JSON.stringify({ version, commit: 'benchmark', dirty: false, builtAt: '1970-01-01T00:00:00.000Z' }),
      },
      build: {
        ssr: join(ROOT, 'benchmarks/performance/editableCopyMemory.ts'), outDir: dir, emptyOutDir: false,
        minify: false, target: 'node22',
        rollupOptions: { output: { entryFileNames: 'bench.mjs' } },
      },
      ssr: { noExternal: true },
    });
    const bundle = join(dir, 'bench.mjs');
    const { COPY_MEMORY_LAYOUTS, COPY_MEMORY_SIZES, captureEnvironment } = await import(pathToFileURL(bundle).href);
    const sizes = args.sizes ? args.sizes.split(',').map(Number) : [...COPY_MEMORY_SIZES];
    const runs = args.runs ? Number(args.runs) : 1;
    if (![...sizes, runs].every((n) => Number.isInteger(n) && n > 0)) throw new Error('--sizes and --runs take whole numbers');
    const results = [];
    for (const { format, recordLength } of COPY_MEMORY_LAYOUTS) {
      for (const points of sizes) {
        for (let run = 0; run < runs; run++) {
          const r = JSON.parse(execFileSync(process.execPath, [SELF, '--child', bundle, '--case', `${points},${format},${recordLength}`], { encoding: 'utf8', maxBuffer: 1 << 26 }));
          results.push({ ...r, bytesPerPoint: Math.round(r.peakBytes / points) });
        }
      }
    }
    const record = {
      schema: 'olv-editable-copy-memory-benchmark', version: 1,
      measures: 'growth of the high-water resident size of a Node process',
      host: { ...captureEnvironment({ repoRoot: ROOT }), memoryBytes: os.totalmem() },
      results,
    };
    const text = `${JSON.stringify(record, null, 2)}\n`;
    if (args.out) writeFileSync(resolve(args.out), text);
    process.stdout.write(text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
