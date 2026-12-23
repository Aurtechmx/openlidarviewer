/**
 * sessionSourceAddress.test.ts: a session file keeps a user-entered stream
 * address without its query, so a key in the address never reaches the file,
 * and the reopened stream is still recognised as the session's source.
 */
import { describe, expect, it } from 'vitest';
import { serializeActiveSession, type SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import * as sessionIo from '../src/io/session';
import { parseSession, serializeSession } from '../src/io/session';
import { bindRemoteSource, CURATED_LOCATIONS } from '../src/io/catalog/curatedLocations';
import { sourceAddressOf } from '../src/model/sourceCredit';
import { remoteIdentity } from '../src/io/remoteSourceIdentity';
import { checkSource } from '../src/io/sessionSourceIdentity';
import { STREAMED_SOURCE_NOTE } from '../src/science/exportDigestRecord';

const GOOGLE = 'https://tile.googleapis.com/v1/3dtiles/root.json?key=XYZ';
const BARE = 'https://tile.googleapis.com/v1/3dtiles/root.json';
const PRINT = 'copc:v1:abc';

function streamed(url: string): object {
  const stream = { id: 'streaming:1', name: 'root.json', renderOrigin: [0, 0, 0], sourcePointCount: 10, sourceDigest: PRINT, dataBounds: () => [0, 0, 0, 1, 1, 1], crs: () => null };
  bindRemoteSource(stream, url);
  return stream;
}

function save(stream: object): string {
  const deps = {
    getViewer: () => ({ streamingCloud: stream, clouds: () => [], getCloud: () => undefined, measure: { unitSystem: 'metric', getMeasurements: () => [] }, annotate: { getAnnotations: () => [] } }) as never,
    activeCloud: () => null, analysedResult: () => null, verticalUnitToMetres: () => null, captureViewState: () => ({}) as never,
    savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [], appVersion: 'test',
  } as unknown as SessionSnapshotDeps;
  return serializeActiveSession(sessionIo, deps);
}

const base = { upAxis: 'z' as const, origin: [0, 0, 0] as [number, number, number], unitSystem: 'metric' as const, views: [], measurements: [], annotations: [] };
const summary = { fileName: 'root.json', sourcePoints: 10, width: 1, depth: 1, height: 1, contentFingerprint: PRINT };

describe('a session saved over a stream opened from a user-entered address', () => {
  it('holds the address without its key', () => {
    const text = save(streamed(GOOGLE));
    expect(text).not.toContain('XYZ');
    expect(text).not.toContain('key=');
    expect(parseSession(text).scanSummary?.sourceAddress).toBe(BARE);
  });

  it('holds a curated address as the catalogue lists it', () => {
    const url = CURATED_LOCATIONS[0]!.streamUrl;
    expect(parseSession(save(streamed(url))).scanSummary?.sourceAddress).toBe(url);
  });

  it('recognises the same address reopened, key and all, from an older file that kept the key', () => {
    const old = parseSession(serializeSession({ ...base, scanSummary: { ...summary, sourceAddress: GOOGLE, strongEtag: '"e1"' } }));
    expect(old.scanSummary?.sourceAddress).toBe(BARE);
    const live = streamed(GOOGLE);
    const saved = { address: old.scanSummary!.sourceAddress!, headFingerprint: PRINT, etag: '"e1"' };
    const c = checkSource(null, { name: 'root.json', remote: saved }, { sha256: null, note: STREAMED_SOURCE_NOTE, name: 'root.json', remote: remoteIdentity(sourceAddressOf(live), PRINT, '"e1"') });
    expect(c.verdict).toBe('same');
  });

  it('drops the query of a curated-folder tile address read from an older file', () => {
    const tile = CURATED_LOCATIONS.find((l) => l.format === 'copc')!.streamUrl.replace(/[^/]+$/, 'OTHER_TILE.copc.laz');
    const old = parseSession(serializeSession({ ...base, scanSummary: { ...summary, sourceAddress: `${tile}?auth_token=SECRET9` } }));
    expect(old.scanSummary?.sourceAddress).toBe(tile);
  });

  it('cuts an address that does not parse at its query', () => {
    const old = parseSession(serializeSession({ ...base, scanSummary: { ...summary, sourceAddress: 'https://[bad?key=SECRET9' } }));
    expect(old.scanSummary?.sourceAddress).toBe('https://[bad');
  });

  it('asks, naming what differs, when another file sits behind the same address without its query', () => {
    const saved = { address: BARE, headFingerprint: PRINT, etag: '"e1"' };
    const live = streamed('https://tile.googleapis.com/v1/3dtiles/root.json?key=XYZ&session=2');
    const c = checkSource(null, { name: 'root.json', remote: saved }, { sha256: null, note: STREAMED_SOURCE_NOTE, name: 'root.json', remote: remoteIdentity(sourceAddressOf(live), 'copc:v1:other', '"e2"') });
    expect(c.verdict).toBe('unconfirmed');
    expect(c.reason).toContain('fingerprint differs');
  });
});
