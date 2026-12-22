/**
 * dracoWasmEmbed.test.ts: the base64 WASM compiled into src/io/draco/dracoDecoderWasm.ts
 * is the exact Draco decoder binary the lockfile installs, the script that
 * regenerates it works with the base64 that ships on macOS as well as GNU's,
 * and the decoder's JavaScript glue is the pinned file and builds no code from
 * strings.
 *
 * The decoder runs whatever bytes are in that constant. If it drifted from the
 * installed package (a dependency bump nobody re-embedded, or a regeneration
 * that mangled the encoding), the Draco path would run code nobody reviewed.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRACO_DECODER_WASM_BASE64 } from '../src/io/draco/dracoDecoderWasm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG_WASM = join(ROOT, 'node_modules/draco3d/draco_decoder.wasm');
const SCRIPT = join(ROOT, 'scripts/embed-draco-wasm.sh');

/** SHA-256 of draco3d's decoder WASM at the version the lockfile pins. */
const EXPECTED_SHA256 = '385c0b1853b7b08b1aa3c2aafbd590b876f74e0418170e3b9527672dbe66402a';

const sha256 = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');
const havePkg = existsSync(PKG_WASM);
if (!havePkg) {
  // Skipped visibly, never silently: the reason is in the test names below.
  console.warn(`dracoWasmEmbed: ${PKG_WASM} is absent; the package comparison is skipped.`);
}

describe('embedded Draco decoder WASM', () => {
  it('is a single base64 string with no whitespace', () => {
    expect(DRACO_DECODER_WASM_BASE64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  });

  it('decodes to the pinned draco3d binary', () => {
    const bytes = Buffer.from(DRACO_DECODER_WASM_BASE64, 'base64');
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]); // \0asm
    expect(sha256(bytes)).toBe(EXPECTED_SHA256);
  });

  it.skipIf(!havePkg)('matches node_modules/draco3d/draco_decoder.wasm byte for byte', () => {
    const embedded = Buffer.from(DRACO_DECODER_WASM_BASE64, 'base64');
    const installed = readFileSync(PKG_WASM);
    expect(sha256(installed)).toBe(sha256(embedded));
    expect(installed.equals(embedded)).toBe(true);
  });
});

describe('scripts/embed-draco-wasm.sh', () => {
  it('uses no GNU-only base64 flag', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text).not.toMatch(/base64\s+-w/);
  });

  // The generator is a bash script; Windows runners may resolve `bash` to WSL.
  it.skipIf(!havePkg || process.platform === 'win32')('regenerates src/io/draco/dracoDecoderWasm.ts identically with this platform\'s base64', () => {
    const dir = mkdtempSync(join(tmpdir(), 'olv-embed-'));
    try {
      // The script cds to its own parent directory, so give it a scratch tree
      // laid out the same way and leave the real one untouched.
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'src/io/draco'), { recursive: true });
      mkdirSync(join(dir, 'node_modules/draco3d'), { recursive: true });
      copyFileSync(SCRIPT, join(dir, 'scripts/embed-draco-wasm.sh'));
      copyFileSync(PKG_WASM, join(dir, 'node_modules/draco3d/draco_decoder.wasm'));

      const r = spawnSync('bash', [join(dir, 'scripts/embed-draco-wasm.sh')], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);

      const generated = readFileSync(join(dir, 'src/io/draco/dracoDecoderWasm.ts'), 'utf8');
      const committed = readFileSync(join(ROOT, 'src/io/draco/dracoDecoderWasm.ts'), 'utf8');
      expect(generated).toBe(committed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('draco3d decoder glue', () => {
  const GLUE = join(ROOT, 'node_modules/draco3d/draco_decoder_nodejs.js');
  /** SHA-256 of draco3d's decoder glue at the version the lockfile pins. */
  const GLUE_SHA256 = '4318e2c098de29b25acda57695db35177722ef95a7127a00aa129150d69fb6b8';

  it.skipIf(!existsSync(GLUE))('is the pinned file and uses neither eval nor new Function', () => {
    const text = readFileSync(GLUE);
    expect(sha256(text)).toBe(GLUE_SHA256);
    // The page policy has no 'unsafe-eval'; a glue that needed it would fail there.
    expect(text.toString('utf8')).not.toMatch(/\beval\s*\(|new\s+Function\b|[^A-Za-z_$.]Function\s*\(/);
  });

  it('the app never points the decoder at a URL', () => {
    const src = readFileSync(join(ROOT, 'src/io/draco/dracoDecoderModule.ts'), 'utf8');
    expect(src).toContain('WebAssembly.instantiate(wasmBinary(), imports)');
    expect(src).not.toMatch(/locateFile|fetch\(|https?:\/\//);
  });
});
