/**
 * capsDocSync.test.ts
 *
 * The fixed caps on untrusted input are stated in the limitations page and the
 * release notes. Each document must carry the number the code enforces,
 * so raising or lowering a cap without updating them fails here.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_FRAME_LAYERS } from '../src/io/sessionFrame';
import { MAX_SESSION_MEASUREMENTS } from '../src/io/session';
import { MAX_SESSION_BYTES } from '../src/app/sessionIo';
import { MAX_COPC_NODE_BYTES } from '../src/io/copc/copcHierarchy';

const path = (name: string): string => fileURLToPath(new URL(`../docs/releases/${name}`, import.meta.url));
const doc = (name: string): string => readFileSync(path(name), 'utf8').replace(/\s+/g, ' ');
// The v0.7.0 notes are left out of the source archive; their check runs in a checkout.
const OLD_NOTES = 'RELEASE_NOTES_v0.7.0.md';
const MIB = 1024 * 1024;

describe('documented caps match the code', () => {
  // The limitations page holds every cap and refusal rule.
  const limits = readFileSync(fileURLToPath(new URL('../docs/limitations.md', import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  const sessionCaps = (text: string): void => {
    expect(text).toContain(`${MAX_FRAME_LAYERS} frame layers`);
    expect(text).toContain(`${MAX_SESSION_MEASUREMENTS.toLocaleString('en-US')} measurements`);
    expect(text).toContain(`${MAX_SESSION_BYTES / MIB} MiB`);
  };

  it.skipIf(!existsSync(path(OLD_NOTES)))('the v0.7.0 notes state the session caps', () => {
    sessionCaps(doc(OLD_NOTES));
  });

  it('states the session caps', () => {
    sessionCaps(limits);
    // The values themselves, so a change shows in this file too.
    expect([MAX_FRAME_LAYERS, MAX_SESSION_MEASUREMENTS, MAX_SESSION_BYTES]).toEqual([512, 20_000, 64 * MIB]);
  });

  it('states the COPC data-node cap', () => {
    expect(limits).toContain(`data node larger than ${MAX_COPC_NODE_BYTES / MIB} MiB is dropped`);
    expect(MAX_COPC_NODE_BYTES / MIB).toBe(128);
  });

  it('says where a zone summary goes', () => {
    const section = limits.split('#### Analyse by boundary')[1]!.split('####')[0]!;
    expect(section).not.toContain('dialog only');
    expect(section).toContain('report series');
  });
});
