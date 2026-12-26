/**
 * viewDisplayRecord.test.ts: the record of what a view leaves clear and of its
 * layer colours, as a session file stores it. A malformed record is reported
 * and the rest of the session opens.
 */
import { describe, expect, it } from 'vitest';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import type { ViewDisplay } from '../src/io/viewDisplay';
import { pageHolds } from '../src/app/recovery/recoveryJournal';
import { planPackageViews } from '../src/review/packageViews';
import { unmatchedColourNote, waitingColourNote } from '../src/app/viewLayerMatch';

const source = (layerId: string, sourceName: string) => ({ layerId, sourceFingerprint: `${sourceName}|1000`, sourceName, sourceOrigin: [1, 2, 3] as [number, number, number], upAxis: 'z' as const });
const DISPLAY: ViewDisplay = {
  revision: 1,
  cleared: ['classes', 'clip'],
  layers: [{ source: source('layer_a', 'a.las'), colorMode: 'rgb' }, { source: source('layer_b', 'b.las'), colorMode: 'classification' }],
};
const camera = { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
const doc = (display?: unknown, view: Record<string, unknown> = {}): string => serializeSession({
  upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', measurements: [], annotations: [], camera, colorMode: 'rgb',
  views: [{ name: 'North', camera, colorMode: 'rgb', ...view, ...(display ? { display: display as ViewDisplay } : {}) }],
});
/** The file with `raw` as the stored record of its one view and of the session. */
const withRaw = (raw: unknown, fields: Record<string, unknown> = {}): InspectionSession => {
  const d = JSON.parse(doc()) as { views: Record<string, unknown>[] } & Record<string, unknown>;
  Object.assign(d.views[0]!, fields, { display: raw });
  Object.assign(d, fields, { display: raw });
  return parseSession(JSON.stringify(d));
};

describe('the display record of a view', () => {
  it('round-trips', () => {
    const s = parseSession(doc(DISPLAY));
    expect(s.views[0]!.display).toEqual(DISPLAY);
    expect(s.loadNotes).toBeUndefined();
    expect(withRaw(DISPLAY).display).toEqual(DISPLAY);
  });

  it('is absent from a view and a session that have none', () => {
    expect(doc()).not.toContain('display');
    const s = parseSession(doc());
    expect(s.views[0]).not.toHaveProperty('display');
    expect(s).not.toHaveProperty('display');
    expect(s.loadNotes).toBeUndefined();
  });

  const many = Array.from({ length: 513 }, (_, i) => ({ source: source(`l${i}`, 'a.las'), colorMode: 'rgb' }));
  it.each<[string, unknown, Record<string, unknown>?]>([
    ['a string', 'clear'],
    ['another revision', { ...DISPLAY, revision: 2 }],
    ['no list of clear parts', { revision: 1 }],
    ['an unknown clear part', { revision: 1, cleared: ['fog'] }],
    ['a clear part twice', { revision: 1, cleared: ['clip', 'clip'] }],
    ['an unknown colour mode', { revision: 1, cleared: [], layers: [{ source: source('a', 'a.las'), colorMode: 'plaid' }] }],
    ['a layer with no source', { revision: 1, cleared: [], layers: [{ colorMode: 'rgb' }] }],
    ['a layer twice', { revision: 1, cleared: [], layers: [DISPLAY.layers![0], DISPLAY.layers![0]] }],
    ['no layers in its list', { revision: 1, cleared: [], layers: [] }],
    ['more layers than a session may have', { revision: 1, cleared: [], layers: many }],
    ['a name past the length cap', { revision: 1, cleared: [], layers: [{ source: source('a', 'n'.repeat(5000)), colorMode: 'rgb' }] }],
    ['clear classes beside a hidden class', { revision: 1, cleared: ['classes'] }, { classFilter: [2] }],
    ['a clear clip beside a clip box that cannot be read', { revision: 1, cleared: ['clip'] }, { clip: { box: 'x' } }],
    ['a clear window beside a window that cannot be read', { revision: 1, cleared: ['elevation'] }, { pointFilters: { elevation: 'x' } }],
  ])('is left out and reported with %s, and the rest opens', (_what, raw, fields) => {
    const s = withRaw(raw, fields);
    expect(s.views).toHaveLength(1);
    expect(s.views[0]).toMatchObject({ name: 'North', colorMode: 'rgb' });
    expect(s.views[0]).not.toHaveProperty('display');
    expect(s).not.toHaveProperty('display');
    expect(s.loadNotes).toEqual([
      'The layer colours and cleared filters of the saved view “North” were left out: the file’s record of them cannot be read.',
      'The layer colours and cleared filters of the session were left out: the file’s record of them cannot be read.',
    ]);
  });

  it('is not written when it contradicts the view', () => {
    const s = parseSession(doc({ revision: 1, cleared: ['classes'] }, { classFilter: [2] }));
    expect(s.views[0]!.classFilter).toEqual([2]);
    expect(s.views[0]).not.toHaveProperty('display');
  });

  it('goes into a packaged view made from the display on screen', () => {
    const s = { ...parseSession(doc()), display: DISPLAY, annotations: [{ id: 'f', title: 'Crack' }] } as unknown as InspectionSession;
    const plan = planPackageViews(s, [{ id: 'f', choice: { kind: 'snapshot' } }], ['s1']);
    expect(plan.session.views[0]!.display).toEqual(DISPLAY);
    // The package writes the planned views into the saved session as they are.
    const packaged = JSON.stringify({ ...JSON.parse(doc()) as object, views: plan.session.views });
    expect(parseSession(packaged).views[0]!.display).toEqual(DISPLAY);
    const none = planPackageViews({ ...s, display: undefined }, [{ id: 'f', choice: { kind: 'snapshot' } }], ['s1']);
    expect(none.session.views[0]).not.toHaveProperty('display');
  });

  it('of a recovery copy is held by the page under other layer ids, and not under other colours', () => {
    const renamed = { ...DISPLAY, layers: DISPLAY.layers!.map((l) => ({ ...l, source: { ...l.source, layerId: `${l.source.layerId}2` } })) };
    const other = { ...DISPLAY, layers: DISPLAY.layers!.map((l) => ({ ...l, colorMode: 'elevation' as const })) };
    expect(pageHolds(doc(renamed), doc(DISPLAY), parseSession)).toBe(true);
    expect(pageHolds(doc(other), doc(DISPLAY), parseSession)).toBe(false);
  });
});

describe('the message naming layers whose colour waits for their scan', () => {
  it('names one, two, and the first eight of many', () => {
    expect(waitingColourNote(['a.las'])).toBe('The colour mode of “a.las” is applied when that scan opens.');
    expect(waitingColourNote(['a.las', 'b.las', 'a.las'])).toBe('The colour modes of “a.las” and “b.las” are applied when those scans open.');
    expect(waitingColourNote(Array.from({ length: 40 }, (_, i) => `tile-${i}.las`))).toContain('“tile-7.las” and 32 more are applied');
  });
});

describe('the message naming layers whose colour was not restored', () => {
  it('names each of a few', () => {
    expect(unmatchedColourNote(['a.las', 'b.las', 'a.las'])).toBe('The colour mode of “a.las” and “b.las” was not restored: no single open scan matches them.');
  });

  it('names the first eight of many and counts the rest', () => {
    const note = unmatchedColourNote(Array.from({ length: 40 }, (_, i) => `tile-${i}.las`));
    expect(note).toContain('“tile-7.las” and 32 more was not restored');
    expect(note).not.toContain('tile-8.las');
  });
});
