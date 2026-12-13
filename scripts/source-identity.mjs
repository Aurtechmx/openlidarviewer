#!/usr/bin/env node
/**
 * source-identity.mjs: write or check a source tree's identity.
 *
 *   source-identity.mjs write <dir> --version v --commit c --short s --epoch t
 *   source-identity.mjs check <dir>     exit 0 only when the files match
 *   source-identity.mjs field <dir> <name>   one field of a verified identity
 */
import { readSourceIdentity, writeSourceIdentity } from './lib/sourceIdentity.mjs';

const [action, dir, ...rest] = process.argv.slice(2);
const flag = (n) => rest[rest.indexOf(`--${n}`) + 1];
if (action === 'write' && dir) {
  const id = writeSourceIdentity(dir, { version: flag('version'), commit: flag('commit'), shortCommit: flag('short'), sourceDateEpoch: flag('epoch') });
  console.log(`  ✓ source identity: ${id.files} files, list sha256 ${id.fileListSha256}`);
} else if (action === 'check' && dir) {
  const { status, identity, changed } = readSourceIdentity(dir);
  console.log(`source identity: ${status}${identity ? `, commit ${identity.commit}` : ''}`);
  for (const p of changed.slice(0, 20)) console.log(`  differs: ${p}`);
  if (changed.length > 20) console.log(`  and ${changed.length - 20} more`);
  process.exit(status === 'verified' ? 0 : 1);
} else if (action === 'field' && dir && rest[0]) {
  const { status, identity } = readSourceIdentity(dir);
  if (status !== 'verified') process.exit(1);
  console.log(identity[rest[0]]);
} else {
  console.error('usage: source-identity.mjs write|check|field <dir> ...');
  process.exit(2);
}
