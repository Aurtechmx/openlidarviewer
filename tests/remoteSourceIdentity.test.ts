/**
 * A remote stream on session restore: restored without asking only when the
 * address, head fingerprint and a strong ETag all match; otherwise asked, with
 * the reason naming what was compared.
 */
import { describe, expect, it } from 'vitest';
import { checkSource } from '../src/io/sessionSourceIdentity';
import { REMOTE_SAME_BASIS } from '../src/io/remoteSourceIdentity';
import { parseSession, serializeSession } from '../src/io/session';
import { STREAMED_SOURCE_NOTE } from '../src/science/exportDigestRecord';

const URL_A = 'https://data.example.org/a.copc.laz';
const saved = { address: URL_A, headFingerprint: 'copc:v1:abc', etag: '"e1"' };
const open = (o: Partial<typeof saved> = {}) => ({ sha256: null, note: STREAMED_SOURCE_NOTE, name: 'a', remote: { ...saved, ...o } });

describe('remote stream identity', () => {
  it('is the same source when address, head fingerprint and strong ETag match, and says so', () => {
    const c = checkSource(null, { name: 'a', remote: saved }, open());
    expect(c.verdict).toBe('same');
    expect(c.basis).toBe(REMOTE_SAME_BASIS);
    expect(c.basis).toContain('the point data were not hashed');
  });

  it.each([
    [{ address: 'https://data.example.org/b.copc.laz' }, 'the stream address differs'],
    [{ headFingerprint: 'copc:v1:zzz' }, 'header and root hierarchy fingerprint differs'],
    [{ etag: '"e2"' }, 'ETag differs'],
    [{ etag: undefined }, 'the server sent no strong ETag now'],
  ])('asks when %o', (o, why) => {
    const c = checkSource(null, { name: 'a', remote: saved }, open(o));
    expect(c.verdict).toBe('unconfirmed');
    expect(c.reason).toContain(why);
  });

  it('keeps asking for a session saved before the record existed', () => {
    const c = checkSource(null, { name: 'a' }, open());
    expect(c.verdict).toBe('unconfirmed');
    expect(c.reason).toBe('the session holds no whole-file SHA-256 of its source');
  });

  it('round-trips through a session file, without the signature and refusing a weak ETag', () => {
    const base = { upAxis: 'z' as const, origin: [0, 0, 0] as [number, number, number], unitSystem: 'metric' as const, views: [], measurements: [], annotations: [] };
    const summary = { fileName: 'a', sourcePoints: 10, width: 1, depth: 1, height: 1, contentFingerprint: 'copc:v1:abc' };
    const s = parseSession(serializeSession({ ...base, scanSummary: { ...summary, sourceAddress: `${URL_A}?sig=secret`, strongEtag: '"e1"' } }));
    expect(s.scanSummary?.sourceAddress).toBe(URL_A);
    expect(s.scanSummary?.strongEtag).toBe('"e1"');
    const weak = parseSession(serializeSession({ ...base, scanSummary: { ...summary, sourceAddress: URL_A, strongEtag: 'W/"e1"' } }));
    expect(weak.scanSummary?.strongEtag).toBeUndefined();
  });
});
