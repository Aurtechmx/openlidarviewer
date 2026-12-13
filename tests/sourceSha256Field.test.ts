/**
 * sourceSha256Field.test.ts: the sha256 field a session or frame record
 * spreads in is present only once the source file's digest has settled.
 */
import { describe, it, expect } from 'vitest';
import { knownSha256Field, markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';

describe('knownSha256Field', () => {
  it('is empty until the digest settles, then carries it', () => {
    const cloud = {};
    const file = new File([new Uint8Array([1, 2, 3])], 'site.las');
    expect(knownSha256Field(null)).toEqual({});
    expect(knownSha256Field(cloud)).toEqual({});
    rememberCloudFile(cloud, file);
    expect(knownSha256Field(cloud)).toEqual({});
    markSourceDigestSettled(file, 'a'.repeat(64));
    expect(knownSha256Field(cloud)).toEqual({ sha256: 'a'.repeat(64) });
  });
  it('leaves the field out for a digest that was given up', () => {
    const cloud = {};
    const file = new File([new Uint8Array([4])], 'other.las');
    rememberCloudFile(cloud, file);
    markSourceDigestSettled(file, '');
    expect(knownSha256Field(cloud)).toEqual({});
  });
});
