/**
 * sourceIdentity.mjs: which commit a source archive was cut from, and whether
 * the files still are that commit's.
 *
 * package.sh writes two files into the source archive: SOURCE_FILES.sha256, the
 * digest of every file in it (`shasum -a 256 -c SOURCE_FILES.sha256` checks it),
 * and source-identity.json, which names the commit and the digest of that list.
 * A build with no git reads them. It reports the tree clean only when every
 * listed file matches and no unlisted file sits where the build reads from.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const IDENTITY_FILE = 'source-identity.json';
export const FILE_LIST = 'SOURCE_FILES.sha256';

/** Generated at the root by installing, building, testing and packaging. */
const GENERATED = new Set(['node_modules', 'dist', '.git', 'release', 'coverage', 'test-results', 'playwright-report', 'tsconfig.tsbuildinfo', '.DS_Store', '.tmp', '.cache', '.stryker-tmp', '.nyc_output', '.vitest', IDENTITY_FILE, FILE_LIST]);
/** Directories the build reads. A new file in one of them changes what is built. */
const BUILD_DIRS = ['src', 'public', 'scripts', 'vendor-stubs'];

const sha = (b) => createHash('sha256').update(b).digest('hex');
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function walk(root, rel = '') {
  const out = [];
  for (const name of readdirSync(join(root, rel))) {
    if (name === '.DS_Store' || (rel === '' && GENERATED.has(name))) continue;
    const p = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(root, p)).isDirectory()) out.push(...walk(root, p));
    else out.push(p);
  }
  return out;
}

/** The digest list of every file under `root`, in code unit order of the path. */
export function sourceFileList(root) {
  return walk(root).sort(byCode).map((p) => `${sha(readFileSync(join(root, p)))}  ${p}\n`).join('');
}

/** Write both files into a staged source tree. Returns the identity written. */
export function writeSourceIdentity(root, { version, commit, shortCommit, sourceDateEpoch }) {
  if (!/^[0-9a-f]{40}$/.test(commit) || !commit.startsWith(shortCommit) || shortCommit.length < 7) throw new Error(`not a commit: ${commit} ${shortCommit}`);
  const list = sourceFileList(root);
  const identity = {
    schemaVersion: 1, project: 'openlidarviewer', version, commit, shortCommit,
    sourceDateEpoch: Number(sourceDateEpoch), files: list.split('\n').length - 1, fileListSha256: sha(list),
  };
  writeFileSync(join(root, FILE_LIST), list);
  writeFileSync(join(root, IDENTITY_FILE), `${JSON.stringify(identity, null, 2)}\n`);
  return identity;
}

/**
 * Check a tree against its identity.
 * `absent`: none recorded. `invalid`: the record cannot be relied on.
 * `modified` / `verified`: the files do not / do match it.
 */
export function readSourceIdentity(root, { version } = {}) {
  const idFile = join(root, IDENTITY_FILE), listFile = join(root, FILE_LIST);
  if (!existsSync(idFile)) return { status: 'absent', identity: null, changed: [] };
  let identity, list;
  try {
    identity = JSON.parse(readFileSync(idFile, 'utf8'));
    list = readFileSync(listFile, 'utf8');
  } catch { return { status: 'invalid', identity: null, changed: [] }; }
  const ok = identity?.schemaVersion === 1 && identity.project === 'openlidarviewer'
    && /^[0-9a-f]{40}$/.test(identity.commit) && typeof identity.shortCommit === 'string'
    && identity.shortCommit.length >= 7 && identity.commit.startsWith(identity.shortCommit)
    && identity.fileListSha256 === sha(list) && (version === undefined || identity.version === version);
  if (!ok) return { status: 'invalid', identity: null, changed: [] };
  const listed = new Map(list.split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  const changed = [];
  for (const [p, digest] of listed) {
    let actual = null;
    try { actual = sha(readFileSync(join(root, p))); } catch { /* removed */ }
    if (actual !== digest) changed.push(p);
  }
  for (const d of BUILD_DIRS) if (existsSync(join(root, d))) for (const p of walk(root, d)) if (!listed.has(p)) changed.push(p);
  for (const name of readdirSync(root)) {
    if (GENERATED.has(name) || name.endsWith('.log') || listed.has(name)) continue;
    if (!lstatSync(join(root, name)).isDirectory()) changed.push(name);
  }
  return { status: changed.length ? 'modified' : 'verified', identity, changed };
}
