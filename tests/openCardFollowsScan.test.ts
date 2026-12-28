/**
 * openCardFollowsScan.test.ts: the card of a new note is open while the scan
 * its point was picked on is read again at another density, or while its file
 * opens again. What these tests would catch:
 *
 *  - A card whose Save is refused, because the copy took the place of the layer
 *    it was picked on.
 *  - A card that closes, and its text with it, because the file of its scan
 *    opened again.
 *  - A note, or the camera view saved with it, at another survey place when the
 *    scan that takes the place is drawn from another origin.
 *  - A card on another scan that is closed or moved with that scan.
 *  - A card whose text is lost with nothing said.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { FakeEl } from './support/measurePanelDom';
import { add, BYTES, fileBytes, NAME, OTHER, quota, SECOND, sessionFile, settled, sub, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';
import { spot, streamedOpens, workScene, type WorkScene } from './support/workScene';

useSessionScenes();
afterEach(() => { vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [399100, 5199100, 12] };
/** Places on other.las, on third.las and on big.las, which is streamed. */
const ON_OTHER: V3 = [399010, 5199020, 13];
const ON_THIRD: V3 = [399110, 5199120, 14];
const ON_BIG: V3 = [400110, 5200120, 60];

/** The origin of the copy, from that of the layer. A layer with no coordinate system is drawn from its own origin. */
const ORIGINS: Record<string, { crs: StaticLayer['crs']; by: V3 }> = {
  'from the same origin': { crs: 'none', by: [0, 0, 0] },
  'from another origin': { crs: 'none', by: [3, -2, 1] },
  'from another origin in the shared frame': { crs: 'shared', by: [-4, 5, 0] },
};
/** The notes in the scene, by title: the scan `on` each is on, and its survey position there. */
const notesOn = (s: WorkScene, on: string): Record<string, string> => {
  const from = s.originOf(on);
  return Object.fromEntries(s.annotate.getAnnotations().map((n) => [n.title, spot(s.nameOf(on), add([n.localPosition.x, n.localPosition.y, n.localPosition.z], from))]));
};
const CASES = Object.keys(ORIGINS).flatMap((copy) => ['beside another layer', 'alone'].map((where) => [copy, where] as const));

describe('the card of a new note while its layer is read again', () => {
  it.each(CASES)('the copy is drawn %s, %s: the card stays open and Save makes the note on the copy', async (drawn, where) => {
    const { crs, by } = ORIGINS[drawn]!;
    const s = await workScene([{ ...OTHER, crs }, ...(where === 'alone' ? [] : [{ ...THIRD, crs }])]);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    const copy = await s.a.reload(OTHER.id, undefined, by);
    expect([s.cardOpen(), s.annotate.hasUnsavedEdit, s.work()]).toEqual([true, true, {}]);
    s.saveCard();
    expect([s.cardOpen(), notesOn(s, copy), s.work()]).toEqual([false, { Typed: spot('other.las', ON_OTHER) }, { Typed: where === 'alone' ? 'no scan' : 'other.las' }]);
    expect(s.said()).toEqual([]);
  });

  it.each(CASES)('the copy is drawn %s, %s, with a saved note on the layer: both are where they were', async (drawn, where) => {
    const { crs, by } = ORIGINS[drawn]!;
    const s = await workScene([{ ...OTHER, crs }, ...(where === 'alone' ? [] : [{ ...THIRD, crs }])]);
    s.note(OTHER.id, add(ON_OTHER, [5, 5, 0]), 'Saved');
    s.card(OTHER.id, ON_OTHER, 'Typed');
    const copy = await s.a.reload(OTHER.id, undefined, by);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect(notesOn(s, copy)).toEqual({ Saved: spot('other.las', add(ON_OTHER, [5, 5, 0])), Typed: spot('other.las', ON_OTHER) });
  });

  it.each(CASES)('the copy is drawn %s, %s: the camera view saved with the note looks at the same place', async (drawn, where) => {
    const { crs, by } = ORIGINS[drawn]!;
    const s = await workScene([{ ...OTHER, crs }, ...(where === 'alone' ? [] : [{ ...THIRD, crs }])]);
    const [x, y, z] = sub(ON_OTHER, s.originOf(OTHER.id));
    const cloud = s.a.clouds.get(OTHER.id)!;
    s.annotate.beginDraft({ x, y, z }, 0, 0, { position: [x + 20, y + 30, z + 40], target: [x, y, z] }, { worldPosition: { x: ON_OTHER[0], y: ON_OTHER[1], z: ON_OTHER[2] }, layerId: cloud.name, pickedCloud: cloud });
    const copy = await s.a.reload(OTHER.id, undefined, by);
    s.saveCard();
    const [note] = s.annotate.getAnnotations();
    const from = s.originOf(copy);
    expect([note?.cameraState?.target, note?.cameraState?.position].map((p) => p && add(p, from))).toEqual([ON_OTHER, add(ON_OTHER, [20, 30, 40])]);
  });

  it.each(Object.keys(ORIGINS))('the copy is drawn %s: a card picked on the copy before it takes the place of the layer stays where it is', async (drawn) => {
    const { crs, by } = ORIGINS[drawn]!;
    const s = await workScene([{ ...OTHER, crs }, { ...THIRD, crs }]);
    s.note(OTHER.id, add(ON_OTHER, [5, 5, 0]), 'Saved');
    const copy = await s.a.reload(OTHER.id, (c) => { s.card(c, ON_OTHER, 'Typed'); }, by);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect(notesOn(s, copy)).toEqual({ Saved: spot('other.las', add(ON_OTHER, [5, 5, 0])), Typed: spot('other.las', ON_OTHER) });
  });

  it('the copy goes to another place when its coordinate system is picked: the card goes with it', async () => {
    const s = await workScene([{ ...OTHER, crs: 'none' }, { ...THIRD, crs: 'flat' }]);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    const copy = await s.a.reload(OTHER.id, undefined, [3, -2, 1]);
    expect(s.cardOpen()).toBe(true);
    s.a.deps.scans.setActive(copy);
    s.a.pickCrs(32633);
    if (s.cardOpen()) s.saveCard();
    expect([notesOn(s, copy), s.work()]).toEqual([{ Typed: spot('other.las', ON_OTHER) }, { Typed: 'other.las' }]);
  });

  it('a card picked while the layer was open alone goes on when another layer has opened since', async () => {
    const s = await workScene([{ ...OTHER, crs: 'none' }]);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    await s.a.openStatic({ ...THIRD, crs: 'none' });
    const copy = await s.a.reload(OTHER.id, undefined, [3, -2, 1]);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect([notesOn(s, copy), s.work()]).toEqual([{ Typed: spot('other.las', ON_OTHER) }, { Typed: 'other.las' }]);
  });

  it('a card on another layer stays open and on its layer', async () => {
    const s = await workScene([{ ...OTHER, crs: 'none' }, { ...THIRD, crs: 'none' }]);
    s.card(THIRD.id, ON_THIRD, 'Typed');
    await s.a.reload(OTHER.id, undefined, [3, -2, 1]);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect([notesOn(s, THIRD.id), s.work()]).toEqual([{ Typed: spot('third.las', ON_THIRD) }, { Typed: 'third.las' }]);
  });
});

/** What an open of big.las ends with: the streamed file, or a sample of it as a loaded layer. */
const ENDS = { 'the streamed file': () => undefined, 'a sample': quota };
type End = keyof typeof ENDS;
/** The scan on screen that a click on the file of big.las lands on. */
const bigIn = (s: WorkScene): string => (s.a.viewer.streamingCloud ? 'stream' : s.a.viewer.clouds().at(-1)!);
const AGAIN = ['beside another layer', 'beside a sample of the file', 'alone'].flatMap((where) => (Object.keys(ENDS) as End[]).map((end) => [where, end] as const));
/** big.las streamed, with nothing said yet. */
async function streamed(where: string): Promise<WorkScene> {
  const s = await workScene(where === 'beside another layer' ? [OTHER] : []);
  if (where === 'beside a sample of the file') await s.a.open(quota);
  await s.a.open(() => {});
  s.said();
  return s;
}

describe('the card of a new note when the file of its scan opens again', () => {
  it.each(AGAIN)('%s, the open ends with %s: the card stays open and Save makes the note on the scan that is open', async (where, end) => {
    const s = await streamed(where);
    await s.a.open(() => { s.card('stream', ON_BIG, 'Typed'); return ENDS[end](); });
    expect([s.cardOpen(), s.annotate.hasUnsavedEdit, s.work()]).toEqual([true, true, {}]);
    s.saveCard();
    expect([s.cardOpen(), notesOn(s, bigIn(s)), s.work()]).toEqual([false, { Typed: spot('big.las', ON_BIG) }, { Typed: where === 'alone' ? 'no scan' : 'big.las' }]);
  });

  it.each(Object.keys(ENDS) as End[])('beside another layer, the open ends with %s, with a note saved on the scan meanwhile: both are where they were', async (end) => {
    const s = await streamed('beside another layer');
    await s.a.open(() => { s.note('stream', add(ON_BIG, [5, 5, 0]), 'Saved'); s.card('stream', ON_BIG, 'Typed'); return ENDS[end](); });
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect([notesOn(s, bigIn(s)), s.work()]).toEqual([{ Saved: spot('big.las', add(ON_BIG, [5, 5, 0])), Typed: spot('big.las', ON_BIG) }, { Saved: 'big.las', Typed: 'big.las' }]);
  });

  it.each(Object.keys(ORIGINS))('a layer that was removed opens again at another density, %s: the card goes on', async (drawn) => {
    const { crs, by } = ORIGINS[drawn]!;
    const s = await workScene([{ ...OTHER, crs }, { ...THIRD, crs }]);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    s.a.removeStatic(OTHER.id);
    await s.a.openStatic({ ...OTHER, id: 's1b', crs, dense: true, origin: add(OTHER.origin, by), bytes: fileBytes(OTHER) });
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect([notesOn(s, 's1b'), s.work()]).toEqual([{ Typed: spot('other.las', ON_OTHER) }, { Typed: 'other.las' }]);
  });
});

/** The scan the point was picked on is closed: what the annotation tool says when its card is saved. */
const NOT_SAVED = 'The scan this point was picked on was closed, so the annotation was not saved';
const hint = (s: WorkScene): string => (s.annotate.hint as unknown as FakeEl).textContent;
/** Save the open card. Returns whether it was open with its text, what is in the scene then, and what the tool says. */
function savedCard(s: WorkScene): readonly [boolean, string[], string] {
  const open = s.cardOpen() && s.annotate.hasUnsavedEdit;
  if (open) s.saveCard();
  return [open, Object.keys(s.work()), hint(s).replace(/^Annotate\s*/, '')];
}

describe('a card with text in it on a layer that was removed', () => {
  const LOW: StaticLayer = { id: 's0', name: 'low.las', origin: [398000, 5190000, 2] };
  const MOVES: Record<string, (s: WorkScene) => unknown> = {
    'a coordinate system is picked for a layer with a note': (s) => { s.a.deps.scans.setActive(OTHER.id); s.a.pickCrs(32633); },
    'a layer with a note is read again and drawn from another origin': (s) => s.a.reload(OTHER.id, undefined, [3, -2, 1]),
  };
  it.each(Object.keys(MOVES))('stays open when %s, and Save says why the note is not saved', async (what) => {
    const s = await workScene([{ ...OTHER, crs: 'none' }, { ...THIRD, crs: 'none' }, { ...LOW, crs: 'flat' }]);
    s.note(OTHER.id, ON_OTHER, 'Saved');
    s.card(THIRD.id, ON_THIRD, 'Typed');
    s.a.removeStatic(THIRD.id);
    await MOVES[what]!(s);
    expect(savedCard(s)).toEqual([true, ['Saved'], NOT_SAVED]);
  });

  it('stays open when the last loaded layer is removed and a streamed scan stays', async () => {
    const s = await workScene([OTHER, THIRD]);
    await s.a.open(() => {});
    s.note(THIRD.id, add(ON_THIRD, [5, 5, 0]), 'Saved');
    s.card(THIRD.id, ON_THIRD, 'Typed');
    s.a.removeStatic(THIRD.id);
    s.a.removeStatic(OTHER.id);
    expect([savedCard(s), Object.keys(s.held())]).toEqual([[true, [], NOT_SAVED], ['Saved']]);
  });

  it.each(['a sample', 'a cancel'])('stays open when the preview of a large file, with a note on it, ends with %s', async (end) => {
    const s = await workScene([OTHER, THIRD]);
    await s.a.open(() => {
      s.note('stream', ON_BIG, 'Saved');
      s.card(THIRD.id, ON_THIRD, 'Typed');
      s.a.removeStatic(THIRD.id);
      if (end === 'a cancel') { s.a.cancel(); return undefined; }
      return quota();
    });
    expect([savedCard(s), Object.keys(s.held())]).toEqual(end === 'a cancel' ? [[true, [], NOT_SAVED], ['Saved']] : [[true, ['Saved'], NOT_SAVED], []]);
  });
});

describe('a card on a loaded layer while the preview of a large file goes', () => {
  it('opened while a sample is read, it stays open when the notes of the preview come back', async () => {
    let read = (): void => {};
    const s = await workScene([OTHER], { duringSample: () => { read(); } });
    read = () => { s.card(OTHER.id, ON_OTHER, 'Typed'); };
    await s.a.open(() => { s.note('stream', ON_BIG, 'Saved'); return quota(); });
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect(s.work()).toEqual({ Saved: 'big.las', Typed: 'other.las' });
  });
});

describe('the card of an annotation that the replace question named', () => {
  /** What is said of text typed into the card since the question. */
  const CARD_LOST = 'The open annotation card was on the replaced scan, so it was not saved. Pin the note again.';
  /** Open the card of a saved note and write another title. */
  const edit = (s: WorkScene, id: string): void => {
    s.annotate.beginEdit(id, 0, 0);
    const title = (s.annotate.editorElement as unknown as FakeEl).querySelectorAll('.olv-anno-editor-title')[0]!;
    title.value = 'Changed';
    title.dispatchEvent({ type: 'input' });
  };
  const NEXT = { 'another file': [SECOND, 'second.las'], 'the same file': [BYTES, NAME] } as const;
  const WAYS = ['beside another layer', 'alone'].flatMap((where) => (Object.keys(NEXT) as (keyof typeof NEXT)[]).flatMap((next) => (Object.keys(ENDS) as End[]).map((end) => [next, where, end] as const)));

  it.each(WAYS)('is filled in while %s opens %s, which ends with %s: the user is told that it was not saved', async (next, where, end) => {
    const s = await streamed(where);
    const id = s.note('stream', ON_BIG, 'Named'), [bytes, file] = NEXT[next];
    await s.a.open(() => { edit(s, id); return ENDS[end](); }, bytes, file);
    expect([s.asked.length, s.cardOpen(), s.work()]).toEqual([1, false, {}]);
    expect(s.said().at(-1)).toContain(CARD_LOST);
  });

  it.each(['copc', 'ept', 'tileset'] as const)('is filled in while a %s opens in its place: the user is told that it was not saved', async (kind) => {
    const s = await workScene([OTHER]);
    const id = s.note(OTHER.id, ON_OTHER, 'Named'), open = streamedOpens(s)[kind];
    const viewer = s.a.viewer as unknown as { attachStreamingCloud(...x: unknown[]): Promise<unknown> };
    const attach = viewer.attachStreamingCloud.bind(viewer);
    viewer.attachStreamingCloud = async (...x) => { edit(s, id); return attach(...x); };
    await open();
    expect([s.asked.length, s.cardOpen(), s.work()]).toEqual([1, false, {}]);
    expect(s.said().at(-1)).toContain(CARD_LOST);
  });

  it.each(['beside another layer', 'alone'])('%s, with text in it that the question named: no more is said of it', async (where) => {
    const s = await streamed(where);
    edit(s, s.note('stream', ON_BIG, 'Named'));
    await s.a.open(() => {}, SECOND, 'second.las');
    expect([s.asked[0], s.cardOpen(), s.work()]).toEqual([expect.stringContaining('an unsaved annotation edit'), false, {}]);
    expect(s.said().join(' ')).not.toContain('annotation card');
  });
});

describe('a session file with the same work as the scene is imported', () => {
  const setUp = async (choice: 'confirm' | 'cancel', saved: boolean) => {
    const s = await workScene([OTHER], { choice });
    if (saved) s.note(OTHER.id, add(ON_OTHER, [5, 5, 0]), 'Saved');
    const file = sessionFile(s.a.save(true));
    return { s, load: async () => { await s.a.deps.importSession(file, {}); await settled(); } };
  };

  it.each([['with a note', true], ['with no work', false]] as const)('%s, while a new note is filled in: the question names it, and Cancel keeps the card', async (_what, saved) => {
    const { s, load } = await setUp('cancel', saved);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    await load();
    expect(s.asked).toEqual([expect.stringContaining('an unsaved annotation edit')]);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect(Object.keys(notesOn(s, OTHER.id)).sort()).toEqual(saved ? ['Saved', 'Typed'] : ['Typed']);
  });

  it('with Replace the card closes', async () => {
    const { s, load } = await setUp('confirm', true);
    s.card(OTHER.id, ON_OTHER, 'Typed');
    await load();
    expect([s.asked.length, s.cardOpen(), Object.keys(notesOn(s, OTHER.id))]).toEqual([1, false, ['Saved']]);
  });
});
