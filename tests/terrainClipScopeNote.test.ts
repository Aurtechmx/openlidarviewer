/**
 * terrainClipScopeNote.test.ts
 *
 * With a clip box on, a terrain run reads only the loaded points the clip
 * keeps. The Terrain page says so while a clip is on, offers the file read of
 * a keep-inside box over a lone streamed COPC scan, and marks a result stale
 * once the clip it ran under changes or goes off, so an export cannot describe
 * a region the user has since changed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { FRESHNESS_REFUSALS, FRESHNESS_STANDING, staleNoticeFor } from '../src/science/analysisFreshness';
import { terrainClipKey, terrainClipNote, terrainClipNoteText } from '../src/app/terrainClip';
import { makeClipBox, type ClipBox } from '../src/render/clip/clipBox';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

const on = (c: ClipBox): ClipBox => ({ ...c, enabled: true });
const note = (mode: 'keep-inside' | 'keep-outside', fromFile: boolean) => ({ mode, fromFile, text: terrainClipNoteText({ mode, fromFile }) });
const BOX = on(makeClipBox({ min: [0, 0, -5], max: [10, 10, 5] }));

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) pts.push({ x, y, z: 6 * Math.exp(-((x - 15) ** 2 + (y - 15) ** 2) / 200) });
  return pts;
}

describe('the note on the Terrain page', () => {
  it('says the run reads only what the clip keeps, only while a clip is on', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({});
    expect((panel.element as unknown as FakeEl).findByClass('olv-analyse-clip-scope')).toHaveLength(1);
    const text = (panel.element as unknown as FakeEl).findByClass('olv-analyse-clip-scope-text')[0]!;
    const CLIP_SCOPE_NOTE = terrainClipNoteText({ mode: 'keep-inside', fromFile: false });
    panel.setClipScopeNote(note('keep-inside', false));
    expect(text.textContent).toBe(CLIP_SCOPE_NOTE);
    panel.setClipScopeNote(null);
    expect(CLIP_SCOPE_NOTE).toMatch(/reads only the loaded points inside the box/);
    expect(CLIP_SCOPE_NOTE).toMatch(/results and terrain exports cover that region/);
    expect(CLIP_SCOPE_NOTE).not.toMatch(/ignores|whole scan|whole file|every point/);
    expect(panel.clipScopeNoteShown()).toBe(false);
    panel.setClipScopeNote(note('keep-outside', false));
    expect(panel.clipScopeNoteShown()).toBe(true);
    expect(text.textContent).toMatch(/loaded points outside the box/);
    panel.setClipScopeNote(null);
    expect(panel.clipScopeNoteShown()).toBe(false);
  });

  it('offers the file read only for a keep-inside box over a lone COPC stream, when wired', async () => {
    const { AnalysePanel, CLIP_FROM_FILE_LABEL } = await import('../src/ui/AnalysePanel');
    let asked = 0;
    const panel = new AnalysePanel({ onAnalyseClipBox: () => { asked++; } });
    const btn = (panel.element as unknown as FakeEl).findByClass('olv-analyse-clip-file')[0]!;
    expect(btn.textContent).toBe(CLIP_FROM_FILE_LABEL);
    expect(btn.className).toMatch(/\bolv-lt-quiet\b/);
    panel.setClipScopeNote(note('keep-inside', false));
    expect(panel.clipFromFileShown()).toBe(false);
    panel.setClipScopeNote(note('keep-inside', true));
    expect(panel.clipFromFileShown()).toBe(true);
    expect((panel.element as unknown as FakeEl).findByClass('olv-analyse-clip-scope-text')[0]!.textContent).toMatch(/Analyse the clip box from the file reads every point inside the box/);
    btn.fire('click');
    expect(asked).toBe(1);
    // Not wired: never shown.
    const bare = new AnalysePanel({});
    bare.setClipScopeNote(note('keep-inside', true));
    expect(bare.clipFromFileShown()).toBe(false);
  });

  it('follows the clip panel through the runner, at mount and on every clip change', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toMatch(/clipPanel\.subscribe\(\(\) => \{? ?analysePanel\?\.setClipScopeNote\(terrainRunner\.clipNote\(\)\)/);
    expect(main).toMatch(/analysePanel\.setClipScopeNote\(terrainRunner\.clipNote\(\)\)/);
    expect(main).toMatch(/clipKey: \(\) => terrainRunner\.clipKey\(\)/);
    expect(main).toMatch(/onStaleChange: \(\) => \{ terrainRunner\.refreshDatasetStory\(analysePanel\); exportPanel\.refresh\(\); processStudio\.refresh\(\); \}/);
    expect(main).toMatch(/runIsStale: \(\) => analysePanel\?\.runIsStale\(\) === true/);
    expect(main).toMatch(/activeClassCodeChanges: \(\) => \(scans\.activeId \? viewer\.classCodeChanges\(scans\.activeId\) : 0\), classCodeChangesOf: \(id\) => viewer\.classCodeChanges\(id\)/);
    expect(main).toMatch(/onAnalyseClipBox: .*analyseClipBox\(/);
  });

  it('the gather hands the clip to the sampler', () => {
    const viewer = readFileSync(join(import.meta.dirname, '..', 'src', 'render', 'Viewer.ts'), 'utf8');
    const gather = readFileSync(join(import.meta.dirname, '..', 'src', 'render', 'terrainGather.ts'), 'utf8');
    const method = viewer.slice(viewer.indexOf('  gatherTerrainPositions('), viewer.indexOf('\n  }\n', viewer.indexOf('  gatherTerrainPositions(')));
    expect(method).toMatch(/clip: \(\) => this\._clip,/);
    expect(method).toMatch(/hasStreaming: \(\) => !!this\._streaming,/);
    const start = gather.indexOf('export function gatherTerrainScene(');
    const body = gather.slice(start, gather.indexOf('\n}\n', start));
    expect(body).toMatch(/\{ clip: scene\.clip\(\), onClipEmpty: /);
    expect(body).toMatch(/clipDeclineReason\(cause, clipLayersLeftOut\(scene\.clouds\.values\(\), staticBuffers\.length, scene\.hasStreaming\(\) && !streamOk\)\)/);
  });
});

describe('the clip as a key and a note', () => {
  it('is empty with no clip or a clip that is off, and changes with the box and the side', () => {
    expect(terrainClipKey(null)).toBe('');
    expect(terrainClipKey({ ...BOX, enabled: false })).toBe('');
    const k = terrainClipKey(BOX);
    expect(k).not.toBe('');
    expect(terrainClipKey({ ...BOX, mode: 'keep-outside' })).not.toBe(k);
    expect(terrainClipKey({ ...BOX, box: { min: [0, 0, -5], max: [10, 10, 5.5] } })).not.toBe(k);
    expect(terrainClipKey(on(makeClipBox({ min: [0, 0, -5], max: [10, 10, 5] })))).toBe(k);
  });

  it('offers the file only for keep-inside over a lone COPC stream', () => {
    const v = (clip: ClipBox | null, kind: string | null, clouds: string[] = []) =>
      terrainClipNote({ getClip: () => clip, streamingCloud: kind ? ({ kind } as never) : null, clouds: () => clouds } as never);
    expect(v(null, 'copc')).toBeNull();
    expect(v({ ...BOX, enabled: false }, 'copc')).toBeNull();
    expect(v(BOX, 'copc')).toEqual(note('keep-inside', true));
    expect(v({ ...BOX, mode: 'keep-outside' }, 'copc')).toEqual(note('keep-outside', false));
    expect(v(BOX, 'ept')).toEqual(note('keep-inside', false));
    expect(v(BOX, null)).toEqual(note('keep-inside', false));
    expect(v(BOX, 'copc', ['a'])).toEqual(note('keep-inside', false));
    expect(terrainClipNoteText({ mode: 'keep-inside', fromFile: false })).not.toMatch(/from the file/);
  });
});

describe('a result under one clip, once the clip changes', () => {
  it('is stale, refused for export and withheld from provenance; the same clip again makes it current', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let clipKey = terrainClipKey(BOX);
    const panel = new AnalysePanel({ getActiveScanId: () => 'scan-a', clipKey: () => clipKey });
    panel.setVisible(true);
    const result = analyseContours(hill(), { cellSizeM: 2, intervalM: 1 });
    panel.update(result, { targetId: 'scan-a', crsRevision: 0, clipKey });
    expect(panel.currentResultForProvenance()).toBe(result);
    const stale = (panel.element as unknown as FakeEl).findByClass('olv-analyse-stale-notice')[0];
    const internals = panel as unknown as { _refuseForeignScanExport(): boolean };

    clipKey = terrainClipKey({ ...BOX, mode: 'keep-outside' });
    panel.setClipScopeNote(note('keep-outside', false));
    expect(panel.currentResultForProvenance()).toBeNull();
    // Before any export is tried the notice is a standing reason, not a refusal.
    expect(stale!.textContent).toBe(FRESHNESS_STANDING.clip);
    expect(internals._refuseForeignScanExport()).toBe(true);
    expect(stale!.textContent).toBe(FRESHNESS_REFUSALS.clip);

    // Turning the clip off is a change too.
    clipKey = '';
    panel.setClipScopeNote(null);
    expect(panel.currentResultForProvenance()).toBeNull();

    clipKey = terrainClipKey(BOX);
    panel.setClipScopeNote(note('keep-inside', false));
    expect(panel.currentResultForProvenance()).toBe(result);
    expect(internals._refuseForeignScanExport()).toBe(false);
    expect(stale!.textContent).toBe('');
  });

  it('a run with no clip is stale once a clip goes on; a drawn polygon owes nothing to the clip', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let clipKey = '';
    const panel = new AnalysePanel({ getActiveScanId: () => 'scan-a', clipKey: () => clipKey });
    panel.setVisible(true);
    const result = analyseContours(hill(), { cellSizeM: 2, intervalM: 1 });
    panel.update(result, { targetId: 'scan-a', crsRevision: 0, clipKey: '' });
    clipKey = terrainClipKey(BOX);
    expect(panel.currentResultForProvenance()).toBeNull();
    panel.update(result, { targetId: 'scan-a', crsRevision: 0 });
    expect(panel.currentResultForProvenance()).toBe(result);
  });

  it('names the clip in its refusal', () => {
    expect(FRESHNESS_REFUSALS.clip).toMatch(/clip box changed/);
    expect(FRESHNESS_REFUSALS.clip).toMatch(/Re-run Analyse/);
  });
});

describe('which stale caveat stands', () => {
  it('keeps a caveat for the fact that stands, restates another, and clears only a freshness caveat once current', () => {
    const own = 'Results reflect the previous classification.';
    expect(staleNoticeFor('scan', { text: FRESHNESS_STANDING.clip, about: 'clip' })).toBeUndefined();
    expect(staleNoticeFor('classification', { text: own, about: 'classification' })).toBeUndefined();
    expect(staleNoticeFor('classification', { text: FRESHNESS_STANDING.clip, about: 'clip' })).toBe(FRESHNESS_STANDING.classification);
    expect(staleNoticeFor('clip', { text: '', about: null })).toBe(FRESHNESS_STANDING.clip);
    expect(staleNoticeFor('clip', null)).toBe(FRESHNESS_STANDING.clip);
    expect(staleNoticeFor('frame', { text: FRESHNESS_REFUSALS.scan, about: 'scan' })).toBe(FRESHNESS_STANDING.frame);
    expect(staleNoticeFor(null, { text: FRESHNESS_STANDING.clip, about: 'clip' })).toBeNull();
    expect(staleNoticeFor(null, { text: FRESHNESS_REFUSALS.clip, about: 'clip' })).toBeNull();
    expect(staleNoticeFor(null, { text: own, about: null })).toBeUndefined();
    expect(staleNoticeFor(null, { text: '', about: null })).toBeUndefined();
  });
});
