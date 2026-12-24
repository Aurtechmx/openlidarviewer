/**
 * repoPath.mjs: compare paths the same way on every platform.
 *
 * node:path answers with the platform's separator, so on Windows `join` and
 * `relative` return backslashes. The registers, baselines and rules in this
 * repository write paths with forward slashes.
 *
 * Both functions take the path module as an argument, so the Windows answer can
 * be tested on any platform with `path.win32`.
 */

import path from 'node:path';

/** `p` with the platform's separators written as forward slashes. */
export function posixPath(p, platformPath = path) {
  return p.split(platformPath.sep).join('/');
}

/**
 * True when `target` is not `root` and not below it. On Windows a target on
 * another drive has no relative path, and `relative` returns it absolute.
 */
export function isOutside(root, target, platformPath = path) {
  const rel = platformPath.relative(root, target);
  return rel.startsWith('..') || platformPath.isAbsolute(rel);
}
