/**
 * tests/threeNamedImports.test.ts
 *
 * The live build rewrites property reads in the project's own modules
 * (`THREE.Vector3` becomes a string-table lookup), so a namespace import of
 * three.js stops the bundler from dropping the parts of three.js the app never
 * calls. A namespace import of the bare `three` entry kept the whole WebGL
 * renderer (WebGLRenderer, WebGLShadowMap and its GLSL chunks) in the Viewer
 * chunk of the live build, although the viewer renders through `three/webgpu`.
 *
 * A namespace import of `three/webgpu` in a rewritten module did the same to
 * the vendor-three-webgpu chunk: it shipped about 266 KiB more in the live
 * build than in the plain one.
 *
 * Source modules therefore import three.js by name. The scan reads every file
 * under src/ and lists the offenders. Viewer.ts is the one exception: the live
 * transform leaves it alone (see vite.config.ts), so its property reads stay
 * plain and the bundler can still drop what it does not use.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(process.cwd(), 'src');

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listTs(p));
    else if (/\.ts$/.test(name)) out.push(p);
  }
  return out;
}

const UNTRANSFORMED = new Set(['src/render/Viewer.ts']);

function namespaceImports(entry: RegExp): string[] {
  const hits: string[] = [];
  for (const file of listTs(SRC)) {
    if (UNTRANSFORMED.has(relative(process.cwd(), file).split('\\').join('/'))) continue;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^\s*import\s+\*\s+as\s+\w+\s+from\s+'([^']+)'/gm)) {
      if (entry.test(m[1])) hits.push(`${relative(process.cwd(), file)} (${m[1]})`);
    }
  }
  return hits;
}

describe('three.js imports in src', () => {
  it('scans a real source tree', () => {
    expect(listTs(SRC).length).toBeGreaterThan(500);
  });

  it('never imports the bare three entry as a namespace', () => {
    expect(namespaceImports(/^three$/)).toEqual([]);
  });

  it('never imports any three.js entry as a namespace in a module the live build rewrites', () => {
    expect(namespaceImports(/^three(\/|$)/)).toEqual([]);
  });

  it('keeps the exception list to files that still exist', () => {
    for (const f of UNTRANSFORMED) expect(statSync(join(process.cwd(), f)).isFile()).toBe(true);
    // The exception holds only while the live transform skips the file.
    expect(readFileSync(join(process.cwd(), 'vite.config.ts'), 'utf8')).toContain('/render\\/Viewer\\.ts/');
  });
});
