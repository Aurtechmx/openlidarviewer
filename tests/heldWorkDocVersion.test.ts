/**
 * heldWorkDocVersion.test.ts
 *
 * Held session work is written to the recovery store as a session document.
 * Its writer states the session version as a literal so the eager shell does
 * not load the session parser. This holds the literal to the parser's version.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_VERSION } from '../src/io/session';
import { heldWorkToJson } from '../src/app/heldWorkDoc';

describe('held work document version', () => {
  it('is written with the session version the reader expects', () => {
    const json = heldWorkToJson({ upAxis: 'z', projectOrigin: [0, 0, 0] } as unknown as Parameters<typeof heldWorkToJson>[0]);
    expect((JSON.parse(json) as { version: number }).version).toBe(SESSION_VERSION);
  });
});
