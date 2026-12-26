/**
 * profileFileReadExports.test.ts: every file a profile makes states the read it
 * was made from, and none is made from two reads.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { fileReadRig, HALF_WIDTH, scanned } from './helpers/fileReadRig';
import { applyFileRead, readProfileFromFile } from '../src/app/profileFileRead';
import { beginReturnsSection, exportProfileReturns, finishReturnsSection } from '../src/app/profileReturnsExport';
import { profileSheetExtras } from '../src/app/profileSheetExtras';
import { sectionOnDatum } from '../src/app/profileWorkbenchSection';
import { buildProfileCsv } from '../src/render/measure/profileSummary';
import { describeProfileProvenance } from '../src/render/measure/profileProvenance';
import { describeFileRead, fileReadNote } from '../src/science/profileFileRead';
import { rememberStrongEtag } from '../src/io/remoteSourceIdentity';
import { parseSession, serializeSession } from '../src/io/session';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const sessionBase = () => ({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [] });

/** Entry names and texts of a store-only ZIP. */
async function unzip(blob: Blob): Promise<Array<[string, string]>> {
  const b = await blob.arrayBuffer(), v = new DataView(b), out: Array<[string, string]> = [];
  for (let at = 0; v.getUint32(at, true) === 0x04034b50;) {
    const size = v.getUint32(at + 18, true), name = v.getUint16(at + 26, true), start = at + 30 + name + v.getUint16(at + 28, true);
    out.push([new TextDecoder().decode(b.slice(at + 30, at + 30 + name)), new TextDecoder().decode(b.slice(start, start + size))]);
    at = start + size;
  }
  return out;
}

async function rig(fromFile = true) {
  const r = await fileReadRig();
  if (fromFile) applyFileRead(r.ports, 'p1', (await readProfileFromFile(r.ports, { id: 'p1', signal: new AbortController().signal }))!);
  const before = beginReturnsSection(r.returns, 'p1');
  const section = sectionOnDatum(r.seam.section({ a: r.a, b: r.b, corridorWidth: HALF_WIDTH })!, r.origin[2]);
  const snapshot = finishReturnsSection(r.returns, 'p1', before, '2026-01-02T03:05:00.000Z');
  const zip = async () => {
    let blob: Blob | null = null;
    const indices = Uint32Array.from({ length: section.points.count }, (_, i) => i);
    const saved = await exportProfileReturns(r.returns, { id: 'p1', plot: { section, filter: null, indices, groundComparison: null } as never, snapshot, download: (b) => { blob = b; } });
    const files = Object.fromEntries((await unzip(blob!)).map(([k, v]) => [k.replace(/^.*returns/, ''), v]));
    return { saved: saved!, rows: files['.csv']!.trimEnd().split('\n').filter((l) => !l.startsWith('#')), receipt: JSON.parse(files['.receipt.json']!) };
  };
  const summary = () => r.measure.getSummaries()[0]!;
  const viewer = { measure: r.measure, profileSeam: r.seam, clouds: () => [], getCloud: () => null, layerSourceId: () => null } as never;
  return { ...r, section, zip, summary, sheet: () => profileSheetExtras(viewer, 'p1', summary(), () => null) };
}

describe('the files of a profile read from its file', () => {
  it('the returns ZIP holds a full scan of the corridor and its receipt states the read', async () => {
    const r = await rig();
    const { saved, rows, receipt } = await r.zip();
    const kept = scanned(r).filter((p) => !p.withheld);
    expect(rows).toHaveLength(kept.length + 1);
    const said = describeFileRead(r.m().profileProvenance!.fileRead!);
    expect(receipt.record.scope).toBe(said);
    expect(receipt.record.fileRead).toMatchObject({ inCorridor: scanned(r).length, withheldLeftOut: scanned(r).length - kept.length });
    expect(receipt.record.sourcePointIndex).toMatch(/not a record number/);
    expect(receipt.coordinates).toMatchObject({ blankEvicted: 0, blankUnavailable: 0, blankUnmatched: 0 });
    expect(saved.message).toContain(said);
    expect(saved.message).not.toMatch(/resident/);
  });

  it('the receipt names the file read by its head fingerprint, and by its ETag only when the server sent a strong one', async () => {
    const r = await rig();
    const local = (await r.zip()).receipt.record.fileRead;
    expect(r.cloud.sourceDigest).toMatch(/./);
    expect(local.headFingerprint).toBe(r.cloud.sourceDigest);
    expect(local).not.toHaveProperty('etag');
    rememberStrongEtag(r.cloud, '"v1-strong"');
    expect((await r.zip()).receipt.record.fileRead).toEqual({ ...local, etag: '"v1-strong"' });
    // A file whose opening bytes could not be hashed has none to state.
    Object.defineProperty(r.cloud, 'sourceDigest', { value: null });
    expect((await r.zip()).receipt.record.fileRead).toMatchObject({ headFingerprint: null });
  });

  it('the ZIP is complete after the tiles behind it are gone', async () => {
    const r = await rig();
    r.state.resident = [];
    const { receipt, rows } = await r.zip();
    expect(rows).toHaveLength(r.section.points.count + 1);
    expect(receipt.coordinates.blankUnavailable + receipt.coordinates.blankEvicted).toBe(0);
  });

  it('the ZIP of loaded points still says it holds resident points only', async () => {
    const r = await rig(false);
    const { saved, receipt } = await r.zip();
    expect(receipt.record.fileRead).toBeUndefined();
    expect(saved.message + JSON.stringify(receipt.record)).not.toMatch(/Read from the file/);
  });

  it('the station CSV carries the read in a comment line, and a loaded one does not', async () => {
    const r = await rig();
    const s = r.summary();
    const csv = (x: typeof s) => buildProfileCsv(x.profileChart!, 'metric', 'unknown', null, null, 'intl', x.profileProvenance?.fileRead);
    expect(csv(s).split('\n')[0]).toBe(`# ${describeFileRead(s.profileProvenance!.fileRead!)}. Read ${s.profileProvenance!.fileRead!.readAt.slice(0, 16).replace('T', ' ')} UTC.`);
    expect(csv((await rig(false)).summary())).not.toContain('#');
    expect(describeProfileProvenance(s.profileProvenance!)).toContain(describeFileRead(s.profileProvenance!.fileRead!));
  });

  it('the sheet draws the returns of the same read as the chart, and is not made from two', async () => {
    const r = await rig();
    const extras = (await r.sheet())!;
    expect(extras.returns!.accepted ?? extras.returns!.count).toBe(r.section.points.count);
    const summary = r.summary();
    r.seam.dropFileRead();
    const viewer = { measure: r.measure, profileSeam: r.seam, clouds: () => [], getCloud: () => null } as never;
    await expect(profileSheetExtras(viewer, 'p1', summary, () => null)).rejects.toThrow(/different reads/);
    r.measure.settleFileReads();
    await expect(r.sheet()).resolves.not.toBeNull();
  });

  it('a session carries the read as history beside the loaded points', async () => {
    const r = await rig();
    const text = serializeSession({ ...sessionBase(), measurements: [r.measure.loadedProfile(r.m())] } as never);
    expect(text).not.toContain('file-corridor');
    const back = parseSession(text).measurements[0]!;
    expect(back.profileFileRead).toEqual(r.m().profileProvenance!.fileRead);
    expect(back.profileProvenance!.scope).toBe('resident-snapshot');
    expect(back.profileProvenance!.fileRead).toBeUndefined();
    expect(fileReadNote(back)).toMatch(/^This corridor was read from the file on .* UTC\. The profile shows the loaded points until it is read again\.$/);
    // A session without the record reads as before.
    const { profileFileRead: _gone, ...older } = back;
    const plain = parseSession(serializeSession({ ...sessionBase(), measurements: [older] } as never)).measurements[0]!;
    expect(plain.profileFileRead).toBeUndefined();
    expect(fileReadNote(plain)).toBeNull();
  });
});
