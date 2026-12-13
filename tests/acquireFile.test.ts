/**
 * acquireFile.test.ts — a fetched file is kept only when it is the recorded
 * file, and a failed fetch never touches a copy verified earlier.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchAndCheck, hashLocalFile } from '../scripts/lib/acquireFile.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GOOD = Buffer.from('LASF'.padEnd(4096, 'x'));
const SHA = createHash('sha256').update(GOOD).digest('hex');
const URL_ = 'https://data.example.org/tile.laz';

/** A fetch that serves `body` in chunks, optionally failing after the first one. */
function serve(body: Buffer, opts: { status?: number; breakAfterFirst?: boolean } = {}): typeof fetch {
  return (async () => {
    const chunks = [body.subarray(0, 1000), body.subarray(1000)];
    let i = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (opts.breakAfterFirst && i === 1) { controller.error(new Error('connection reset')); return; }
        if (i < chunks.length) controller.enqueue(new Uint8Array(chunks[i++]!));
        else controller.close();
      },
    });
    return new Response(stream, { status: opts.status ?? 200 });
  }) as typeof fetch;
}

let dir: string;
let target: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'acquire-'));
  target = join(dir, 'TEST__tile.laz');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (fetchImpl: typeof fetch, to: string | null = target) =>
  fetchAndCheck({ url: URL_, wantBytes: GOOD.length, wantSha256: SHA, target: to, fetchImpl });

describe('fetching a registered file', () => {
  it('saves the file under its name only after length and digest match', async () => {
    const r = await run(serve(GOOD));
    expect(r).toMatchObject({ ok: true, wrote: true, gotBytes: GOOD.length, gotSha256: SHA });
    expect(readFileSync(target).equals(GOOD)).toBe(true);
    expect(readdirSync(dir)).toEqual(['TEST__tile.laz']);
  });

  it('keeps nothing from a provider page served in place of the file', async () => {
    const r = await run(serve(Buffer.from('<!doctype html><title>Dataset</title>'.padEnd(2000, ' '))));
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/sourceBytes says 4096, the host served 2000/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps an earlier verified copy when a retry serves changed bytes of the same length', async () => {
    writeFileSync(target, GOOD);
    const changed = Buffer.from(GOOD);
    changed[2000] = 0x79;
    const r = await run(serve(changed));
    expect(r.ok).toBe(false);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/sourceSha256 says/);
    expect(readFileSync(target).equals(GOOD)).toBe(true);
    expect(readdirSync(dir)).toEqual(['TEST__tile.laz']);
  });

  it('stops reading once the host sends more than the record says', async () => {
    const r = await run(serve(Buffer.concat([GOOD, Buffer.alloc(10)])));
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/served more than that/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes the partial file when the connection drops, and keeps the earlier copy', async () => {
    writeFileSync(target, GOOD);
    const r = await run(serve(GOOD, { breakAfterFirst: true }));
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/connection reset/);
    expect(readFileSync(target).equals(GOOD)).toBe(true);
    expect(readdirSync(dir)).toEqual(['TEST__tile.laz']);
  });

  it('writes nothing for an HTTP error, and only hashes when no target is given', async () => {
    expect((await run(serve(GOOD, { status: 404 }))).problems[0]).toMatch(/HTTP 404/);
    expect(readdirSync(dir)).toEqual([]);
    expect(await run(serve(GOOD), null)).toMatchObject({ ok: true, wrote: false });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('hashes a local file as a stream', async () => {
    writeFileSync(target, GOOD);
    expect(await hashLocalFile(target)).toEqual({ bytes: GOOD.length, sha256: SHA });
  });
});

describe('acquire-dataset on a record that names a page', () => {
  it('refuses to fetch it and points to --file instead', () => {
    const proc = spawnSync(process.execPath, [join(REPO, 'scripts/acquire-dataset.mjs'), 'OLV-DS-093-ROGUE-SISKIYOU-2019-10TDM3449'], { cwd: REPO, encoding: 'utf8' });
    expect(proc.status).toBe(1);
    expect(proc.stderr).toMatch(/is a page, not the file\. Get the file from https:\/\/www\.fisheries\.noaa\.gov\/inport\/item\/64356 and check it with --file/);
    expect(proc.stdout).not.toMatch(/…/);
  });

  it('checks a file fetched by hand against the record', () => {
    const local = join(dir, 'wrong.laz');
    writeFileSync(local, 'not the tile');
    const proc = spawnSync(process.execPath, [join(REPO, 'scripts/acquire-dataset.mjs'), 'OLV-DS-093-ROGUE-SISKIYOU-2019-10TDM3449', '--file', local], { cwd: REPO, encoding: 'utf8' });
    expect(proc.status).toBe(1);
    expect(proc.stderr).toMatch(/sourceBytes says 107720798, .* is 12\./);
    expect(proc.stderr).toMatch(/sourceSha256 says 841d20f454/);
  });
});
