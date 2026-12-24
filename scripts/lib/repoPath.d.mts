/** Types for repoPath.mjs, which the unit tests import. */
import type { PlatformPath } from 'node:path';

export declare function posixPath(p: string, platformPath?: Pick<PlatformPath, 'sep'>): string;
export declare function isOutside(
  root: string,
  target: string,
  platformPath?: Pick<PlatformPath, 'relative' | 'isAbsolute'>,
): boolean;
