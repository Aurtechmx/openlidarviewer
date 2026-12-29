/**
 * Repeat analysis from its chosen files to its buttons: what the dialog states
 * before a run, that a file choice reads that file alone, that every change
 * drops the held run, and that the panel and the review change on request only.
 * Focus and layout are checked in the browser (tests/e2e/repeatAnalysis.spec.ts).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEl } from './helpers/liveFakeDom';
import { openRepeatAnalysis, type RepeatShell } from '../src/app/repeatAnalysisWiring';
import { dropCheckpointComparison, heldCheckpointComparison } from '../src/app/heldCheckpointComparison';
import { repeatAnalysisRefusal } from '../src/app/processStudioMount';
import { contributeAnalysisActions } from '../src/app/actions/analysisActions';
import { ProcessStudioPanel } from '../src/ui/ProcessStudioPanel';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { readAnalysisRecipe } from '../src/process/analysisRecipe';
import { readAnalysisRun } from '../src/process/analysisRunRecord';
import { areaReceiptBytes } from '../src/terrain/export/areaReceipt';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { AREA_STEP, checkpointCsvFor, COMPARE_STEP, makeScene, openScene, recipeFile, reviewStepOf, sceneCrs, sceneViewer, type Scene } from './helpers/repeatScene';

vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
vi.mock('../src/ui/Modal', () => ({
  openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => {
    const card = new FakeEl('div');
    card.className = 'olv-modal';
    card.append(o.body as FakeEl, o.footer as FakeEl);
    modal = card;
    let closed = false;
    return { element: card, close: () => { if (closed) return; closed = true; modal = null; o.onClose?.(); } };
  },
}));
const saved: Array<{ name: string; text: string }> = [];
let noDownload = false;
vi.mock('../src/io/download', () => ({
  downloadBytes: (name: string, bytes: Uint8Array) => { if (noDownload) throw new Error('blocked'); saved.push({ name, text: new TextDecoder().decode(bytes) }); },
  downloadText: (name: string, text: string) => { saved.push({ name, text }); },
}));

let modal: FakeEl | null = null;
let whole: Scene;
beforeAll(async () => { whole = await makeScene({ wholeFile: true }); }, 60_000);
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  saved.length = 0;
  noDownload = false;
  dropCheckpointComparison();
  modal = null;
  const make = (tag: string): FakeEl => (tag === 'select' ? select() : new FakeEl(tag));
  vi.stubGlobal('document', { createElement: make, createElementNS: (_: string, tag: string) => make(tag), activeElement: null, body: new FakeEl('body') });
  vi.stubGlobal('HTMLInputElement', { [Symbol.hasInstance]: (e: FakeEl) => e.tagName === 'input' });
  vi.stubGlobal('HTMLButtonElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
});

/** A select whose value is what was set on it, or else its selected or first option's. */
function select(): FakeEl {
  let set: string | null = null;
  const options = (e: FakeEl): Array<{ value: string; selected?: boolean }> => e.children as never;
  return Object.defineProperty(new FakeEl('select'), 'value', {
    get(this: FakeEl) { return set ?? (options(this).find((o) => o.selected) ?? options(this)[0])?.value ?? ''; },
    set(v: string) { set = v; },
  });
}

const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise((r) => { setTimeout(r, 0); }); };

/** The action opened on the stockpile scan, with a panel that keeps what lands on it. */
async function open(over: Partial<RepeatShell> = {}, crs = sceneCrs()) {
  const cloud = await openScene(whole.bytes);
  const scene = sceneViewer(cloud);
  const frames = new Set<() => void>();
  const viewer = Object.assign(scene, { onDrawnFrame: (fn: () => void) => { frames.add(fn); return () => { frames.delete(fn); }; } });
  const reads = { n: 0 };
  const own = cloud.source.readNodeChunk.bind(cloud.source);
  cloud.source.readNodeChunk = (n, s) => { reads.n++; return own(n, s); };
  const panel = { result: null as AnalyseContoursResult | null, shown: 0 };
  const runner = createTerrainAnalysisRunner({
    getViewer: () => ({ gatherTerrainPositions: () => null, clouds: () => [], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud }) as never,
    getAnalysePanel: () => ({
      isVisible: () => true, setBusy() {}, setStatus() {}, setContourFrame() {}, resultRef: () => null, setStaleNotice() {},
      update: (r: AnalyseContoursResult) => { panel.result = r; }, setDerivedLayersList() {}, setContourLayerControls() {},
    }) as never,
    getActiveId: () => 's', crsService: crs as never,
  });
  const toast = vi.fn();
  const createReviewPackage = vi.fn(async () => {});
  const reopen = (): void => openRepeatAnalysis({
    getViewer: () => viewer as never, crsService: crs as never, runner: () => runner, toast, createReviewPackage,
    showPanel: async () => {
      panel.shown++;
      return {
        currentResultForProvenance: () => panel.result, currentAnalysedBasis: () => null, subscribeResult: () => () => {},
        flowPulseInput: () => ({ result: panel.result, layerId: 's' }),
      } as never;
    },
    ...over,
  });
  reopen();
  const at = (): FakeEl => modal!;
  const button = (text: string): FakeEl => at().find((e) => e.tagName === 'button' && e.textContent === text)!;
  const press = async (text: string): Promise<void> => { button(text).fire('click'); await settle(); };
  const choose = async (label: string, name: string, content: Uint8Array | string): Promise<void> => {
    const input = at().find((e) => e.type === 'file' && (e.attrs['aria-label'] ?? '').startsWith(label))! as FakeEl & { files?: unknown[] };
    input.files = [new File([content as BlobPart], name)];
    input.fire('change');
    await settle();
  };
  const status = (): string => at().find((e) => e.attrs['role'] === 'status')!.textContent;
  const ended = async (): Promise<void> => {
    await vi.waitFor(() => { if (!button('Cancel run').disabled) throw new Error('still running'); }, { timeout: 30_000, interval: 5 });
  };
  return { reopen, viewer, crs, cloud, frames, reads, panel, toast, createReviewPackage, button, press, choose, status, ended, text: () => at().textContent, frame: () => { for (const f of [...frames]) f(); } };
}

const all = recipeFile(AREA_STEP, COMPARE_STEP, reviewStepOf(true));

describe('choosing the files', { timeout: 60_000 }, () => {
  it('states every binding before Run and reads no point of the scan', async () => {
    const d = await open();
    expect(d.button('Run repeat').title).toBe('Choose a recipe first.');
    expect(d.button('Choose a checkpoint file').parent!.parent!.hidden).toBe(true);
    await d.choose('Recipe', 'a.olvrecipe.json', all);
    expect(d.status()).toBe('Choose the area receipt to repeat.');
    expect(d.button('Choose a checkpoint file').parent!.parent!.hidden).toBe(false);
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    expect(d.status()).toBe('Choose the checkpoint file the recipe compares with.');
    await d.choose('Checkpoint file', 'c.csv', checkpointCsvFor(whole, 25));
    expect(d.status()).toBe('Ready to run. Nothing has been read from the scan yet.');
    const text = d.text();
    for (const part of [
      whole.receipt.source.headFingerprint!, whole.receipt.source.sha256!, 'EPSG:32613', 'Heights: m, taken from the horizontal unit because the scan states no height unit', 'Estimated read', `${whole.receipt.read.nodesRequired} nodes`,
      '±0.15 m', 'The usage of each line is its own', 'Settings SHA-256', 'left out unless you tick it', 'How the checkpoint file is read', 'Points marked Withheld are left out',
    ]) expect(text).toContain(part);
    expect({ reads: d.reads.n, decoded: d.viewer.decoded, shown: d.panel.shown }).toEqual({ reads: 0, decoded: 0, shown: 0 });
    expect(d.button('Run repeat').disabled).toBe(false);
  });

  it('says why a file was not used, and keeps the others', async () => {
    const d = await open();
    await d.choose('Recipe', 'x.json', '{"format":"olv.analysis-recipe","version":2,"steps":[]}');
    expect(d.status()).toMatch(/^x\.json was not used\. /);
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP));
    await d.choose('Area receipt', 'big.json', new Uint8Array(3));
    expect(d.status()).toMatch(/^big\.json was not used\. /);
    expect(d.button('Run repeat').title).toBe('Choose the area receipt to repeat.');
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    expect(d.button('Run repeat').disabled).toBe(false);
  });

  it('saves an example recipe that this build reads', async () => {
    const d = await open();
    await d.press('Save an example recipe');
    expect(saved[0]!.name).toBe('example.olvrecipe.json');
    expect(readAnalysisRecipe(new TextEncoder().encode(saved[0]!.text))).toHaveProperty('recipe');
  });
});

describe('a run from the dialog', { timeout: 60_000 }, () => {
  const ready = async (recipe = all) => {
    const d = await open();
    await d.choose('Recipe', 'a.json', recipe);
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    if (recipe === all) await d.choose('Checkpoint file', 'c.csv', checkpointCsvFor(whole, 25));
    return d;
  };

  it('shows the checks, leaves the panel alone until its terrain is used, and offers the review after that', async () => {
    const d = await ready();
    await d.press('Run repeat');
    await d.ended();
    expect(d.status()).toContain('The repeat matches the receipt: 31 of 31 checks are the same.');
    expect(d.text()).toContain('Receipt against repeat: 31 of 31 checks are the same');
    expect(d.text()).toContain('Within ±0.15 m: 25 of the 25 independent checkpoints');
    expect(d.text()).toContain('Waiting for you');
    expect({ shown: d.panel.shown, result: d.panel.result, held: heldCheckpointComparison() }).toEqual({ shown: 0, result: null, held: null });
    expect(d.button('Preview a review package').title).toMatch(/^Use the terrain first\./);

    await d.press('Save the run record');
    expect(saved[0]!.name).toBe('analysis-run.json');
    expect(readAnalysisRun(new TextEncoder().encode(saved[0]!.text))).toMatchObject({ stop: null, steps: [{ state: 'done' }, { state: 'done' }, { state: 'waiting' }] });
    const cx = whole.receipt.area.ring[0]![0];
    for (const left of ['s.copc.laz', 'r.json', 'c.csv', 'P1', String(cx)]) expect(saved[0]!.text).not.toContain(left);

    await d.press('Use this terrain');
    await d.ended();
    expect(d.status()).toBe('The repeated terrain is on the Analyse panel.');
    expect(d.panel.result).not.toBeNull();
    expect(d.button('Use this terrain').title).toBe('This terrain is on the Analyse panel.');
    expect(heldCheckpointComparison()?.comparison.summary.total).toBe(27);
    expect(d.createReviewPackage).not.toHaveBeenCalled();
    await d.press('Preview a review package');
    expect(d.createReviewPackage).toHaveBeenCalledTimes(1);
    expect(modal).toBeNull();
  });

  it('holds no comparison for the review when the recipe leaves the summary out', async () => {
    const d = await open();
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP, COMPARE_STEP, reviewStepOf(false)));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    await d.choose('Checkpoint file', 'c.csv', checkpointCsvFor(whole, 25));
    await d.press('Run repeat');
    await d.ended();
    await d.press('Use this terrain');
    await d.ended();
    expect(d.status()).toBe('The repeated terrain is on the Analyse panel.');
    expect(heldCheckpointComparison()).toBeNull();
  });

  it('labels a comparison that gives no accuracy figure as a refusal summary', async () => {
    const d = await open();
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP, COMPARE_STEP));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    await d.choose('Checkpoint file', 'c.csv', checkpointCsvFor(whole, 3));
    await d.press('Run repeat');
    await d.ended();
    expect(d.text()).toContain('Checkpoint comparison: refusal summary');
    expect(d.text()).toContain('No accuracy figure');
    expect(d.button('Preview a review package').hidden).toBe(true);
  });

  it('names the checks that differ and offers no terrain to use', async () => {
    const d = await open();
    const other = structuredClone(whole.receipt) as { result: { supportMask: string } };
    other.result.supportMask = 'b'.repeat(64);
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP, reviewStepOf()));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(other as never));
    await d.press('Run repeat');
    await d.ended();
    expect(d.status()).toBe('The repeat does not match the receipt: 1 of 31 checks differ.');
    expect(d.text()).toContain('Not repeated');
    expect(d.text()).toContain('Not run');
    expect(d.button('Use this terrain')).toBeFalsy();
    await d.press('Save the run record');
    expect(JSON.parse(saved[0]!.text)).toMatchObject({ stop: { code: 'artifact.mismatch' }, steps: [{ state: 'failed' }, { state: 'not-run' }] });
  });

  it('says the whole-file hash the receipt records was not confirmed when the run ends there', async () => {
    const d = await open();
    const other = structuredClone(whole.receipt) as unknown as { source: { sha256: string } };
    other.source.sha256 = 'b'.repeat(64);
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(other as never));
    await d.press('Run repeat');
    await d.ended();
    expect(d.status()).toBe('This file is not the source the receipt was made from: the SHA-256 of the whole file differs.');
    expect(d.text()).toContain('Scan identity: the header and first node list match the receipt. The SHA-256 of the whole file, which the receipt records, was not confirmed.');
    expect(d.text()).not.toContain('records no hash');
  });

  it('drops the held run when a file or a checkpoint column changes', async () => {
    const d = await ready();
    await d.press('Run repeat');
    await d.ended();
    await d.choose('Checkpoint file', 'c2.csv', checkpointCsvFor(whole, 25, 0.2));
    expect(d.button('Use this terrain')).toBeFalsy();
    await d.press('Run repeat');
    await d.ended();
    expect(d.text()).toContain('Within ±0.15 m: 0 of the 25');
    const column = modal!.find((e) => (e.attrs['aria-label'] ?? '').startsWith('Column for X'))! as FakeEl & { value: string };
    column.value = '';
    column.fire('change');
    await settle();
    expect(d.button('Use this terrain')).toBeFalsy();
    expect(d.status()).toBe('Choose the columns that hold X, Y and the surveyed Z.');
    expect(d.button('Run repeat').disabled).toBe(true);
  });

  it('cancels, says so, and can run again', async () => {
    const d = await ready(recipeFile(AREA_STEP));
    d.viewer.beforeDecode = () => new Promise(() => {});
    await d.press('Run repeat');
    expect(d.button('Run repeat').title).toBe('The repeat is running.');
    await vi.waitFor(() => { if (d.viewer.decoded === 0) throw new Error('not reading yet'); });
    await d.press('Cancel run');
    await d.ended();
    expect(d.status()).toBe('The repeat was cancelled. The terrain on the Analyse panel is as it was.');
    d.viewer.beforeDecode = null;
    await d.press('Run repeat');
    await d.ended();
    expect(d.status()).toContain('The repeat matches the receipt');
  });

  it('drops the run at the first frame that shows another scan, and stops watching', async () => {
    const d = await ready(recipeFile(AREA_STEP));
    await d.press('Run repeat');
    await d.ended();
    d.frame();
    expect(d.button('Use this terrain').disabled).toBe(false);
    d.viewer.streamingCloud = null;
    d.frame();
    expect(d.status()).toContain('the repeat was dropped');
    expect(d.button('Use this terrain')).toBeFalsy();
    expect(d.button('Run repeat').title).toMatch(/^Close this dialog and open it again/);
    expect(d.frames.size).toBe(0);
  });

  it('drops the run and stops watching when it closes', async () => {
    const d = await ready(recipeFile(AREA_STEP));
    d.viewer.beforeDecode = () => new Promise(() => {});
    await d.press('Run repeat');
    await d.press('Close');
    expect({ modal, frames: d.frames.size, result: d.panel.result }).toEqual({ modal: null, frames: 0, result: null });
  });
});

describe('what the dialog says of a run', { timeout: 60_000 }, () => {
  it('gives the reader\'s own reason on screen, and leaves it out of the saved record', async () => {
    const d = await open();
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    d.viewer.beforeDecode = () => { throw new Error('Server returned 503 for files.example.test'); };
    await d.press('Run repeat');
    await d.ended();
    expect(d.status()).toMatch(/^Parts of the scan could not be read, so the result was not repeated\. .*Server returned 503 for files\.example\.test\.$/);
    await d.press('Save the run record');
    expect(saved).toHaveLength(1);
    expect(saved[0]!.text).not.toContain('files.example');
  });

  it('says so when the record cannot be saved', async () => {
    const d = await open();
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
    await d.press('Run repeat');
    await d.ended();
    noDownload = true;
    await d.press('Save the run record');
    expect(d.toast).toHaveBeenCalledWith('The run record was not saved: blocked');
  });

  it('rounds the converted tolerance the same way before and after the run', async () => {
    const crs = (): ReturnType<typeof sceneCrs> => sceneCrs({ kind: 'projected', name: 'State plane ft', epsg: 2231, linearUnitToMetres: 0.3048, linearUnitKnown: true, linearUnit: 'foot' });
    const feet = await makeScene({ crs: crs() });
    const d = await open({}, crs());
    await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP, COMPARE_STEP));
    await d.choose('Area receipt', 'r.json', areaReceiptBytes(feet.receipt));
    await d.choose('Checkpoint file', 'c.csv', checkpointCsvFor(feet, 25));
    expect(d.text()).toContain('±0.15 m, which is 0.492126 ft');
    await d.press('Run repeat');
    await d.ended();
    expect(d.text()).toContain('Within ±0.492126 ft: 25 of the 25 independent checkpoints');
  });

  it('opens, runs and closes twice with one listener at a time and nothing left behind', async () => {
    const d = await open();
    for (let cycle = 0; cycle < 2; cycle++) {
      if (cycle > 0) d.reopen();
      expect(d.frames.size).toBe(1);
      expect(d.status()).toBe('Choose a recipe and an area receipt.');
      const before = d.reads.n;
      await d.choose('Recipe', 'a.json', recipeFile(AREA_STEP));
      await d.choose('Area receipt', 'r.json', areaReceiptBytes(whole.receipt));
      expect(d.reads.n).toBe(before);
      await d.press('Run repeat');
      await d.ended();
      expect(d.status()).toContain('The repeat matches the receipt');
      await d.press('Close');
      expect({ modal, frames: d.frames.size, result: d.panel.result }).toEqual({ modal: null, frames: 0, result: null });
    }
  });
});

describe('where it is offered', () => {
  const viewer = (kind: string | null, beside: string[] = []) => ({ streamingCloud: kind ? { kind } : null, clouds: () => beside });

  it('needs one open COPC scan', async () => {
    expect(repeatAnalysisRefusal(viewer('copc'))).toBeNull();
    expect(repeatAnalysisRefusal(viewer('ept'))).toContain('reads a COPC scan');
    expect(repeatAnalysisRefusal(viewer(null))).toContain('reads a COPC scan');
    expect(repeatAnalysisRefusal(viewer('copc', ['b']))).toContain('Another scan is open');
    const toast = vi.fn();
    openRepeatAnalysis({ getViewer: () => viewer(null), toast } as never);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('reads a COPC scan'));
    expect(modal).toBeNull();
  });

  it('is on and off for the same reason in the command palette and the Process Studio', () => {
    const cases = [viewer('copc'), viewer('ept'), viewer(null, ['las']), viewer('copc', ['b'])];
    for (const v of cases) {
      const action = contributeAnalysisActions({ hasScan: () => true, repeatAnalysis: async () => {}, repeatAnalysisRefusal: () => repeatAnalysisRefusal(v) } as never).find((a) => a.id === 'process.repeatArea')!;
      expect(action.unavailable ?? null).toBe(repeatAnalysisRefusal(v));
    }
    const asked = vi.fn();
    const none = contributeAnalysisActions({ hasScan: () => false, repeatAnalysis: async () => {}, repeatAnalysisRefusal: asked } as never).find((a) => a.id === 'process.repeatArea')!;
    expect(none.unavailable).toBe('Open a scan first.');
    expect(asked).not.toHaveBeenCalled();
  });

  it('is a button of the Process Studio that states why it is off', () => {
    let why: string | null = 'Open a COPC scan.';
    const run = vi.fn();
    const panel = new ProcessStudioPanel({ repeat: { run, unavailable: () => why } });
    const root = panel.element as unknown as FakeEl;
    const box = root.querySelector('.olv-ps-repeat')!;
    panel.update(null);
    expect(box.hidden).toBe(true);
    const facts = { id: 'a', pointCount: 1 } as never;
    panel.update(facts);
    const button = (): FakeEl => box.find((e) => e.tagName === 'button')!;
    expect([box.hidden, button().disabled]).toEqual([false, true]);
    expect(box.textContent).toContain('Open a COPC scan.');
    why = null;
    panel.update(facts);
    button().fire('click');
    expect(run).toHaveBeenCalledTimes(1);
    const without = new ProcessStudioPanel().element as unknown as FakeEl;
    expect(without.querySelector('.olv-ps-repeat')!.children).toHaveLength(0);
  });
});
