/**
 * The Extra Bytes section of the Inspect card: it says that the record is being
 * read, then lists the fields or the reason, only for the point still shown.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { makePointInfo, pointInfoCopyText, pointInfoJson } from '../src/render/pointInfo';
import { FIELD_ROWS_SHOWN } from '../src/render/pointFieldRows';
import type { PointField, PointFieldsAnswer, PointFieldsRequest } from '../src/io/lasScalarFields';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => { installFakeDom({ ns: true }); });

const info = (index: number) => makePointInfo({
  layer: 'a.las', index, local: [1, 2, 3], origin: [0, 0, 0], distance: 5, intensity: null, classification: null, rgb: null,
});
const field = (label: string, value: string, over: Partial<PointField> = {}): PointField => ({ label, value, description: null, validity: false, ...over });
const answer = (...fields: PointField[]): PointFieldsAnswer => ({ fields, skipped: 0, reservedAt: null });

function tool(): InspectTool {
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const t = new InspectTool(camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: vi.fn() });
  t.setActive(true);
  return t;
}
const at = new THREE.Vector3(0, 0, -5);
const text = (t: InspectTool): string => (t.card as unknown as FakeEl).textContent;

/** A request answered by hand. */
function pending(held = (): boolean => true) {
  let give!: (a: PointFieldsAnswer) => void;
  let fail!: (e: unknown) => void;
  let signal!: AbortSignal;
  const read = vi.fn((s: AbortSignal) => { signal = s; return new Promise<PointFieldsAnswer>((res, rej) => { give = res; fail = rej; }); });
  const settle = async (f: () => void): Promise<void> => { f(); await new Promise((r) => setTimeout(r, 0)); };
  return { request: { held, read } as PointFieldsRequest, read, signal: () => signal, give: (a: PointFieldsAnswer) => settle(() => give(a)), fail: (e: unknown) => settle(() => fail(e)) };
}

describe('the Extra Bytes section', () => {
  it('says the record is being read, then lists the fields', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    expect(text(t)).toContain('Reading');
    await p.give(answer(field('amplitude', '12.34', { description: 'echo amplitude [dB]' }), field('rgb_valid', '1', { validity: true })));
    expect(text(t)).not.toContain('Reading');
    expect(text(t)).toContain('amplitude 12.34 Producer\'s text: echo amplitude [dB]');
    expect(text(t)).toContain('rgb_valid (validity field) 1 Unit not stated');
  });

  it('has no section and reads nothing for a point without a request', () => {
    const t = tool();
    t.showPoint(info(1), at);
    expect(text(t)).not.toContain('Extra Bytes');
  });

  it('shows the reason, also when the read fails', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await p.give({ reason: 'Not read: the source file is not held.' });
    expect(text(t)).toContain('Not read: the source file is not held.');
    const q = pending();
    t.showPoint(info(2), at, false, q.request);
    await q.fail(new Error('chunk'));
    expect(text(t)).toContain('Not read: the stored record could not be read.');
  });

  it('drops the answer of an earlier pick and cancels its read', async () => {
    const t = tool();
    const a = pending();
    const b = pending();
    t.showPoint(info(1), at, false, a.request);
    t.showPoint(info(2), at, false, b.request);
    expect(a.signal().aborted).toBe(true);
    await b.give(answer(field('f', 'second')));
    await a.give(answer(field('f', 'first')));
    expect(text(t)).toContain('second');
    expect(text(t)).not.toContain('first');
  });

  it('cancels the read when the tool closes, the frame changes or the tool is disposed', () => {
    for (const end of [
      (t: InspectTool) => t.setActive(false),
      (t: InspectTool) => t.setCoordinateContext({ origin: [9, 9, 9] }),
      (t: InspectTool) => t.dispose(),
    ]) {
      const t = tool();
      const p = pending();
      t.showPoint(info(1), at, false, p.request);
      end(t);
      expect(p.signal().aborted).toBe(true);
    }
  });

  it('keeps reading after a click that misses the cloud', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    t.showPoint(null, null);
    expect(p.signal().aborted).toBe(false);
    await p.give(answer(field('f', 'kept')));
    expect(text(t)).toContain('kept');
  });

  it('shows no value when the scan of the pick is closed', async () => {
    const t = tool();
    let open = true;
    const p = pending(() => open);
    t.showPoint(info(1), at, false, p.request);
    open = false;
    await p.give(answer(field('f', '55.5')));
    expect(text(t)).not.toContain('55.5');
    expect(text(t)).toContain('Not shown: the scan of this point is closed.');
  });

  it('keeps the rows when the same frame is sent again', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await p.give(answer(field('f', '7.5')));
    t.setCoordinateContext({});
    expect(text(t)).toContain('7.5');
    expect(p.read).toHaveBeenCalledTimes(1);
  });

  it('limits the rows and says how many are left out', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await p.give(answer(...Array.from({ length: FIELD_ROWS_SHOWN + 3 }, (_, i) => field(`n${i}`, `v${i}`))));
    expect(text(t)).toContain(`v${FIELD_ROWS_SHOWN - 1}`);
    expect(text(t)).not.toContain(`v${FIELD_ROWS_SHOWN} `);
    expect(text(t)).toContain('3 more fields are not listed. Copy has them all.');
  });

  it('counts the fields it cannot list as one value', async () => {
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await p.give({ fields: [], skipped: 2, reservedAt: 4 });
    expect(text(t)).toContain('2 fields are not listed: not a single value of a known type.');
    expect(text(t)).toContain('Fields from field 4 on are not listed: field 4 has a reserved type.');
  });
});

describe('Copy on the card', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('says that the record is still being read, then carries the fields', async () => {
    const written: string[] = [];
    vi.stubGlobal('window', { setTimeout: () => 0 });
    vi.stubGlobal('navigator', { clipboard: { writeText: (s: string) => { written.push(s); return Promise.resolve(); } } });
    const t = tool();
    const copy = async (): Promise<void> => {
      t.copyKey({ ctrlKey: true, key: 'c', target: null, preventDefault: () => {} } as unknown as KeyboardEvent);
      await new Promise((r) => setTimeout(r, 0));
    };
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await copy();
    await p.give(answer(field('f', '7.5')));
    await copy();
    t.showPoint(info(2), at);
    await copy();
    expect(written).toHaveLength(3);
    expect(written[0]).toMatch(/\nExtra Bytes: Not copied: the stored record was still being read\.$/);
    expect(written[1]).toContain('f: 7.5 (unit not stated)');
    expect(written[2]).not.toContain('Extra Bytes');
    t.dispose();
  });
});

describe('copied text and JSON', () => {
  const read = answer(field('amplitude', '12.34', { description: 'dB' }), field('big', '9007199254740993'), field('rgb_valid', '1', { validity: true }));

  it('carry the fields that were read', () => {
    expect(pointInfoCopyText(info(1), 'Ground', undefined, read).split('\n').slice(-5)).toEqual([
      'Extra Bytes:',
      '  amplitude: 12.34 (producer\'s text: dB)',
      '  big: 9007199254740993 (unit not stated)',
      '  rgb_valid (validity field): 1 (unit not stated)',
      'Class scope: Ground',
    ]);
    expect(pointInfoJson(info(1), undefined, read).extraBytes).toEqual([
      { name: 'amplitude', value: '12.34', producerText: 'dB' }, { name: 'big', value: '9007199254740993' }, { name: 'rgb_valid', value: '1', validityField: true },
    ]);
  });

  it('say which fields are not listed, in the words of the card', async () => {
    const some: PointFieldsAnswer = { fields: [field('f', '7.5')], skipped: 1, reservedAt: 4 };
    const notes = ['  1 field is not listed: not a single value of a known type.', '  Fields from field 4 on are not listed: field 4 has a reserved type.'];
    const copied = (a: PointFieldsAnswer): string[] => pointInfoCopyText(info(1), 'Ground', undefined, a).split('\n');
    expect(copied(some).slice(-5)).toEqual(['Extra Bytes:', '  f: 7.5 (unit not stated)', ...notes, 'Class scope: Ground']);
    expect(copied({ ...some, fields: [] }).slice(-4)).toEqual(['Extra Bytes:', ...notes, 'Class scope: Ground']);
    expect(copied({ ...some, skipped: 2, reservedAt: null }).slice(-2)).toEqual(['  2 fields are not listed: not a single value of a known type.', 'Class scope: Ground']);
    const t = tool();
    const p = pending();
    t.showPoint(info(1), at, false, p.request);
    await p.give(some);
    for (const n of notes) expect(text(t)).toContain(n.trim());
    // Every field is in the copied text, so the row limit of the card is not said there.
    const many = Array.from({ length: FIELD_ROWS_SHOWN + 3 }, (_, i) => field(`n${i}`, 'v'));
    expect(copied(answer(...many)).join()).not.toContain('not listed');
    expect(copied(answer())).not.toContain('Extra Bytes:');
  });

  it('carry the reason when nothing was read', () => {
    expect(pointInfoCopyText(info(1), '', undefined, { reason: 'Not read: x.' })).toMatch(/\nExtra Bytes: Not read: x\.$/);
    expect(pointInfoJson(info(1), undefined, { reason: 'Not read: x.' })).not.toHaveProperty('extraBytes');
  });

  it('are unchanged for a point with no fields', () => {
    expect(pointInfoCopyText(info(1), 'Ground', undefined, null)).toBe(pointInfoCopyText(info(1), 'Ground'));
    expect(pointInfoJson(info(1), 'Ground', null)).toEqual(pointInfoJson(info(1), 'Ground'));
  });
});
