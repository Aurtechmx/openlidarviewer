/**
 * Length caps on the text fields a session file carries. A session is untrusted
 * input: an identifier, a name or a title past its cap refuses the file with a
 * message that names the limit, and nothing is cut. A note is not capped here,
 * because the app keeps a note of any length that a session already holds.
 */
import { describe, it, expect } from 'vitest';
import { parseSession, serializeSession, SESSION_VERSION } from '../src/io/session';
import {
  MAX_ANNOTATION_TITLE_CHARS,
  MAX_SESSION_ID_CHARS,
  MAX_SESSION_NAME_CHARS,
  textWithinCap,
} from '../src/io/sessionTextCaps';
import { MAX_NOTE_CHARS } from '../src/ui/annotationNoteLength';

const baseDoc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  app: 'OpenLiDARViewer',
  kind: 'measurement-session',
  version: SESSION_VERSION,
  upAxis: 'z',
  origin: [0, 0, 0],
  unitSystem: 'metric',
  views: [],
  measurements: [],
  annotations: [],
  ...over,
});
const annotation = (over: Record<string, unknown>): Record<string, unknown> =>
  baseDoc({ annotations: [{ id: 'a', title: 'Crack', localPosition: { x: 0, y: 0, z: 0 }, ...over }] });
const open = (doc: Record<string, unknown>) => parseSession(JSON.stringify(doc));

describe('textWithinCap', () => {
  it('returns text at the cap unchanged', () => {
    const s = 'x'.repeat(8);
    expect(textWithinCap(s, 8, 'a name')).toBe(s);
  });

  it('refuses text past the cap and names both lengths', () => {
    expect(() => textWithinCap('x'.repeat(1200), 256, 'an annotation id')).toThrow(
      'Session holds an annotation id of 1,200 characters, above the 256 this viewer will load. '
        + 'None of the file is loaded.',
    );
  });
});

describe('session text caps', () => {
  it.each([
    ['software', MAX_SESSION_ID_CHARS, /program version/],
    ['layerId', MAX_SESSION_ID_CHARS, /layer id/],
    ['layerName', MAX_SESSION_NAME_CHARS, /layer name/],
  ])('refuses a session whose %s is past its cap, and opens one at the cap', (field, cap, message) => {
    const atCap = 'n'.repeat(cap);
    expect((open(baseDoc({ [field]: atCap })) as unknown as Record<string, unknown>)[field]).toBe(atCap);
    expect(() => open(baseDoc({ [field]: `${atCap}n` }))).toThrow(message);
    expect(() => open(baseDoc({ [field]: `${atCap}n` }))).toThrow(/None of the file is loaded/);
  });

  it.each([
    ['id', MAX_SESSION_ID_CHARS, /annotation id/],
    ['linkedMeasurementId', MAX_SESSION_ID_CHARS, /measurement id on an annotation/],
    ['layerId', MAX_SESSION_NAME_CHARS, /layer name on an annotation/],
    ['crs', MAX_SESSION_NAME_CHARS, /coordinate system name on an annotation/],
    ['title', MAX_ANNOTATION_TITLE_CHARS, /annotation title/],
  ])('refuses a session whose annotation %s is past its cap, and opens one at the cap', (field, cap, message) => {
    const atCap = 't'.repeat(cap);
    expect((open(annotation({ [field]: atCap })).annotations[0] as unknown as Record<string, unknown>)[field]).toBe(atCap);
    expect(() => open(annotation({ [field]: `${atCap}t` }))).toThrow(message);
  });

  it('opens nothing from a refused file: the over-long title is not cut to fit', () => {
    const doc = annotation({ title: 'T'.repeat(MAX_ANNOTATION_TITLE_CHARS + 1) });
    expect(() => open(doc)).toThrow(/513 characters, above the 512/);
  });

  it('still ignores a field that is not text', () => {
    const s = open(baseDoc({ software: 7, layerName: ['x'], annotations: [{ id: 9, title: null, localPosition: { x: 0, y: 0, z: 0 } }] }));
    expect(s.software).toBeUndefined();
    expect(s.layerName).toBeUndefined();
    expect(s.annotations[0]!.title).toBe('Annotation');
    expect(s.annotations[0]!.id.length).toBeGreaterThan(0);
  });

  it('holds the title cap above what the annotation editor lets a person type', () => {
    expect(MAX_ANNOTATION_TITLE_CHARS).toBeGreaterThanOrEqual(120);
  });

  it('keeps the longest note the editor saves through Save, Open, Save', () => {
    const note = '測'.repeat(MAX_NOTE_CHARS);
    const once = open(annotation({ note }));
    const twice = parseSession(serializeSession({ ...once }));
    expect(twice.annotations[0]!.note).toBe(note);
  });

  it('still opens a note longer than the editor saves, whole', () => {
    const note = 'n'.repeat(MAX_NOTE_CHARS + 10);
    expect(open(annotation({ note })).annotations[0]!.note).toBe(note);
  });
});
