/**
 * spaceReportShellWiring.test.ts
 *
 * The scan route coordinator reads an absent `gatherKey` as one unchanging
 * set of layers and an absent `ownSource` as "skip the own-scan check", so
 * the space report would keep stale figures after a layer is hidden and
 * measure another layer's points under this scan's name. The coordinator
 * tests supply their own ports; these tests read the ports main.ts wires and
 * run them against a fake viewer, so removing the wiring fails here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
const call = main.slice(main.indexOf('const routeCoordinator = createScanRouteCoordinator({'));
const geometry = call.slice(call.indexOf('  geometry: {'), call.indexOf('\n  },', call.indexOf('  geometry: {')));

/** The expression main.ts passes for `key` in the coordinator's geometry port. */
function port(key: string, next: string): string {
  const m = new RegExp(`${key}: (\\(\\) => .+?), ${next}`).exec(geometry);
  expect(m, `${key} is wired in main.ts`).not.toBeNull();
  return m![1];
}

type FakeViewer = {
  clouds: () => string[];
  getCloud: (id: string) => object | undefined;
  streamingCloud: { id: string } | null;
  gatherReads: (id: string) => boolean;
  layerUp?: (id: string) => number[] | null;
};
const evalPort = (expr: string, viewer: FakeViewer, active: string | null): (() => unknown) =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('viewer', 'scans', `return ${expr};`)(viewer, { activeExportTargetId: () => active }) as () => unknown;

describe('main.ts wires the space report geometry port', () => {
  const west = { name: 'west' }, east = { name: 'east' }, stream = { id: 'copc' };
  const read = new Set(['west', 'east']);
  const viewer: FakeViewer = {
    clouds: () => ['west', 'east'],
    getCloud: (id) => ({ west, east } as Record<string, object>)[id],
    streamingCloud: stream,
    gatherReads: (id) => read.has(id),
  };

  it('gatherKey lists the layers the gather reads, and changes when one is hidden', () => {
    const gatherKey = evalPort(port('gatherKey', '//'), viewer, 'east');
    expect(gatherKey()).toBe('west|east');
    read.delete('west');
    expect(gatherKey()).toBe('east');
    read.add('copc');
    expect(gatherKey()).toBe('east|copc');
    read.delete('copc');
    read.add('west');
  });

  it('gatherKey changes when the up axis of a layer it reads changes, so the report is measured again', () => {
    const up: Record<string, number[]> = { west: [0, 1, 0], east: [0, 0, 1] };
    const gatherKey = evalPort(port('gatherKey', '//'), { ...viewer, layerUp: (id) => up[id] ?? null }, 'east');
    const before = gatherKey();
    expect(gatherKey()).toBe(before);
    up.east = [0, 1, 0];
    const after = gatherKey();
    expect(after).not.toBe(before);
    up.east = [0, 0, 1];
    expect(gatherKey()).toBe(before);
  });

  it('sourceOf gives a layer by id, or the stream for its id', () => {
    const m = /sourceOf: (\(id\) => .+?), ownSource/.exec(geometry);
    expect(m, 'sourceOf is wired in main.ts').not.toBeNull();
    const sourceOf = new Function('viewer', `return ${m![1]};`)(viewer) as (id: string) => unknown;
    expect(sourceOf('west')).toBe(west);
    expect(sourceOf('copc')).toBe(stream);
    expect(sourceOf('gone')).toBeNull();
  });

  it("ownSource is the active scan's own layer, or the stream when the stream is active", () => {
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, 'east')()).toBe(east);
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, 'copc')()).toBe(stream);
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, null)()).toBeNull();
  });

  it('truncation is that of the scan asked for, loaded or streamed', () => {
    const cut = { read: 400, declared: 90_000 }, low = { read: 100, declared: 300, lowCount: true };
    const expr = /\btruncation: (\(.*?\) => .+),\n/.exec(call)![1]!;
    const truncationWith = (streamed: object | undefined): ((id: string) => unknown) =>
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function('viewer', 'scans', `return ${expr};`)({
        getCloud: (id: string) => ({ west: { metadata: { truncation: cut } }, east: { metadata: {} } } as Record<string, object>)[id],
        streamingCloud: streamed ? { id: 'disk', ...streamed } : null,
      }, { activeCloud: () => null }) as (id: string) => unknown;
    const port = truncationWith({ truncation: low });
    expect(port('west')).toBe(cut);
    expect(port('east')).toBeNull();
    expect(port('disk')).toBe(low);
    expect(port('gone')).toBeNull();
    // A stream of a whole file, one that compares no counts, and no stream at all.
    expect([{ truncation: null }, {}, undefined].map((s) => truncationWith(s)('disk'))).toEqual([null, null, null]);
  });

  it('an active scan change asks the coordinator to measure the report again', () => {
    expect(main).toMatch(/scans\.onActiveChange\(\(\) => \{[^}]*routeCoordinator\.remeasureForClip\(\);/);
  });
});

/**
 * A large LAS streamed from disk can be open beside loaded scans. The route is
 * about the active loaded scan then: the stream's points, colours and progress
 * do not reach it. The stream alone is routed as it fills in.
 */
describe('main.ts routes the active loaded scan beside a stream', () => {
  const run = (expr: string, scene: { active: object | null; resident?: number; modes?: string[]; stream?: boolean }): unknown =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function('viewer', 'scans', `return ${expr};`)(
      { residentPointTotal: () => scene.resident, streamingCloud: scene.stream === false ? null : { availableColorModes: () => scene.modes ?? [] } },
      { activeCloud: () => scene.active },
    ) as () => unknown)();
  const total = /residentPointTotal: (\(\) => .+),\n/.exec(geometry)![1]!, rgb = /hasRgb: (\(\) => \{[\s\S]+?\n    \}),/.exec(geometry)![1]!;

  it('the growth of the stream is not growth of the loaded scan', () => {
    const active = { pointCount: 400 };
    expect([1_000, 90_000].map((resident) => run(total, { active, resident }))).toEqual([400, 400]);
    expect([1_000, 90_000].map((resident) => run(total, { active: null, resident }))).toEqual([1_000, 90_000]);
  });

  it('counts every loaded scan while no stream is open', () => {
    expect(run(total, { active: { pointCount: 400 }, resident: 1_000, stream: false })).toBe(1_000);
  });

  it('the report of the loaded scan states its own colours', () => {
    const coloured = { colors: new Uint8Array(3) }, plain = { colors: null };
    expect(run(rgb, { active: coloured, modes: [] })).toBe(true);
    expect(run(rgb, { active: plain, modes: ['rgb'] })).toBe(false);
    expect(run(rgb, { active: null, modes: ['rgb'] })).toBe(true);
  });

  it('a stream opened beside it does not change its route or type pick, also when the stream view settles', () => {
    expect(main).toContain('if (settled || !scans.activeCloud()) routeCoordinator.beginScan(settled);');
    expect(main).toContain("if (diag.readinessPhase === 'settled' && !scans.activeCloud()) {");
    expect(main).toContain('get: () => captureProvenance.verdict(scans.activeId),');
    expect(main).toContain('set: (v) => captureProvenance.setVerdict(v, scans.activeId),');
  });

  it('removing the last loaded scan starts the route of the stream, after its coordinate system and its card', () => {
    const last = main.slice(main.indexOf('refreshStreamSurfaces({'), main.indexOf('\n', main.indexOf('refreshStreamSurfaces({')));
    expect(last).toMatch(/\}, sc\); routeCoordinator\.beginScan\(false\); \} \/\/ /);
  });
});
