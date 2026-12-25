/**
 * Work made on an editable copy that has not been saved: the session file and
 * the recovery copy record that its scan was held only in memory, and every
 * message that asks for that scan says where it came from. A scan opened from
 * a file, and a copy that was saved, are described as any other file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecoveryEntry, RecoveryStore } from '../src/app/recovery/recoveryJournal';

const fake = vi.hoisted(() => ({ store: null as unknown }));
vi.mock('../src/app/recovery/recoveryJournal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/app/recovery/recoveryJournal')>()),
  openRecoveryStore: async () => fake.store,
}));

import { startRecovery } from '../src/app/recovery/recoveryController';
import { buildEntry } from '../src/app/recovery/recoveryJournal';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import { memoryCopyOf, noteMemoryCopyExport, onMemoryCopySaved, openUnsavedCopy, unsavedCopyField, markMemoryCopySaved, rememberMemoryCopy, unsavedCopyNote } from '../src/app/memoryCopies';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { createCloseScanGuard, type DiscardableWork } from '../src/app/closeScanGuard';
import { requestReplace } from '../src/app/discardGuard';
import type { ConfirmOptions } from '../src/ui/Modal';

type Doc = Omit<InspectionSession, 'app' | 'kind' | 'version'>;
const SITE = { fileName: 'survey-clip.las', sourcePoints: 1000, width: 10, depth: 10, height: 2, epsg: 32614 };
const NOTE = ' survey-clip.las was a copy of a clip of survey.copc.laz held only in memory. If it was not saved, make the copy again from survey.copc.laz with the same clip box.';
const doc = (summary: Record<string, unknown> = {}): string =>
  serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [],
    measurements: [{ id: 'm1', kind: 'distance', name: 'm1', points: [[0, 0, 0], [1, 0, 0]] }],
    scanSummary: { ...SITE, ...summary },
  } as unknown as Doc);

describe('the record of an unsaved copy in a session file', () => {
  it('is written while the copy is unsaved, and not once it is saved or for any other file', () => {
    const file = new File(['x'], 'survey-clip.las');
    const cloud = {};
    rememberCloudFile(cloud, file);
    expect(unsavedCopyField(cloud)).toEqual({});
    rememberMemoryCopy(file, 'survey.copc.laz', []);
    expect(unsavedCopyField(cloud)).toEqual({ unsavedCopyOf: 'survey.copc.laz' });
    markMemoryCopySaved(file);
    expect(unsavedCopyField(cloud)).toEqual({});
  });

  it('is read back, and a value that is not a name is left out', () => {
    expect(parseSession(doc({ unsavedCopyOf: 'survey.copc.laz' })).scanSummary!.unsavedCopyOf).toBe('survey.copc.laz');
    for (const bad of [7, '', 'x'.repeat(501), null]) expect(parseSession(doc({ unsavedCopyOf: bad })).scanSummary).not.toHaveProperty('unsavedCopyOf');
    expect(parseSession(doc()).scanSummary).not.toHaveProperty('unsavedCopyOf');
  });

  it('holds the clip box, and a box that is not six numbers is left out', () => {
    const box = [-8, -8.25, -1000, 8, 8.123456789, 1000];
    expect(parseSession(doc({ unsavedCopyOf: 'survey.copc.laz', unsavedCopyBox: box })).scanSummary!.unsavedCopyBox).toEqual(box);
    for (const bad of [[1, 2, 3], [...box, 1], [1, 2, 3, 4, 5, null], 'x', {}]) {
      const read = parseSession(doc({ unsavedCopyOf: 'survey.copc.laz', unsavedCopyBox: bad })).scanSummary!;
      expect(read).toMatchObject({ unsavedCopyOf: 'survey.copc.laz' });
      expect(read).not.toHaveProperty('unsavedCopyBox');
    }
    expect(parseSession(doc({ unsavedCopyBox: box })).scanSummary).not.toHaveProperty('unsavedCopyBox');
  });

  it('states the clip box as the Clip page takes it', () => {
    expect(unsavedCopyNote({ fileName: 'survey-clip.las', unsavedCopyOf: 'survey.copc.laz', unsavedCopyBox: [-8, -8.25, -1000, 8, 8.123456789, 1000] }))
      .toBe(`${NOTE.slice(0, -1)}: X -8 to 8, Y -8.25 to 8.123456789, Z -1000 to 1000 in the Advanced fields of the Clip box page.`);
  });

  it('is said beside a request for the scan', () => {
    expect(unsavedCopyNote({ fileName: 'survey-clip.las', unsavedCopyOf: 'survey.copc.laz' })).toBe(NOTE);
    expect(unsavedCopyNote({ fileName: 'survey-clip.las' })).toBe('');
    expect(unsavedCopyNote(undefined)).toBe('');
  });
});

describe('the recovery notice for work on a copy', () => {
  class FakeElement {
    className = '';
    textContent = '';
    readonly style = {};
    readonly classList = { add: (): void => {}, remove: (): void => {} };
    children: FakeElement[] = [];
    parent: FakeElement | null = null;
    setAttribute(): void {}
    addEventListener(): void {}
    append(...els: FakeElement[]): void { for (const e of els) { e.parent = this; this.children.push(e); } }
    remove(): void { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  }
  beforeEach(() => {
    vi.stubGlobal('window', { addEventListener: () => {} });
    vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible', createElement: () => new FakeElement() });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  const notice = async (json: string): Promise<string> => {
    const built = buildEntry(json, Date.now() - 60_000);
    if (!('entry' in built)) throw new Error('fixture has no work');
    const entries = new Map<string, RecoveryEntry>([[built.entry.key, built.entry]]);
    fake.store = {
      backend: 'localstorage', put: async () => {}, remove: async () => {}, clear: async () => {}, list: async () => [...entries.values()],
    } as unknown as RecoveryStore;
    const host = new FakeElement();
    startRecovery({
      lifetime: { signal: new AbortController().signal, register: () => () => {} } as never,
      serialize: async () => null, restore: async () => true, isLoading: () => false, host: host as unknown as HTMLElement,
    });
    for (let i = 0; i < 60; i++) await Promise.resolve();
    return host.children.map((c) => c.children[0]?.textContent ?? '').join(' ');
  };

  it('says the file was held only in memory and how to make it again', async () => {
    expect(await notice(doc({ unsavedCopyOf: 'survey.copc.laz' }))).toMatch(/Open survey-clip\.las again \(the same file or URL\) to restore it\. survey-clip\.las was a copy of a clip of survey\.copc\.laz held only in memory\./);
  });

  it('says nothing of the kind for a scan opened from a file', async () => {
    const text = await notice(doc());
    expect(text).toContain('Open survey-clip.las again');
    expect(text).not.toContain('memory');
  });
});

describe('closing or replacing an unsaved copy', () => {
  const work = (over: Partial<DiscardableWork>): DiscardableWork => ({ measurements: 0, annotations: 0, views: 0, classEdits: false, results: 0, ...over });
  const LINE = 'survey-clip.las exists only in memory, and the session file holds no points. Use Save copy or export the scan to keep them.';

  it('says that the points are not kept, beside the work that is lost', async () => {
    const asked: ConfirmOptions[] = [];
    const confirm = async (o: ConfirmOptions) => { asked.push(o); return 'cancel' as const; };
    await createCloseScanGuard({ work: () => work({ measurements: 1, memoryCopy: 'survey-clip.las' }), close: vi.fn(), confirm })();
    await requestReplace({ kind: 'scan', name: 'other.copc.laz' }, { work: () => work({ classEdits: true, memoryCopy: 'survey-clip.las' }), confirm });
    expect(asked.map((o) => o.message.split('\n').at(-1))).toEqual([LINE, LINE]);
  });

  it('asks nothing for a copy with no work on it, and an import leaves the copy open', async () => {
    const confirm = vi.fn(async () => 'cancel' as const);
    const close = vi.fn();
    expect(await createCloseScanGuard({ work: () => work({ memoryCopy: 'survey-clip.las' }), close, confirm })()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    const asked: ConfirmOptions[] = [];
    await requestReplace({ kind: 'import', name: 'a.olvsession' }, { work: () => work({ measurements: 1, memoryCopy: 'survey-clip.las' }), confirm: async (o) => { asked.push(o); return 'cancel'; } });
    expect(asked[0]!.message).not.toContain('memory');
  });
});

describe('an export of an unsaved copy', () => {
  const open = (points = 100, declaredPointCount = 100) => {
    const cloud = { pointCount: points, declaredPointCount };
    const file = new File(['x'], 'survey-clip.las');
    rememberMemoryCopy(file, 'survey.copc.laz', []);
    rememberCloudFile(cloud, file);
    return { cloud, viewer: { clouds: () => ['a'], getCloud: () => cloud } };
  };

  it('with all its points ends the notice that they are only in memory; the session still says how to make the file', () => {
    const { cloud, viewer } = open();
    const told = vi.fn();
    const stop = onMemoryCopySaved(told);
    noteMemoryCopyExport(cloud, 99);
    expect(openUnsavedCopy(viewer)).toBe('survey-clip.las');
    expect(told).not.toHaveBeenCalled();
    noteMemoryCopyExport(cloud, 100);
    noteMemoryCopyExport(cloud, 100);
    stop();
    expect(told).toHaveBeenCalledTimes(1);
    expect(openUnsavedCopy(viewer)).toBeNull();
    expect(memoryCopyOf(cloud)).toEqual({ of: 'survey.copc.laz', saved: false, exported: true });
    expect(unsavedCopyField(cloud)).toEqual({ unsavedCopyOf: 'survey.copc.laz' });
  });

  it('of a copy loaded in part does not count, and neither does one of another scan', () => {
    const { cloud, viewer } = open(50, 100);
    noteMemoryCopyExport(cloud, 50);
    expect(openUnsavedCopy(viewer)).toBe('survey-clip.las');
    noteMemoryCopyExport({ pointCount: 1 }, 1);
    noteMemoryCopyExport(null, 1);
    expect(openUnsavedCopy(viewer)).toBe('survey-clip.las');
  });
});

describe('replacing the stream beside an open copy', () => {
  it('does not say that the copy is lost, because loaded layers stay open', async () => {
    const { staticWorkScope } = await import('../src/app/heavyReplace');
    const viewer = { measure: { getMeasurements: () => [] }, annotate: { getAnnotations: () => [] } };
    const work = { measurements: 0, annotations: 0, views: 0, classEdits: false };
    const scope = staticWorkScope(viewer as never, ['a']);
    expect(scope({ ...work, memoryCopy: 'survey-clip.las' } as never).memoryCopy).toBeNull();
    expect(scope(work as never)).toEqual(work);
  });
});
