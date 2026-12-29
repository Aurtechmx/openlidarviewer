/**
 * editableClipCopy.test.ts
 *
 * The editable copy of a clip of a streamed COPC scan: its size is estimated
 * from the listed nodes before a point is read, a clip the device cannot load
 * in full is refused, the copy is an ordinary LAS 1.4 file holding every kept
 * record with every channel, and the open scan is left alone until that file
 * has been opened through the ordinary route.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import { withNativeChannels } from '../src/convert/nativeChannels';
import { loadLas } from '../src/io/loadLas';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { bindSource, sourceAddressOf, sourceCreditsOf, type SourceCredit } from '../src/model/sourceCredit';
import type { PointCloud } from '../src/model/PointCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { ConfirmOptions } from '../src/ui/Modal';
import { crsFromEpsg, crsFromGeoTiff } from '../src/io/crs';
import {
  EDITABLE_COPY_CEILING_BYTES, buildEditableCopy, editableCopyBytes, editableCopyLimit, editableCopyName, openEditableCopy, planEditableCopy,
  type CopyDevice, type EditableCopyDeps,
} from '../src/app/editableClipCopy';
import { adoptMemoryCopy, markMemoryCopySaved, memoryCopyOf, unsavedCopyField } from '../src/app/memoryCopies';
import { sceneIsWhole } from '../src/app/sceneWhole';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { OFFSET, SCALE, SCENE_NAME, SCENE_POINTS, openScene, sceneAttributes, sceneBox, sceneCopc, sceneRecords } from './fixtures/copc/editableCopyScene';
import { geoKeyPayload } from './helpers/crsTestKit';

const CREDIT: SourceCredit = {
  requiredCredit: 'Test survey data.', provider: 'Test provider', survey: 'Test survey', tile: null, period: '2024',
  source: 'https://data.olv.example/tile.copc.laz', terms: 'CC BY 4.0', termsUrl: null,
};
const DEVICE: CopyDevice = { renderBudget: 4_000_000, isMobile: false, deviceMemoryGB: 8 };
const never = new AbortController().signal;

let buffer: ArrayBuffer;
let cloud: StreamingPointCloud;
const clipOf = (min: number[], max: number[], over: Partial<ClipBox> = {}): ClipBox => ({ box: sceneBox(cloud, min, max), mode: 'keep-inside', enabled: true, ...over });
const viewerOf = () => ({ streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder as never, clouds: () => [] as string[] });
/** 8 to 40 m east, 0 to 60 m north, 20 to 50 m high. */
const CLIP = (): ClipBox => clipOf([8, 0, 20], [40, 60, 50]);
const inClip = () => sceneRecords().filter((r) => r.x >= 800 && r.x <= 4000 && r.y <= 6000 && r.z >= 2000 && r.z <= 5000);

beforeAll(async () => { buffer = await sceneCopc(); });
beforeEach(async () => {
  cloud = await openScene(buffer);
  bindSource(cloud, CREDIT.source, [CREDIT]);
  Object.defineProperty(cloud.source, 'classLookup', { value: [{ code: 64, description: 'Rail line' }] });
});

describe('the size of an editable copy, before any point is read', () => {
  it('counts the listed points the box can reach and estimates how many it keeps', () => {
    const plan = planEditableCopy(cloud, CLIP(), DEVICE);
    if ('refusal' in plan) throw new Error(plan.refusal);
    expect(plan.candidates).toBeGreaterThanOrEqual(inClip().length);
    expect(plan.candidates).toBeLessThanOrEqual(SCENE_POINTS);
    expect(plan.estimate).toBeGreaterThan(0);
    expect(plan.estimate).toBeLessThanOrEqual(plan.candidates);
    expect(plan.bytes).toBe(editableCopyBytes(plan.estimate, 40));
  });

  it('counts every point of the file for a box around the whole scan', () => {
    const plan = planEditableCopy(cloud, clipOf([-100, -100, -100], [300, 300, 300]), DEVICE);
    expect(plan).toMatchObject({ candidates: SCENE_POINTS, estimate: SCENE_POINTS });
  });

  it('refuses a box that keeps more points than the device loads in full, and names both numbers', () => {
    const plan = planEditableCopy(cloud, clipOf([-100, -100, -100], [300, 300, 300]), { ...DEVICE, renderBudget: 500 });
    expect(plan).toEqual({ refusal: 'The clip box keeps at least 676 points. An editable copy must load in full, and this device loads at most 500 points in full. Make the clip box smaller.' });
  });

  it('refuses a box whose copy would need more memory than the limit', () => {
    const bytes = editableCopyBytes(676, 40);
    const plan = planEditableCopy(cloud, clipOf([-100, -100, -100], [300, 300, 300]), { ...DEVICE, ceilingBytes: bytes - 1 });
    expect('refusal' in plan && plan.refusal).toMatch(/^The clip box keeps at least 676 points\. Making and opening an editable copy of them needs about .+ of memory, above the limit of .+ on this device\. Make the clip box smaller\.$/);
    expect('refusal' in planEditableCopy(cloud, clipOf([-100, -100, -100], [300, 300, 300]), { ...DEVICE, ceilingBytes: bytes + 1000 })).toBe(false);
  });

  it('takes the lower of the point budget and the memory limit, and never more than the fixed ceiling', () => {
    expect(editableCopyLimit(40, { ...DEVICE, renderBudget: 1000 })).toEqual({ points: 1000, by: 'budget' });
    const small = editableCopyLimit(40, { ...DEVICE, deviceMemoryGB: 1 });
    expect(small.by).toBe('memory');
    expect(editableCopyBytes(small.points, 40)).toBeLessThanOrEqual(0.6e9);
    expect(editableCopyBytes(small.points + 1, 40)).toBeGreaterThan(0.6e9);
    const large = editableCopyLimit(40, { renderBudget: 1e9, isMobile: false, deviceMemoryGB: 64 });
    expect(editableCopyBytes(large.points, 40)).toBeLessThanOrEqual(EDITABLE_COPY_CEILING_BYTES);
  });

  it('states more memory than was measured, and not twice as much', () => {
    // [points, record length, highest peak in MB of three runs of benchmark:editable-copy-memory]
    const measured = [[1e6, 30, 253], [1e6, 38, 371], [1e6, 100, 724], [4e6, 30, 955], [4e6, 38, 1180], [4e6, 100, 2653], [8e6, 30, 1825], [8e6, 38, 2288], [8e6, 100, 5052]] as const;
    for (const [points, length, mb] of measured) {
      expect(editableCopyBytes(points, length)).toBeGreaterThan(mb * 1.1e6);
      expect(editableCopyBytes(points, length)).toBeLessThan(mb * 1.5e6);
    }
  });

  it('refuses without an enabled Keep inside clip, and for anything but a COPC stream open alone', () => {
    expect(planEditableCopy(cloud, null, DEVICE)).toEqual({ refusal: 'An editable copy holds the points inside a clip box. Turn on a clip box around the part you need.' });
    expect(planEditableCopy(cloud, { ...CLIP(), enabled: false }, DEVICE)).toHaveProperty('refusal');
    expect(planEditableCopy(cloud, { ...CLIP(), mode: 'keep-outside' }, DEVICE)).toEqual({ refusal: 'An editable copy holds the points inside a clip box. Set the clip box to Keep inside.' });
  });

  it('refuses a box beside the scan', () => {
    expect(planEditableCopy(cloud, clipOf([500, 500, 500], [600, 600, 600]), DEVICE)).toEqual({ refusal: 'The clip box keeps no points of this scan. Move the clip box over the part you need.' });
  });

  it('does not call a box empty because the header states a data range the records do not have', async () => {
    for (const [min, max] of [[0, 1], [500_060, 500_100]] as const) {
      const wrong = buffer.slice(0);
      const v = new DataView(wrong);
      v.setFloat64(179, max, true); // maximum X, then minimum X
      v.setFloat64(187, min, true);
      const scan = await openScene(wrong);
      const plan = planEditableCopy(scan, CLIP(), DEVICE);
      if ('refusal' in plan) throw new Error(plan.refusal);
      expect(plan.candidates).toBeGreaterThanOrEqual(inClip().length);
      expect(plan.estimate).toBeGreaterThan(0);
      expect(plan.estimate).toBeLessThanOrEqual(plan.candidates);
    }
  });
});

describe('the file of an editable copy', () => {
  const build = async (clip = CLIP(), maxKept = 1e6) => buildEditableCopy(viewerOf(), clip, crsFromEpsg(32610)!, maxKept, never, () => {});
  const reopen = async (file: File): Promise<PointCloud> => loadLas(await file.arrayBuffer(), 'las', file.name, 1);
  /** The same file read with its stored values, as the Export panel reads it for a LAS export. */
  const stored = async (file: File): Promise<PointCloud> => loadLas(await file.arrayBuffer(), 'las', file.name, 1, undefined, true);

  it('is a LAS 1.4 named as a clip of the scan', async () => {
    const out = await build();
    if ('refusal' in out) throw new Error(out.refusal);
    expect(out.file.name).toBe('survey-clip.las');
    expect(editableCopyName('a.b.laz')).toBe('a.b-clip.las');
    const v = new DataView(await out.file.arrayBuffer());
    expect([v.getUint8(24), v.getUint8(25)]).toEqual([1, 4]);
    expect(Number(v.getBigUint64(247, true))).toBe(inClip().length);
  });

  it('holds every kept record with every channel, Withheld records included', async () => {
    const out = await build();
    if ('refusal' in out) throw new Error(out.refusal);
    const back = await stored(out.file);
    const want = inClip();
    expect(back.pointCount).toBe(want.length);
    // The GPS time is unique per record, so it finds the record whatever the node order.
    const byTime = new Map(want.map((r) => [sceneAttributes(r.i).gps, r]));
    let withheld = 0;
    for (let k = 0; k < back.pointCount; k++) {
      const r = byTime.get(back.gpsTime![k]!)!;
      expect(r).toBeDefined();
      const a = sceneAttributes(r.i);
      [r.x, r.y, r.z].forEach((v, axis) => {
        const world = back.positions[k * 3 + axis]! + back.sourceOrigin[axis]!;
        expect(Math.round((world - OFFSET[axis]!) / SCALE)).toBe(v);
      });
      expect([back.intensity![k], back.classification![k], back.returnNumber![k], back.returnCount![k], back.userData![k], back.pointSourceId![k]])
        .toEqual([a.intensity, a.cls, a.returnNumber, a.returnCount, a.user, a.psid]);
      expect([back.scannerChannel![k], back.scanDirection![k], back.edgeOfFlightLine![k]]).toEqual([a.channel, a.direction, a.edge]);
      expect(back.classificationFlags![k]).toBe(a.flags);
      if (a.flags & 0x04) withheld++;
      expect([0, 1, 2].map((c) => back.colors![k * 3 + c])).toEqual(a.rgb.map((v) => v >> 8));
      expect(back.scanAngle![k]).toBeCloseTo(a.angle * 0.006, 3);
    }
    expect(withheld).toBeGreaterThan(0);
  });

  it('holds the stored 16-bit colour, near infrared and extra bytes', async () => {
    const out = await build();
    if ('refusal' in out) throw new Error(out.refusal);
    const bytes = await out.file.arrayBuffer();
    const v = new DataView(bytes);
    expect([v.getUint8(104) & 0x3f, v.getUint16(105, true)]).toEqual([8, 40]);
    const start = v.getUint32(96, true);
    const byTime = new Map(inClip().map((r) => [sceneAttributes(r.i).gps, r.i]));
    for (let k = 0; k < inClip().length; k++) {
      const p = start + k * 40;
      const a = sceneAttributes(byTime.get(v.getFloat64(p + 22, true))!);
      expect([30, 32, 34, 36, 38].map((o) => v.getUint16(p + o, true))).toEqual([...a.rgb, a.nir, a.extra]);
    }
    const back = await stored(out.file);
    expect(back.extraBytesRecord?.length).toBe(192);
  });

  it('keeps the GPS time convention, class lookup, coordinate system and stored grid', async () => {
    const out = await build();
    if ('refusal' in out) throw new Error(out.refusal);
    const back = await reopen(out.file);
    expect(back.metadata!.gpsTimeType).toBe('adjusted-standard');
    expect(back.metadata!.classLookup).toEqual([{ code: 64, description: 'Rail line' }]);
    expect(back.metadata!.crs!.epsg).toBe(32610);
    expect(back.metadata!.sourceQuantisation!.scale).toEqual([SCALE, SCALE, SCALE]);
  });

  it('keeps how the class codes arose, and leaves the producer\'s codes the producer\'s', async () => {
    const plain = await build();
    if ('refusal' in plain) throw new Error(plain.refusal);
    expect((await reopen(plain.file)).classificationProvenance).toBe('source');
    Object.defineProperty(cloud.source, 'classOrigin', { value: { state: 'derived', method: 'olv.class.derived-heuristic@3' } });
    const derived = await build();
    if ('refusal' in derived) throw new Error(derived.refusal);
    const back = await reopen(derived.file);
    expect([back.classificationProvenance, back.derivedMethod]).toEqual(['derived', 'olv.class.derived-heuristic@3']);
    const editLine = async (file: File) => /Classes edited in app: [^\n\0]*/.exec(Buffer.from(await file.arrayBuffer()).toString('latin1'))?.[0];
    expect([await editLine(plain.file), await editLine(derived.file)]).toEqual(['Classes edited in app: no', 'Classes edited in app: yes']);
  });

  it('writes the same bytes for the same clip, so saved work finds the copy again', async () => {
    const [a, b] = [await build(), await build()];
    if ('refusal' in a || 'refusal' in b) throw new Error('refused');
    expect(Buffer.from(await a.file.arrayBuffer()).equals(Buffer.from(await b.file.arrayBuffer()))).toBe(true);
  });

  it('keeps an edited class through an export and a second open', async () => {
    const out = await build();
    if ('refusal' in out) throw new Error(out.refusal);
    const back = await reopen(out.file);
    const before = Array.from(back.classification!);
    back.classification![3] = 9;
    // The Export panel puts the stored values of the file back beside the edited classes.
    const whole = withNativeChannels(back, await stored(out.file))!;
    const { file } = convertCloud(whole, { format: 'las14', classesEdited: true, classesHandEdited: true });
    const again = await loadLas(Uint8Array.from(file!.bytes).buffer, 'las', 'edited.las', 1, undefined, true);
    expect(again.classification![3]).toBe(9);
    before.forEach((c, k) => { if (k !== 3) expect(again.classification![k]).toBe(c); });
    expect([again.rgb16, again.nir, again.extraBytes, again.classificationFlags]).toEqual([whole.rgb16, whole.nir, whole.extraBytes, whole.classificationFlags]);
    expect(again.classMark.edited).toBe(true);
  });

  it('stops at the limit while reading and says so', async () => {
    expect(await build(CLIP(), 10)).toEqual({ refusal: 'The clip box keeps more than 10 points, the most an editable copy can hold on this device. Make the clip box smaller.' });
  });

  it('refuses a scan with no coordinate system before reading it', async () => {
    const out = await buildEditableCopy(viewerOf(), CLIP(), null, 1e6, never, () => { throw new Error('read'); });
    expect(out).toEqual({ refusal: 'An editable copy is a LAS 1.4 file, which needs the coordinate system of the scan, and this scan has none. Set it under Coordinate system and try again.' });
  });

  it.each([
    ['with a unit of metres', [[1024, 1], [2048, 4269], [3076, 9001]]],
    ['with no unit', [[1024, 1], [2048, 4269], [3072, 32767]]],
    ['repeated in the projected key', [[1024, 1], [3072, 4269]]],
  ] as const)('refuses a scan in metres whose only code is the base of its projection, %s', async (_what, keys) => {
    const crs = crsFromGeoTiff(geoKeyPayload(keys), null, null);
    expect(crs.epsg).toBe(4269);
    const out = await buildEditableCopy(viewerOf(), CLIP(), crs, 1e6, never, () => { throw new Error('read'); });
    expect(out).toEqual({ refusal: 'An editable copy is a LAS 1.4 file, which needs the coordinate system of the scan, and this scan has none. Set it under Coordinate system and try again.' });
  });
});

describe('opening an editable copy', () => {
  interface Shell { readonly deps: EditableCopyDeps; readonly log: string[]; readonly dialogs: ConfirmOptions[]; readonly toasts: { message: string; action?: { label: string; onClick: () => void } }[]; readonly saved: File[]; layers: Map<string, PointCloud>; cancel: () => void }

  /** The parts of the shell an open uses; `open` stands in for the ordinary open route. */
  function shell(over: Partial<EditableCopyDeps> = {}, openAs: 'attach' | 'fail' | 'cancel' = 'attach'): Shell {
    const layers = new Map<string, PointCloud>();
    let stream: object | null = cloud;
    let loading = false;
    let onCancel: (() => void) | null = null;
    const s = { log: [] as string[], dialogs: [] as ConfirmOptions[], toasts: [] as Shell['toasts'][number][], saved: [] as File[], layers } as unknown as Shell & { cancel: () => void };
    s.cancel = () => onCancel?.();
    const deps: EditableCopyDeps = {
      viewer: { get streamingCloud() { return stream; }, streamingDecoder: rawChunkDecoder as never, clouds: () => [...layers.keys()], getCloud: (id) => layers.get(id) },
      clip: CLIP,
      crs: () => crsFromEpsg(32610)!,
      device: () => DEVICE,
      isLoading: () => loading,
      setLoading: (v) => { loading = v; s.log.push(`loading ${v}`); },
      openFile: async (file) => {
        expect(loading).toBe(false);
        s.log.push(`open ${file.name}`);
        if (openAs !== 'attach') return;
        const back = await loadLas(await file.arrayBuffer(), 'las', file.name, 1);
        adoptMemoryCopy(back, file);
        layers.set('copy', back);
        rememberCloudFile(back, file);
        stream = null;
      },
      status: { setOpening: (t) => { s.log.push(t); }, setProgress: (t) => { if (t === null) s.log.push('hidden'); }, setCancelHandler: (h) => { onCancel = h; }, setCancelled: () => { s.log.push('cancelled'); }, setError: (t) => { s.log.push(`error ${t}`); } },
      toast: (message, action) => { s.toasts.push({ message, ...(action ? { action } : {}) }); },
      save: (file) => { s.saved.push(file); },
      confirm: async (o) => { s.dialogs.push(o); return 'confirm'; },
      ...over,
    };
    return Object.assign(s, { deps });
  }

  it('asks with the estimate, opens the file, and offers to save it', async () => {
    const s = shell();
    expect(await openEditableCopy(s.deps)).toBe('opened');
    const q = s.dialogs[0]!;
    expect(q.title).toBe('Open an editable copy?');
    expect(q.message).toMatch(/^The clip box keeps about [\d,]+ points of survey\.copc\.laz\. Making and opening the copy needs about .+ of memory; the limit on this device is .+ and [\d,]+ points\.$/m);
    expect(q.message).toContain('Measurements, annotations and saved views belong to the scan being replaced and do not move to the copy.');
    expect(q.message).toContain('The copy exists only in memory until you save it.');
    expect(s.log).toContain('open survey-clip.las');
    const copy = s.layers.get('copy')!;
    expect(copy.pointCount).toBe(inClip().length);
    expect(memoryCopyOf(copy)).toEqual({ of: SCENE_NAME, saved: false, exported: false });
    expect(s.toasts[0]!.message).toBe(`Opened ${inClip().length} points as survey-clip.las. It exists only in memory until you save it.`);
    expect(s.toasts[0]!.action!.label).toBe('Save copy');
    s.toasts[0]!.action!.onClick();
    expect(s.saved.map((f) => f.name)).toEqual(['survey-clip.las']);
    expect(memoryCopyOf(copy)).toEqual({ of: SCENE_NAME, saved: true, exported: false });
  });

  it('leaves the scene as it is while it reads the points, and says so until the copy opens', async () => {
    const whole: Array<[string, boolean]> = [];
    const s = shell();
    await openEditableCopy({
      ...s.deps,
      status: { ...s.deps.status, setProgress: (t) => { if (t !== null) whole.push(['read', sceneIsWhole()]); s.deps.status.setProgress(t); } },
      openFile: async (file) => { whole.push(['open', sceneIsWhole()]); await s.deps.openFile(file); },
    });
    expect([...new Set(whole.map(String))]).toEqual(['read,true', 'open,false']);
  });

  it('gives the copy the credit of the scan it came from, and not its address', async () => {
    const s = shell();
    await openEditableCopy(s.deps);
    const copy = s.layers.get('copy')!;
    expect(sourceCreditsOf(copy)).toEqual([CREDIT]);
    expect(sourceAddressOf(copy)).toBeNull();
  });

  it('reads nothing when the question is cancelled', async () => {
    const decode = vi.fn(rawChunkDecoder.decode);
    const s = shell({ confirm: async () => 'cancel' });
    (s.deps.viewer as { streamingDecoder: unknown }).streamingDecoder = { decode };
    expect(await openEditableCopy(s.deps)).toBe('cancelled');
    expect(decode).not.toHaveBeenCalled();
    expect(s.log).toEqual([]);
    expect(s.deps.viewer.streamingCloud).toBe(cloud);
  });

  it('leaves the stream open when the read is cancelled', async () => {
    const s = shell();
    const decode = async (...a: Parameters<typeof rawChunkDecoder.decode>) => { s.cancel(); return rawChunkDecoder.decode(...a); };
    (s.deps.viewer as { streamingDecoder: unknown }).streamingDecoder = { decode };
    expect(await openEditableCopy(s.deps)).toBe('cancelled');
    expect(s.log).toContain('cancelled');
    expect(s.log.some((l) => l.startsWith('open '))).toBe(false);
    expect(s.log.at(-1)).toBe('loading false');
    expect(s.deps.viewer.streamingCloud).toBe(cloud);
  });

  it('leaves the stream open and says why when part of the file cannot be read', async () => {
    const s = shell();
    (s.deps.viewer as { streamingDecoder: unknown }).streamingDecoder = { decode: () => Promise.reject(new Error('damaged chunk')) };
    expect(await openEditableCopy(s.deps)).toBe('failed');
    expect(s.log.find((l) => l.startsWith('error '))).toMatch(/^error Part of the file inside the clip box could not be read, so no copy was made: .*The open scan is unchanged\.$/);
    expect(s.deps.viewer.streamingCloud).toBe(cloud);
    expect(s.deps.isLoading()).toBe(false);
  });

  it('opens nothing when the scan is closed while the file is written', async () => {
    let stream: object | null = cloud;
    const s = shell();
    const writing = { ...s.deps.status, setProgress: (t: string | null) => { if (t?.startsWith('Writing')) stream = null; } };
    const viewer = { get streamingCloud() { return stream; }, streamingDecoder: rawChunkDecoder as never, clouds: () => [], getCloud: () => undefined };
    expect(await openEditableCopy({ ...s.deps, viewer, status: writing })).toBe('failed');
    expect(s.log).toContain('error The scan changed while the copy was made, so no copy was opened.');
    expect(s.log.some((l) => l.startsWith('open '))).toBe(false);
    expect(s.log.at(-2)).toBe('loading false');
  });

  it('opens nothing when the coordinate system is changed while the file is written', async () => {
    let epsg = 32610;
    const s = shell({ crs: () => crsFromEpsg(epsg)! });
    const writing = { ...s.deps.status, setProgress: (t: string | null) => { if (t?.startsWith('Writing')) epsg = 32611; } };
    expect(await openEditableCopy({ ...s.deps, status: writing })).toBe('failed');
    expect(s.log).toContain('error The coordinate system of the scan changed while the copy was made, so no copy was opened. Open the copy again.');
    expect(s.log.some((l) => l.startsWith('open '))).toBe(false);
  });

  it('records the clip box, so work saved on the copy says how to make it again', async () => {
    const s = shell();
    await openEditableCopy(s.deps);
    const { min, max } = CLIP().box;
    expect(unsavedCopyField(s.layers.get('copy')!)).toEqual({ unsavedCopyOf: SCENE_NAME, unsavedCopyFingerprint: expect.stringMatching(/^olvsrc1-copc:[0-9a-f]{64}$/), unsavedCopyBox: [...min, ...max] });
  });

  it('says nothing about a copy the open route did not attach', async () => {
    for (const how of ['fail', 'cancel'] as const) {
      const s = shell({}, how);
      expect(await openEditableCopy(s.deps)).toBe('not-opened');
      expect(s.toasts).toEqual([]);
      expect(s.deps.viewer.streamingCloud).toBe(cloud);
    }
  });

  it('refuses while another file is loading, and with no clip, without a question', async () => {
    const busy = shell({ isLoading: () => true });
    expect(await openEditableCopy(busy.deps)).toBe('refused');
    expect(busy.toasts[0]!.message).toBe('Already loading: cancel the current load first.');
    const none = shell({ clip: () => null });
    expect(await openEditableCopy(none.deps)).toBe('refused');
    expect(none.toasts[0]!.message).toMatch(/Turn on a clip box/);
    expect([...busy.dialogs, ...none.dialogs]).toEqual([]);
  });
});

describe('the record of a copy held in memory', () => {
  it('knows only files made as copies, and forgets nothing on a save', () => {
    const file = new File(['x'], 'survey-clip.las');
    const layer = {};
    rememberCloudFile(layer, file);
    expect(memoryCopyOf(layer)).toBeNull();
    markMemoryCopySaved(file);
    expect(memoryCopyOf(layer)).toBeNull();
    expect(memoryCopyOf(null)).toBeNull();
  });
});
