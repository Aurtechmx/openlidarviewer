/**
 * walkExported.mjs: list the files of an extracted source archive.
 *
 * A source ZIP carries no git metadata, and everything in it is already the
 * shipped set, because export-ignore was applied when the archive was made. A
 * plain filesystem walk therefore finds the files to check. It skips the
 * folders a checkout, an install or a build adds.
 *
 * Paths come back relative to `root` with forward slashes, the form the callers
 * compare against. The path module is an argument so the Windows answer can be
 * tested on any platform with `path.win32`.
 */

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { posixPath } from './repoPath.mjs';

const SKIPPED = ['.git', 'node_modules', 'dist', 'release', 'coverage'];

/** Files under `root` whose relative path matches `readable`. */
export function walkExported(root, readable, platformPath = path) {
  const acc = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = posixPath(platformPath.relative(root, full), platformPath);
      if (readable.test(rel)) acc.push(rel);
    }
  };
  walk(root);
  return acc;
}
