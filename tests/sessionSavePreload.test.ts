/**
 * Once a scan is open, the modules Save session imports are loaded in the
 * background, so a tab left open while the site is updated can still save.
 * The first test runs the real save chain with every lazy loader recorded; the
 * second reads the loaders the shell's save code names, so a loader added to
 * the chain and not to the background load fails here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { markSourceDigestSettled, rememberCloudFile } from '../src/io/sourceFiles';
import type { SessionSnapshotDeps } from '../src/app/sessionSnapshot';
import type { Viewer } from '../src/render/Viewer';

const rec = vi.hoisted(() => ({ calls: [] as string[], fail: false }));
vi.mock('../src/lazyChunks', async (original) => {
  const real = await original<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(real).map(([name, v]) => [name, typeof v === 'function' && /^(pre)?load/.test(name)
    ? (...a: unknown[]) => { rec.calls.push(name); return rec.fail ? Promise.reject(new Error('chunk is gone')) : (v as (...x: unknown[]) => unknown)(...a); }
    : v]));
});
const { createChunkPrewarm } = await import('../src/app/chunkPrewarm');
const { sessionImportOrigins } = await import('../src/app/projectFrame');

const src = (p: string): string => readFileSync(resolve(__dirname, '..', 'src', p), 'utf8');
const LAZY = src('lazyChunks.ts');
const names = (body: string): string[] => [...new Set([...body.matchAll(/\bload[A-Z]\w*(?=\()/g)].map((m) => m[0]))];
/** The modules a loader of lazyChunks.ts imports, through the loaders it calls. */
function modulesOf(loader: string): string[] {
  const at = LAZY.indexOf(`export const ${loader} = `);
  expect(at, loader).toBeGreaterThan(-1);
  const body = LAZY.slice(at).split(/\n(?=export |\/\*\*)/)[0]!;
  return [...[...body.matchAll(/import\('([^']+)'\)/g)].map((m) => m[1]!), ...names(body).filter((n) => n !== loader).flatMap(modulesOf)];
}
/** The text of the function that starts at `from`, up to its closing line at the same indent. */
function functionText(text: string, from: string, end: string): string {
  const at = text.indexOf(from);
  expect(at, from).toBeGreaterThan(-1);
  return text.slice(at, text.indexOf(end, at));
}

/** Every lazy loader or import() in `roots` and the modules they import statically, as "file: loader". */
function loadersUnder(roots: readonly string[]): string[] {
  const base = resolve(__dirname, '..', 'src');
  const inSrc = (f: string): string => relative(base, f).replaceAll('\\', '/');
  const seen = new Set<string>();
  const queue = roots.map((r) => resolve(base, `${r}.ts`));
  const out: string[] = [];
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    if (seen.has(f) || f.endsWith('lazyChunks.ts')) continue;
    seen.add(f);
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'/gm)) {
      const p = resolve(dirname(f), m[1]!);
      const file = [`${p}.ts`, `${p}/index.ts`].find((x) => existsSync(x));
      if (file) queue.push(file);
    }
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    if (/(?<!typeof )\bimport\(/.test(code)) out.push(`${inSrc(f)}: import()`);
    if (/lazyChunks'/.test(code)) out.push(...names(code).map((n) => `${inSrc(f)}: ${n}`));
  }
  expect(seen.size).toBeGreaterThan(50);
  return out;
}

let idle: Array<() => void> = [];
const prewarm = () => createChunkPrewarm({ ensureViewer: async () => null, warmParseWorker: () => {}, getCopcDecoder: () => null, setCopcDecoder: () => {} });
const settle = () => new Promise((r) => { setTimeout(r, 0); });

beforeEach(() => {
  rec.calls.length = 0;
  rec.fail = false;
  idle = [];
  vi.stubGlobal('window', { requestIdleCallback: (fn: () => void) => idle.push(fn) });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the Save session modules', () => {
  it('are loaded at idle time after a scan opens, once, and again after a failed load', async () => {
    const w = prewarm();
    await w.exportStudio();
    expect(rec.calls).not.toContain('preloadSessionSave');
    rec.fail = true;
    idle.shift()!();
    await settle();
    expect(rec.calls.filter((c) => c === 'preloadSessionSave')).toHaveLength(1);
    rec.fail = false;
    await w.exportStudio();
    idle.shift()!();
    await settle();
    await w.exportStudio();
    expect(idle).toEqual([]);
    expect(rec.calls.filter((c) => c === 'preloadSessionSave')).toHaveLength(2);
  });

  it('are all a save with class changes loads', async () => {
    const cloud = new PointCloud({
      name: 'a.las', positions: new Float32Array(30), origin: [0, 0, 0], sourceFormat: 'las', declaredPointCount: 10, classification: new Uint8Array(10).fill(2),
    } as ConstructorParameters<typeof PointCloud>[0]);
    const file = new File(['x'], 'a.las');
    rememberCloudFile(cloud, file);
    markSourceDigestSettled(file, 'a1'.repeat(32));
    const viewer = {
      streamingCloud: null, clouds: () => ['v0'], getCloud: () => cloud, classificationEpoch: () => 1, classCodeChanges: () => 1,
      measure: { unitSystem: 'metric', getMeasurements: () => [] }, annotate: { getAnnotations: () => [] },
    };
    const { sourceIdentity } = sessionImportOrigins({
      frame: () => null, activeId: () => 'v0', viewerIds: () => ['v0'], stableIdFor: () => 's0', cloud: () => cloud, placement: () => null,
      fallback: () => [0, 0, 0], progress: () => ({ operation: 0, setProgress: () => {}, setCancelHandler: () => {} }),
    } as unknown as Parameters<typeof sessionImportOrigins>[0]);
    const { loadSessionSaveModules } = await import('../src/lazyChunks');
    rec.calls.length = 0;
    await sourceIdentity!.hashForSave();
    const m = await loadSessionSaveModules();
    const json = m.serializeActiveSession(m, {
      getViewer: () => viewer as unknown as Viewer, activeCloud: () => cloud, analysedResult: () => null, verticalUnitToMetres: () => null,
      captureViewState: () => ({}) as never, savedViews: () => [], origin: () => [0, 0, 0], crs: () => null, layerGroups: () => [], appVersion: 'test', classChanges: true,
    } as SessionSnapshotDeps);
    expect(JSON.parse(json).kind).toBe('measurement-session');
    expect(rec.calls).toEqual(['loadSessionSourceGate', 'loadSessionSaveModules']);
    const loaded = new Set(modulesOf('preloadSessionSave'));
    for (const loader of rec.calls) for (const file of modulesOf(loader)) expect(loaded, `${loader}: ${file}`).toContain(file);
  });

  it('cover every loader the save code names', () => {
    const save = functionText(src('main.ts'), 'async function exportSession()', '\n}\n');
    const hash = functionText(src('app/projectFrame.ts'), '    hashForSave: async () => {', '\n    },');
    const used = [...names(save), ...names(hash)];
    expect(used.sort()).toEqual(['loadSessionSaveModules', 'loadSessionSourceGate']);
    expect([...new Set(modulesOf('preloadSessionSave'))].sort()).toEqual(
      ['./app/sessionSnapshot', './app/sessionSourceGate', './io/session', './terrain/export/exportProvenance']);
    // The modules those import in turn name one loader, the dialog a restore opens; no save reaches it.
    expect(loadersUnder(['app/sessionSnapshot', 'app/sessionSourceGate', 'io/session', 'terrain/export/exportProvenance'])).toEqual(['app/sessionSourceGate.ts: loadModal']);
    expect(functionText(src('app/sessionSourceGate.ts'), 'export async function hashForSave', '\n}\n')).not.toContain('loadModal');
  });
});
