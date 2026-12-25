#!/usr/bin/env node
/**
 * bench-ept-binary-decode.mjs: how long the binary EPT decoder takes on the
 * calling thread, for 50,000, 100,000, 250,000 and 500,000 points.
 *
 *   npm run benchmark:ept-binary-decode
 *   node scripts/bench-ept-binary-decode.mjs --out <file.json> --sizes 50000,100000
 *
 * Each size runs in its own process: one cold decode, ten warmups, eleven
 * measured decodes, each one checked on every output channel
 * (`benchmarks/performance/eptBinaryDecode.ts`). Prints one JSON object with
 * the median and p95 of each size and facts about the host. The load average is
 * recorded before and after, because a busy machine makes the times larger.
 */
import './lib/confineGit.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');

const { values: args } = parseArgs({
  options: { sizes: { type: 'string' }, out: { type: 'string' }, child: { type: 'string' }, points: { type: 'string' } },
});

if (args.child) {
  const { measureEptBinaryDecode } = await import(pathToFileURL(args.child).href);
  process.stdout.write(JSON.stringify(measureEptBinaryDecode(Number(args.points))));
} else {
  const dir = mkdtempSync(join(os.tmpdir(), 'olv-ept-bench-'));
  try {
    const { build } = await import('vite');
    await build({
      configFile: false, root: ROOT, logLevel: 'error', publicDir: false,
      build: {
        ssr: join(ROOT, 'benchmarks/performance/eptBinaryDecode.ts'), outDir: dir, emptyOutDir: false,
        minify: false, target: 'node22', rollupOptions: { output: { entryFileNames: 'bench.mjs' } },
      },
    });
    const bundle = join(dir, 'bench.mjs');
    const { EPT_BINARY_DECODE_SIZES, captureEnvironment } = await import(pathToFileURL(bundle).href);
    const sizes = args.sizes ? args.sizes.split(',').map(Number) : [...EPT_BINARY_DECODE_SIZES];
    if (!sizes.every((n) => Number.isInteger(n) && n > 0)) throw new Error('--sizes takes whole point counts, separated by commas');
    const loadBefore = os.loadavg();
    const results = sizes.map((points) => JSON.parse(
      execFileSync(process.execPath, [SELF, '--child', bundle, '--points', String(points)], { encoding: 'utf8' }),
    ));
    const record = {
      schema: 'olv-ept-binary-decode-benchmark', version: 1,
      function: 'decodeEptBinaryTile', thread: 'calling thread of a Node process',
      host: {
        ...captureEnvironment({ repoRoot: ROOT }),
        logicalCores: os.cpus().length, memoryBytes: os.totalmem(),
        loadAverageBefore: loadBefore, loadAverageAfter: os.loadavg(),
      },
      results,
    };
    const text = `${JSON.stringify(record, null, 2)}\n`;
    if (args.out) writeFileSync(resolve(args.out), text);
    process.stdout.write(text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
