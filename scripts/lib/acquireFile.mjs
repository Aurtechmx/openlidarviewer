/**
 * acquireFile.mjs — fetch one registered file and check it, without keeping
 * anything that failed the check.
 *
 * The bytes are streamed: each chunk updates the SHA-256 and, when a target is
 * given, is written to a private temporary file in the target's directory. Only
 * when the length and digest both match is the temporary file renamed onto the
 * target, so a failed or interrupted fetch never leaves a file under the final
 * name and never replaces a copy that was verified earlier. The temporary file
 * is removed on every failure.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { checkUrl, fetchValidated } from './fetchGuard.mjs';

/**
 * Fetch `url`, stream it through SHA-256, and compare with the record.
 *
 * Returns `{ ok, problems, gotBytes, gotSha256, wrote }`. `problems` holds
 * plain sentences without the record id. Length and digest are reported
 * separately, because a replaced file and a file edited in place need
 * different responses. `wrote` is true only when `target` now holds the
 * verified bytes.
 */
export async function fetchAndCheck({ url, wantBytes, wantSha256, target = null, fetchImpl = fetch }) {
  const fail = (problem) => ({ ok: false, problems: [problem], gotBytes: null, gotSha256: null, wrote: false });

  // Validate the URL before it reaches fetch() (SSRF sink); the validated URL
  // object is what gets fetched.
  const checked = checkUrl(url);
  if (checked.problem) return fail(`${checked.problem}.`);

  let res;
  try {
    const fetched = await fetchValidated(checked.url, fetchImpl);
    if (fetched.problem) return fail(`${fetched.problem}.`);
    res = fetched.res;
  } catch (err) {
    return fail(`fetching ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) return fail(`${url} returned HTTP ${res.status}.`);
  if (!res.body) return fail(`${url} returned no body.`);

  const temp = target === null ? null : join(dirname(target), `.${basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.part`);
  const hash = createHash('sha256');
  let gotBytes = 0;
  let handle = null;
  let tooLong = false;
  try {
    if (temp !== null) handle = await open(temp, 'wx');
    for await (const chunk of res.body) {
      gotBytes += chunk.byteLength;
      // Stop as soon as the host has sent more than the record says, so a
      // wrong or endless response costs neither the disk nor the wait.
      if (Number.isFinite(wantBytes) && gotBytes > wantBytes) { tooLong = true; break; }
      hash.update(chunk);
      if (handle !== null) await handle.write(chunk);
    }
    if (handle !== null) { await handle.close(); handle = null; }
  } catch (err) {
    if (handle !== null) await handle.close().catch(() => {});
    if (temp !== null) await rm(temp, { force: true });
    return fail(`reading ${url} failed after ${gotBytes} bytes: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (tooLong) {
    // Leaving the loop early has already cancelled the response body.
    if (temp !== null) await rm(temp, { force: true });
    return { ok: false, problems: [`sourceBytes says ${wantBytes}, the host served more than that.`], gotBytes, gotSha256: null, wrote: false };
  }

  const gotSha256 = hash.digest('hex');
  const problems = [];
  if (gotBytes !== wantBytes) problems.push(`sourceBytes says ${wantBytes}, the host served ${gotBytes}.`);
  if (gotSha256 !== wantSha256) problems.push(`sourceSha256 says ${wantSha256}, the fetched bytes hash to ${gotSha256}.`);
  if (problems.length > 0) {
    if (temp !== null) await rm(temp, { force: true });
    return { ok: false, problems, gotBytes, gotSha256, wrote: false };
  }
  if (temp !== null) {
    try {
      await rename(temp, target);
    } catch (err) {
      await rm(temp, { force: true });
      return { ok: false, problems: [`the verified bytes could not be moved to ${target}: ${err instanceof Error ? err.message : String(err)}`], gotBytes, gotSha256, wrote: false };
    }
  }
  return { ok: true, problems: [], gotBytes, gotSha256, wrote: temp !== null };
}

/** Length and SHA-256 of a local file, read as a stream. */
export async function hashLocalFile(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}
