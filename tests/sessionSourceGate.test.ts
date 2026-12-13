/**
 * The whole-file source check: verdicts, the labels work keeps, the save hash
 * that never hangs, and the layer pairing digests decide.
 */
import { describe, expect, it, vi } from 'vitest';
import { checkFor, checkSource, withSourceRecord } from '../src/io/sessionSourceIdentity';
import { hashForSave, labelWork, sourceDecisionText, waitForDigest } from '../src/app/sessionSourceGate';
import { sourceDigestOf } from '../src/export/exportDigests';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { carryHeldSessionWork, type SessionLayerRecord } from '../src/io/sessionFrame';
import { mapSessionLayers } from '../src/io/sessionOwnership';
import { parseSourceRecord, sourceRecordText } from '../src/model/sourceRecord';
import { fingerprintKey } from '../src/model/layerFingerprintKey';
import type { Annotation } from '../src/render/annotate/types';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const note = (extra: Partial<Annotation> = {}): Annotation => ({
  id: 'n', title: 'N', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3.5 }, ...extra,
});
const ui = () => ({ operation: 1, setProgress: vi.fn(), setCancelHandler: vi.fn() });

describe('verdicts', () => {
  it('same, differs, and unconfirmed with the reason', () => {
    expect(checkSource(null, { sha256: A }, { sha256: A.toUpperCase(), note: null }).verdict).toBe('same');
    expect(checkSource(null, { sha256: A }, { sha256: B, note: null }).verdict).toBe('differs');
    expect(checkSource(null, {}, { sha256: B, note: null })).toMatchObject({ verdict: 'unconfirmed', reason: 'the session holds no whole-file SHA-256 of its source' });
    expect(checkSource(null, { sha256: A }, { sha256: null, note: 'not computed: the hash was cancelled' }).reason).toContain('the hash was cancelled');
    expect(checkSource(null, {}, { sha256: null, note: 'not available for streamed sources' }).verdict).toBe('unconfirmed');
  });

  it('judges each item by the layers it names', () => {
    const checks = [checkSource('one', { sha256: A }, { sha256: A, note: null }), checkSource('two', { sha256: A }, { sha256: B, note: null })];
    expect(checkFor(note({ owner: { layerId: 'one', frame: 'source-local' } }), checks)).toBeNull();
    expect(checkFor(note({ owner: { layerId: 'two', frame: 'source-local' } }), checks)?.verdict).toBe('differs');
    expect(checkFor({ id: 'm', kind: 'distance', name: 'm', points: [[0, 0, 0]], owner: { layerId: 'one', frame: 'project' }, pickLayers: ['one', 'two'] } as never, checks)?.verdict).toBe('differs');
  });
});

describe('labels', () => {
  const check = checkSource(null, { name: 'a.las', sha256: A }, { sha256: B, note: null });

  it('records the source and elevation, and keeps an earlier record', () => {
    const [first] = labelWork([note()], [check], () => [0, 0, 30], 'z');
    expect(first.sourceRecord).toEqual({ basis: 'differs', fileName: 'a.las', sha256: A, elevation: 33.5 });
    expect(first.localPosition).toEqual(note().localPosition);
    expect(withSourceRecord(first, { ...check, savedSha256: B }, [0, 0, 0], 'z').sourceRecord).toBe(first.sourceRecord);
    expect(sourceRecordText(first.sourceRecord!)).toContain('elevation 33.500');
  });

  it('reads a stored record and drops a malformed one', () => {
    expect(parseSourceRecord({ basis: 'differs', sha256: A, elevation: 1, fileName: 'a', extra: 1 })).toEqual({ basis: 'differs', sha256: A, elevation: 1, fileName: 'a' });
    expect(parseSourceRecord({ basis: 'same' })).toBeUndefined();
    expect(parseSourceRecord({ basis: 'unconfirmed', sha256: 'x', elevation: NaN })).toEqual({ basis: 'unconfirmed' });
  });

  it('names both sources in the dialog', () => {
    const t = sourceDecisionText({ checks: [check], items: [note()], originOf: () => [0, 0, 30], upAxis: 'z', cloud: () => null });
    expect(t.title).toBe('The open file differs from the session source');
    expect(t.message).toContain('“N”: recorded at 33.500.');
  });
});

describe('hashing', () => {
  const keyed = (): object => {
    const key = {};
    rememberCloudFile(key, new File(['abc'], 'a.las'));
    return key;
  };

  it('a cancelled hash resolves unconfirmed and clears its progress', async () => {
    vi.useFakeTimers();
    const u = ui();
    const pending = waitForDigest(keyed(), u, () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(500);
    expect(u.setProgress).toHaveBeenCalledWith(expect.stringContaining('Checking the source file a.las'), 0);
    (u.setCancelHandler.mock.calls[0][0] as () => void)();
    expect((await pending).note).toBe('not computed: the hash was cancelled');
    expect(u.setCancelHandler).toHaveBeenLastCalledWith(null);
    vi.useRealTimers();
  });

  it('a newer load keeps the toast', async () => {
    vi.useFakeTimers();
    const u = ui();
    let done: (d: { sha256: string; note: null }) => void = () => {};
    const pending = waitForDigest(keyed(), u, () => new Promise((r) => { done = r; }));
    await vi.advanceTimersByTimeAsync(500);
    u.operation = 2;
    done({ sha256: A, note: null });
    await pending;
    expect(u.setCancelHandler).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('a save names the sources it holds no digest for, and is quiet otherwise', async () => {
    const key = keyed();
    await sourceDigestOf({ key, streamed: false });
    expect(await hashForSave([{ name: 'a.las', key, streamed: false }], ui())).toBeNull();
    expect(await hashForSave([{ name: 'r.copc.laz', key: {}, streamed: true }], ui())).toContain('“r.copc.laz” (not available for streamed sources)');
  });
});

describe('layer pairing', () => {
  const fp = fingerprintKey({ fileName: 'a.las', sourcePoints: 10, width: 1, depth: 1, height: 1 });
  const rec = (layerId: string, sha256?: string): SessionLayerRecord => ({
    layerId, sourceFingerprint: fp, sourceName: 'a.las', sourceOrigin: [0, 0, 0], sourceToProject: [0, 0, 0], upAxis: 'z', ...(sha256 ? { sha256 } : {}),
  });
  const live = (layerId: string, sha256?: string) => ({ layerId, fingerprint: fp, sourceOrigin: [0, 0, 0] as const, upAxis: 'z' as const, sha256 });

  it('two revisions of one fingerprint pair by digest', () => {
    const m = mapSessionLayers({ projectOrigin: [0, 0, 0], layers: [rec('s1', A), rec('s2', B)] }, [live('x', B)]);
    expect(m.byId.get('s2')).toEqual({ kind: 'resolved', liveId: 'x' });
    expect(m.byId.get('s1')).toEqual({ kind: 'missing' });
  });

  it('held work of another revision is written under its own record', () => {
    const frame = { projectOrigin: [0, 0, 0] as const, layers: [rec('live', B)] };
    const held = { upAxis: 'z' as const, projectOrigin: [0, 0, 0] as const, layers: [rec('old', A)], measurements: [], annotations: [note({ owner: { layerId: 'old', frame: 'source-local' } })] };
    const out = carryHeldSessionWork(frame, held);
    expect(out.frame.layers.map((l) => l.sha256)).toEqual([B, A]);
    expect(out.annotations[0].owner?.layerId).toBe('old');
  });
});
