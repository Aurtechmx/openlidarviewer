/**
 * reviewPackageSessionContents.test.ts: the create dialog and the preview name
 * the job details, flight path, class changes and stream address a session
 * holds, and only those. The author can leave out the job details and the
 * flight path; the packaged session is then that of a scan that never had them.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown; close: () => void }> }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return {
    openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
      const close = (): void => o.onClose?.();
      h.modals.push({ body: o.body, footer: o.footer, close });
      return { element: new FakeEl('div'), close };
    },
  };
});
const paths = vi.hoisted(() => ({ shown: 0 }));
vi.mock('../src/app/flightPathPlacement', () => ({ placeFlightPath: () => ({ ok: true, verts: new Float32Array(6), apart: false }) }));
vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void { paths.shown = 1; } hide(): void { paths.shown = 0; } dispose(): void { paths.shown = 0; } },
}));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { restoreFlightPathFromSession, removeFlightPath } from '../src/app/flightPathWiring';
import { flightPathRevision, withPackageFlightPath, withoutFlightPath } from '../src/app/packagePictureHold';
import { serializeSession, parseSession, type InspectionSession } from '../src/io/session';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { assembleReviewPackage, PACKAGED_SESSION_PATH, type AssembleInput } from '../src/review/assemblePackage';
import { buildReviewPackage, formatOneCopy } from '../src/review/buildPackage';
import { sessionHoldings, type SessionHoldings } from '../src/review/packageContents';
import { openReviewPackage } from '../src/review/openPackage';
import { openReviewPackageDialog, type ReviewPackageChoices, type ReviewPackageDialogInput } from '../src/ui/reviewPackageDialog';

beforeAll(() => installLiveFakeDom());
beforeEach(() => removeFlightPath());

const CLIENT = 'Harbour Trust';
const JOB = { project: 'Quay 7', client: CLIENT, location: 'North dock' };
const FLIGHT = { name: 'run3.csv', runs: [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12, 13, 14, 15]], skipped: 0, skippedLines: [] };
const ADDRESS = 'https://example.org/quay.copc.laz';
const BASE = 'The saved session is included: all measurements, layer and scan file names, and the camera and display settings.';
const EXIF = 'Attachments are copied unchanged. A photo keeps the data the camera stored in it, such as its GPS position and time.';
const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0, 0xff, 0xd9]);

const json = async (extra: Record<string, unknown> = {}): Promise<string> => serializeSession({
  upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
  annotations: [{
    id: 'a1', title: 'Crack', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] },
    attachments: [{ id: 'p1', name: 'deck.jpg', mediaType: 'image/jpeg', bytes: photo.length, sha256: await sha256OfBytes(photo) }],
  }],
  ...extra,
} as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);

const full = { job: JOB, flightPath: FLIGHT, scanSummary: { fileName: 'quay.copc.laz', sourcePoints: 9, width: 1, depth: 1, height: 1, sourceAddress: ADDRESS } };

async function make(sessionJson: string, over: Partial<AssembleInput> = {}) {
  const made = await assembleReviewPackage({
    title: 'Deck review', project: {}, createdAt: '2026-12-24T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
    sources: [{ id: 'L1', name: 'quay.copc.laz', sha256: null, sha256Note: 'streamed', file: null }],
    includeScans: false, report: null, overview: null, attachmentBlob: () => new Blob([photo]), ...over,
  });
  const { blob } = await buildReviewPackage(made.input);
  const pkg = await openReviewPackage(blob);
  const read = await pkg.readArtifact(PACKAGED_SESSION_PATH);
  if (!read.ok) throw new Error(read.message);
  return { made, blob, pkg, session: new TextDecoder().decode(read.bytes) };
}

function dialog(holds?: SessionHoldings, over: Partial<ReviewPackageDialogInput> = {}) {
  const result = openReviewPackageDialog({ title: 'Deck review', findings: [{ id: 'a1', title: 'Crack', hasCamera: true }], viewNames: [], scans: [], ...(holds ? { sessionHolds: holds } : {}), ...over });
  const m = h.modals.at(-1)!;
  const body = m.body as FakeEl;
  type Input = FakeEl & { checked: boolean };
  const box = (label: RegExp): Input => body.find((e) => e.tagName === 'input' && label.test(e.attrs['aria-label'] ?? '')) as Input;
  return {
    box,
    row: (label: RegExp) => box(label).parent!,
    set: (label: RegExp, on: boolean) => { box(label).checked = on; box(label).fire('change'); },
    noteShown: (text: string) => body.findAll((e) => e.hasClass('olv-review-dialog-note')).some((e) => e.textContent === text && !e.hidden),
    notes: () => body.findAll((e) => e.hasClass('olv-review-dialog-note')).map((e) => e.textContent),
    create: async (): Promise<ReviewPackageChoices> => {
      (m.footer as FakeEl).find((e) => e.tagName === 'button' && e.ownText === 'Create package')!.fire('click');
      return (await result)!;
    },
  };
}
const holdings = async (extra: Record<string, unknown>) => sessionHoldings(parseSession(await json(extra)));
const JOB_BOX = /^Job details/;
const PATH_BOX = /^Flight path/;

describe('what the create dialog says the session holds', () => {
  it('names the job details, the flight path and the stream address, and takes them off as they are unticked', async () => {
    const d = dialog(await holdings(full));
    expect(d.notes()).toContain(`${BASE} It also holds the job details (project, client and location), the flight path run3.csv with its 5 positions and the address of a streamed scan.`);
    expect(d.box(JOB_BOX).attrs['aria-label']).toBe('Job details (project, client and location)');
    expect(d.box(PATH_BOX).attrs['aria-label']).toBe('Flight path (run3.csv, 5 positions)');
    expect([d.box(JOB_BOX).checked, d.box(PATH_BOX).checked]).toEqual([true, true]);
    expect([d.row(JOB_BOX).hidden, d.row(PATH_BOX).hidden]).toEqual([false, false]);
    d.box(JOB_BOX).checked = false;
    d.box(JOB_BOX).fire('change');
    expect(d.notes()).toContain(`${BASE} It also holds the flight path run3.csv with its 5 positions and the address of a streamed scan.`);
    const c = await d.create();
    expect(c.leaveOutJobDetails).toBe(true);
    expect(c).not.toHaveProperty('leaveOutFlightPath');
  });

  it('names class changes and the words of profile drawings', () => {
    const d = dialog({ jobDetails: [], flightPath: null, classChanges: 2, streamAddresses: 0, drawingWords: true });
    expect(d.notes()).toContain(`${BASE} It also holds the class changes of 2 scans and the titles, notes and issues written for profile drawings.`);
  });

  it('names none of them and shows no box for a session without them', async () => {
    const d = dialog(await holdings({}));
    expect(d.notes()).toContain(BASE);
    expect([d.row(JOB_BOX).hidden, d.row(PATH_BOX).hidden]).toEqual([true, true]);
    const c = await d.create();
    expect(c).not.toHaveProperty('leaveOutJobDetails');
    expect(c).not.toHaveProperty('leaveOutFlightPath');
  });

  it('says beside the findings that photos keep their stored position, only when one has attachments', () => {
    const with1 = dialog(undefined, { findings: [{ id: 'a1', title: 'Crack', hasCamera: true, attachments: { count: 1, bytes: 14 } }] });
    expect(with1.notes()).toContain(EXIF);
    expect(dialog().notes()).not.toContain(EXIF);
  });
});

describe('an unticked finding and the scan report', () => {
  const REPORT = 'The scan report lists every annotation on the active scan with its note, ticked or not. Untick it to leave them out.';
  const shown = (d: ReturnType<typeof dialog>): boolean => d.noteShown(REPORT);
  it('says that the report still lists it, while the report is ticked', () => {
    const d = dialog();
    expect(shown(d)).toBe(false);
    d.set(/^Include Crack$/, false);
    expect(shown(d)).toBe(true);
    d.set(/^Scan report/, false);
    expect(shown(d)).toBe(false);
    d.set(/^Scan report/, true);
    d.set(/^Include Crack$/, true);
    expect(shown(d)).toBe(false);
  });
  it('says nothing for a session with no findings', () => {
    expect(shown(dialog(undefined, { findings: [] }))).toBe(false);
  });
});

describe('what the package carries', () => {
  it('is the same session as without the choice when both boxes stay ticked', async () => {
    const { made, session } = await make(await json(full));
    expect(parseSession(session).job).toEqual(JOB);
    expect(parseSession(session).flightPath).toEqual(FLIGHT);
    expect(made.notes).toEqual([]);
    expect(made.sessionHolds).toEqual({ jobDetails: ['project', 'client', 'location'], flightPath: { name: 'run3.csv', positionCount: 5 }, classChanges: 0, streamAddresses: 1, drawingWords: false });
  });

  it('holds neither when they are left out, as in a session that never had them, and lists both', async () => {
    const { job: _job, flightPath: _path, ...rest } = full;
    const out = await make(await json(full), { leaveOutJobDetails: true, leaveOutFlightPath: true });
    const never = await make(await json(rest));
    expect(out.session).toBe(never.session);
    expect(out.made.notes).toEqual(['The job details are left out: project, client and location.', 'The flight path run3.csv is left out of the session.']);
    expect(out.made.sessionHolds).toEqual(never.made.sessionHolds);
    const all = new TextDecoder('latin1').decode(await out.blob.arrayBuffer());
    for (const t of [CLIENT, JOB.project, JOB.location, FLIGHT.name]) expect(all).not.toContain(t);
    const copy = new TextDecoder().decode(formatOneCopy(out.made.input).input.files[0]!.bytes);
    expect(copy).not.toContain(CLIENT);
  });

  it('lists nothing as left out for a session that has neither', async () => {
    const { made } = await make(await json(), { leaveOutJobDetails: true, leaveOutFlightPath: true });
    expect(made.notes).toEqual([]);
  });

  it('carries an attached photo byte for byte, its stored data included', async () => {
    const { pkg } = await make(await json());
    const at = pkg.manifest.artifacts.find((a) => a.type === 'attachment')!;
    const read = await pkg.readArtifact(at.path);
    expect(read.ok && read.bytes).toEqual(photo);
  });
});

describe('the flight path in the picture', () => {
  const shell = { viewer: { getCloud: () => undefined, derivedLayerHost: () => ({}) }, activeScanId: () => null, crsService: {}, toast: () => {} } as never;
  it('is off the scene while a picture is taken without it, and back afterwards', async () => {
    restoreFlightPathFromSession(shell, FLIGHT);
    expect(paths.shown).toBe(1);
    expect(await withoutFlightPath(async () => paths.shown)).toBe(0);
    expect(paths.shown).toBe(1);
    await expect(withoutFlightPath(async () => { throw new Error('no picture'); })).rejects.toThrow('no picture');
    expect(paths.shown).toBe(1);
  });
  it('hides a same-name replacement until a failed capture finishes and then shows the new one', async () => {
    restoreFlightPathFromSession(shell, FLIGHT);
    const original = flightPathRevision();
    await expect(withPackageFlightPath(original, async () => {
      expect(paths.shown).toBe(1);
      await Promise.resolve();
      restoreFlightPathFromSession(shell, { ...FLIGHT, runs: [[7, 8, 9, 10, 11, 12]] });
      expect(paths.shown).toBe(0);
      throw new Error('no picture');
    })).rejects.toThrow('no picture');
    expect(paths.shown).toBe(1);
    expect(await withPackageFlightPath(original, async () => paths.shown)).toBe(0);
    expect(await withPackageFlightPath(flightPathRevision(), async () => paths.shown)).toBe(1);
    expect(paths.shown).toBe(1);
  });
  it('keeps a newly restored path hidden throughout a capture with no saved path', async () => {
    await withoutFlightPath(async () => {
      restoreFlightPathFromSession(shell, FLIGHT);
      expect(paths.shown).toBe(0);
    });
    expect(paths.shown).toBe(1);
  });
  it('takes the picture as usual with no path held', async () => {
    expect(await withoutFlightPath(async () => 'picture')).toBe('picture');
    expect(paths.shown).toBe(0);
  });
});
