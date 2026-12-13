/**
 * buildSource.mjs: the commit a build comes from and whether its tree is that
 * commit's, from git when there is a checkout and from the source archive's own
 * record otherwise. `dirty` is null when nothing could check it.
 */
import { execFileSync } from 'node:child_process';
import { binaryOnPath } from './binaryOnPath.mjs';
import { readSourceIdentity } from './sourceIdentity.mjs';

const UNKNOWN = { commit: 'unknown', commitFull: null, dirty: null, sourceKind: 'unknown', fileListSha256: null };

export function resolveBuildSource(root, { version, git = binaryOnPath('git') } = {}) {
  const ask = (args) => execFileSync(git, args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString().trim();
  if (git) {
    let commit = '', commitFull = '';
    try { commit = ask(['rev-parse', '--short', 'HEAD']); commitFull = ask(['rev-parse', 'HEAD']); } catch { /* not a checkout */ }
    if (commit && commitFull) {
      let dirty = null;
      try { dirty = ask(['status', '--porcelain', '--untracked-files=all']).length > 0; } catch { /* stays unknown */ }
      return { commit, commitFull, dirty, sourceKind: 'git-checkout', fileListSha256: null };
    }
  }
  const { status, identity } = readSourceIdentity(root, { version });
  if (!identity) return UNKNOWN;
  return {
    commit: identity.shortCommit, commitFull: identity.commit, dirty: status !== 'verified',
    sourceKind: 'source-archive', fileListSha256: identity.fileListSha256,
  };
}
