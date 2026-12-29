/**
 * eptDecodePaths.spec.ts: the same orbit, zoom, quality change and close on a
 * made EPT dataset, with tiles decoded on the page and in the worker.
 *
 * Runs come in pairs that alternate which path goes first, each run in a fresh
 * browser context. The root tile loads in the open. The tiles under it are held
 * by the test server and let through during the orbit, the zoom and the quality
 * change, which send inputs until those tiles are decoded, so both paths take
 * inputs while they decode. The close is taken on a loaded view.
 *
 * A run records, per part of the script, the delay from each input to the end of
 * the next frame, that delay for the inputs that met a running decode, and the
 * frames over 50 ms, the open included; and for the run the time from the open
 * to the first drawn points, the tile bytes fetched and the highest JavaScript
 * heap reading where the browser gives one.
 *
 * With no settings it runs one short pair and checks that both paths load the
 * same tiles, that tiles are decoded in every part that has them, and that every
 * field is recorded. It asserts no time. A measurement also has to have an input
 * during a decode in each of those parts. Any setting makes the run one:
 *
 *   OLV_EPT_PATHS_PAIRS    pairs of runs (default 1)
 *   OLV_EPT_PATHS_STEPS    least inputs of the orbit, zoom and quality parts (default 6)
 *   OLV_EPT_PATHS_POINTS   points per tile, above 20,000 (default 21000)
 *   OLV_EPT_PATHS_DEPTH    levels under the root, 1 or 2 (default 1)
 *   OLV_EPT_PATHS_OUT      file for the JSON record (default: the test output folder)
 *   OLV_EPT_PATHS_THERMAL  the machine's thermal state, as text for the record
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { captureEnvironment } from '../../benchmarks/framework/env';
import { ascending, quantileSorted } from '../../benchmarks/runner/stats';
import { phaseSelectionFactor } from '../../src/render/refinementPhase';
import { streamingBudgets } from '../../src/render/streaming/streamingBudget';
import { EPT_BINARY_DISPATCH } from '../../src/io/ept/eptBinaryDispatch';
import { closeScanFromDock } from './helpers';
import { makeEpt, openMadeEpt, serveMadeEpt } from './eptMadeDataset';

const PARTS = ['open', 'orbit', 'zoom', 'quality', 'close'] as const;
type Part = (typeof PARTS)[number];
/** The parts whose inputs are sent while tiles decode. */
const DECODING = ['orbit', 'zoom', 'quality'] as const;
type DecodePath = 'page' | 'worker';

const setting = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} takes a whole number above 0`);
  return value;
};
const PAIRS = setting('OLV_EPT_PATHS_PAIRS', 1);
const STEPS = setting('OLV_EPT_PATHS_STEPS', 6);
const POINTS = setting('OLV_EPT_PATHS_POINTS', 21_000);
const DEPTH = setting('OLV_EPT_PATHS_DEPTH', 1) === 2 ? 2 : 1;
const TILES = DEPTH === 2 ? 21 : 5;
/** Tiles a moving view asks for at the quality a scan opens in. */
const MOVING = Math.floor((streamingBudgets('balanced', false).pointBudget * phaseSelectionFactor('moving')) / POINTS);
/** Tiles let through in the orbit and in the zoom; the quality change has the rest. */
const EARLY = Math.min(Math.floor((TILES - 1) / 3), Math.floor((MOVING - 1) / 2));
/** Whether the run is a measurement: one of its settings is given. */
const MEASURING = ['PAIRS', 'STEPS', 'POINTS', 'DEPTH', 'OUT', 'THERMAL'].some((name) => process.env[`OLV_EPT_PATHS_${name}`] !== undefined);
/** Inputs per part and path that a measurement needs: during a decode, or in the close at all. */
const MIN_INPUTS = 30;

// Exact heap readings; without the flag Chromium rounds them and updates them rarely.
test.use({
  launchOptions: async ({ launchOptions, browserName }, use) => {
    const extra = browserName === 'chromium' ? ['--enable-precise-memory-info'] : [];
    await use({ ...launchOptions, args: [...(launchOptions.args ?? []), ...extra] });
  },
});

/** A stretch of page time that began at `at`. */
interface Stretch { part: Part; at: number; ms: number }
interface Probe {
  part: Part;
  starts: { part: Part; at: number }[];
  inputs: Stretch[];
  longFrames: Stretch[];
  frames: number;
  peakHeapBytes: number | null;
  hidden: boolean;
}
interface Mark { job: number; stage: string; startMs: number; durationMs: number }
type Win = Window & { __olvPathProbe: Probe; __olvStreamMarks: { marks(): Mark[] } };

/** Record input delays, long frames and heap readings from the first script on. */
function installProbe(): void {
  const probe: Probe = { part: 'open', starts: [{ part: 'open', at: 0 }], inputs: [], longFrames: [], frames: 0, peakHeapBytes: null, hidden: false };
  (window as unknown as Win).__olvPathProbe = probe;
  const after = new MessageChannel();
  const waiting: { part: Part; at: number }[] = [];
  after.port1.onmessage = () => {
    const end = performance.now();
    for (const w of waiting.splice(0)) probe.inputs.push({ part: w.part, at: w.at, ms: end - w.at });
  };
  let armed = false;
  const onInput = (event: Event): void => {
    // A move counts while a button is held, so only the drag is an input.
    if (probe.part === 'open' || (event.type === 'pointermove' && (event as PointerEvent).buttons === 0)) return;
    waiting.push({ part: probe.part, at: event.timeStamp });
    if (armed) return;
    armed = true;
    // The message is handled after the frame's own work.
    requestAnimationFrame(() => { armed = false; after.port2.postMessage(0); });
  };
  for (const type of ['pointermove', 'wheel', 'click']) addEventListener(type, onInput, { capture: true, passive: true });
  let last = performance.now();
  const frame = (at: number): void => {
    probe.frames++;
    if (at - last > 50) probe.longFrames.push({ part: probe.part, at: last, ms: at - last });
    last = at;
    if (document.visibilityState !== 'visible') probe.hidden = true;
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    if (heap !== undefined) probe.peakHeapBytes = Math.max(probe.peakHeapBytes ?? 0, heap);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** How long the app waits for the answer to one request, in `src/io/ept/eptTransport.ts`. */
const REQUEST_LIMIT_MS = 20_000;
/** Tiles are held here for as long as a slow machine takes, so the limit of a request does not run out on them. */
function waitForHeldTiles(limit: number): void {
  const set = window.setTimeout.bind(window) as (fn: TimerHandler, ms?: number, ...args: unknown[]) => number;
  Object.assign(window, { setTimeout: (fn: TimerHandler, ms?: number, ...args: unknown[]) => set(fn, ms === limit ? 60 * limit : ms, ...args) });
}

const part = (page: Page, name: Part): Promise<void> =>
  page.evaluate((p) => {
    const probe = (window as unknown as Win).__olvPathProbe;
    probe.part = p;
    probe.starts.push({ part: p, at: performance.now() });
  }, name);
const marks = (page: Page): Promise<Mark[]> => page.evaluate(() => (window as unknown as Win).__olvStreamMarks?.marks() ?? []);
const nextFrames = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** How many tiles have been decoded and are back on the page. */
const decoded = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as Win).__olvStreamMarks.marks().filter((m) => m.stage === 'decode').length);

type Dataset = ReturnType<typeof makeEpt>;
/** Releases of the run in progress. */
let letThrough = 0;
/** Longer than one tile takes on a machine that draws in software. */
const STALLED_MS = 10_000;
/** The wait before a tile is taken from a later part of the script. */
const STARVED_MS = 6 * STALLED_MS;

/** Tiles let through so far under the root, a tile asked for twice counted once. */
function taken(ept: Dataset, released: number): number {
  const names = ept.served.names.filter((n) => n !== `ept-data/${ept.nodes[0]}.bin`);
  return released - (names.length - new Set(names).size);
}

/**
 * Send `input` over and over, at least {@link STEPS} times, until the page has
 * decoded `total` tiles, letting the next of `tiles` held ones through each time
 * one is done. A tile the view drops after its file was sent is never decoded, so
 * a further one goes through after {@link STALLED_MS} without progress. The last
 * `later` tiles belong to the parts that follow, one each: on a machine that
 * takes longer than that for a tile, they are kept until {@link STARVED_MS}.
 */
async function during(page: Page, ept: Dataset, tiles: number, total: number, later: number, input: (i: number) => Promise<void>): Promise<void> {
  const from = total - tiles;
  let passed = 0;
  let done = await decoded(page);
  let progress = Date.now();
  for (let sent = 0; sent < STEPS || done < total; sent++) {
    const spare = ept.nodes.length - 1 - taken(ept, letThrough) > later;
    if ((passed < tiles && done >= from + passed) || Date.now() - progress > (spare ? STALLED_MS : STARVED_MS)) {
      ept.release(1);
      letThrough++;
      passed++;
      progress = Date.now();
    }
    // Asked in parallel, so that one input follows the other without a gap.
    [done] = await Promise.all([decoded(page), input(sent)]);
    if (Date.now() - progress > STALLED_MS / 2 && passed > tiles + 6) throw new Error(`${done} of ${total} tiles decoded`);
  }
  await nextFrames(page);
}

async function run(browser: Browser, use: Record<string, unknown>, ept: Dataset, path: DecodePath) {
  const { baseURL, viewport, storageState, userAgent } = use as Parameters<Browser['newContext']>[0] & object;
  const context = await browser.newContext({ baseURL, viewport, storageState, userAgent });
  const page = await context.newPage();
  const errors: string[] = [];
  const workers: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('worker', (w) => workers.push(w.url()));
  try {
    ept.reset();
    ept.hold();
    letThrough = 0;
    await page.addInitScript(installProbe);
    await page.addInitScript(waitForHeldTiles, REQUEST_LIMIT_MS);
    await serveMadeEpt(page, ept);
    await page.goto(`/?test=1&streamMarks=on${path === 'worker' ? '&eptBinaryWorker=on' : ''}`);
    await expect(page.locator('.olv-empty-title')).toBeVisible();
    await page.locator('.olv-url-input').waitFor();
    const openedAt = await page.evaluate(() => performance.now());
    await openMadeEpt(page, ept);
    await expect.poll(async () => (await marks(page)).some((m) => m.stage === 'first-draw'), { timeout: 45_000 }).toBe(true);

    const box = (await page.locator('.olv-canvas').boundingBox())!;
    // Left of the middle, clear of the panels.
    const [cx, cy] = [box.x + box.width * 0.42, box.y + box.height * 0.5];
    const drag = (i: number): Promise<void> => {
      const turn = ((i + 1) / STEPS) * 2 * Math.PI;
      return page.mouse.move(cx + 60 * Math.sin(turn), cy + 20 * Math.sin(turn / 2));
    };
    await part(page, 'orbit');
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await during(page, ept, EARLY, 1 + EARLY, 2, drag);
    await page.mouse.up();

    await part(page, 'zoom');
    await during(page, ept, EARLY, 1 + 2 * EARLY, 1, (i) => page.mouse.wheel(0, i % 4 < 2 ? -240 : 240));

    await part(page, 'quality');
    const panel = page.locator('.olv-streaming-panel');
    const quality = (name: string): Promise<void> => panel.locator('.olv-chip', { hasText: new RegExp(`^${name}$`) }).click();
    await quality('Low');
    await nextFrames(page);
    await quality('High');
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await during(page, ept, ept.nodes.length - 1 - 2 * EARLY, ept.nodes.length, 0, drag);
    await page.mouse.up();
    ept.release();
    await expect(panel).toContainText('Current view ready', { timeout: 60_000 });
    await nextFrames(page);
    const shown = /[\d,]+ \/ [\d,]+ requested nodes resident/.exec((await panel.textContent()) ?? '')?.[0] ?? null;
    const backend = await page.locator('.olv-backend-text').textContent();

    await part(page, 'close');
    await closeScanFromDock(page);
    await nextFrames(page);
    const probe = await page.evaluate(() => (window as unknown as Win).__olvPathProbe);
    const all = await marks(page);
    const firstDraw = Math.min(...all.filter((m) => m.stage === 'first-draw').map((m) => m.startMs));
    return {
      path, starts: probe.starts, inputs: probe.inputs, longFrames: probe.longFrames, frames: probe.frames, pageHidden: probe.hidden,
      firstPointsMs: firstDraw - openedAt, tileBytes: ept.served.bytes, tileRequests: ept.served.tiles,
      tiles: [...new Set(ept.served.names)].sort(), shown, decodes: decodesOf(all, probe),
      peakHeapBytes: probe.peakHeapBytes, stages: count(all), backend: backend?.trim() ?? null,
      workers: workers.filter((u) => u.includes('eptBinaryWorker')).length, errors, marks: all,
    };
  } finally {
    await context.close();
  }
}
type Run = Awaited<ReturnType<typeof run>>;

type Decode = Stretch & { met: boolean };
const overlap = (a: { at: number; ms: number }, b: { at: number; ms: number }): boolean => a.at < b.at + b.ms && b.at < a.at + a.ms;

/** Every decode of the run: the part it began in, and whether an input was waiting for its frame meanwhile. */
function decodesOf(all: Mark[], probe: Probe): Decode[] {
  return all.filter((m) => m.stage === 'decode').map((m) => {
    const at = m.startMs;
    const ms = m.durationMs;
    const { part: began } = probe.starts.filter((s) => s.at <= at).at(-1)!;
    return { part: began, at, ms, met: probe.inputs.some((i) => overlap(i, { at, ms })) };
  });
}
const whileDecoding = <T extends Stretch>(r: { decodes: Decode[] }, name: Part, from: T[]): T[] =>
  from.filter((s) => s.part === name && r.decodes.some((d) => overlap(s, d)));

function count(all: Mark[]): Record<string, number> {
  const stages: Record<string, number> = {};
  for (const m of all) stages[m.stage] = (stages[m.stage] ?? 0) + 1;
  return stages;
}

function summary(values: number[]) {
  if (values.length === 0) return { count: 0, median: null, p95: null };
  const sorted = ascending(values);
  return { count: values.length, median: quantileSorted(sorted, 0.5), p95: quantileSorted(sorted, 0.95) };
}

test('the page and the worker decode a made EPT dataset through the same orbit, zoom, quality change and close', async ({ browser, browserName }, testInfo) => {
  test.setTimeout(300_000 + PAIRS * 300_000);
  expect(POINTS, 'tiles this small never go to the worker').toBeGreaterThan(EPT_BINARY_DISPATCH.pageMaxPoints);
  expect(EARLY, 'tiles this large leave none to load while the view moves').toBeGreaterThan(0);
  const ept = makeEpt(POINTS, DEPTH);
  expect(ept.nodes).toHaveLength(TILES);
  const loadBefore = os.loadavg();
  const runs: (Omit<Run, 'marks'> & { pair: number; position: number })[] = [];
  for (let pair = 0; pair < PAIRS; pair++) {
    const order: DecodePath[] = pair % 2 === 0 ? ['page', 'worker'] : ['worker', 'page'];
    for (const [position, path] of order.entries()) {
      const { marks: all, ...r } = await run(browser, testInfo.project.use, ept, path);
      runs.push({ pair, position, ...r });

      expect(r.errors).toEqual([]);
      expect(r.workers, 'decode workers started').toBe(path === 'worker' ? 1 : 0);
      expect(r.stages.transfer ?? 0, 'tiles that came back from the worker').toBe(path === 'worker' ? r.stages.decode : 0);
      expect(r.stages.failure ?? 0).toBe(0);
      expect(r.tileBytes).toBeGreaterThan(0);
      expect(r.firstPointsMs).toBeGreaterThan(0);
      // Every tile that was drawn was taken off the scene once by the close.
      const drawn = all.filter((m) => m.stage === 'first-draw').map((m) => m.job);
      const gone = all.filter((m) => m.stage === 'disposal').map((m) => m.job);
      expect(new Set(gone).size).toBe(gone.length);
      expect(drawn.filter((job) => !gone.includes(job))).toEqual([]);
      expect([...r.tiles], 'every tile was read').toHaveLength(ept.nodes.length);
      for (const name of DECODING) {
        expect(r.decodes.filter((d) => d.part === name).length, `tiles decoded in ${name} (${path})`).toBeGreaterThan(0);
        // A measurement compares inputs with decoding, so it must bring the two together.
        if (MEASURING) expect(whileDecoding(r, name, r.inputs).length, `inputs during a decode in ${name} (${path})`).toBeGreaterThan(0);
      }
      const parts = new Set(r.inputs.map((i) => i.part));
      expect([...parts].sort()).toEqual(['close', 'orbit', 'quality', 'zoom']);
      for (const { ms } of r.inputs) expect(ms).toBeGreaterThanOrEqual(0);
      if (browserName === 'chromium') expect(r.peakHeapBytes).toBeGreaterThan(0);
    }
    const [a, b] = runs.slice(-2);
    expect(b.tiles, 'both paths read the same tiles').toEqual(a.tiles);
    expect(a.shown).not.toBeNull();
    expect(b.shown, 'both paths show the same view').toBe(a.shown);
  }

  const byPath = Object.fromEntries((['page', 'worker'] as const).map((path) => {
    const own = runs.filter((r) => r.path === path);
    return [path, {
      runs: own.length,
      firstPointsMs: summary(own.map((r) => r.firstPointsMs)),
      tileBytes: summary(own.map((r) => r.tileBytes)),
      peakHeapBytes: summary(own.flatMap((r) => (r.peakHeapBytes === null ? [] : [r.peakHeapBytes]))),
      parts: Object.fromEntries(PARTS.map((name) => {
        const decodes = own.flatMap((r) => r.decodes.filter((d) => d.part === name));
        return [name, {
          inputToNextFrameMs: summary(own.flatMap((r) => r.inputs.filter((i) => i.part === name).map((i) => i.ms))),
          inputToNextFrameWhileDecodingMs: summary(own.flatMap((r) => whileDecoding(r, name, r.inputs).map((i) => i.ms))),
          framesOver50Ms: own.reduce((n, r) => n + r.longFrames.filter((f) => f.part === name).length, 0),
          framesOver50MsWhileDecoding: own.reduce((n, r) => n + whileDecoding(r, name, r.longFrames).length, 0),
          decodes: decodes.length,
          decodesMetByAnInput: decodes.filter((d) => d.met).length,
        }];
      })),
    }];
  }));
  const enough = Object.values(byPath).every(({ parts: p }) =>
    DECODING.every((name) => p[name].inputToNextFrameWhileDecodingMs.count >= MIN_INPUTS)
    && p.close.inputToNextFrameMs.count >= MIN_INPUTS);
  const record = {
    schema: 'olv-ept-decode-paths', version: 1,
    enoughInputs: enough, minInputsPerPart: MIN_INPUTS,
    settings: { pairs: PAIRS, steps: STEPS, pointsPerTile: POINTS, depth: DEPTH, tiles: ept.nodes.length, points: ept.points },
    dispatchPolicy: EPT_BINARY_DISPATCH,
    pointBudgets: { low: streamingBudgets('low', false).pointBudget, high: streamingBudgets('high', false).pointBudget },
    host: {
      ...captureEnvironment(), logicalCores: os.cpus().length, memoryBytes: os.totalmem(),
      loadAverageBefore: loadBefore, loadAverageAfter: os.loadavg(),
      thermalState: process.env.OLV_EPT_PATHS_THERMAL ?? 'not recorded',
    },
    browser: { name: browserName, version: browser.version(), backend: runs[0].backend, viewport: testInfo.project.use.viewport ?? null },
    cache: 'fresh browser context for every run, tiles served from memory',
    tileDelivery: 'root in the open; the rest held and let through in the orbit, zoom and quality parts',
    peakHeap: browserName === 'chromium'
      ? 'highest performance.memory reading of the page, read once a frame; the worker heap is not in it'
      : 'not available in this browser',
    paths: byPath, runs,
  };
  const out = process.env.OLV_EPT_PATHS_OUT ? resolve(process.env.OLV_EPT_PATHS_OUT) : testInfo.outputPath('ept-decode-paths.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  await testInfo.attach('ept-decode-paths', { path: out, contentType: 'application/json' });
});

test('a default open requests no code of the decode worker or the marks', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const OFF = /eptBinary(Route|Worker|Dispatch)|streamMarks|decodeFailure/i;
  const ept = makeEpt(21_000, 1);
  const open = async (on: Page, query: string): Promise<string[]> => {
    const scripts: string[] = [];
    on.on('request', (r) => { const file = new URL(r.url()).pathname.split('/').at(-1)!; if (OFF.test(file)) scripts.push(file); });
    ept.reset();
    await serveMadeEpt(on, ept);
    await on.goto(`/?test=1${query}`);
    await expect(on.locator('.olv-empty-title')).toBeVisible();
    await openMadeEpt(on, ept);
    await expect(on.locator('.olv-streaming-panel')).toContainText('Current view ready', { timeout: 60_000 });
    return scripts;
  };
  expect(await open(page, '')).toEqual([]);
  expect(ept.served.tiles).toBe(ept.nodes.length);
  expect(await page.evaluate(() => '__olvStreamMarks' in window)).toBe(false);

  // The same pattern does find those files when the flags ask for them.
  const { baseURL, viewport, storageState } = testInfo.project.use;
  const context = await browser.newContext({ baseURL, viewport, storageState });
  try {
    const asked = (await open(await context.newPage(), '&streamMarks=on&eptBinaryWorker=on')).join(' ');
    for (const name of ['eptBinaryRoute', 'eptBinaryWorkerClient', 'streamMarks']) expect(asked).toContain(name);
  } finally {
    await context.close();
  }
});
